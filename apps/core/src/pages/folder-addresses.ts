import {
  type AddressChanges,
  type DeleteFolderResult,
  type Folder,
  type FolderAddressInput,
  type FolderAddressResult,
  type MoveFolderItemsInput,
  type MoveFolderItemsResult,
  type UpdateFolderInput,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { chunks, placeholders } from '../crm/db/sql';
import { CrmError } from '../crm/errors';
import {
  assertOneSite,
  pagesOfBranch,
  refreshAddresses,
  setFolderSite,
  type PageAddress,
  type WithDomains,
} from './addresses';
import { effectiveFolderCode } from './folder-code';
import { pageFolders } from './pages';

/**
 * Landing page folder operations that change where pages live: the folder
 * moves as usual, then its pages take their new address, in one transaction.
 * Published ones only with the `confirm` value of the preview (409 `address_change`).
 */

/** What an operation changed on the pages, for the audit log; absent when it changed nothing. */
export interface Refiled {
  addresses?: AddressChanges;
  /** Published pages that got other CSS or scripts from their folders. */
  recoded?: PageAddress[];
}

interface Allowed extends WithDomains {
  mayPublish?: boolean | undefined;
}

/** Published pages with the code their folders give them: visitors get it at once. */
function liveCode(ctx: CrmContext, ids: readonly string[], copies: Map<string, string>) {
  const byFolder = new Map<string | null, string>();
  const codeOf = (folderId: string | null) => {
    const known = byFolder.get(folderId);
    if (known !== undefined) return known;
    const read = JSON.stringify(effectiveFolderCode(ctx, folderId));
    const code = copies.get(read) ?? read;
    copies.set(code, code);
    byFolder.set(folderId, code);
    return code;
  };
  const rows = chunks([...new Set(ids)]).flatMap((part) =>
    ctx.db.all<PageAddress & { id: string; folder_id: string | null }>(
      `SELECT id, host, path, folder_id FROM page_pages
       WHERE kind = 'page' AND status = 'published' AND deleted_at IS NULL AND id IN (${placeholders(part.length)})`,
      ...part,
    ),
  );
  return new Map(
    rows.map(({ id, host, path, folder_id }) => [id, { code: codeOf(folder_id), host, path }]),
  );
}

/** Runs an operation that files `ids` elsewhere, then gives the pages what their new folders say. */
function refile<T extends object>(
  ctx: CrmContext,
  ids: readonly string[],
  { domains, mayPublish, confirm }: Allowed & { confirm: string | undefined },
  operation: () => T,
): T & Refiled {
  // One copy of each text: a branch of many folders would otherwise hold its code once per folder.
  const copies = new Map<string, string>();
  const before = liveCode(ctx, ids, copies);
  const result = operation();
  const recoded = [...liveCode(ctx, ids, copies)].flatMap(([id, { code, host, path }]) =>
    before.get(id)?.code === code ? [] : [{ host, path }],
  );
  if (recoded.length > 0 && mayPublish === false) {
    throw new CrmError(
      'forbidden',
      'Giving published pages the CSS and scripts of other folders needs pages:publish',
    );
  }
  const addresses = refreshAddresses(ctx, ids, domains, confirm);
  return {
    ...result,
    ...(addresses.total === 0 ? {} : { addresses }),
    ...(recoded.length === 0 ? {} : { recoded }),
  };
}

export function setFolderAddress(
  ctx: CrmContext,
  input: { id: string; data: FolderAddressInput } & WithDomains,
): FolderAddressResult {
  const { host, slug, dry_run: dryRun = false, confirm_address_change: confirm } = input.data;
  const addresses = setFolderSite(ctx, {
    id: input.id,
    host,
    slug,
    domains: input.domains,
    dryRun,
    confirm,
  });
  return { folder: pageFolders(ctx).get({ id: input.id }), applied: !dryRun, addresses };
}

export function updatePageFolder(
  ctx: CrmContext,
  input: { id: string; data: UpdateFolderInput } & Allowed,
): Folder & Refiled {
  const { confirm_address_change: confirm, ...data } = input.data;
  const update = () => pageFolders(ctx).update({ id: input.id, data });
  if (data.parent_id === undefined) return update();
  return refile(ctx, pagesOfBranch(ctx, input.id), { ...input, confirm }, () => {
    const folder = update();
    assertOneSite(ctx);
    return folder;
  });
}

export function deletePageFolder(
  ctx: CrmContext,
  input: {
    id: string;
    mode: 'empty' | 'move_to_parent';
    confirm_address_change?: string | undefined;
  } & Allowed,
): DeleteFolderResult & Refiled {
  const given = { ...input, confirm: input.confirm_address_change };
  return refile(ctx, pagesOfBranch(ctx, input.id), given, () => pageFolders(ctx).delete(input));
}

export function movePagesToFolder(
  ctx: CrmContext,
  input: MoveFolderItemsInput & Allowed,
): MoveFolderItemsResult & Refiled {
  const given = { ...input, confirm: input.confirm_address_change };
  return refile(ctx, input.ids, given, () => pageFolders(ctx).moveItems(input));
}
