import {
  COURSE_VIDEO_CONTAINERS,
  COURSE_VIDEO_COST_PER_SECOND_USD,
  type CourseVideo,
  type CourseVideoContainer,
  type CourseVideoRendition,
  type CourseVideoStatus,
  type CourseVideoSummary,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { CrmError, invalid, notFound } from '../crm/errors';
import { parseJson } from '../crm/util';
import { assertLocale, iso, liveRow } from './model';
import { TRANSCODE_LADDER } from './transcode/dispatch';

/**
 * Lesson videos in the TenantDb (migration 0043). The bytes live on R2 (source
 * under `tenants/<tid>/courses/videos/<id>/`, HLS under its `hls/<jobId>/`);
 * the REST layer uploads and serves them, the transcoding scheduler
 * (`./transcode/`) moves the status: uploading → queued → processing →
 * ready | failed. A lesson language (slot) holds one live `ready` video and at
 * most one live video in another state; a new upload or re-processing on a
 * slot sends the pending one to the trash, a video that becomes ready sends
 * the old ready one there. Job calls are fenced: they apply only while the
 * video is live, `processing` and still on the same `job_id`.
 */

interface VideoRow {
  id: string;
  lesson_id: string;
  locale: string | null;
  status: CourseVideoStatus;
  source_key: string;
  source_filename: string;
  source_size: number;
  source_container: CourseVideoContainer | null;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  renditions: string;
  hls_prefix: string | null;
  poster_file: string | null;
  job_id: string | null;
  attempts: number;
  progress: number | null;
  error: string | null;
  compute_s: number | null;
  replaces_id: string | null;
  queued_at: number | null;
  started_at: number | null;
  ready_at: number | null;
  heartbeat_at: number | null;
  hls_files: number;
  hls_bytes: number;
  hls_stale: number;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

/** A video with its storage facts (REST layer and transcoding only, never in responses). */
export type CourseVideoRecord = CourseVideo & {
  source_key: string;
  hls_prefix: string | null;
  job_id: string | null;
};

/** Files and bytes one transcoding job may store: segments, playlists, poster. */
export const HLS_MAX_FILES = 20_000;
/** Total HLS bytes of a job, as a multiple of the source size. */
const HLS_MAX_SOURCE_RATIO = 3;
/**
 * Floor of that total for compact sources (slides, screen recordings), per
 * second of video: every rung at its bitrate with 128 kb/s of audio, 1.5 times.
 */
export const HLS_MAX_BYTES_PER_SECOND =
  (TRANSCODE_LADDER.reduce((sum, rung) => sum + rung.bitrate + 128, 0) * 1000 * 1.5) / 8;
/** Longest video the container accepts: the duration reported is never trusted beyond it. */
const HLS_MAX_DURATION_S = 6 * 3600;

/** Error left on a video whose lesson went to the trash while it was waiting or processing. */
export const VIDEO_STOPPED_ERROR = 'Processing stopped: the lesson was deleted.';

const PENDING_STATUSES = "('queued', 'processing')";
/** Stopped by the trash cascade of their lesson. */
const STOPPED_STATUSES = "('queued', 'processing', 'importing')";

/**
 * Live videos waiting for or in processing. After a backup restore each one
 * needs its D1 job again (the transcoding queue is installation data, not in
 * the backup): without it the video would stay "in preparazione" for good.
 */
export function pendingVideoIds(ctx: CrmContext): string[] {
  return ctx.db
    .all<{ id: string }>(
      `SELECT id FROM course_videos WHERE deleted_at IS NULL AND status IN ${PENDING_STATUSES} ORDER BY id`,
    )
    .map((row) => row.id);
}

function renditionsOf(row: VideoRow): CourseVideoRendition[] {
  return parseJson<CourseVideoRendition[]>(row.renditions, []);
}

function videoOut(row: VideoRow): CourseVideo {
  const locale = row.locale;
  if (locale !== null) assertLocale(locale);
  return {
    id: row.id,
    lesson_id: row.lesson_id,
    locale,
    status: row.status,
    source_filename: row.source_filename,
    source_size: row.source_size,
    source_container: row.source_container,
    duration_s: row.duration_s,
    width: row.width,
    height: row.height,
    renditions: renditionsOf(row),
    poster_file: row.poster_file,
    progress: row.progress,
    attempts: row.attempts,
    error: row.error,
    compute_s: row.compute_s,
    estimated_cost_usd:
      row.compute_s === null
        ? null
        : Math.round(row.compute_s * COURSE_VIDEO_COST_PER_SECOND_USD * 10_000) / 10_000,
    replaces_id: row.replaces_id,
    queued_at: iso(row.queued_at),
    started_at: iso(row.started_at),
    ready_at: iso(row.ready_at),
    created_by: row.created_by,
    created_at: iso(row.created_at) ?? '',
    updated_at: iso(row.updated_at) ?? '',
    deleted_at: iso(row.deleted_at),
  };
}

function recordOf(row: VideoRow): CourseVideoRecord {
  return {
    ...videoOut(row),
    source_key: row.source_key,
    hls_prefix: row.hls_prefix,
    job_id: row.job_id,
  };
}

function anyVideo(ctx: CrmContext, id: string): VideoRow {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM course_videos WHERE id = ?`, id)[0];
  if (row === undefined) throw notFound('course video', id);
  return row;
}

function liveVideo(ctx: CrmContext, id: string): VideoRow {
  const row = anyVideo(ctx, id);
  if (row.deleted_at !== null) throw notFound('course video', id);
  return row;
}

/** Bytes still arriving: parts from a client or a download by the server. */
function isReceiving(row: VideoRow): boolean {
  return row.status === 'uploading' || row.status === 'importing';
}

function wrongStatus(row: VideoRow, expected: string): CrmError {
  return new CrmError('conflict', `the video is ${row.status}, not ${expected}`, [
    { path: 'status', message: row.status },
  ]);
}

function trash(ctx: CrmContext, id: string, now: number): void {
  ctx.db.run(`UPDATE course_videos SET deleted_at = ?, updated_at = ? WHERE id = ?`, now, now, id);
}

/** A URL import that left its slot ends `failed` with the reason (its importer stops at the next part). */
function stopImport(ctx: CrmContext, row: VideoRow, error: string): void {
  if (row.status !== 'importing') return;
  ctx.db.run(
    `UPDATE course_videos SET status = 'failed', error = ?, progress = NULL WHERE id = ?`,
    error,
    row.id,
  );
}

/** A pending video that left its slot: the scheduler drops its job and stops its container. */
export interface ReplacedVideo {
  id: string;
  status: CourseVideoStatus;
  job_id: string | null;
}

/** Sends the live non-ready video of the slot to the trash (new upload or re-processing). */
function clearPendingSlot(
  ctx: CrmContext,
  slot: { lesson_id: string; locale: string | null },
  now: number,
): ReplacedVideo | null {
  const pending = ctx.db.all<VideoRow>(
    `SELECT * FROM course_videos
     WHERE lesson_id = ? AND COALESCE(locale, '') = COALESCE(?, '') AND deleted_at IS NULL AND status <> 'ready'`,
    slot.lesson_id,
    slot.locale,
  )[0];
  if (pending === undefined) return null;
  stopImport(ctx, pending, 'Import stopped: replaced by a newer video.');
  trash(ctx, pending.id, now);
  return { id: pending.id, status: pending.status, job_id: pending.job_id };
}

/** Live videos of some lessons (one query), keyed by lesson id, base language first. */
export function lessonVideos(
  ctx: CrmContext,
  lessonIds: readonly string[],
): Map<string, CourseVideoSummary[]> {
  const out = new Map<string, CourseVideoSummary[]>();
  if (lessonIds.length === 0) return out;
  const rows = ctx.db.all<VideoRow>(
    `SELECT * FROM course_videos
     WHERE lesson_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
     ORDER BY COALESCE(locale, ''), status = 'ready' DESC, created_at`,
    JSON.stringify(lessonIds),
  );
  for (const row of rows) {
    const { id, locale, status, progress, duration_s, replaces_id } = videoOut(row);
    const list = out.get(row.lesson_id) ?? [];
    list.push({ id, locale, status, progress, duration_s, replaces_id });
    out.set(row.lesson_id, list);
  }
  return out;
}

/**
 * Trash cascade of lessons (see `content.ts`): videos take the lesson's
 * timestamp. Deleting stops a video waiting for or in processing: it comes
 * back `failed` with a restore and is processed again with "retry" (its job
 * is dropped by the scheduler, its container stops at the next call). A URL
 * import stops too (its importer sees the video gone) and comes back `failed`.
 */
export function cascadeVideos(
  ctx: CrmContext,
  lessonIds: readonly string[],
  from: number | null,
  to: number | null,
  now: number,
): void {
  const stop = to !== null ? 1 : 0;
  ctx.db.run(
    `UPDATE course_videos SET deleted_at = ?, updated_at = ?,
       status = CASE WHEN ? = 1 AND status IN ${STOPPED_STATUSES} THEN 'failed' ELSE status END,
       error = CASE WHEN ? = 1 AND status IN ${STOPPED_STATUSES} THEN ? ELSE error END,
       progress = CASE WHEN ? = 1 AND status IN ${STOPPED_STATUSES} THEN NULL ELSE progress END
     WHERE lesson_id IN (SELECT value FROM json_each(?)) AND deleted_at IS ?`,
    to,
    now,
    stop,
    stop,
    VIDEO_STOPPED_ERROR,
    stop,
    JSON.stringify(lessonIds),
    from,
  );
}

// -------------------------------------------------------------- admin ops

/** The video with its storage facts, also in the trash (admin preview); 404 when unknown. */
export function getVideo(ctx: CrmContext, input: { id: string }): CourseVideoRecord {
  return recordOf(anyVideo(ctx, input.id));
}

/**
 * Records a new upload on a lesson language: `uploading` until its parts are
 * joined (`importing` while the server downloads it from a URL). A pending
 * video of the same slot goes to the trash (the ready one stays served until
 * this one is ready).
 */
export function createVideoUpload(
  ctx: CrmContext,
  input: {
    id: string;
    lesson_id: string;
    locale: string | null;
    source_key: string;
    source_filename: string;
    source_size: number;
    importing?: boolean;
  },
): { video: CourseVideo; replaced: ReplacedVideo | null } {
  liveRow(ctx, 'lesson', input.lesson_id);
  if (input.locale !== null) assertLocale(input.locale);
  const now = ctx.now();
  const replaced = clearPendingSlot(ctx, input, now);
  ctx.db.run(
    `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    input.lesson_id,
    input.locale,
    input.importing === true ? 'importing' : 'uploading',
    input.source_key,
    input.source_filename,
    input.source_size,
    ctx.actor.id,
    now,
    now,
  );
  return { video: videoOut(anyVideo(ctx, input.id)), replaced };
}

/**
 * The parts are joined and the container detected: the video waits for a
 * transcoding slot. Called again after a lost response, it returns the video
 * as it is now.
 */
export function videoUploaded(
  ctx: CrmContext,
  input: { id: string; source_size: number; source_container: string },
): CourseVideo {
  const row = liveVideo(ctx, input.id);
  if (!isReceiving(row)) return videoOut(row);
  if (!(COURSE_VIDEO_CONTAINERS as readonly string[]).includes(input.source_container)) {
    throw invalid('source_container', `unsupported container ${input.source_container}`);
  }
  const now = ctx.now();
  ctx.db.run(
    `UPDATE course_videos SET status = 'queued', source_size = ?, source_container = ?, queued_at = ?,
       attempts = 0, progress = NULL, error = NULL, updated_at = ?
     WHERE id = ?`,
    input.source_size,
    input.source_container,
    now,
    now,
    row.id,
  );
  return videoOut(anyVideo(ctx, row.id));
}

/**
 * An upload cancelled or refused (size, type): the row goes to the trash, the
 * slot is free. With `error` (a URL import that failed) it is kept `failed`
 * with that reason, for whoever reads the video afterwards.
 */
export function abortVideoUpload(
  ctx: CrmContext,
  input: { id: string; error?: string },
): { id: string; deleted: true } {
  const row = liveVideo(ctx, input.id);
  if (!isReceiving(row)) throw wrongStatus(row, 'uploading');
  const now = ctx.now();
  if (input.error !== undefined) {
    ctx.db.run(
      `UPDATE course_videos SET status = 'failed', error = ?, progress = NULL WHERE id = ?`,
      input.error.slice(0, 2000),
      row.id,
    );
  }
  trash(ctx, row.id, now);
  return { id: row.id, deleted: true };
}

/**
 * Progress of a URL import (`received` of `total` bytes, total null while
 * unknown): `source_size` holds the size announced by the server, or what
 * arrived so far. False when the video is no longer importing (deleted,
 * replaced): the import stops.
 */
export function videoImportProgress(
  ctx: CrmContext,
  input: { id: string; received: number; total: number | null },
): boolean {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM course_videos WHERE id = ?`, input.id)[0];
  if (row === undefined || row.deleted_at !== null || row.status !== 'importing') return false;
  ctx.db.run(
    `UPDATE course_videos SET progress = ?, source_size = ?, updated_at = ? WHERE id = ?`,
    input.total === null || input.total <= 0 ? null : Math.min(1, input.received / input.total),
    input.total ?? input.received,
    ctx.now(),
    row.id,
  );
  return true;
}

/** Any live video to the trash; a ready one stops being shown to the students at once. */
export function deleteVideo(
  ctx: CrmContext,
  input: { id: string },
): { id: string; deleted: true; status: CourseVideoStatus; job_id: string | null } {
  const row = liveVideo(ctx, input.id);
  stopImport(ctx, row, 'Import stopped: the video was deleted.');
  trash(ctx, row.id, ctx.now());
  return { id: row.id, deleted: true, status: row.status, job_id: row.job_id };
}

/** A failed video waits for a slot again, with three new attempts. */
export function retryVideo(ctx: CrmContext, input: { id: string }): CourseVideo {
  const row = liveVideo(ctx, input.id);
  if (row.status !== 'failed') throw wrongStatus(row, 'failed');
  // An import stopped with its lesson: nothing was received, only a new upload or import helps.
  if (row.source_container === null) {
    throw new CrmError('conflict', 'the video was never received: upload or import it again', [
      { path: 'source_container', message: 'missing' },
    ]);
  }
  liveRow(ctx, 'lesson', row.lesson_id);
  const now = ctx.now();
  ctx.db.run(
    `UPDATE course_videos SET status = 'queued', attempts = 0, progress = NULL, error = NULL,
       queued_at = ?, updated_at = ?
     WHERE id = ?`,
    now,
    now,
    row.id,
  );
  return videoOut(anyVideo(ctx, row.id));
}

/**
 * Processes a ready video again from the same source (kept after the first
 * processing): a new video that replaces it once ready. A pending video of the
 * slot goes to the trash, as with a new upload.
 */
export function retranscodeVideo(
  ctx: CrmContext,
  input: { id: string; new_id: string },
): { video: CourseVideo; replaced: ReplacedVideo | null } {
  const source = liveVideo(ctx, input.id);
  if (source.status !== 'ready') throw wrongStatus(source, 'ready');
  liveRow(ctx, 'lesson', source.lesson_id);
  const now = ctx.now();
  const replaced = clearPendingSlot(ctx, source, now);
  ctx.db.run(
    `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size,
       source_container, replaces_id, queued_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.new_id,
    source.lesson_id,
    source.locale,
    source.source_key,
    source.source_filename,
    source.source_size,
    source.source_container,
    source.id,
    now,
    ctx.actor.id,
    now,
    now,
  );
  return { video: videoOut(anyVideo(ctx, input.new_id)), replaced };
}

