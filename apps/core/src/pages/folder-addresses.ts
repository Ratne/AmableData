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
import {
  assertOneSite,
  pagesOfBranch,
  refreshAddresses,
  setFolderSite,
  type WithDomains,
} from './addresses';
import { pageFolders } from './pages';

/**
 * Landing page folder operations that change where pages live: the folder
 * moves as usual, then its pages take their new address, in one transaction.
 * Published ones only with the `confirm` value of the preview (409 `address_change`).
 */

/** `addresses`: what changed, for the audit log; absent when no address did. */
type WithAddresses<T> = T & { addresses?: AddressChanges };

const withAddresses = <T extends object>(result: T, addresses: AddressChanges): WithAddresses<T> =>
  addresses.total === 0 ? result : { ...result, addresses };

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
  input: { id: string; data: UpdateFolderInput } & WithDomains,
): WithAddresses<Folder> {
  const { confirm_address_change: confirm, ...data } = input.data;
  const folder = pageFolders(ctx).update({ id: input.id, data });
  if (data.parent_id === undefined) return folder;
  assertOneSite(ctx);
  const pages = pagesOfBranch(ctx, folder.id);
  return withAddresses(folder, refreshAddresses(ctx, pages, input.domains, confirm));
}

export function deletePageFolder(
  ctx: CrmContext,
  input: {
    id: string;
    mode: 'empty' | 'move_to_parent';
    confirm_address_change?: string | undefined;
  } & WithDomains,
): WithAddresses<DeleteFolderResult> {
  const pages = pagesOfBranch(ctx, input.id);
  const result = pageFolders(ctx).delete(input);
  const confirm = input.confirm_address_change;
  return withAddresses(result, refreshAddresses(ctx, pages, input.domains, confirm));
}

export function movePagesToFolder(
  ctx: CrmContext,
  input: MoveFolderItemsInput & WithDomains,
): WithAddresses<MoveFolderItemsResult> {
  const result = pageFolders(ctx).moveItems(input);
  const confirm = input.confirm_address_change;
  return withAddresses(result, refreshAddresses(ctx, input.ids, input.domains, confirm));
}
