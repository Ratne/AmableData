import {
  defaultVideoDefinition,
  mergeVideoDefinition,
  mergeVideoPlayerSettings,
  readVideoPlayerSettings,
  videoDefinitionSchema,
  VIDEO_MAX_CAPTIONS,
  VIDEO_PLAYER_DEFAULTS,
  type CreateVideoGalleryInput,
  type CreateVideoInput,
  type CreateVideoTemplateInput,
  type PutVideoCaptionInput,
  type UpdateVideoGalleryInput,
  type UpdateVideoInput,
  type UpdateVideoSettingsInput,
  type UpdateVideoTemplateInput,
  type Video,
  type VideoCaption,
  type VideoDefinition,
  type VideoFolder,
  type VideoGallery,
  type VideoListQuery,
  type VideoList,
  type VideoPlayerSettings,
  type VideoSettings,
  type VideoStatus,
  type VideoSummary,
  type VideoTemplate,
} from '@amable/api-types';
import type { ReplacedVideo } from '../courses/transcode/store';
import type { CrmContext } from '../crm/context';
import type { SqlValue } from '../crm/db/sql';
import { CrmError, invalid, invalidMany, notFound } from '../crm/errors';
import { clean, parseJson, toIso } from '../crm/util';
import { trashCutoff } from '../pages/media';
import { toWebVtt } from './captions';
import {
  anyVideo,
  DAY_MS,
  definitionOf,
  liveVideo,
  newEmbedId,
  utcDay,
  type VideoRow,
} from './model';
import { currentSources, sourceRecord, sourceView, stopPending } from './sources';

/**
 * Videos of the TenantDb (migration 0073): settings, folders, player
 * templates, captions, galleries. Synchronous, one transaction per call.
 */

/** A video as stored: the API adds what only the worker knows (`transcoder_available`). */
export type VideoRecord = Omit<Video, 'transcoder_available'>;

/** Plays shown in the list. */
const LIST_PLAYS_DAYS = 30;

// ---------------------------------------------------------------- reading

interface SummaryRow extends VideoRow {
  status: VideoStatus;
  duration_s: number | null;
  source_id: string | null;
  poster_file: string | null;
  poster_url: string | null;
  cta_count: number | null;
  expires_at: string | null;
  plays: number;
}

const STATUS_SQL = `CASE WHEN r.id IS NOT NULL THEN 'ready' WHEN p.id IS NULL THEN 'empty'
  WHEN p.status = 'failed' THEN 'failed' ELSE 'processing' END`;
const FROM_SQL = `FROM videos v
  LEFT JOIN video_sources r ON r.video_id = v.id AND r.deleted_at IS NULL AND r.status = 'ready'
  LEFT JOIN video_sources p ON p.video_id = v.id AND p.deleted_at IS NULL AND p.status <> 'ready'`;
const SUMMARY_SQL = `SELECT v.*, ${STATUS_SQL} AS status, r.duration_s AS duration_s, r.id AS source_id, r.poster_file AS poster_file,
  json_extract(v.definition, '$.poster_url') AS poster_url,
  json_array_length(v.definition, '$.ctas') AS cta_count,
  json_extract(v.definition, '$.expiry.at') AS expires_at,
  (SELECT COALESCE(SUM(s.plays), 0) FROM video_stats_daily s WHERE s.video_id = v.id AND s.day >= ?) AS plays
  ${FROM_SQL}`;

const playsSince = (ctx: CrmContext): string => utcDay(ctx.now() - (LIST_PLAYS_DAYS - 1) * DAY_MS);

function summaryOf(row: SummaryRow): VideoSummary {
  return {
    id: row.id,
    embed_id: row.embed_id,
    name: row.name,
    folder_id: row.folder_id,
    status: row.status,
    duration_s: row.duration_s,
    source_id: row.source_id,
    poster_file: row.poster_file,
    poster_url: row.poster_url ?? '',
    cta_count: row.cta_count ?? 0,
    expires_at: row.expires_at,
    plays: row.plays,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    deleted_at: toIso(row.deleted_at),
  };
}