// ------------------------------------------------------------- job ops

/** What a transcoding job needs to know about its source. */
export interface VideoJobSource {
  source_key: string;
  source_size: number;
  source_container: CourseVideoContainer;
}

function sourceOf(row: VideoRow): VideoJobSource {
  return {
    source_key: row.source_key,
    source_size: row.source_size,
    source_container: row.source_container ?? 'mp4',
  };
}

/** The video while `job_id` is its current job (live, processing), else null. */
function fenced(ctx: CrmContext, id: string, jobId: string): VideoRow | null {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM course_videos WHERE id = ?`, id)[0];
  if (row === undefined || row.deleted_at !== null) return null;
  if (row.status !== 'processing' || row.job_id !== jobId) return null;
  return row;
}

/**
 * A slot was claimed for the video: `processing` on the new job. Null when the
 * video cannot be processed any more (trash, ready, failed, still uploading):
 * the scheduler then drops the job. An earlier job of the video may have left
 * files under its own prefix: `hls_stale` lets the purge remove them.
 */
export function startVideoJob(
  ctx: CrmContext,
  input: { id: string; job_id: string },
): VideoJobSource | null {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM course_videos WHERE id = ?`, input.id)[0];
  if (row === undefined || row.deleted_at !== null) return null;
  if (row.status !== 'queued' && row.status !== 'processing') return null;
  if (row.source_container === null) return null;
  const now = ctx.now();
  ctx.db.run(
    `UPDATE course_videos SET status = 'processing', job_id = ?, attempts = attempts + 1,
       hls_stale = CASE WHEN job_id IS NOT NULL THEN 1 ELSE hls_stale END,
       started_at = ?, heartbeat_at = ?, progress = 0, error = NULL, hls_files = 0, hls_bytes = 0,
       updated_at = ?
     WHERE id = ?`,
    input.job_id,
    now,
    now,
    now,
    row.id,
  );
  return sourceOf(row);
}

