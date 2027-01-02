import {
  ADDRESS_CHANGES_LISTED,
  bareHost,
  folderSite,
  hostMatches,
  pathInFolder,
  wwwTwin,
  type AddressChanges,
  type AddressWarning,
  type FolderSite,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { chunks, placeholders } from '../crm/db/sql';
import { CrmError, invalid, notFound } from '../crm/errors';
import { parseJson } from '../crm/util';
import { fnv } from '../platform/custom-hostnames';

/**
 * Addresses of the landing pages. `page_pages.host` + `path` is always the whole
 * address: a folder with a domain (see `FolderSite`) writes it on its pages when
 * they are filed, moved, or when the folder changes. `folder_path` is the part
 * of `path` the folders gave, so the rest can follow the page elsewhere. A page
 * that leaves every folder with a domain keeps the address it has.
 */

/**
 * Paths the edge serves itself on every host (other edge routes win over the
 * page catch-all), so pages cannot claim them.
 */
export const RESERVED_PREFIXES = [
  '/_edge',
  '/f',
  '/b',
  '/p',
  '/m',
  '/e',
  '/s.js',
  '/s-d.js',
  '/forms.js',
  '/booking.js',
  '/c',
  '/checkout.js',
  '/sitemap.xml',
  '/robots.txt',
];
/** Edge routes pages could be given before this list: refused on new addresses of a domain only. */
const RESERVED_EXACT = [
  '/pb',
  '/health',
  '/sign.js',
  '/checkout-live.js',
  '/video.js',
  '/video-hls.js',
  '/s.cookieless.js',
  '/s.hash.js',
  '/_portal',
];
const RESERVED_UNDER = ['/a', '/go', '/o', '/pb', '/r', '/s', '/sign', '/unsub', '/vd', '/_portal'];
const MAX_PATH = 300;

export interface PageAddress {
  readonly host: string | null;
  readonly path: string;
}

export interface AddressRow extends PageAddress {
  readonly id: string;
  readonly title: string;
  readonly status: 'draft' | 'published';
  readonly folder_id: string | null;
  readonly folder_path: string;
  readonly published_version_id: string | null;
}

interface FolderRow {
  id: string;
  parent_id: string | null;
  name: string;
  host: string | null;
  slug: string;
}
type Folders = ReadonlyMap<string, FolderRow>;

/** `/`-prefixed, lowercase, no duplicate or trailing slashes, no dot segments. */
function cleanPath(raw: string, field: string): string {
  const segments = raw
    .trim()
    .toLowerCase()
    .split('/')
    .filter((s) => s !== '');
  if (segments.some((s) => s === '.' || s === '..'))
    throw invalid(field, 'dot segments are not allowed');
  if (segments.some((s) => !/^[a-z0-9\-._~]+$/.test(s))) {
    throw invalid(field, 'letters, digits, - . _ ~ and / only');
  }
  return `/${segments.join('/')}`;
}

const reservedPrefix = (path: string): string | undefined =>
  RESERVED_PREFIXES.find((p) => path === p || path.startsWith(`${p}/`));

/** Path of a request, as pages store it. */
export function normalizePath(raw: string, field = 'path'): string {
  const path = cleanPath(raw, field);
  if (path.length > MAX_PATH) throw invalid(field, 'path too long');
  const reserved = reservedPrefix(path);
  if (reserved !== undefined) throw invalid(field, `${reserved} is reserved`);
  return path;
}

/** `host`: null under `/p/<slug>`, where the other edge routes do not answer. */
function pathProblem(path: string, host: string | null): 'too_long' | 'reserved' | null {
  if (path.length > MAX_PATH) return 'too_long';
  return reservedPrefix(path) !== undefined ||
    (host !== null &&
      (RESERVED_EXACT.includes(path) || RESERVED_UNDER.some((p) => path.startsWith(`${p}/`))))
    ? 'reserved'
    : null;
}

/** Connected domains of the workspace, each with the paths it is limited to ([] = every path). */
export type ConnectedDomains = Readonly<Record<string, readonly string[]>>;
/** Given by the API, which can read the domains: an operation that gives an address checks their paths. */
export interface WithDomains {
  domains?: ConnectedDomains | undefined;
}

/** The domain visitors reach a page on, its `www.` twin included; null: only the workspace address works. */
export function servingHost(domains: ConnectedDomains, { host, path }: PageAddress): string | null {
  if (host === null) return null;
  const serves = (limits: readonly string[] | undefined) =>
    limits !== undefined &&
    (limits.length === 0 || limits.some((p) => path === p || path.startsWith(`${p}/`)));
  return [host, wwwTwin(host)].find((h) => serves(domains[h])) ?? null;
}

/** Paths a connected domain is limited to, when this one is not among them: the rest is somebody else's site. */
function outsidePaths(domains: ConnectedDomains, host: string, path: string): string[] | null {
  const limits = [host, wwwTwin(host)].flatMap((h) => domains[h] ?? []);
  return limits.length === 0 || servingHost(domains, { host, path }) !== null ? null : limits;
}

export function normalizeHost(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  return host === '' ? null : host;
}

/** Hosts sharing the pages of `host`: itself and its `www.` twin ('' = pages without a host). */
export const sharedHosts = (host: string | null): [string, string] =>
  host === null ? ['', ''] : [host, wwwTwin(host)];

export const siteKey = (host: string | null): string => (host === null ? '' : bareHost(host));
const addressKey = ({ host, path }: PageAddress): string => `${siteKey(host)}|${path}`;
/** For people: the address without the scheme. */
const shown = ({ host, path }: PageAddress): string => `${host ?? ''}${path}`;

export function assertRouteFree(
  ctx: CrmContext,
  host: string | null,
  path: string,
  exceptId: string | null,
): void {
  const clash = ctx.db.all<{ id: string }>(
    `SELECT id FROM page_pages WHERE COALESCE(host, '') IN (?, ?) AND path = ? AND deleted_at IS NULL AND id != ?`,
    ...sharedHosts(host),
    path,
    exceptId ?? '',
  )[0];
  if (clash !== undefined) {
    throw new CrmError('conflict', `another page already uses ${host ?? ''}${path}`, [
      { path: 'path', message: 'already used by another page on this host' },
    ]);
  }
}

// ------------------------------------------------------------- one page

function pageFolderRows(ctx: CrmContext): Folders {
  const rows = ctx.db.all<FolderRow>(
    `SELECT id, parent_id, name, host, slug FROM folders WHERE kind = 'page'`,
  );
  return new Map(rows.map((row) => [row.id, row]));
}

export const siteOfFolder = (ctx: CrmContext, folderId: string | null): FolderSite | null =>
  folderSite(pageFolderRows(ctx), folderId);

const folderOfHost = (folders: Folders, host: string): FolderRow | undefined =>
  [...folders.values()].find(
    (folder) => folder.host !== null && siteKey(folder.host) === siteKey(host),
  );

type Placed = PageAddress & { readonly folderPath: string };

/**
 * Address of a page in a folder, from what the caller asks. Inside a folder with
 * a domain the host comes from the folder and the path stays under the folder's
 * one; elsewhere both are free, except the domains that belong to a folder.
 */
export function placePage(
  ctx: CrmContext,
  folderId: string | null,
  wanted: { path?: string | undefined; host?: string | null | undefined } & WithDomains,
  current?: PageAddress & { readonly folder_path: string },
): Placed {
  const placed = place(ctx, folderId, wanted, current);
  if (current !== undefined && addressKey(placed) === addressKey(current)) return placed;
  const { host, path } = placed;
  const problem = pathProblem(path, host);
  if (problem !== null)
    throw invalid('path', problem === 'reserved' ? `${path} is reserved` : 'path too long');
  const limits = host === null ? null : outsidePaths(wanted.domains ?? {}, host, path);
  if (limits !== null) throw invalid('path', `${host} serves only ${limits.join(', ')}`);
  return placed;
}

function place(
  ctx: CrmContext,
  folderId: string | null,
  wanted: { path?: string | undefined; host?: string | null | undefined },
  current: (PageAddress & { readonly folder_path: string }) | undefined,
): Placed {
  const folders = pageFolderRows(ctx);
  const site = folderSite(folders, folderId);
  const path =
    wanted.path === undefined
      ? (current?.path ?? '/')
      : pathInFolder(site?.prefix ?? '', cleanPath(wanted.path, 'path'));
  const asked = normalizeHost(wanted.host);
  if (site !== null) {
    if (asked !== null && siteKey(asked) !== siteKey(site.host)) {
      throw invalid(
        'host',
        `the domain of this page comes from the folder "${site.folder.name}": ${site.host}`,
      );
    }
    return { host: site.host, path, folderPath: site.prefix };
  }
  const host = wanted.host === undefined ? (current?.host ?? null) : asked;
  if (host !== null && siteKey(host) !== siteKey(current?.host ?? null)) {
    const owner = folderOfHost(folders, host);
    if (owner !== undefined) {
      throw invalid('host', `${host} belongs to the folder "${owner.name}": file the page there`);
    }
  }
  return {
    host,
    path,
    folderPath: current !== undefined && path === current.path ? current.folder_path : '',
  };
}

/** Remembers where a published page was, so that its old links lead to it. */
export function keepOldAddress(
  ctx: CrmContext,
  page: Pick<AddressRow, 'id' | 'host' | 'path' | 'status' | 'published_version_id'>,
  to: PageAddress,
): void {
  if (page.published_version_id === null || addressKey(page) === addressKey(to)) return;
  const now = ctx.now();
  // A page that is offline now does not take the old link of one that is online.
  ctx.db.run(
    `INSERT INTO page_redirects (host, path, page_id, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (host, path) DO UPDATE SET page_id = excluded.page_id, created_at = excluded.created_at
     WHERE ? = 'published' OR NOT EXISTS (
       SELECT 1 FROM page_pages p
       WHERE p.id = page_redirects.page_id AND p.status = 'published' AND p.deleted_at IS NULL)`,
    siteKey(page.host),
    page.path,
    page.id,
    now,
    page.status,
  );
  // Links written without the domain (`/offer`) keep working on the new one.
  if (siteKey(to.host) !== siteKey(page.host) && to.path !== page.path) {
    ctx.db.run(
      `INSERT OR IGNORE INTO page_redirects (host, path, page_id, created_at) VALUES (?, ?, ?, ?)`,
      siteKey(to.host),
      page.path,
      page.id,
      now,
    );
  }
}

// ----------------------------------------------------------- many pages

/** The page's own part of its path: what is left without the part its folders gave. */
export function ownPath(
  row: { readonly path: string; readonly folder_path: string },
  prefix: string,
): string {
  // A prefix typed by hand before the folder had it is not repeated (as in `pathInFolder`).
  const given = row.folder_path !== '' ? row.folder_path : prefix;
  if (given === '') return row.path;
  if (row.path === given) return '/';
  return row.path.startsWith(`${given}/`) ? row.path.slice(given.length) : row.path;
}

interface Move {
  readonly row: AddressRow;
  readonly to: Placed & { readonly host: string };
}
interface Plan {
  /** Visible address changes. */
  readonly moves: readonly Move[];
  /** Same address, stored differently (`www.`, the part given by the folders). */
  readonly silent: readonly Move[];
  readonly conflicts: AddressChanges['conflicts'];
}

function byNewHost(moves: readonly Move[]): Map<string, Move[]> {
  const groups = new Map<string, Move[]>();
  for (const move of moves) groups.set(move.to.host, [...(groups.get(move.to.host) ?? []), move]);
  return groups;
}

const COLUMNS = 'id, title, path, host, status, folder_id, folder_path, published_version_id';

function pagesWhere(
  ctx: CrmContext,
  column: 'id' | 'folder_id',
  values: readonly string[],
): AddressRow[] {
  return chunks(values).flatMap((part) =>
    ctx.db.all<AddressRow>(
      `SELECT ${COLUMNS} FROM page_pages WHERE kind = 'page' AND deleted_at IS NULL AND ${column} IN (${placeholders(part.length)}) ORDER BY title, id`,
      ...part,
    ),
  );
}

function planMoves(
  ctx: CrmContext,
  folders: Folders,
  rows: readonly AddressRow[],
  domains: ConnectedDomains = {},
): Plan {
  const moves: Move[] = [];
  const silent: Move[] = [];
  for (const row of rows) {
    const site = folderSite(folders, row.folder_id);
    if (site === null) continue;
    const own = ownPath(row, site.prefix);
    const path = own === '/' && site.prefix !== '' ? site.prefix : site.prefix + own;
    const to = { host: site.host, path, folderPath: site.prefix };
    if (addressKey(row) !== addressKey(to)) moves.push({ row, to });
    else if (row.host !== to.host || row.folder_path !== to.folderPath) silent.push({ row, to });
  }

  // `www.` apart, an old pair of pages can share one address: the stored one is unique.
  const twins = silent.filter(({ row, to }) => row.host !== to.host);
  const moving = new Set([...twins, ...moves].map(({ row }) => row.id));
  const taken = new Map<string, string>();
  for (const [host, group] of byNewHost([...twins, ...moves])) {
    for (const part of chunks(group.map(({ to }) => to.path))) {
      for (const page of ctx.db.all<PageAddress & { id: string; title: string }>(
        `SELECT id, title, host, path FROM page_pages
         WHERE deleted_at IS NULL AND COALESCE(host, '') IN (?, ?) AND path IN (${placeholders(part.length)})`,
        ...sharedHosts(host),
        ...part,
      )) {
        if (!moving.has(page.id)) taken.set(addressKey(page), page.title);
      }
    }
  }
  const conflicts: AddressChanges['conflicts'] = [];
  for (const { row, to } of [...twins, ...moves]) {
    const key = addressKey(to);
    const visible = addressKey(row) !== key;
    const takenBy = taken.get(key) ?? null;
    const reason =
      (visible ? pathProblem(to.path, to.host) : null) ??
      (takenBy !== null
        ? 'taken'
        : visible && outsidePaths(domains, to.host, to.path) !== null
          ? 'outside_paths'
          : null);
    if (reason !== null) {
      conflicts.push({
        page_id: row.id,
        title: row.title,
        address: { host: to.host, path: to.path },
        reason,
        taken_by: reason === 'taken' ? takenBy : null,
      });
    }
    taken.set(key, takenBy ?? row.title);
  }
  return { moves, silent, conflicts };
}

function describe(ctx: CrmContext, { moves, conflicts }: Plan): AddressChanges {
  const changes = moves.map(({ row, to }) => ({
    page_id: row.id,
    title: row.title,
    from: { host: row.host, path: row.path },
    to: { host: to.host, path: to.path },
    live: row.status === 'published',
  }));
  const signature = changes
    .map((c) => `${c.page_id} ${String(c.live)} ${shown(c.from)} ${shown(c.to)}`)
    .sort();
  return {
    total: changes.length,
    live: changes.filter((c) => c.live).length,
    // Published pages first: theirs are the links already around.
    changes: changes
      .sort((a, b) => Number(b.live) - Number(a.live))
      .slice(0, ADDRESS_CHANGES_LISTED),
    conflicts: conflicts.slice(0, ADDRESS_CHANGES_LISTED),
    warnings: addressWarnings(ctx, moves),
    confirm: fnv(signature.join('\n')),
  };
}

const CONFLICT_REASONS: Record<AddressChanges['conflicts'][number]['reason'], string> = {
  taken: 'already used by',
  reserved: 'reserved',
  too_long: 'too long',
  outside_paths: 'outside the paths of the domain',
};

function commit(ctx: CrmContext, plan: Plan, confirm: string | undefined): AddressChanges {
  const changes = describe(ctx, plan);
  if (changes.conflicts.length > 0) {
    const details = changes.conflicts.map((c) => ({
      path: c.page_id,
      message: `${shown(c.address)} (${c.title}): ${CONFLICT_REASONS[c.reason]}${c.taken_by === null ? '' : ` "${c.taken_by}"`}`,
    }));
    throw new CrmError('conflict', details[0]!.message, details, changes);
  }
  if (changes.live > 0 && confirm !== changes.confirm) {
    throw new CrmError(
      'address_change',
      `${String(changes.live)} published page(s) change address: check the new ones, then send the confirm value back`,
      undefined,
      changes,
    );
  }
  // Two pages can swap their addresses: the unique index sees one write at a time.
  const wanted = new Set([...plan.moves, ...plan.silent].map(({ to }) => addressKey(to)));
  for (const { row } of plan.moves) {
    if (wanted.has(addressKey(row))) {
      ctx.db.run(`UPDATE page_pages SET path = ? WHERE id = ?`, `/_moving/${row.id}`, row.id);
    }
  }
  // `updated_at` stays: nobody edited these pages.
  for (const { row, to } of [...plan.moves, ...plan.silent]) {
    ctx.db.run(
      `UPDATE page_pages SET host = ?, path = ?, folder_path = ? WHERE id = ?`,
      to.host,
      to.path,
      to.folderPath,
      row.id,
    );
    keepOldAddress(ctx, row, to);
  }
  return changes;
}

/** Gives pages the address of the folder they are in now. */
export function refreshAddresses(
  ctx: CrmContext,
  ids: readonly string[],
  domains: ConnectedDomains | undefined,
  confirm: string | undefined,
): AddressChanges {
  const rows = pagesWhere(ctx, 'id', [...new Set(ids)]);
  return commit(ctx, planMoves(ctx, pageFolderRows(ctx), rows, domains), confirm);
}

/** A page back from the trash takes the address of its folder; it comes back as a draft. */
export function restoredAddress(
  ctx: CrmContext,
  row: AddressRow,
  domains: ConnectedDomains | undefined,
): Placed {
  const { moves, silent, conflicts } = planMoves(ctx, pageFolderRows(ctx), [row], domains);
  const to = [...moves, ...silent][0]?.to ?? {
    host: row.host,
    path: row.path,
    folderPath: row.folder_path,
  };
  if (conflicts.some(({ reason }) => reason !== 'taken'))
    throw invalid('path', `${shown(to)} cannot be used`);
  assertRouteFree(ctx, to.host, to.path, row.id);
  return to;
}

// -------------------------------------------------------------- folders

/** A folder and its subfolders. */
function branch(folders: Folders, id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i += 1) {
    for (const folder of folders.values()) {
      if (folder.parent_id === out[i] && !out.includes(folder.id)) out.push(folder.id);
    }
  }
  return out;
}

