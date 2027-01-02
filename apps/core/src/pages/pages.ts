import {
  bareHost,
  type CreatePageInput,
  type CreateTemplateInput,
  type TemplateSync,
  type GetPageQuery,
  type LandingPage,
  type ListPagesQuery,
  type PageVersion,
  type PublishPageInput,
  type UpdatePageInput,
  type UpdatePageDraftInput,
  type ValidatePageInput,
} from '@amable/api-types';
import { sanitizeHtml } from '@amable/auth/security';
import {
  emptyBuilderDocument,
  expandTemplates,
  findNode,
  findTemplateForbidden,
  isHtmlDocument,
  lintBuilderDocument,
  outlineDocument,
  type NodeOutline,
  sanitizeBuilderDocument,
  utf8Bytes,
  validatePageDocument,
  type BuilderWarning,
  type FolderCode,
  type PageDocument,
  templateRefIds,
  type TemplateContent,
} from '@amable/builder';
import type { CrmContext } from '../crm/context';
import type { SqlValue } from '../crm/db/sql';
import { CrmError, invalid, invalidMany, notFound } from '../crm/errors';
import { emit } from '../crm/events';
import { decodeCursor, encodeCursor, paginate, parseJson, toIso } from '../crm/util';
import { createFolderStore, type FolderStore } from '../folders/store';
import {
  assertRouteFree,
  keepOldAddress,
  normalizeHost,
  normalizePath,
  ownPath,
  placePage,
  restoredAddress,
  servingHost,
  sharedHosts,
  siteKey,
  siteOfFolder,
  type ConnectedDomains,
  type PageAddress,
  type WithDomains,
} from './addresses';
import { effectiveFolderCode } from './folder-code';
import { maskCredentialText } from '../mcp/result';
import { applyDraftOperations } from './draft-ops';
import { publicationNeedsOutbound } from './publication-assets';
import { pageReferenceWarnings } from './references';

/**
 * Stored documents are bounded in UTF-8 bytes: the draft (and each published
 * version) is one TenantDb row, which Durable Object SQLite caps at 2 MB with the
 * other columns included.
 */
const MAX_DOCUMENT_BYTES = 1_800_000;

/** Distinct templates read for one page (one `IN (...)`, under the 100 bound parameters). */
const MAX_TEMPLATE_IDS = 50;