/** The source of the video while the job is current, else null (the gateway answers 409). */
export function fenceVideoJob(
  ctx: CrmContext,
  input: { id: string; job_id: string },
): VideoJobSource | null {
  const row = fenced(ctx, input.id, input.job_id);
  return row === null ? null : sourceOf(row);
}

/**
 * Counts one file the job is about to store, within the limits of a job:
 * `HLS_MAX_FILES` files and, in bytes, `HLS_MAX_SOURCE_RATIO` times the source
 * or the ladder bitrates for the duration the job reported, whichever is
 * larger. A file sent twice counts twice (the limits are a safety net).
 */
export function reserveVideoFile(
  ctx: CrmContext,
  input: { id: string; job_id: string; bytes: number },
): 'ok' | 'fenced' | 'files' | 'bytes' {
  const row = fenced(ctx, input.id, input.job_id);
  if (row === null) return 'fenced';
  if (row.hls_files + 1 > HLS_MAX_FILES) return 'files';
  const budget = Math.max(
    HLS_MAX_SOURCE_RATIO * row.source_size,
    Math.min(row.duration_s ?? 0, HLS_MAX_DURATION_S) * HLS_MAX_BYTES_PER_SECOND,
  );
  if (row.hls_bytes + input.bytes > budget) return 'bytes';
  ctx.db.run(
    `UPDATE course_videos SET hls_files = hls_files + 1, hls_bytes = hls_bytes + ? WHERE id = ?`,
    input.bytes,
    row.id,
  );
  return 'ok';
}