function listVideos(ctx: CrmContext, input: VideoListQuery): VideoList {
  const where = [input.trash === 'true' ? 'v.deleted_at IS NOT NULL' : 'v.deleted_at IS NULL'];
  const params: SqlValue[] = [];
  if (input.folder_id === 'none') where.push('v.folder_id IS NULL');
  else if (input.folder_id !== undefined) {
    where.push('v.folder_id = ?');
    params.push(input.folder_id);
  }
  const q = clean(input.q);
  if (q !== null) {
    where.push(`(v.name LIKE ? ESCAPE '\\' OR v.embed_id = ?)`);
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, q);
  }
  if (input.status !== undefined) {
    where.push(`${STATUS_SQL} = ?`);
    params.push(input.status);
  }
  const condition = `WHERE ${where.join(' AND ')}`;
  const total =
    ctx.db.all<{ n: number }>(`SELECT COUNT(*) AS n ${FROM_SQL} ${condition}`, ...params)[0]?.n ?? 0;
  const rows = ctx.db.all<SummaryRow>(
    `${SUMMARY_SQL} ${condition}
     ORDER BY ${input.trash === 'true' ? 'v.deleted_at' : 'v.created_at'} DESC, v.id DESC LIMIT ? OFFSET ?`,
    playsSince(ctx),
    ...params,
    input.per_page,
    (input.page - 1) * input.per_page,
  );
  return { data: rows.map(summaryOf), total, page: input.page, per_page: input.per_page };
}

/** What starts after the end of the video: usual after a replacement with a shorter version. */
function warningsOf(def: VideoDefinition, durationS: number | null): VideoRecord['warnings'] {
  if (durationS === null) return [];
  const late = (path: string, label: string, second: number) =>
    second >= durationS
      ? [{ path, message: `"${label}" starts after the end of the video` }]
      : [];
  return [
    ...def.ctas.flatMap((cta, i) => late(`ctas.${String(i)}.start_s`, cta.label, cta.start_s)),
    ...def.moments.flatMap((m, i) => late(`moments.${String(i)}.at_s`, m.name, m.at_s)),
    ...def.chapters.items.flatMap((c, i) =>
      late(`chapters.items.${String(i)}.start_s`, c.title, c.start_s),
    ),
  ];
}

function captionsOf(ctx: CrmContext, videoId: string): VideoCaption[] {
  return ctx.db
    .all<{ locale: string; label: string; updated_at: number }>(
      `SELECT locale, label, updated_at FROM video_captions WHERE video_id = ? ORDER BY locale`,
      videoId,
    )
    .map((row) => ({ locale: row.locale, label: row.label, updated_at: toIso(row.updated_at) }));
}

function getVideo(ctx: CrmContext, input: { id: string }): VideoRecord {
  const row = ctx.db.all<SummaryRow>(`${SUMMARY_SQL} WHERE v.id = ?`, playsSince(ctx), input.id)[0];
  if (row === undefined) throw notFound('video', input.id);
  const definition = definitionOf(row);
  const { ready, pending } = currentSources(ctx, row.id);
  return {
    ...summaryOf(row),
    definition,
    template_id: row.template_id,
    source: ready === null ? null : sourceView(sourceRecord(ready)),
    pending: pending === null ? null : sourceView(sourceRecord(pending)),
    captions: captionsOf(ctx, row.id),
    warnings: warningsOf(definition, ready?.duration_s ?? null),
  };
}

// ---------------------------------------------------------------- writing

function checkFolder(ctx: CrmContext, folderId: string | null): void {
  if (folderId === null) return;
  if (ctx.db.all(`SELECT 1 FROM video_folders WHERE id = ?`, folderId).length === 0) {
    throw invalid('folder_id', `folder ${folderId} not found`);
  }
}

/** The settings as a whole: times, overlaps, required parts. */
function checked(def: VideoDefinition): VideoDefinition {
  const parsed = videoDefinitionSchema.safeParse(def);
  if (parsed.success) return parsed.data;
  throw invalidMany(
    parsed.error.issues.map((issue) => ({
      path: ['definition', ...issue.path].map(String).join('.'),
      message: issue.message,
    })),
  );
}

/**
 * What a change of the calls to action may bring in: forms and checkouts of
 * the workspace, and custom HTML only with its own permission (`allow_html`).
 * What was already on the video is never refused.
 */