interface PageRow {
  id: string;
  /** Added by tenant migration 37: a `template` is a block pages show by reference, never served alone. */
  kind: 'page' | 'template';
  /** Outcome of the last "Update pages" of a template (JSON `TemplateSync`). */
  template_sync: string | null;
  title: string;
  path: string;
  host: string | null;
  status: 'draft' | 'published';
  /** Added by tenant migration 8 (null = unfiled). */
  folder_id: string | null;
  /** Part of `path` given by the folders (see ./addresses.ts). */
  folder_path: string;
  draft: string;
  draft_revision: number;
  restrict_preview_assets: number;
  published_version_id: string | null;
  published_at: number | null;
  seo: string;
  settings: string;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface VersionRow {
  id: string;
  page_id: string;
  version: number;
  document: string;
  title: string;
  seo: string;
  settings: string;
  note: string | null;
  published_at: number;
  published_by: string | null;
}

/** A page as stored; the API adds `public_url` (needs the tenant slug and edge origin). */
export type PageRecord = Omit<LandingPage, 'public_url'>;
export type PageDetailRecord = PageRecord & {
  draft: PageDocument;
  draft_revision: number;
  restrict_preview_assets?: true;
  draft_invalid?: true;
};

type DraftAuthoring = { restrictPreviewAssets?: boolean };

interface StoredSeo {
  title: string | null;
  description: string | null;
  og_image: string | null;
  canonical: string | null;
  noindex: boolean;
}

interface StoredSettings {
  analytics_site_id: string | null;
  favicon: string | null;
  lang: string | null;
  optimize_images: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function readSeo(json: string): StoredSeo {
  const raw = parseJson<Record<string, unknown>>(json, {});
  return {
    title: str(raw.title),
    description: str(raw.description),
    og_image: str(raw.og_image),
    canonical: str(raw.canonical),
    noindex: raw.noindex === true,
  };
}

function readSettings(json: string): StoredSettings {
  const raw = parseJson<Record<string, unknown>>(json, {});
  return {
    analytics_site_id: str(raw.analytics_site_id),
    favicon: str(raw.favicon),
    lang: str(raw.lang),
    optimize_images: raw.optimize_images !== false,
  };
}

/**
 * Validates a page document and sanitizes the rich text of canvas documents (raw
 * HTML pages are author HTML, like the html widget); issues become
 * `validation_failed` under `document.`.
 */
export function parseDocument(
  input: unknown,
  path = 'document',
  diagnostics?: { warn: (warning: BuilderWarning) => void; sanitized: number },
): PageDocument {
  if (
    typeof input === 'object' &&
    input !== null &&
    Object.hasOwn(input, 'html') &&
    !isHtmlDocument(input)
  ) {
    throw invalid(
      path + '.editorKind',
      'Set editorKind to "html" for a document with root-level html.',
    );
  }
  const result = validatePageDocument(input);
  if (!result.ok) {
    throw invalidMany(
      result.issues.map((i) => ({ path: `${path}.${i.path}`, message: i.message })),
    );
  }
  if (diagnostics !== undefined) discardedKeys(input, result.document, path, diagnostics.warn);
  const clean = isHtmlDocument(result.document)
    ? result.document
    : sanitizeBuilderDocument(result.document, (html) => {
        const sanitized = sanitizeHtml(html, { allowStyles: true });
        if (diagnostics !== undefined && sanitized !== html) diagnostics.sanitized++;
        return sanitized;
      });
  if (utf8Bytes(JSON.stringify(clean)) > MAX_DOCUMENT_BYTES) {
    throw new CrmError('payload_too_large', `document larger than ${MAX_DOCUMENT_BYTES} bytes`);
  }
  return clean;
}

function discardedKeys(
  raw: unknown,
  parsed: unknown,
  path: string,
  warn: (warning: BuilderWarning) => void,
): void {
  if (
    raw === parsed ||
    raw === null ||
    parsed === null ||
    typeof raw !== 'object' ||
    typeof parsed !== 'object'
  )
    return;
  for (const [key, value] of Object.entries(raw)) {
    const at = path + '.' + key;
    if (!Object.hasOwn(parsed, key)) {
      warn({
        path: at,
        message: 'Unknown field was discarded.',
        hint: 'Use the document shape from describe_page_builder.',
      });
    } else {
      discardedKeys(value, (parsed as Record<string, unknown>)[key], at, warn);
    }
  }
}

interface SaveDiagnostics {
  warnings?: BuilderWarning[];
  sanitized?: number;
}

function prepareDraft(
  input: unknown,
  mediaBase: string,
  path = 'document',
): { document: PageDocument; report: SaveDiagnostics } {
  const warnings: BuilderWarning[] = [];
  let remaining = 24_000;
  const diagnostics = {
    sanitized: 0,
    warn(warning: BuilderWarning) {
      if (remaining === 0) return;
      const length = JSON.stringify(warning).length + 1;
      if (length >= remaining || warnings.length === 49) {
        remaining = 0;
        warnings.push({
          path: 'document',
          message: 'Additional authoring warnings were omitted.',
          hint: 'Fix the listed issues and validate again.',
        });
        return;
      }
      remaining -= length;
      warnings.push(warning);
    },
  };
  const document = parseDocument(input, path, diagnostics);
  for (const warning of lintBuilderDocument(document, mediaBase).warnings) {
    diagnostics.warn({ ...warning, path: `document.${warning.path}` });
  }
  return {
    document,
    report: {
      ...(warnings.length === 0 ? {} : { warnings }),
      ...(diagnostics.sanitized === 0 ? {} : { sanitized: diagnostics.sanitized }),
    },
  };
}

export function validatePage(
  ctx: CrmContext,
  input: ValidatePageInput & { workspaceMediaBase: string },
) {
  const row = input.page_id === undefined ? null : getPageRow(ctx, input.page_id);
  const raw = row === null ? input.document : parseJson<unknown>(row.draft, null);
  let document: PageDocument;
  try {
    document = parseDocument(raw);
  } catch (error) {
    if (
      !(error instanceof CrmError) ||
      !['validation_failed', 'payload_too_large'].includes(error.code)
    )
      throw error;
    return {
      valid: false,
      page: null,
      errors: error.details ?? [{ path: 'document', message: error.message }],
      warnings: [],
      stats: {
        nodes: 0,
        depth: 0,
        bytes: 0,
        fonts: [],
        embeds: [],
        has_raw_html: isHtmlDocument(raw),
      },
    };
  }
  const { warnings, stats } = lintBuilderDocument(document, input.workspaceMediaBase);
  return {
    valid: true,
    page: row === null ? null : serializePage(row),
    errors: [],
    warnings: [
      ...warnings.map((warning) => ({ ...warning, path: `document.${warning.path}` })),
      ...(row === null ? [] : pageReferenceWarnings(ctx, document)),
    ],
    stats,
  };
}

function storedDocument(json: string): PageDocument {
  const result = validatePageDocument(parseJson<unknown>(json, {}));
  return result.ok ? result.document : emptyBuilderDocument();
}

/** Folders of the landing pages (`folders` table, kind `page`). */
export function pageFolders(ctx: CrmContext): FolderStore {
  return createFolderStore(
    ctx.db,
    {
      kind: 'page',
      foldersTable: 'folders',
      itemsTable: 'page_pages',
      liveItems: 'deleted_at IS NULL',
      hasCode: `css || head_html || footer_html != ''`,
      hasSite: true,
    },
    ctx,
  );
}

function getPageRow(ctx: CrmContext, id: string, options: { deleted?: boolean } = {}): PageRow {
  const row = ctx.db.all<PageRow>(
    `SELECT * FROM page_pages WHERE id = ? AND deleted_at IS ${options.deleted === true ? 'NOT NULL' : 'NULL'}`,
    id,
  )[0];
  if (row === undefined) throw notFound('page', id);
  return row;
}

/** Drafts are stored as `JSON.stringify` of a parsed document, whose first key is `editorKind`. */
function draftKind(draft: string): 'canvas' | 'html' {
  return draft.startsWith('{"editorKind":"html"') ? 'html' : 'canvas';
}

const SYNC_STALE_MS = 3 * 60_000;

function serializePage(row: PageRow): PageRecord {
  const stored = row.kind === 'template' ? parseJson<TemplateSync | null>(row.template_sync ?? '', null) : null;
  // The background update ends within a minute; one still running after that was stopped by the runtime.
  const sync =
    stored?.state === 'running' && Date.now() - Date.parse(stored.at) > SYNC_STALE_MS
      ? { ...stored, state: 'failed' as const, error: 'The update stopped before finishing.' }
      : stored;
  return {
    id: row.id,
    kind: row.kind,
    ...(sync === null ? {} : { template_sync: sync }),
    title: row.title,
    path: row.path,
    host: row.host,
    status: row.status,
    editor_kind: draftKind(row.draft),
    folder_id: row.folder_id,
    published_version_id: row.published_version_id,
    published_at: toIso(row.published_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    deleted_at: toIso(row.deleted_at),
    seo: readSeo(row.seo),
    settings: readSettings(row.settings),
  };
}

function detail(row: PageRow): PageDetailRecord {
  const parsed = validatePageDocument(parseJson<unknown>(row.draft, null));
  return {
    ...serializePage(row),
    draft: parsed.ok ? parsed.document : emptyBuilderDocument(),
    draft_revision: row.draft_revision,
    ...(parsed.ok ? {} : { draft_invalid: true }),
    ...(row.restrict_preview_assets === 1 ? { restrict_preview_assets: true } : {}),
  };
}

function serializeVersion(row: Pick<VersionRow, 'id' | 'version' | 'note' | 'published_at' | 'published_by'>): PageVersion {
  return {
    id: row.id,
    version: row.version,
    note: row.note,
    published_at: toIso(row.published_at),
    published_by: row.published_by,
  };
}

// --------------------------------------------------------------- CRUD

/** Part of an address as pages store it, from one pasted whole: `https://www.…/Offer/?utm=…`. */
const searchedAddress = (q: string): string =>
  q
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[?#].*$/, '')
    .replace(/(.)\/+$/, '$1') || q;

export function listPages(ctx: CrmContext, input: ListPagesQuery): { data: PageRecord[]; next_cursor: string | null } {
  const where: string[] = [input.status === 'deleted' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'];
  const params: SqlValue[] = [];
  if (input.kind !== 'all') {
    where.push('kind = ?');
    params.push(input.kind ?? 'page');
  }
  if (input.status === 'draft' || input.status === 'published') {
    where.push('status = ?');
    params.push(input.status);
  }
  if (input.q !== undefined && input.q !== '') {
    // `instr`, not LIKE: a pasted address is longer than the 50 bytes SQLite accepts there.
    where.push(`(instr(lower(title), lower(?)) > 0 OR instr(COALESCE(host, '') || path, ?) > 0)`);
    params.push(input.q, searchedAddress(input.q));
  }
  const folder = pageFolders(ctx).filter(input);
  if (folder !== null) {
    where.push(folder.sql);
    params.push(...folder.params);
  }
  if (input.cursor !== undefined) {
    const cursor = decodeCursor(input.cursor);
    where.push('(updated_at < ? OR (updated_at = ? AND id < ?))');
    params.push(Number(cursor.v), Number(cursor.v), cursor.id);
  }
  const rows = ctx.db.all<PageRow>(
    `SELECT * FROM page_pages WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ?`,
    ...params,
    input.limit + 1,
  );
  const page = paginate(rows, input.limit, (row) => ({ v: row.updated_at, id: row.id }));
  return { data: page.rows.map(serializePage), next_cursor: page.nextCursor };
}

export function getPage(ctx: CrmContext, input: { id: string }): PageDetailRecord {
  return detail(getPageRow(ctx, input.id));
}

export function getPageView(ctx: CrmContext, input: { id: string } & GetPageQuery) {
  const { draft, ...page } = getPage(ctx, input);
  let offset = 0;
  if (input.outline_cursor !== undefined) {
    if (input.draft !== 'outline' || input.node_id !== undefined) {
      throw invalid('outline_cursor', 'Use an outline cursor only with draft=outline and no node_id.');
    }
    const decoded = decodeCursor(input.outline_cursor);
    const position = typeof decoded.v === 'string' ? /^([1-9]\d{0,15}):([1-9]\d{0,3})$/.exec(decoded.v) : null;
    const revision = Number(position?.[1]);
    if (decoded.id !== page.id || position === null || !Number.isSafeInteger(revision)) {
      throw invalid('outline_cursor', 'Invalid outline cursor for this page.');
    }
    if (revision !== page.draft_revision) return staleDraft(page.draft_revision);
    if (isHtmlDocument(draft) || page.draft_invalid) {
      throw invalid('outline_cursor', 'This draft has no canvas outline to continue.');
    }
    offset = Number(position[2]);
  }
  if (input.node_id !== undefined) {
    const node = page.draft_invalid || isHtmlDocument(draft) ? null : findNode(draft.body, input.node_id);
    if (node === null) throw notFound('page draft node', input.node_id);
    return { ...page, draft: node };
  }
  if (input.draft === 'none') return page;
  if (input.draft !== 'outline') return { ...page, draft };

  // Use the serialized MCP size while preserving the original node IDs in REST.
  const maskedLength = (value: unknown) => maskCredentialText(JSON.stringify(value)).length;
  const budget = 90_000 - maskedLength(page);
  const outline = outlineDocument(draft, budget);
  if (outline.editorKind === 'html') return { ...page, draft: outline };
  if (offset === 0 && maskedLength(outline) <= budget) {
    return { ...page, draft: outline };
  }

  const entries: (NodeOutline & { parent_id: string | null })[] = [];
  const flatten = (nodes: NodeOutline[], parentId: string | null) => {
    for (const { children, ...node } of nodes) {
      entries.push({ ...node, parent_id: parentId, children: [] });
      flatten(children, node.id);
    }
  };
  flatten(outline.body, null);
  if (offset >= entries.length) throw invalid('outline_cursor', 'Outline cursor is past the end.');
  let size = 0;
  let end = offset;
  for (const node of entries.slice(offset)) {
    size += maskedLength(node) + 1;
    if (size > budget) break;
    end++;
  }
  return {
    ...page,
    draft: { editorKind: outline.editorKind, body: entries.slice(offset, end) },
    outline_page: {
      offset,
      returned: end - offset,
      total: entries.length,
      next_cursor: end === entries.length ? null : encodeCursor({ id: page.id, v: `${page.draft_revision}:${end}` }),
    },
  };
}

export function createPage(
  ctx: CrmContext,
  input: CreatePageInput & DraftAuthoring & WithDomains & { workspaceMediaBase?: string },
): PageDetailRecord & SaveDiagnostics {
  const folderId = pageFolders(ctx).assertTarget(input.folder_id);
  const { host, path, folderPath } = placePage(ctx, folderId, input);
  assertRouteFree(ctx, host, path, null);
  const { document, report } =
    input.document !== undefined && input.workspaceMediaBase !== undefined
      ? prepareDraft(input.document, input.workspaceMediaBase)
      : {
          document:
            input.document === undefined ? emptyBuilderDocument() : parseDocument(input.document),
          report: {},
        };
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO page_pages (id, title, path, host, folder_path, status, draft, draft_revision, created_by, created_at, updated_at, folder_id, restrict_preview_assets, seo, settings)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.title.trim(),
    path,
    host,
    folderPath,
    JSON.stringify(document),
    ctx.actor.id,
    now,
    now,
    folderId,
    input.restrictPreviewAssets === true ? 1 : 0,
    JSON.stringify(input.seo ?? {}),
    JSON.stringify(input.settings ?? {}),
  );
  return { ...getPage(ctx, { id }), ...report };
}

/** A template's own path: unique, never served (`resolvePage` reads pages only). */
const templatePath = (id: string) => `/_template/${id.toLowerCase()}`;

/** A template holds neither another template nor a popup (rendered page-wide by id). */
function assertTemplateDocument(document: PageDocument, path = 'document'): void {
  if (isHtmlDocument(document)) throw invalid(`${path}.editorKind`, 'A template is a canvas document.');
  const forbidden = findTemplateForbidden(document.body);
  if (forbidden !== null) {
    throw invalid(
      `${path}.body`,
      forbidden.type === 'popup' ? 'A template cannot contain popups.' : 'A template cannot contain another template.',
    );
  }
}

/** Template from a block or empty; it is used by pages once published. */
export function createTemplate(
  ctx: CrmContext,
  input: CreateTemplateInput & DraftAuthoring & { workspaceMediaBase?: string },
): PageDetailRecord & SaveDiagnostics {
  const { document, report } =
    input.document !== undefined && input.workspaceMediaBase !== undefined
      ? prepareDraft(input.document, input.workspaceMediaBase)
      : { document: input.document === undefined ? emptyBuilderDocument() : parseDocument(input.document), report: {} };
  assertTemplateDocument(document);
  const folderId = pageFolders(ctx).assertTarget(input.folder_id);
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO page_pages (id, kind, title, path, host, status, draft, draft_revision, created_by, created_at, updated_at, folder_id, restrict_preview_assets, seo, settings)
     VALUES (?, 'template', ?, ?, NULL, 'draft', ?, 1, ?, ?, ?, ?, ?, '{}', '{}')`,
    id,
    input.title.trim(),
    templatePath(id),
    JSON.stringify(document),
    ctx.actor.id,
    now,
    now,
    folderId,
    input.restrictPreviewAssets === true ? 1 : 0,
  );
  return { ...getPage(ctx, { id }), ...report };
}

/** Text a reference to the template has in a stored document (`JSON.stringify` writes no spaces). */
const templateNeedle = (id: string) => `"templateId":${JSON.stringify(id)}`;

export interface TemplateUse {
  id: string;
  title: string;
  path: string;
  host: string | null;
  status: 'draft' | 'published';
  /** The published version shows the template (an update reaches it). */
  live: boolean;
}

/**
 * Pages (not in the trash) whose draft or published version uses the template.
 * `instr`, not LIKE: SQLite of D1 and Durable Objects rejects LIKE patterns over 50 bytes.
 */
export function templateUsage(ctx: CrmContext, input: { id: string }): { data: TemplateUse[] } {
  const needle = templateNeedle(input.id);
  const rows = ctx.db.all<Omit<TemplateUse, 'live'> & { live: number }>(
    `SELECT p.id, p.title, p.path, p.host, p.status,
            (p.status = 'published' AND v.document IS NOT NULL AND instr(v.document, ?) > 0) AS live
     FROM page_pages p LEFT JOIN page_versions v ON v.id = p.published_version_id
     WHERE p.kind = 'page' AND p.deleted_at IS NULL
       AND (instr(p.draft, ?) > 0 OR (v.document IS NOT NULL AND instr(v.document, ?) > 0))
     ORDER BY p.title COLLATE NOCASE, p.id LIMIT 1000`,
    needle,
    needle,
    needle,
  );
  return { data: rows.map((r) => ({ ...r, live: r.live === 1 })) };
}

/** Published content of the templates (missing, archived or never published ones are left out). */
export function templateContents(
  ctx: CrmContext,
  input: { ids: readonly string[] },
): Record<string, TemplateContent> {
  const ids = [...new Set(input.ids)].slice(0, MAX_TEMPLATE_IDS);
  if (ids.length === 0) return {};
  const rows = ctx.db.all<{ id: string; title: string; document: string }>(
    `SELECT p.id, p.title, v.document FROM page_pages p JOIN page_versions v ON v.id = p.published_version_id
     WHERE p.kind = 'template' AND p.deleted_at IS NULL AND p.id IN (${ids.map(() => '?').join(', ')})`,
    ...ids,
  );
  const out: Record<string, TemplateContent> = {};
  for (const row of rows) {
    const document = storedDocument(row.document);
    if (!isHtmlDocument(document)) out[row.id] = { name: row.title, body: document.body };
  }
  return out;
}

/** A canvas document with its templates' published content inside the references. */
export function withTemplates(ctx: CrmContext, document: PageDocument): PageDocument {
  if (isHtmlDocument(document)) return document;
  const ids = templateRefIds(document.body);
  return ids.length === 0 ? document : expandTemplates(document, templateContents(ctx, { ids }));
}

/** Outcome of the pages update after a template was published. */
export function setTemplateSync(ctx: CrmContext, input: { id: string; sync: TemplateSync }): { ok: true } {
  ctx.db.run(
    `UPDATE page_pages SET template_sync = ? WHERE id = ? AND kind = 'template'`,
    JSON.stringify(input.sync),
    input.id,
  );
  return { ok: true };
}

function mergeJson(current: string, patch: Record<string, unknown>): string {
  const merged: Record<string, unknown> = { ...parseJson<Record<string, unknown>>(current, {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    merged[key] = value;
  }
  return JSON.stringify(merged);
}

/** `old_address`: where the page was, when the operation moved it. For the audit log only. */
type MovedPage = PageDetailRecord & { old_address?: PageAddress };

/** The page as it is now; `row` is how it was before the operation. */
function movedFrom(ctx: CrmContext, { id, host, path }: PageRow): MovedPage {
  const page = getPage(ctx, { id });
  return page.host === host && page.path === path ? page : { ...page, old_address: { host, path } };
}

export function updatePage(
  ctx: CrmContext,
  input: { id: string; data: UpdatePageInput; mayPublish?: boolean } & DraftAuthoring & WithDomains,
): MovedPage {
  const row = getPageRow(ctx, input.id);
  const sets: string[] = [];
  const values: SqlValue[] = [];
  const { data } = input;
  const title = data.title?.trim() ?? row.title;
  if (title !== row.title) {
    sets.push('title = ?');
    values.push(title);
  }
  if (data.seo !== undefined) {
    const seo = mergeJson(row.seo, data.seo);
    if (JSON.stringify(readSeo(seo)) !== JSON.stringify(readSeo(row.seo))) {
      sets.push('seo = ?');
      values.push(seo);
    }
  }
  if (data.settings !== undefined) {
    const settings = mergeJson(row.settings, data.settings);
    if (JSON.stringify(readSettings(settings)) !== JSON.stringify(readSettings(row.settings))) {
      sets.push('settings = ?');
      values.push(settings);
    }
  }
  if (sets.length > 0) sets.push('draft_revision = draft_revision + 1');

  if (row.kind === 'template' && (data.path !== undefined || data.host !== undefined)) {
    throw invalid(data.path === undefined ? 'host' : 'path', 'A template has no address: pages show it.');
  }
  if (data.path !== undefined || data.host !== undefined) {
    const { host, path, folderPath } = placePage(ctx, row.folder_id, { ...data, domains: input.domains }, row);
    if (path !== row.path || host !== row.host) {
      // The address of a live page changes at once: like publishing, not like editing the draft.
      if (row.status === 'published' && input.mayPublish === false) {
        throw new CrmError('forbidden', 'Changing the address of a published page needs pages:publish');
      }
      assertRouteFree(ctx, host, path, row.id);
      sets.push('path = ?', 'host = ?', 'folder_path = ?');
      values.push(path, host, folderPath);
      keepOldAddress(ctx, row, { host, path });
    }
  }
  if (input.restrictPreviewAssets === true) sets.push('restrict_preview_assets = 1');
  if (sets.length > 0) {
    sets.push('updated_at = ?');
    values.push(ctx.now());
    ctx.db.run(`UPDATE page_pages SET ${sets.join(', ')} WHERE id = ?`, ...values, row.id);
  }
  return movedFrom(ctx, row);
}

/** Soft delete: a published page stops being served (and `page.unpublished` is emitted). */
export function deletePage(
  ctx: CrmContext,
  input: { id: string; mayPublish?: boolean },
): { id: string; deleted: true } {
  const row = getPageRow(ctx, input.id);
  const online = row.status === 'published' && row.kind === 'page';
  if (online && input.mayPublish === false) {
    throw new CrmError('forbidden', 'Taking a published page offline needs pages:publish');
  }
  if (row.kind === 'template') {
    const { data } = templateUsage(ctx, { id: row.id });
    if (data.length > 0) {
      const names = data.slice(0, 5).map((p) => p.title).join(', ');
      throw new CrmError(
        'conflict',
        `the template is used by ${data.length} page(s): ${names}${data.length > 5 ? ', …' : ''}. Remove it from those pages first.`,
        [{ path: 'id', message: `used by ${data.length} page(s)` }],
      );
    }
  }
  const now = ctx.now();
  ctx.db.run(`UPDATE page_pages SET deleted_at = ?, updated_at = ? WHERE id = ?`, now, now, row.id);
  if (online) {
    emit(ctx, 'page.unpublished', { pageId: row.id, path: row.path, host: row.host });
  }
  return { id: row.id, deleted: true };
}

/** Restores a soft-deleted page as a draft (it must be published again to go live). */
export function restorePage(ctx: CrmContext, input: { id: string } & WithDomains): MovedPage {
  const row = getPageRow(ctx, input.id, { deleted: true });
  // The folder may have got a domain, or another path, meanwhile.
  const to = row.kind === 'page' ? restoredAddress(ctx, row, input.domains) : { ...row, folderPath: row.folder_path };
  ctx.db.run(
    `UPDATE page_pages SET deleted_at = NULL, status = 'draft', updated_at = ?, host = ?, path = ?, folder_path = ? WHERE id = ?`,
    ctx.now(),
    to.host,
    to.path,
    to.folderPath,
    row.id,
  );
  keepOldAddress(ctx, { ...row, status: 'draft' }, to);
  return movedFrom(ctx, row);
}

/** `base` is the page's own path, `prefix` the one of its folder. */
function freePath(ctx: CrmContext, host: string | null, base: string, prefix = ''): string {
  const stem = prefix + (base === '/' ? '/copy' : `${base}-copy`);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? stem : `${stem}-${n}`;
    const used = ctx.db.all<{ id: string }>(
      `SELECT id FROM page_pages WHERE COALESCE(host, '') IN (?, ?) AND path = ? AND deleted_at IS NULL`,
      ...sharedHosts(host),
      candidate,
    );
    if (used.length === 0) return candidate;
  }
  throw new CrmError('conflict', 'no free path for the copy');
}

/** Address of a copy: next to the page, under the same folder path. */
function copyAddress(ctx: CrmContext, row: PageRow, wanted: string | undefined, domains: WithDomains['domains']) {
  if (wanted !== undefined) return placePage(ctx, row.folder_id, { path: wanted, domains }, row);
  const site = siteOfFolder(ctx, row.folder_id);
  if (site === null) return { host: row.host, path: freePath(ctx, row.host, row.path), folderPath: '' };
  const own = ownPath(row, site.prefix);
  return { host: site.host, path: freePath(ctx, site.host, own, site.prefix), folderPath: site.prefix };
}

/** Copies the draft, SEO and settings into a new draft page; versions are not copied. */
export function duplicatePage(
  ctx: CrmContext,
  input: { id: string; title?: string | undefined; path?: string | undefined } & DraftAuthoring & WithDomains,
): PageDetailRecord {
  const row = getPageRow(ctx, input.id);
  const id = ctx.newId();
  const template = row.kind === 'template';
  if (template && input.path !== undefined) throw invalid('path', 'A template has no address: pages show it.');
  const { host, path, folderPath } = template
    ? { host: null, path: templatePath(id), folderPath: '' }
    : copyAddress(ctx, row, input.path, input.domains);
  if (!template) assertRouteFree(ctx, host, path, null);
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO page_pages (id, kind, title, path, host, folder_path, status, draft, draft_revision, seo, settings, created_by, created_at, updated_at, folder_id, restrict_preview_assets)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    row.kind,
    (input.title ?? `${row.title} (copy)`).slice(0, 200),
    path,
    host,
    folderPath,
    row.draft,
    row.seo,
    row.settings,
    ctx.actor.id,
    now,
    now,
    row.folder_id,
    input.restrictPreviewAssets === true ? 1 : row.restrict_preview_assets,
  );
  return getPage(ctx, { id });
}

export interface ImportPageInput extends DraftAuthoring {
  /** Chosen by the worker: the document already carries it (embed `data-amable-page`). */
  id: string;
  title: string;
  path: string;
  document: unknown;
  seo: Partial<StoredSeo>;
  settings: Partial<StoredSettings>;
}

/**
 * A page from another installation as a new unfiled draft without host: a
 * taken path falls back to `<path>-copy[-n]`, the analytics site is reset to auto.
 */
export function importPage(
  ctx: CrmContext,
  input: ImportPageInput,
): { page: PageDetailRecord; path_renamed: string | null; analytics_disconnected: boolean } {
  let wanted: string;
  try {
    wanted = normalizePath(input.path);
  } catch {
    wanted = '/imported';
  }
  const taken =
    ctx.db.all<{ id: string }>(
      `SELECT id FROM page_pages WHERE COALESCE(host, '') = '' AND path = ? AND deleted_at IS NULL`,
      wanted,
    ).length > 0;
  const path = taken ? freePath(ctx, null, wanted) : wanted;
  const document = parseDocument(input.document);
  const seo: StoredSeo = {
    title: str(input.seo.title),
    description: str(input.seo.description),
    og_image: str(input.seo.og_image),
    canonical: str(input.seo.canonical),
    noindex: input.seo.noindex === true,
  };
  const settings: StoredSettings = {
    analytics_site_id: null,
    favicon: str(input.settings.favicon),
    lang: str(input.settings.lang),
    optimize_images: input.settings.optimize_images !== false,
  };
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO page_pages (id, title, path, host, status, draft, draft_revision, seo, settings, created_by, created_at, updated_at, folder_id, restrict_preview_assets)
     VALUES (?, ?, ?, NULL, 'draft', ?, 1, ?, ?, ?, ?, ?, NULL, ?)`,
    input.id,
    input.title.trim().slice(0, 200),
    path,
    JSON.stringify(document),
    JSON.stringify(seo),
    JSON.stringify(settings),
    ctx.actor.id,
    now,
    now,
    input.restrictPreviewAssets === true ? 1 : 0,
  );
  return {
    page: getPage(ctx, { id: input.id }),
    path_renamed: path === input.path ? null : path,
    analytics_disconnected: str(input.settings.analytics_site_id) !== null,
  };
}

// ------------------------------------------------------- draft & versions

type StaleDraft = { ok: false; error: 'stale_draft'; draft_revision: number };

export type SaveDraftResult = ({ ok: true; draft_revision: number } & SaveDiagnostics) | StaleDraft;

function staleDraft(draft_revision: number): StaleDraft {
  return { ok: false, error: 'stale_draft', draft_revision };
}

/** Optimistic concurrency: the save applies only on top of `base_revision`. */
export function saveDraft(
  ctx: CrmContext,
  input: { id: string; document: unknown; base_revision: number; workspaceMediaBase?: string } & DraftAuthoring,
): SaveDraftResult {
  const row = getPageRow(ctx, input.id);
  if (row.draft_revision !== input.base_revision) {
    return staleDraft(row.draft_revision);
  }
  const { document, report } =
    input.workspaceMediaBase === undefined
      ? { document: parseDocument(input.document), report: {} }
      : prepareDraft(input.document, input.workspaceMediaBase);
  if (row.kind === 'template') assertTemplateDocument(document);
  return {
    ok: true,
    draft_revision: writeDraft(ctx, row, document, input.restrictPreviewAssets),
    ...report,
  };
}

function writeDraft(ctx: CrmContext, row: PageRow, document: PageDocument, restricted = false): number {
  const revision = row.draft_revision + 1;
  ctx.db.run(
    `UPDATE page_pages SET draft = ?, draft_revision = ?, updated_at = ?,
      restrict_preview_assets = MAX(restrict_preview_assets, ?) WHERE id = ?`,
    JSON.stringify(document),
    revision,
    ctx.now(),
    restricted ? 1 : 0,
    row.id,
  );
  return revision;
}

export function applyDraftOps(
  ctx: CrmContext,
  input: UpdatePageDraftInput & DraftAuthoring & { id: string; workspaceMediaBase: string },
) {
  const row = getPageRow(ctx, input.id);
  if (row.draft_revision !== input.base_revision) return staleDraft(row.draft_revision);
  const draft = parseDocument(parseJson<unknown>(row.draft, null), 'draft');
  if (isHtmlDocument(draft)) throw invalid('ops', 'Node operations require a canvas draft.');
  const edited = applyDraftOperations(draft, input.ops);
  const { document, report } = prepareDraft(
    edited,
    input.workspaceMediaBase,
    'ops.' + (input.ops.length - 1),
  );
  if (row.kind === 'template') assertTemplateDocument(document, 'ops.' + (input.ops.length - 1));
  return {
    ok: true as const,
    draft_revision: writeDraft(ctx, row, document, input.restrictPreviewAssets),
    warnings: report.warnings ?? [],
    ...(report.sanitized === undefined ? {} : { sanitized: report.sanitized }),
  };
}

/** Snapshots the (re-validated) draft with the current SEO/settings as the next version and makes it live. */
export function publishPage(
  ctx: CrmContext,
  input: { id: string; workspaceOnlyMediaBase?: string } & PublishPageInput,
):
  | { page: PageRecord; version: PageVersion; warnings: BuilderWarning[] }
  | StaleDraft {
  const row = getPageRow(ctx, input.id);
  if (input.base_revision !== undefined && row.draft_revision !== input.base_revision) {
    return staleDraft(row.draft_revision);
  }
  const document = parseDocument(parseJson<unknown>(row.draft, {}), 'draft');
  if (row.kind === 'template') assertTemplateDocument(document, 'draft');
  if (
    input.workspaceOnlyMediaBase !== undefined &&
    publicationNeedsOutbound(document, input.workspaceOnlyMediaBase, [
      readSettings(row.settings).favicon,
      readSeo(row.seo).og_image,
    ])
  ) {
    throw new CrmError('forbidden', 'Publishing external browser resources or native Form, Booking, Checkout or Video widgets requires outbound.');
  }
  const warnings = pageReferenceWarnings(ctx, document);
  if (row.kind === 'page' && !isHtmlDocument(document)) {
    const ids = templateRefIds(document.body);
    const found = templateContents(ctx, { ids });
    for (const id of ids.filter((id) => !Object.hasOwn(found, id))) {
      warnings.push({
        path: 'draft.body',
        message: `The synced template ${id} is missing, archived or not published: its block is empty on the live page.`,
        hint: 'Publish the template, or pick another one in the block.',
      });
    }
  }
  const last = ctx.db.all<{ v: number | null }>(
    `SELECT MAX(version) AS v FROM page_versions WHERE page_id = ?`,
    row.id,
  )[0];
  const version = (last?.v ?? 0) + 1;
  const id = ctx.newId();
  const now = ctx.now();
  const note = input.note === undefined || input.note.trim() === '' ? null : input.note.trim();
  ctx.db.run(
    `INSERT INTO page_versions (id, page_id, version, document, title, seo, settings, note, published_at, published_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    row.id,
    version,
    JSON.stringify(document),
    row.title,
    row.seo,
    row.settings,
    note,
    now,
    ctx.actor.id,
  );
  ctx.db.run(
    `UPDATE page_pages SET status = 'published', published_version_id = ?, published_at = ?, updated_at = ? WHERE id = ?`,
    id,
    now,
    now,
    row.id,
  );
  // A template is not a page of the site: its pages are refreshed by the publish route.
  if (row.kind === 'page') {
    emit(ctx, 'page.published', { pageId: row.id, versionId: id, version, path: row.path, host: row.host });
  }
  return {
    page: serializePage(getPageRow(ctx, row.id)),
    version: serializeVersion({ id, version, note, published_at: now, published_by: ctx.actor.id }),
    warnings,
  };
}

export function unpublishPage(ctx: CrmContext, input: { id: string }): PageDetailRecord {
  const row = getPageRow(ctx, input.id);
  if (row.kind === 'template') throw invalid('id', 'A template stays published while pages use it: remove it from the pages or archive it.');
  if (row.status === 'published') {
    ctx.db.run(`UPDATE page_pages SET status = 'draft', updated_at = ? WHERE id = ?`, ctx.now(), row.id);
    emit(ctx, 'page.unpublished', { pageId: row.id, path: row.path, host: row.host });
  }
  return getPage(ctx, { id: row.id });
}

export function listVersions(ctx: CrmContext, input: { id: string }): { data: PageVersion[] } {
  const row = getPageRow(ctx, input.id);
  const rows = ctx.db.all<VersionRow>(
    `SELECT id, version, note, published_at, published_by FROM page_versions WHERE page_id = ? ORDER BY version DESC`,
    row.id,
  );
  return { data: rows.map(serializeVersion) };
}

/** Replaces the draft with a published version's document (new draft revision). */
export function restoreVersion(
  ctx: CrmContext,
  input: { id: string; versionId: string; base_revision?: number | undefined } & DraftAuthoring,
): PageDetailRecord | StaleDraft {
  const row = getPageRow(ctx, input.id);
  if (input.base_revision !== undefined && row.draft_revision !== input.base_revision) {
    return staleDraft(row.draft_revision);
  }
  const version = ctx.db.all<VersionRow>(
    `SELECT * FROM page_versions WHERE id = ? AND page_id = ?`,
    input.versionId,
    row.id,
  )[0];
  if (version === undefined) throw notFound('page version', input.versionId);
  ctx.db.run(
    `UPDATE page_pages SET draft = ?, draft_revision = draft_revision + 1, updated_at = ?,
      restrict_preview_assets = MAX(restrict_preview_assets, ?) WHERE id = ?`,
    version.document,
    ctx.now(),
    input.restrictPreviewAssets === true ? 1 : 0,
    row.id,
  );
  return getPage(ctx, { id: row.id });
}

// ------------------------------------------------------------- public

export interface ResolvedPage {
  page: { id: string; title: string; path: string; host: string | null; updated_at: number };
  version: { id: string; version: number; published_at: number };
  /** With the published content of its templates inside the references. */
  document: PageDocument;
  seo: StoredSeo;
  settings: StoredSettings;
  folder_code: FolderCode[];
  /** Templates the page uses: the copies are tagged with them, so "Update pages" finds them. */
  templates: string[];
  /** The path asked, when the page lives at another address. */
  moved_from: string | null;
}

type PublishedRow = PageRow & {
  v_id: string;
  v_version: number;
  v_document: string;
  v_title: string;
  v_seo: string;
  v_settings: string;
  v_published_at: number;
};

/**
 * Published version of the page at `<host><path>` (`host` null = the
 * `/p/<slug>/…` URLs). With and without `www.` is the same site; the page of the
 * exact host wins. A page is also found at an address it had before and, under
 * `/p/<slug>`, when it is on a domain: `moved_from` then tells what was asked.
 */
export function resolvePage(
  ctx: CrmContext,
  input: { host: string | null; path: string } & WithDomains,
): ResolvedPage | null {
  let path: string;
  try {
    path = normalizePath(input.path);
  } catch {
    return null;
  }
  const host = normalizeHost(input.host);
  const published = (where: string, ...params: SqlValue[]) =>
    ctx.db.all<PublishedRow>(
      `SELECT p.*, v.id AS v_id, v.version AS v_version, v.document AS v_document, v.title AS v_title,
              v.seo AS v_seo, v.settings AS v_settings, v.published_at AS v_published_at
       FROM page_pages p JOIN page_versions v ON v.id = p.published_version_id
       WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.kind = 'page' AND ${where}`,
      ...params,
    );
  const here =
    host === null
      ? published('p.host IS NULL AND p.path = ? LIMIT 1', path)
      : published('p.path = ? AND p.host IN (?, ?) ORDER BY p.host = ? DESC LIMIT 1', path, ...sharedHosts(host), host);
  const row = here[0] ?? published('p.id = ?', movedHere(ctx, host, path, input.domains ?? {}))[0];
  if (row === undefined) return null;
  const document = storedDocument(row.v_document);
  return {
    page: { id: row.id, title: row.v_title, path: row.path, host: row.host, updated_at: row.updated_at },
    version: { id: row.v_id, version: row.v_version, published_at: row.v_published_at },
    document: withTemplates(ctx, document),
    templates: isHtmlDocument(document) ? [] : templateRefIds(document.body),
    seo: readSeo(row.v_seo),
    settings: readSettings(row.v_settings),
    folder_code: effectiveFolderCode(ctx, row.folder_id),
    moved_from: here[0] === undefined ? path : null,
  };
}

/** Id of the page meant by an address that no page has now; null when none is. */
function movedHere(
  ctx: CrmContext,
  host: string | null,
  path: string,
  domains: ConnectedDomains,
): string | null {
  const online = `p.status = 'published' AND p.deleted_at IS NULL AND p.kind = 'page'`;
  const before = ctx.db.all<PageAddress & { id: string; online: number }>(
    `SELECT p.id, p.host, p.path, (${online}) AS online FROM page_redirects r JOIN page_pages p ON p.id = r.page_id WHERE r.host = ? AND r.path = ?`,
    host === null ? '' : bareHost(host),
    path,
  )[0];
  const follow = before?.online === 1 ? before.id : null;
  if (host !== null) return follow;
  const onDomains = ctx.db.all<PageAddress & { id: string }>(
    `SELECT p.id, p.host, p.path FROM page_pages p WHERE p.path = ? AND ${online} ORDER BY p.host`,
    path,
  );
  const still = (pages: typeof onDomains) => pages.find(({ id }) => id === before?.id);
  // While its domain is not connected, this is the only address of a page: it comes before old links.
  const onlyHere = onDomains.filter((page) => servingHost(domains, page) === null);
  if (onlyHere.length > 0) return (still(onlyHere) ?? onlyHere[0]!).id;
  // The page that left may have been replaced on its own domain: the link shows what the domain shows.
  const instead =
    before && onDomains.find((page) => siteKey(page.host) === siteKey(before.host));
  return (still(onDomains) ?? instead)?.id ?? follow ?? onDomains[0]?.id ?? null;
}

/** Published, indexable pages of a host (null = pages without a host) for sitemap.xml. */
export function sitemapPages(
  ctx: CrmContext,
  input: { host: string | null },
): { data: Array<{ host: string | null; path: string; published_at: number }> } {
  const host = normalizeHost(input.host);
  const rows = ctx.db.all<{ host: string | null; path: string; published_at: number; seo: string }>(
    `SELECT p.host, p.path, p.published_at, v.seo FROM page_pages p JOIN page_versions v ON v.id = p.published_version_id
     WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.kind = 'page' AND COALESCE(p.host, '') IN (?, ?)
     ORDER BY p.path LIMIT 5000`,
    ...sharedHosts(host),
  );
  return {
    data: rows.filter((r) => !readSeo(r.seo).noindex).map((r) => ({ host: r.host, path: r.path, published_at: r.published_at })),
  };
}