export function pagesOfBranch(ctx: CrmContext, folderId: string): string[] {
  return pagesWhere(ctx, 'folder_id', branch(pageFolderRows(ctx), folderId)).map((row) => row.id);
}

/** Folders with a domain are never one inside the other. */
export function assertOneSite(ctx: CrmContext): void {
  const folders = pageFolderRows(ctx);
  for (const folder of folders.values()) {
    const above = folder.host === null ? null : folderSite(folders, folder.parent_id);
    if (above !== null) throw nested('parent_id', folder.name, above);
  }
}

const nested = (field: string, name: string, above: FolderSite): CrmError =>
  invalid(
    field,
    `"${name}" cannot have its own domain inside "${above.folder.name}" (${above.host})`,
  );

export function setFolderSite(
  ctx: CrmContext,
  input: {
    id: string;
    host?: string | null | undefined;
    slug?: string | undefined;
    dryRun?: boolean | undefined;
    confirm?: string | undefined;
  } & WithDomains,
): AddressChanges {
  const folders = new Map(pageFolderRows(ctx));
  const folder = folders.get(input.id);
  if (folder === undefined) throw notFound('folder', input.id);
  const host = input.host === undefined ? folder.host : normalizeHost(input.host);
  const above = folderSite(folders, folder.parent_id);
  const inside = branch(folders, folder.id);
  if (host !== null && host !== folder.host) {
    if (above !== null) throw nested('host', folder.name, above);
    const below = inside
      .map((id) => folders.get(id)!)
      .find((f) => f.id !== folder.id && f.host !== null);
    if (below !== undefined) {
      throw invalid(
        'host',
        `the subfolder "${below.name}" already has its own domain: ${below.host!}`,
      );
    }
    const owner = folderOfHost(folders, host);
    if (owner !== undefined && owner.id !== folder.id) {
      throw new CrmError(
        'conflict',
        `${host} is already the domain of the folder "${owner.name}"`,
        [{ path: 'host', message: `already used by the folder "${owner.name}"` }],
      );
    }
  }
  const slug = host !== null ? '' : (input.slug ?? folder.slug);
  if (input.slug !== undefined && input.slug !== '') {
    if (host !== null || above === null) {
      throw invalid('slug', 'only the subfolders of a folder with a domain have a path');
    }
    const path = `${above.prefix}/${slug}`;
    if (pathProblem(path, above.host) !== null || pathProblem(`${path}/x`, above.host) !== null) {
      throw invalid('slug', `${path} is reserved`);
    }
  }

  folders.set(folder.id, { ...folder, host, slug });
  const plan = planMoves(ctx, folders, pagesWhere(ctx, 'folder_id', inside), input.domains);
  if (input.dryRun === true) return describe(ctx, plan);
  ctx.db.run(
    `UPDATE folders SET host = ?, slug = ?, updated_at = ? WHERE id = ?`,
    host,
    slug,
    ctx.now(),
    folder.id,
  );
  return commit(ctx, plan, input.confirm);
}