function checkCtas(
  ctx: CrmContext,
  next: VideoDefinition,
  previous: VideoDefinition | null,
  allowHtml: boolean,
): void {
  const known = new Set((previous?.ctas ?? []).flatMap((cta) => [
    `form:${cta.form?.form_id ?? ''}`,
    `checkout:${cta.product?.checkout_id ?? ''}`,
    `html:${JSON.stringify(cta.html)}`,
  ]));
  const exists = (table: 'form_forms' | 'crm_checkouts', id: string) =>
    ctx.db.all(`SELECT 1 FROM ${table} WHERE id = ? AND deleted_at IS NULL`, id).length > 0;
  next.ctas.forEach((cta, i) => {
    const path = `definition.ctas.${String(i)}`;
    if (cta.html !== null && !allowHtml && !known.has(`html:${JSON.stringify(cta.html)}`)) {
      throw new CrmError('forbidden', 'custom HTML needs the videos:html permission', [
        { path: `${path}.html`, message: 'needs the videos:html permission' },
      ]);
    }
    const form = cta.form?.form_id;
    if (form !== undefined && !known.has(`form:${form}`) && !exists('form_forms', form)) {
      throw invalid(`${path}.form.form_id`, `form ${form} not found`);
    }
    const checkout = cta.product?.checkout_id;
    if (
      checkout !== undefined &&
      !known.has(`checkout:${checkout}`) &&
      !exists('crm_checkouts', checkout)
    ) {
      throw invalid(`${path}.product.checkout_id`, `checkout ${checkout} not found`);
    }
  });
}

/** Ids of the calls to action and moments: short, they travel in every event. */
const itemId = (ctx: CrmContext) => (): string => ctx.newId().toLowerCase().slice(-12);

function createVideo(
  ctx: CrmContext,
  input: CreateVideoInput & { allow_html: boolean },
): VideoRecord {
  const folderId = input.folder_id ?? null;
  checkFolder(ctx, folderId);
  const templateId =
    input.template_id === undefined ? getSettings(ctx).default_template_id : input.template_id;
  const base: VideoDefinition = {
    ...defaultVideoDefinition(),
    ...(templateId === null ? {} : templateSettings(ctx, templateId)),
  };
  const definition = checked(mergeVideoDefinition(base, input.definition ?? {}, itemId(ctx)));
  checkCtas(ctx, definition, null, input.allow_html);
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO videos (id, embed_id, name, folder_id, definition, template_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    newEmbedId(),
    input.name,
    folderId,
    JSON.stringify(definition),
    templateId,
    ctx.actor.id,
    now,
    now,
  );
  return getVideo(ctx, { id });
}

/** `updated_at` is also the version of the public configuration: it always moves on. */
const nextVersion = (ctx: CrmContext, row: VideoRow): number => Math.max(ctx.now(), row.updated_at + 1);

function updateVideo(
  ctx: CrmContext,
  input: { id: string; data: UpdateVideoInput; allow_html: boolean },
): VideoRecord {
  const row = liveVideo(ctx, input.id);
  const { name, folder_id, definition: patch } = input.data;
  if (folder_id !== undefined) checkFolder(ctx, folder_id);
  let definition = row.definition;
  if (patch !== undefined) {
    const previous = definitionOf(row);
    const next = checked(mergeVideoDefinition(previous, patch, itemId(ctx)));
    checkCtas(ctx, next, previous, input.allow_html);
    definition = JSON.stringify(next);
  }
  ctx.db.run(
    `UPDATE videos SET name = ?, folder_id = ?, definition = ?, updated_at = ? WHERE id = ?`,
    name ?? row.name,
    folder_id === undefined ? row.folder_id : folder_id,
    definition,
    nextVersion(ctx, row),
    row.id,
  );
  return getVideo(ctx, { id: row.id });
}

function applyTemplate(ctx: CrmContext, input: { id: string; template_id: string }): VideoRecord {
  const row = liveVideo(ctx, input.id);
  const definition = { ...definitionOf(row), ...templateSettings(ctx, input.template_id) };
  ctx.db.run(
    `UPDATE videos SET definition = ?, template_id = ?, updated_at = ? WHERE id = ?`,
    JSON.stringify(definition),
    input.template_id,
    nextVersion(ctx, row),
    row.id,
  );
  return getVideo(ctx, { id: row.id });
}

/** To the trash: every page with the embed code stops showing it at once. */
function deleteVideo(
  ctx: CrmContext,
  input: { id: string },
): { id: string; deleted: true; embed_id: string; stopped: ReplacedVideo | null } {
  const row = liveVideo(ctx, input.id);
  const stopped = stopPending(ctx, row.id);
  const now = ctx.now();
  ctx.db.run(`UPDATE videos SET deleted_at = ?, updated_at = ? WHERE id = ?`, now, now, row.id);
  return { id: row.id, deleted: true, embed_id: row.embed_id, stopped };
}