/**
 * Progress of the job (0..1) and, once probed, the duration of the source (it
 * sizes the byte limit of the job); false when the job is no longer current.
 */
export function heartbeatVideoJob(
  ctx: CrmContext,
  input: { id: string; job_id: string; progress: number; duration_s?: number | null },
): boolean {
  const row = fenced(ctx, input.id, input.job_id);
  if (row === null) return false;
  const now = ctx.now();
  ctx.db.run(
    `UPDATE course_videos SET progress = ?, duration_s = COALESCE(?, duration_s), heartbeat_at = ?,
       updated_at = ?
     WHERE id = ?`,
    Math.min(1, Math.max(0, input.progress)),
    input.duration_s ?? null,
    now,
    now,
    row.id,
  );
  return true;
}

/**
 * The job finished: the video is ready on `hls/<jobId>` and the ready video of
 * the same slot (the one it replaces) goes to the trash in the same
 * transaction. Null when the job is no longer current.
 */
export function completeVideoJob(
  ctx: CrmContext,
  input: {
    id: string;
    job_id: string;
    duration_s: number;
    width: number;
    height: number;
    renditions: CourseVideoRendition[];
    poster_file: string | null;
  },
): { video: CourseVideo; replaced_id: string | null } | null {
  const row = fenced(ctx, input.id, input.job_id);
  if (row === null) return null;
  const now = ctx.now();
  const old = ctx.db.all<{ id: string }>(
    `SELECT id FROM course_videos
     WHERE lesson_id = ? AND COALESCE(locale, '') = COALESCE(?, '') AND deleted_at IS NULL AND status = 'ready'
       AND id <> ?`,
    row.lesson_id,
    row.locale,
    row.id,
  )[0];
  if (old !== undefined) trash(ctx, old.id, now);
  ctx.db.run(
    `UPDATE course_videos SET status = 'ready', hls_prefix = ?, renditions = ?, duration_s = ?, width = ?,
       height = ?, poster_file = ?, progress = 1, error = NULL, compute_s = ?, ready_at = ?, heartbeat_at = ?,
       updated_at = ?
     WHERE id = ?`,
    `hls/${input.job_id}`,
    JSON.stringify(input.renditions),
    input.duration_s,
    input.width,
    input.height,
    input.poster_file,
    Math.max(0, (now - (row.started_at ?? now)) / 1000),
    now,
    now,
    now,
    row.id,
  );
  return { video: videoOut(anyVideo(ctx, row.id)), replaced_id: old?.id ?? null };
}