// ------------------------------------------------------------- warnings

/** What stops working on a new domain until somebody changes it: nothing is corrected here. */
function addressWarnings(ctx: CrmContext, moves: readonly Move[]): AddressWarning[] {
  const live = moves.filter(({ row }) => row.status === 'published');
  if (live.length === 0) return [];
  const out: AddressWarning[] = [];
  const toNewDomain = live.filter(({ row, to }) => siteKey(row.host) !== siteKey(to.host));
  for (const [host, group] of byNewHost(toNewDomain)) {
    const ids = group.map(({ row }) => row.id);
    const covers = (domains: readonly string[]) =>
      domains.length === 0 || domains.some((d) => hostMatches(d, host));
    for (const { id, name, definition } of embeds(
      ctx,
      'form_forms',
      "archived_at IS NULL AND status = 'active'",
    )) {
      const { allowed_domains: domains = [], turnstile_enabled: turnstile } = definition;
      if (covers(domains) && turnstile !== true) continue;
      if (!shownOn(ctx, id, ids)) continue;
      if (!covers(domains)) out.push({ kind: 'form_domains', id, name, host });
      if (turnstile === true) out.push({ kind: 'form_turnstile', id, name, host });
    }
    for (const { id, name, definition } of embeds(ctx, 'crm_checkouts', "status = 'active'")) {
      if (!covers(definition.allowed_domains ?? []) && shownOn(ctx, id, ids)) {
        out.push({ kind: 'checkout_domains', id, name, host });
      }
    }
  }
  for (const part of chunks(live)) {
    const byId = new Map(part.map((move) => [move.row.id, move]));
    for (const { id, seo } of ctx.db.all<{ id: string; seo: string }>(
      `SELECT p.id, v.seo FROM page_pages p JOIN page_versions v ON v.id = p.published_version_id
       WHERE p.id IN (${placeholders(part.length)})`,
      ...byId.keys(),
    )) {
      const { row, to } = byId.get(id)!;
      if (namesAddress(parseJson<{ canonical?: unknown }>(seo, {}).canonical, row)) {
        out.push({ kind: 'canonical', id, name: row.title, host: to.host });
      }
    }
  }
  return out.slice(0, ADDRESS_CHANGES_LISTED);
}