function restoreVideo(ctx: CrmContext, input: { id: string }): VideoRecord {
  const row = anyVideo(ctx, input.id);
  if (row.deleted_at !== null) {
    // Past its time in the trash its files may already be gone.
    if (row.deleted_at < trashCutoff(ctx.now())) throw notFound('video', input.id);
    const folder =
      row.folder_id !== null &&
      ctx.db.all(`SELECT 1 FROM video_folders WHERE id = ?`, row.folder_id).length > 0;
    ctx.db.run(
      `UPDATE videos SET deleted_at = NULL, folder_id = ?, updated_at = ? WHERE id = ?`,
      folder ? row.folder_id : null,
      nextVersion(ctx, row),
      row.id,
    );
  }
  return getVideo(ctx, { id: row.id });
}

// --------------------------------------------------------------- captions

function putCaption(
  ctx: CrmContext,
  input: { id: string; locale: string; data: PutVideoCaptionInput },
): VideoRecord {
  const row = liveVideo(ctx, input.id);
  const vtt = toWebVtt(input.data.content);
  const existing = captionsOf(ctx, row.id);
  if (existing.length >= VIDEO_MAX_CAPTIONS && !existing.some((c) => c.locale === input.locale)) {
    throw invalid('locale', `at most ${String(VIDEO_MAX_CAPTIONS)} languages`);
  }
  ctx.db.run(
    `INSERT INTO video_captions (video_id, locale, label, vtt, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (video_id, locale) DO UPDATE SET label = excluded.label, vtt = excluded.vtt,
       updated_at = excluded.updated_at`,
    row.id,
    input.locale,
    input.data.label,
    vtt,
    ctx.now(),
  );
  touch(ctx, row);
  return getVideo(ctx, { id: row.id });
}

function deleteCaption(ctx: CrmContext, input: { id: string; locale: string }): VideoRecord {
  const row = liveVideo(ctx, input.id);
  if (!captionsOf(ctx, row.id).some((c) => c.locale === input.locale)) {
    throw notFound('captions', input.locale);
  }
  ctx.db.run(`DELETE FROM video_captions WHERE video_id = ? AND locale = ?`, row.id, input.locale);
  touch(ctx, row);
  return getVideo(ctx, { id: row.id });
}

function captionText(
  ctx: CrmContext,
  input: { id: string; locale: string },
): { embed_id: string; vtt: string } {
  const row = anyVideo(ctx, input.id);
  const caption = ctx.db.all<{ vtt: string }>(
    `SELECT vtt FROM video_captions WHERE video_id = ? AND locale = ?`,
    row.id,
    input.locale,
  )[0];
  if (caption === undefined) throw notFound('captions', input.locale);
  return { embed_id: row.embed_id, vtt: caption.vtt };
}

function touch(ctx: CrmContext, row: VideoRow): void {
  ctx.db.run(`UPDATE videos SET updated_at = ? WHERE id = ?`, nextVersion(ctx, row), row.id);
}

// ---------------------------------------------------------------- folders

function listFolders(ctx: CrmContext, _input: Record<string, never> = {}): { data: VideoFolder[] } {
  return {
    data: ctx.db
      .all<{ id: string; name: string; created_at: number; n: number }>(
        `SELECT f.*, (SELECT COUNT(*) FROM videos v WHERE v.folder_id = f.id AND v.deleted_at IS NULL) AS n
         FROM video_folders f ORDER BY f.name COLLATE NOCASE, f.id`,
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        video_count: row.n,
        created_at: toIso(row.created_at),
      })),
  };
}

function folder(ctx: CrmContext, id: string): VideoFolder {
  const found = listFolders(ctx).data.find((f) => f.id === id);
  if (found === undefined) throw notFound('video folder', id);
  return found;
}

function createFolder(ctx: CrmContext, input: { name: string }): VideoFolder {
  const id = ctx.newId();
  ctx.db.run(
    `INSERT INTO video_folders (id, name, created_at) VALUES (?, ?, ?)`,
    id,
    input.name,
    ctx.now(),
  );
  return folder(ctx, id);
}

function updateFolder(ctx: CrmContext, input: { id: string; name: string }): VideoFolder {
  folder(ctx, input.id);
  ctx.db.run(`UPDATE video_folders SET name = ? WHERE id = ?`, input.name, input.id);
  return folder(ctx, input.id);
}

