import {
  COURSE_VIDEO_COST_PER_SECOND_USD,
  type CourseVideo,
  type CourseVideoRendition,
  type CourseVideoStatus,
  type CourseVideoSummary,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { parseJson } from '../crm/util';
import { assertLocale, iso, liveRow } from './model';
import {
  videoFileStore,
  wrongVideoStatus,
  type CompleteJobInput,
  type ReplacedVideo,
  type VideoFileRow,
} from './transcode/store';

/**
 * Lesson videos in the TenantDb (migration 0043). The bytes live on R2 (source
 * under `tenants/<tid>/courses/videos/<id>/`, HLS under its `hls/<jobId>/`);
 * the REST layer uploads and serves them, the transcoding scheduler
 * (`./transcode/`) moves the status: uploading → queued → processing →
 * ready | failed. A lesson language (slot) holds one live `ready` video and at
 * most one live video in another state; a new upload or re-processing on a
 * slot sends the pending one to the trash, a video that becomes ready sends
 * the old ready one there. The life of the file and the fenced job calls are
 * in `./transcode/store.ts`, shared with the videos module.
 */

interface VideoRow extends VideoFileRow {
  lesson_id: string;
  locale: string | null;
  replaces_id: string | null;
}

const store = videoFileStore<VideoRow>('course_videos', 'course video');

/** A video with its storage facts (REST layer and transcoding only, never in responses). */
export type CourseVideoRecord = CourseVideo & {
  source_key: string;
  hls_prefix: string | null;
  job_id: string | null;
};

/** Error left on a video whose lesson went to the trash while it was waiting or processing. */
export const VIDEO_STOPPED_ERROR = 'Processing stopped: the lesson was deleted.';

/** Stopped by the trash cascade of their lesson. */
const STOPPED_STATUSES = "('queued', 'processing', 'importing')";

/** Videos waiting for or in processing: a backup restore queues their jobs again. */
export const pendingVideoIds = store.pendingIds;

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
  return store.clearPending(ctx, pending, now);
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
  return recordOf(store.any(ctx, input.id));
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
  return { video: videoOut(store.any(ctx, input.id)), replaced };
}

export const videoUploaded = (
  ctx: CrmContext,
  input: { id: string; source_size: number; source_container: string },
): CourseVideo => videoOut(store.uploaded(ctx, input));
export const abortVideoUpload = store.abortUpload;
export const videoImportProgress = store.importProgress;

/** Any live video to the trash; a ready one stops being shown to the students at once. */
export function deleteVideo(
  ctx: CrmContext,
  input: { id: string },
): { id: string; deleted: true; status: CourseVideoStatus; job_id: string | null } {
  const row = store.live(ctx, input.id);
  store.stopImport(ctx, row, 'Import stopped: the video was deleted.');
  store.trash(ctx, row.id, ctx.now());
  return { id: row.id, deleted: true, status: row.status, job_id: row.job_id };
}

/** A failed video waits for a slot again, with three new attempts. */
export function retryVideo(ctx: CrmContext, input: { id: string }): CourseVideo {
  const row = store.live(ctx, input.id);
  liveRow(ctx, 'lesson', row.lesson_id);
  return videoOut(store.retry(ctx, row));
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
  const source = store.live(ctx, input.id);
  if (source.status !== 'ready') throw wrongVideoStatus(source, 'ready');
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
  return { video: videoOut(store.any(ctx, input.new_id)), replaced };
}

// ------------------------------------------------------------- job ops

export const startVideoJob = store.start;
export const fenceVideoJob = store.fence;
export const reserveVideoFile = store.reserveFile;
export const heartbeatVideoJob = store.heartbeat;
export const failVideoJob = store.fail;

/** The video is ready and the ready one of the same slot goes to the trash (`store.complete`). */
export function completeVideoJob(
  ctx: CrmContext,
  input: CompleteJobInput,
): { video: CourseVideo; replaced_id: string | null } | null {
  const done = store.complete(ctx, input, (row, now) => {
    const old = ctx.db.all<{ id: string }>(
      `SELECT id FROM course_videos
       WHERE lesson_id = ? AND COALESCE(locale, '') = COALESCE(?, '') AND deleted_at IS NULL AND status = 'ready'
         AND id <> ?`,
      row.lesson_id,
      row.locale,
      row.id,
    )[0];
    if (old === undefined) return null;
    store.trash(ctx, old.id, now);
    return old.id;
  });
  return done === null ? null : { video: videoOut(done.row), replaced_id: done.replaced_id };
}
