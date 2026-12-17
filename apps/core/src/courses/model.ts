import {
  COURSE_ACCESS_MAX_TAGS,
  COURSE_CONTENT_MAX_BYTES,
  COURSE_ENTITY_KINDS,
  type CourseAccess,
  type CourseAccessInput,
  type CourseEntityKind,
  type CourseStatus,
  type CourseTagMatchMode,
  type CourseTranslation,
  type RichText,
} from '@amable/api-types';
import { isLocale, type Locale } from '@amable/i18n/locale';
import type { CrmContext } from '../crm/context';
import { CrmError, invalid, notFound } from '../crm/errors';
import { parseJson, toIso } from '../crm/util';
import type { AccessRule } from './access';

/** Rows and shared helpers of the courses tables (migrations 0040, 0041). */

interface EntityRow {
  id: string;
  title: string;
  description: string;
  tag_match_mode: CourseTagMatchMode;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface EventRow extends EntityRow {
  image_file: string | null;
  position: number;
}

export interface CourseRow extends EntityRow {
  event_id: string | null;
  image_file: string | null;
  locale: string;
  status: CourseStatus;
  published_at: number | null;
  position: number;
}

export interface ModuleRow extends EntityRow {
  course_id: string;
  position: number;
  lessons_desc: number;
}

export interface LessonRow extends EntityRow {
  module_id: string;
  content: string | null;
  status: CourseStatus;
  published_at: number | null;
  position: number;
}

export const ENTITY_TABLES: Readonly<Record<CourseEntityKind, string>> = {
  event: 'course_events',
  course: 'courses',
  module: 'course_modules',
  lesson: 'course_lessons',
};

const ENTITY_LABELS: Readonly<Record<CourseEntityKind, string>> = {
  event: 'course event',
  course: 'course',
  module: 'course module',
  lesson: 'course lesson',
};

export function assertEntityKind(kind: string): asserts kind is CourseEntityKind {
  if (!(COURSE_ENTITY_KINDS as readonly string[]).includes(kind)) {
    throw invalid('entity_kind', `unknown entity kind ${kind}`);
  }
}

export function assertLocale(locale: string, path = 'locale'): asserts locale is Locale {
  if (!isLocale(locale)) throw invalid(path, `unsupported locale ${locale}`);
}

/** The row, also when it is in the trash; 404 when it does not exist. */
export function anyRow<T>(ctx: CrmContext, kind: CourseEntityKind, id: string): T {
  const row = ctx.db.all<T & object>(`SELECT * FROM ${ENTITY_TABLES[kind]} WHERE id = ?`, id)[0];
  if (row === undefined) throw notFound(ENTITY_LABELS[kind], id);
  return row;
}

/** The row when not in the trash; 404 otherwise. */
export function liveRow<T extends { deleted_at: number | null }>(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
): T {
  const row = anyRow<T>(ctx, kind, id);
  if (row.deleted_at !== null) throw notFound(ENTITY_LABELS[kind], id);
  return row;
}

/** Live parent referenced by an input field: 422 when missing or in the trash. */
export function liveParent<T extends { deleted_at: number | null }>(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
  path: string,
): T {
  const row = ctx.db.all<T & object>(`SELECT * FROM ${ENTITY_TABLES[kind]} WHERE id = ?`, id)[0];
  if (row === undefined || row.deleted_at !== null)
    throw invalid(path, `${ENTITY_LABELS[kind]} ${id} not found`);
  return row;
}

export function iso(ms: number | null): string | null {
  return toIso(ms);
}

// ------------------------------------------------------------------ access

interface RuleRow {
  entity_id: string;
  tag_id: string;
  mode: 'include' | 'exclude';
  name: string;
  tag_deleted_at: number | null;
}

/** Rules of some entities of one kind (one query), keyed by entity id. */
export function rulesOf(
  ctx: CrmContext,
  kind: CourseEntityKind,
  ids: readonly string[],
): Map<string, RuleRow[]> {
  const out = new Map<string, RuleRow[]>();
  if (ids.length === 0) return out;
  const rows = ctx.db.all<RuleRow>(
    `SELECT a.entity_id, a.tag_id, a.mode, t.name, t.deleted_at AS tag_deleted_at
     FROM course_access_tags a JOIN crm_tags t ON t.id = a.tag_id
     WHERE a.entity_kind = ? AND a.entity_id IN (SELECT value FROM json_each(?))
     ORDER BY t.name COLLATE NOCASE, t.id`,
    kind,
    JSON.stringify(ids),
  );
  for (const row of rows) {
    const list = out.get(row.entity_id);
    if (list === undefined) out.set(row.entity_id, [row]);
    else list.push(row);
  }
  return out;
}

export function accessOf(
  match: CourseTagMatchMode,
  rules: readonly RuleRow[] | undefined,
): CourseAccess {
  const tag = (r: RuleRow) => ({ id: r.tag_id, name: r.name, deleted: r.tag_deleted_at !== null });
  return {
    match,
    include: (rules ?? []).filter((r) => r.mode === 'include').map(tag),
    exclude: (rules ?? []).filter((r) => r.mode === 'exclude').map(tag),
  };
}

/** Rules in the shape of the evaluator. */
export function evaluatorRules(rules: readonly RuleRow[] | undefined): AccessRule[] {
  return (rules ?? []).map((r) => ({
    tagId: r.tag_id,
    mode: r.mode,
    tagDeleted: r.tag_deleted_at !== null,
  }));
}

/**
 * Match mode to store for a write: `tag_match_mode` and `access.match` are the
 * same setting, they cannot disagree.
 */
export function matchModeOf(
  input: { tag_match_mode?: CourseTagMatchMode; access?: CourseAccessInput },
  current: CourseTagMatchMode,
): CourseTagMatchMode {
  const top = input.tag_match_mode;
  const inner = input.access?.match;
  if (top !== undefined && inner !== undefined && top !== inner) {
    throw invalid('access.match', 'access.match and tag_match_mode differ');
  }
  return top ?? inner ?? current;
}

/**
 * Replaces the rules of an entity. Tags must exist and not be deleted, at
 * most 50 + 50, a tag cannot be both included and excluded (422).
 */
export function writeAccess(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
  access: CourseAccessInput | undefined,
): void {
  if (access === undefined) return;
  const include = [...new Set(access.include)];
  const exclude = [...new Set(access.exclude)];
  if (include.length > COURSE_ACCESS_MAX_TAGS) invalidCount('access.include');
  if (exclude.length > COURSE_ACCESS_MAX_TAGS) invalidCount('access.exclude');
  const both = include.find((tagId) => exclude.includes(tagId));
  if (both !== undefined)
    throw invalid('access.exclude', `tag ${both} is both included and excluded`);
  const all = [...include, ...exclude];
  const live = new Set(
    ctx.db
      .all<{ id: string }>(
        `SELECT id FROM crm_tags WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(all),
      )
      .map((r) => r.id),
  );
  const check = (list: string[], path: string) =>
    list.forEach((tagId, i) => {
      if (!live.has(tagId))
        throw invalid(`${path}.${String(i)}`, `tag ${tagId} not found or deleted`);
    });
  check(include, 'access.include');
  check(exclude, 'access.exclude');
  ctx.db.run(`DELETE FROM course_access_tags WHERE entity_kind = ? AND entity_id = ?`, kind, id);
  const now = ctx.now();
  for (const [list, mode] of [
    [include, 'include'],
    [exclude, 'exclude'],
  ] as const) {
    for (const tagId of list) {
      ctx.db.run(
        `INSERT INTO course_access_tags (entity_kind, entity_id, tag_id, mode, created_at) VALUES (?, ?, ?, ?, ?)`,
        kind,
        id,
        tagId,
        mode,
        now,
      );
    }
  }
}

function invalidCount(path: string): never {
  throw invalid(path, `at most ${String(COURSE_ACCESS_MAX_TAGS)} tags`);
}

// ------------------------------------------------------------ translations

interface TranslationRow {
  entity_kind: CourseEntityKind;
  entity_id: string;
  locale: Locale;
  title: string | null;
  description: string | null;
  content: string | null;
  updated_at: number;
}

export function translationOf(row: TranslationRow): CourseTranslation {
  return {
    entity_kind: row.entity_kind,
    entity_id: row.entity_id,
    locale: row.locale,
    title: row.title,
    description: row.description,
    content: row.content === null ? null : parseJson<RichText | null>(row.content, null),
    updated_at: iso(row.updated_at) ?? '',
  };
}

export function translationsOf(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
): CourseTranslation[] {
  return ctx.db
    .all<TranslationRow>(
      `SELECT * FROM course_translations WHERE entity_kind = ? AND entity_id = ? ORDER BY locale`,
      kind,
      id,
    )
    .map(translationOf);
}

/** Copies the rules and translations of an entity onto its duplicate. */
export function copyRulesAndTranslations(
  ctx: CrmContext,
  kind: CourseEntityKind,
  fromId: string,
  toId: string,
  now: number,
): void {
  ctx.db.run(
    `INSERT INTO course_access_tags (entity_kind, entity_id, tag_id, mode, created_at)
     SELECT entity_kind, ?, tag_id, mode, ? FROM course_access_tags WHERE entity_kind = ? AND entity_id = ?`,
    toId,
    now,
    kind,
    fromId,
  );
  ctx.db.run(
    `INSERT INTO course_translations (entity_kind, entity_id, locale, title, description, content, created_at, updated_at)
     SELECT entity_kind, ?, locale, title, description, content, ?, ? FROM course_translations
     WHERE entity_kind = ? AND entity_id = ?`,
    toId,
    now,
    now,
    kind,
    fromId,
  );
}

// ----------------------------------------------------------------- content

const SAFE_URL_SCHEMES = ['http', 'https', 'mailto', 'tel'];
const URL_ATTRS = new Set(['href', 'src']);
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const MAX_DEPTH = 64;
const MAX_ATTR_LENGTH = 4096;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Same rule as the HTML sanitizer: relative URLs and http(s)/mailto/tel only. */
function safeUrl(value: string): string | null {
  const compact = value.replace(/[\u0000- \u007f-\u009f]/g, '');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1]?.toLowerCase();
  if (scheme === undefined) return compact.startsWith('//') ? null : value.trim();
  return SAFE_URL_SCHEMES.includes(scheme) ? value.trim() : null;
}

function cleanAttrs(attrs: unknown): Record<string, string | number | boolean | null> | undefined {
  if (!isPlainObject(attrs)) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!NAME_RE.test(key) || /^on/i.test(key) || key.toLowerCase() === 'style') continue;
    if (typeof value === 'string') {
      if (value.length > MAX_ATTR_LENGTH) continue;
      const kept = URL_ATTRS.has(key.toLowerCase()) ? safeUrl(value) : value;
      if (kept !== null) out[key] = kept;
    } else if (value === null || typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    }
  }
  return out;
}

function cleanNode(node: unknown, depth: number, path: string): Record<string, unknown> | null {
  if (depth > MAX_DEPTH) throw invalid(path, 'the document is nested too deeply');
  if (!isPlainObject(node) || typeof node['type'] !== 'string' || !NAME_RE.test(node['type']))
    return null;
  const out: Record<string, unknown> = { type: node['type'] };
  if (node['type'] === 'text') {
    if (typeof node['text'] !== 'string' || node['text'] === '') return null;
    out['text'] = node['text'];
  }
  const attrs = cleanAttrs(node['attrs']);
  if (attrs !== undefined && Object.keys(attrs).length > 0) out['attrs'] = attrs;
  if (Array.isArray(node['marks'])) {
    const marks = node['marks'].flatMap((mark: unknown) => {
      if (!isPlainObject(mark) || typeof mark['type'] !== 'string' || !NAME_RE.test(mark['type']))
        return [];
      const markAttrs = cleanAttrs(mark['attrs']);
      // A link whose URL was dropped is no link.
      if (mark['type'] === 'link' && typeof markAttrs?.['href'] !== 'string') return [];
      return [
        markAttrs !== undefined && Object.keys(markAttrs).length > 0
          ? { type: mark['type'], attrs: markAttrs }
          : { type: mark['type'] },
      ];
    });
    if (marks.length > 0) out['marks'] = marks;
  }
  if (Array.isArray(node['content'])) {
    out['content'] = node['content']
      .map((child: unknown) => cleanNode(child, depth + 1, path))
      .filter((child): child is Record<string, unknown> => child !== null);
  }
  return out;
}

/**
 * Lesson content as stored: a Tiptap JSON document rebuilt from known keys
 * only (type, attrs, marks, content, text), without event-handler or style
 * attributes and with unsafe link/image URLs removed; at most 256 KB.
 * Rendering to HTML for students goes through the HTML sanitizer as well.
 */
export function sanitizeContent(doc: RichText, path: string): string {
  const clean = cleanNode(doc, 0, path);
  if (clean === null || clean['type'] !== 'doc') throw invalid(path, 'expected a document');
  const json = JSON.stringify(clean);
  if (new TextEncoder().encode(json).length > COURSE_CONTENT_MAX_BYTES) {
    throw new CrmError('payload_too_large', `${path}: document exceeds 256 KB`);
  }
  return json;
}

/**
 * A document with no text and nothing but empty paragraphs: no override in a
 * translation (same rule as `isEmptyDoc` of the admin UI).
 */
export function isEmptyContent(doc: RichText | null): boolean {
  if (doc === null) return true;
  return (doc.content ?? []).every((node) => {
    if (typeof node !== 'object' || node === null) return true;
    const { type, content } = node as { type?: unknown; content?: unknown };
    return type === 'paragraph' && (!Array.isArray(content) || content.length === 0);
  });
}

export function parseContent(text: string | null): RichText | null {
  return text === null ? null : parseJson<RichText | null>(text, null);
}