/** The videos of the folder stay, without folder. */
function deleteFolder(ctx: CrmContext, input: { id: string }): { id: string; deleted: true } {
  folder(ctx, input.id);
  ctx.db.run(`UPDATE videos SET folder_id = NULL WHERE folder_id = ?`, input.id);
  ctx.db.run(`DELETE FROM video_folders WHERE id = ?`, input.id);
  return { id: input.id, deleted: true };
}

// -------------------------------------------------------------- templates

interface TemplateRow {
  id: string;
  name: string;
  settings: string;
  created_at: number;
  updated_at: number;
}

const templateOut = (row: TemplateRow): VideoTemplate => ({
  id: row.id,
  name: row.name,
  settings: readVideoPlayerSettings(parseJson<unknown>(row.settings, null)),
  created_at: toIso(row.created_at),
  updated_at: toIso(row.updated_at),
});

function getTemplate(ctx: CrmContext, input: { id: string }): VideoTemplate {
  const row = ctx.db.all<TemplateRow>(
    `SELECT * FROM video_templates WHERE id = ? AND deleted_at IS NULL`,
    input.id,
  )[0];
  if (row === undefined) throw notFound('video template', input.id);
  return templateOut(row);
}

const templateSettings = (ctx: CrmContext, id: string): VideoPlayerSettings =>
  getTemplate(ctx, { id }).settings;

function listTemplates(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): { data: VideoTemplate[] } {
  return {
    data: ctx.db
      .all<TemplateRow>(
        `SELECT * FROM video_templates WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`,
      )
      .map(templateOut),
  };
}

const playerSettingsOf = (def: VideoDefinition): VideoPlayerSettings => ({
  playback: def.playback,
  controls: def.controls,
  appearance: def.appearance,
  texts: def.texts,
});

function createTemplate(ctx: CrmContext, input: CreateVideoTemplateInput): VideoTemplate {
  const base =
    input.video_id === undefined
      ? VIDEO_PLAYER_DEFAULTS
      : playerSettingsOf(definitionOf(liveVideo(ctx, input.video_id)));
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO video_templates (id, name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    id,
    input.name,
    JSON.stringify(mergeVideoPlayerSettings(base, input.settings ?? {})),
    now,
    now,
  );
  return getTemplate(ctx, { id });
}

/** Videos created from the template keep their settings: apply it again to bring the changes there. */
function updateTemplate(
  ctx: CrmContext,
  input: { id: string; data: UpdateVideoTemplateInput },
): VideoTemplate {
  const current = getTemplate(ctx, { id: input.id });
  ctx.db.run(
    `UPDATE video_templates SET name = ?, settings = ?, updated_at = ? WHERE id = ?`,
    input.data.name ?? current.name,
    JSON.stringify(mergeVideoPlayerSettings(current.settings, input.data.settings ?? {})),
    ctx.now(),
    input.id,
  );
  return getTemplate(ctx, { id: input.id });
}

function deleteTemplate(ctx: CrmContext, input: { id: string }): { id: string; deleted: true } {
  getTemplate(ctx, input);
  ctx.db.run(`UPDATE video_templates SET deleted_at = ? WHERE id = ?`, ctx.now(), input.id);
  if (getSettings(ctx).default_template_id === input.id) {
    updateSettings(ctx, { default_template_id: null });
  }
  return { id: input.id, deleted: true };
}

// --------------------------------------------------------------- settings

const DEFAULT_TEMPLATE_KEY = 'videos.default_template_id';
const TRUST_EMAIL_KEY = 'videos.trust_email_param';

export function getSettings(ctx: CrmContext, _input: Record<string, never> = {}): VideoSettings {
  const value = (key: string): unknown =>
    parseJson<unknown>(
      ctx.db.all<{ value: string }>(`SELECT value FROM tenant_meta WHERE key = ?`, key)[0]?.value,
      null,
    );
  const template = value(DEFAULT_TEMPLATE_KEY);
  return {
    default_template_id: typeof template === 'string' ? template : null,
    trust_email_param: value(TRUST_EMAIL_KEY) === true,
  };
}