/**
 * A video still queued with no job or an older one: the start of `jobId` never
 * reached the workspace (it was unreachable), so its last attempt fails it.
 */
function neverStarted(ctx: CrmContext, id: string, jobId: string): VideoRow | null {
  const row = ctx.db.all<VideoRow>(`SELECT * FROM course_videos WHERE id = ?`, id)[0];
  if (row === undefined || row.deleted_at !== null || row.status !== 'queued') return null;
  return row.job_id === null || row.job_id < jobId ? row : null;
}

/**
 * The job ended without the video: `failed` when `final`, else back to
 * `queued` for another attempt. `counted: false` (shutdown of the container
 * during a rollout) gives the attempt back. False when the job is no longer
 * current.
 */
export function failVideoJob(
  ctx: CrmContext,
  input: { id: string; job_id: string; error: string; final: boolean; counted: boolean },
): boolean {
  const row =
    fenced(ctx, input.id, input.job_id) ??
    (input.final ? neverStarted(ctx, input.id, input.job_id) : null);
  if (row === null) return false;
  const now = ctx.now();
  ctx.db.run(
    `UPDATE course_videos SET status = ?, error = ?, progress = NULL,
       attempts = CASE WHEN ? = 1 THEN attempts ELSE MAX(attempts - 1, 0) END,
       hls_stale = CASE WHEN ? = 1 THEN 1 ELSE hls_stale END, updated_at = ?
     WHERE id = ?`,
    input.final ? 'failed' : 'queued',
    input.error.slice(0, 2000),
    input.counted ? 1 : 0,
    input.final ? 1 : 0,
    now,
    row.id,
  );
  return true;
}