interface EmbedSettings {
  allowed_domains?: string[];
  turnstile_enabled?: boolean;
}

function embeds(ctx: CrmContext, table: 'form_forms' | 'crm_checkouts', live: string) {
  return ctx.db
    .all<{ id: string; name: string; settings: string | null }>(
      `SELECT id, name, json_extract(definition, '$.settings') AS settings FROM ${table} WHERE deleted_at IS NULL AND ${live}`,
    )
    .map(({ id, name, settings }) => ({
      id,
      name,
      definition: parseJson<EmbedSettings>(settings ?? '', {}),
    }));
}

/** Whether one of the pages shows the element online, in its document or through a synced template. */
function shownOn(ctx: CrmContext, elementId: string, pages: readonly string[]): boolean {
  const versions = 'page_pages p JOIN page_versions v ON v.id = p.published_version_id';
  // Only the documents of these pages: all of them, for every form, takes seconds in a large workspace.
  const named = (id: string) =>
    chunks(pages).some(
      (part) =>
        ctx.db.all(
          `SELECT 1 FROM ${versions} WHERE p.id IN (${placeholders(part.length)}) AND instr(v.document, ?) > 0 LIMIT 1`,
          ...part,
          id,
        ).length > 0,
    );
  return (
    named(elementId) ||
    ctx.db
      .all<{ id: string }>(
        `SELECT p.id FROM ${versions} WHERE p.kind = 'template' AND p.deleted_at IS NULL AND instr(v.document, ?) > 0`,
        elementId,
      )
      .some((template) => named(template.id))
  );
}

/** A canonical URL that names this address (`/p/<slug>` ones without knowing the slug). */
function namesAddress(canonical: unknown, { host, path }: PageAddress): boolean {
  if (typeof canonical !== 'string') return false;
  let url: URL;
  try {
    url = new URL(canonical);
  } catch {
    return false;
  }
  const at = url.pathname.replace(/(.)\/+$/, '$1');
  if (host === null)
    return /^\/p\/[^/]+/.test(at) && (at.replace(/^\/p\/[^/]+/, '') || '/') === path;
  return bareHost(url.hostname) === bareHost(host) && at === path;
}