function updateSettings(ctx: CrmContext, input: UpdateVideoSettingsInput): VideoSettings {
  if (typeof input.default_template_id === 'string')
    getTemplate(ctx, { id: input.default_template_id });
  const save = (key: string, value: unknown) => {
    if (value === undefined) return;
    ctx.db.run(
      `INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      JSON.stringify(value),
    );
  };
  save(DEFAULT_TEMPLATE_KEY, input.default_template_id);
  save(TRUST_EMAIL_KEY, input.trust_email_param);
  return getSettings(ctx);
}

// -------------------------------------------------------------- galleries

interface GalleryRow {
  id: string;
  embed_id: string;
  name: string;
  layout: VideoGallery['layout'];
  items: string;
  created_at: number;
  updated_at: number;
}

const galleryOut = (row: GalleryRow): VideoGallery => ({
  id: row.id,
  embed_id: row.embed_id,
  name: row.name,
  layout: row.layout,
  items: parseJson<VideoGallery['items']>(row.items, []),
  created_at: toIso(row.created_at),
  updated_at: toIso(row.updated_at),
});

export function findGallery(ctx: CrmContext, column: 'id' | 'embed_id', value: string) {
  const row = ctx.db.all<GalleryRow>(
    `SELECT * FROM video_galleries WHERE ${column} = ? AND deleted_at IS NULL`,
    value,
  )[0];
  if (row === undefined) throw notFound('video gallery', value);
  return galleryOut(row);
}

function checkGalleryItems(ctx: CrmContext, items: VideoGallery['items']): void {
  const seen = new Set<string>();
  items.forEach((item, i) => {
    const path = `items.${String(i)}.video_id`;
    if (seen.has(item.video_id)) throw invalid(path, 'the video is already in the gallery');
    seen.add(item.video_id);
    if (ctx.db.all(`SELECT 1 FROM videos WHERE id = ?`, item.video_id).length === 0) {
      throw invalid(path, `video ${item.video_id} not found`);
    }
  });
}

function createGallery(ctx: CrmContext, input: CreateVideoGalleryInput): VideoGallery {
  checkGalleryItems(ctx, input.items);
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO video_galleries (id, embed_id, name, layout, items, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    newEmbedId(),
    input.name,
    input.layout,
    JSON.stringify(input.items),
    now,
    now,
  );
  return findGallery(ctx, 'id', id);
}

function updateGallery(
  ctx: CrmContext,
  input: { id: string; data: UpdateVideoGalleryInput },
): VideoGallery {
  const current = findGallery(ctx, 'id', input.id);
  const { name, layout, items } = input.data;
  if (items !== undefined) checkGalleryItems(ctx, items);
  ctx.db.run(
    `UPDATE video_galleries SET name = ?, layout = ?, items = ?, updated_at = ? WHERE id = ?`,
    name ?? current.name,
    layout ?? current.layout,
    JSON.stringify(items ?? current.items),
    ctx.now(),
    input.id,
  );
  return findGallery(ctx, 'id', input.id);
}

function deleteGallery(
  ctx: CrmContext,
  input: { id: string },
): { id: string; deleted: true; embed_id: string } {
  const gallery = findGallery(ctx, 'id', input.id);
  ctx.db.run(`UPDATE video_galleries SET deleted_at = ? WHERE id = ?`, ctx.now(), input.id);
  return { id: input.id, deleted: true, embed_id: gallery.embed_id };
}

export const videoCrudOps = {
  'videos.list': listVideos,
  'videos.get': getVideo,
  'videos.create': createVideo,
  'videos.update': updateVideo,
  'videos.applyTemplate': applyTemplate,
  'videos.delete': deleteVideo,
  'videos.restore': restoreVideo,
  'videos.captions.get': captionText,
  'videos.captions.put': putCaption,
  'videos.captions.delete': deleteCaption,
  'videos.folders.list': listFolders,
  'videos.folders.create': createFolder,
  'videos.folders.update': updateFolder,
  'videos.folders.delete': deleteFolder,
  'videos.templates.list': listTemplates,
  'videos.templates.get': getTemplate,
  'videos.templates.create': createTemplate,
  'videos.templates.update': updateTemplate,
  'videos.templates.delete': deleteTemplate,
  'videos.settings.get': getSettings,
  'videos.settings.update': updateSettings,
  'videos.galleries.list': (ctx: CrmContext, _input: Record<string, never> = {}) => ({
    data: ctx.db
      .all<GalleryRow>(
        `SELECT * FROM video_galleries WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC`,
      )
      .map(galleryOut),
  }),
  'videos.galleries.get': (ctx: CrmContext, input: { id: string }) =>
    findGallery(ctx, 'id', input.id),
  'videos.galleries.create': createGallery,
  'videos.galleries.update': updateGallery,
  'videos.galleries.delete': deleteGallery,
} as const;
