import {
  COURSE_VIDEO_CONTAINERS,
  type CourseVideoContainer,
  type CourseVideoRendition,
} from '@amable/api-types';
import type { CrmContext } from '../../crm/context';
import type { SqlDb } from '../../crm/db/sql';
import { CrmError, invalid, notFound } from '../../crm/errors';
import { TRANSCODE_LADDER } from './dispatch';

/**
 * Life of an uploaded video in the TenantDb, shared by the lesson videos
 * (`course_videos`, 0043) and the versions of the videos module
 * (`video_sources`, 0073), which have these columns in common: uploading |
 * importing → queued → processing → ready | failed. Job calls are fenced:
 * they apply only while the row is live, `processing` and still on the same
 * `job_id`. Slots (which video replaces which) belong to each module.
 */

/** Columns shared by the two tables. */
export interface VideoFileRow {
  id: string;
  status: 'uploading' | 'importing' | 'queued' | 'processing' | 'ready' | 'failed';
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

/** What a transcoding job needs to know about its source. */
export interface VideoJobSource {
  source_key: string;
  source_size: number;
  source_container: CourseVideoContainer;
}

export interface CompleteJobInput {
  id: string;
  job_id: string;
  duration_s: number;
  width: number;
  height: number;
  renditions: CourseVideoRendition[];
  poster_file: string | null;
}

/** A video that left its slot: the scheduler drops its job and stops its container. */
export interface ReplacedVideo {
  id: string;
  status: VideoFileRow['status'];
  job_id: string | null;
}

/** Bytes still arriving: parts from a client or a download by the server. */
const isReceiving = (row: VideoFileRow): boolean =>
  row.status === 'uploading' || row.status === 'importing';

const sourceOf = (row: VideoFileRow): VideoJobSource => ({
  source_key: row.source_key,
  source_size: row.source_size,
  source_container: row.source_container ?? 'mp4',
});

export function wrongVideoStatus(row: VideoFileRow, expected: string): CrmError {
  return new CrmError('conflict', `the video is ${row.status}, not ${expected}`, [
    { path: 'status', message: row.status },
  ]);
}

/** The operations on one of the two tables; `entity` names a row in the errors. */
export function videoFileStore<R extends VideoFileRow>(
  table: 'course_videos' | 'video_sources',
  entity: string,
) {
  const find = (ctx: CrmContext, id: string): R | undefined =>
    ctx.db.all<R>(`SELECT * FROM ${table} WHERE id = ?`, id)[0];

  /** Also in the trash; 404 when unknown. */
  const any = (ctx: CrmContext, id: string): R => {
    const row = find(ctx, id);
    if (row === undefined) throw notFound(entity, id);
    return row;
  };

  const live = (ctx: CrmContext, id: string): R => {
    const row = any(ctx, id);
    if (row.deleted_at !== null) throw notFound(entity, id);
    return row;
  };

  const trash = (ctx: CrmContext, id: string, now: number): void => {
    ctx.db.run(`UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE id = ?`, now, now, id);
  };

  /** A URL import that left its slot ends `failed` with the reason (its importer stops at the next part). */
  const stopImport = (ctx: CrmContext, row: R, error: string): void => {
    if (row.status !== 'importing') return;
    ctx.db.run(
      `UPDATE ${table} SET status = 'failed', error = ?, progress = NULL WHERE id = ?`,
      error,
      row.id,
    );
  };

  /** The video while `job_id` is its current job (live, processing), else null. */
  const fenced = (ctx: CrmContext, id: string, jobId: string): R | null => {
    const row = find(ctx, id);
    if (row === undefined || row.deleted_at !== null) return null;
    if (row.status !== 'processing' || row.job_id !== jobId) return null;
    return row;
  };

  /**
   * A video still queued with no job or an older one: the start of `jobId` never
   * reached the workspace (it was unreachable), so its last attempt fails it.
   */
  const neverStarted = (ctx: CrmContext, id: string, jobId: string): R | null => {
    const row = find(ctx, id);
    if (row === undefined || row.deleted_at !== null || row.status !== 'queued') return null;
    return row.job_id === null || row.job_id < jobId ? row : null;
  };

  return {
    any,
    live,
    trash,
    stopImport,

    /**
     * Live videos waiting for or in processing. After a backup restore each one
     * needs its D1 job again (the transcoding queue is installation data, not in
     * the backup): without it the video would stay "in preparazione" for good.
     */
    pendingIds(ctx: CrmContext): string[] {
      return ctx.db
        .all<{ id: string }>(
          `SELECT id FROM ${table} WHERE deleted_at IS NULL AND status IN ('queued', 'processing') ORDER BY id`,
        )
        .map((row) => row.id);
    },

    /** Sends the live non-ready video of a slot to the trash (new upload or re-processing). */
    clearPending(ctx: CrmContext, pending: R | undefined, now: number): ReplacedVideo | null {
      if (pending === undefined) return null;
      stopImport(ctx, pending, 'Import stopped: replaced by a newer video.');
      trash(ctx, pending.id, now);
      return { id: pending.id, status: pending.status, job_id: pending.job_id };
    },

    /**
     * The parts are joined and the container detected: the video waits for a
     * transcoding slot. Called again after a lost response, it returns the video
     * as it is now.
     */
    uploaded(
      ctx: CrmContext,
      input: { id: string; source_size: number; source_container: string },
    ): R {
      const row = live(ctx, input.id);
      if (!isReceiving(row)) return row;
      if (!(COURSE_VIDEO_CONTAINERS as readonly string[]).includes(input.source_container)) {
        throw invalid('source_container', `unsupported container ${input.source_container}`);
      }
      const now = ctx.now();
      ctx.db.run(
        `UPDATE ${table} SET status = 'queued', source_size = ?, source_container = ?, queued_at = ?,
           attempts = 0, progress = NULL, error = NULL, updated_at = ?
         WHERE id = ?`,
        input.source_size,
        input.source_container,
        now,
        now,
        row.id,
      );
      return any(ctx, row.id);
    },

    /**
     * An upload cancelled or refused (size, type): the row goes to the trash, the
     * slot is free. With `error` (a URL import that failed) it is kept `failed`
     * with that reason, for whoever reads the video afterwards.
     */
    abortUpload(
      ctx: CrmContext,
      input: { id: string; error?: string },
    ): { id: string; deleted: true } {
      const row = live(ctx, input.id);
      if (!isReceiving(row)) throw wrongVideoStatus(row, 'uploading');
      const now = ctx.now();
      if (input.error !== undefined) {
        ctx.db.run(
          `UPDATE ${table} SET status = 'failed', error = ?, progress = NULL WHERE id = ?`,
          input.error.slice(0, 2000),
          row.id,
        );
      }
      trash(ctx, row.id, now);
      return { id: row.id, deleted: true };
    },

    /**
     * Progress of a URL import (`received` of `total` bytes, total null while
     * unknown): `source_size` holds the size announced by the server, or what
     * arrived so far. False when the video is no longer importing (deleted,
     * replaced): the import stops.
     */
    importProgress(
      ctx: CrmContext,
      input: { id: string; received: number; total: number | null },
    ): boolean {
      const row = find(ctx, input.id);
      if (row === undefined || row.deleted_at !== null || row.status !== 'importing') return false;
      ctx.db.run(
        `UPDATE ${table} SET progress = ?, source_size = ?, updated_at = ? WHERE id = ?`,
        input.total === null || input.total <= 0 ? null : Math.min(1, input.received / input.total),
        input.total ?? input.received,
        ctx.now(),
        row.id,
      );
      return true;
    },

    /** A failed video waits for a slot again, with three new attempts. */
    retry(ctx: CrmContext, row: R): R {
      if (row.status !== 'failed') throw wrongVideoStatus(row, 'failed');
      // An import stopped with its lesson: nothing was received, only a new upload or import helps.
      if (row.source_container === null) {
        throw new CrmError('conflict', 'the video was never received: upload or import it again', [
          { path: 'source_container', message: 'missing' },
        ]);
      }
      const now = ctx.now();
      ctx.db.run(
        `UPDATE ${table} SET status = 'queued', attempts = 0, progress = NULL, error = NULL,
           queued_at = ?, updated_at = ?
         WHERE id = ?`,
        now,
        now,
        row.id,
      );
      return any(ctx, row.id);
    },

    /**
     * A slot was claimed for the video: `processing` on the new job. Null when the
     * video cannot be processed any more (trash, ready, failed, still uploading):
     * the scheduler then drops the job. An earlier job of the video may have left
     * files under its own prefix: `hls_stale` lets the purge remove them.
     */
    start(ctx: CrmContext, input: { id: string; job_id: string }): VideoJobSource | null {
      const row = find(ctx, input.id);
      if (row === undefined || row.deleted_at !== null) return null;
      if (row.status !== 'queued' && row.status !== 'processing') return null;
      if (row.source_container === null) return null;
      const now = ctx.now();
      ctx.db.run(
        `UPDATE ${table} SET status = 'processing', job_id = ?, attempts = attempts + 1,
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
    },

    /** The source of the video while the job is current, else null (the gateway answers 409). */
    fence(ctx: CrmContext, input: { id: string; job_id: string }): VideoJobSource | null {
      const row = fenced(ctx, input.id, input.job_id);
      return row === null ? null : sourceOf(row);
    },

    /**
     * Counts one file the job is about to store, within the limits of a job:
     * `HLS_MAX_FILES` files and, in bytes, `HLS_MAX_SOURCE_RATIO` times the source
     * or the ladder bitrates for the duration the job reported, whichever is
     * larger. A file sent twice counts twice (the limits are a safety net).
     */
    reserveFile(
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
        `UPDATE ${table} SET hls_files = hls_files + 1, hls_bytes = hls_bytes + ? WHERE id = ?`,
        input.bytes,
        row.id,
      );
      return 'ok';
    },

    /**
     * Progress of the job (0..1) and, once probed, the duration of the source (it
     * sizes the byte limit of the job); false when the job is no longer current.
     */
    heartbeat(
      ctx: CrmContext,
      input: { id: string; job_id: string; progress: number; duration_s?: number | null },
    ): boolean {
      const row = fenced(ctx, input.id, input.job_id);
      if (row === null) return false;
      const now = ctx.now();
      ctx.db.run(
        `UPDATE ${table} SET progress = ?, duration_s = COALESCE(?, duration_s), heartbeat_at = ?,
           updated_at = ?
         WHERE id = ?`,
        Math.min(1, Math.max(0, input.progress)),
        input.duration_s ?? null,
        now,
        now,
        row.id,
      );
      return true;
    },

    /**
     * The job finished: the video is ready on `hls/<jobId>`; `retire` sends the
     * ready video of the same slot to the trash in the same transaction (its id,
     * or null). Null when the job is no longer current.
     */
    complete(
      ctx: CrmContext,
      input: CompleteJobInput,
      retire: (row: R, now: number) => string | null,
    ): { row: R; replaced_id: string | null } | null {
      const row = fenced(ctx, input.id, input.job_id);
      if (row === null) return null;
      const now = ctx.now();
      const replacedId = retire(row, now);
      ctx.db.run(
        `UPDATE ${table} SET status = 'ready', hls_prefix = ?, renditions = ?, duration_s = ?, width = ?,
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
      return { row: any(ctx, row.id), replaced_id: replacedId };
    },

    /**
     * The job ended without the video: `failed` when `final`, else back to
     * `queued` for another attempt. `counted: false` (shutdown of the container
     * during a rollout) gives the attempt back. False when the job is no longer
     * current.
     */
    fail(
      ctx: CrmContext,
      input: { id: string; job_id: string; error: string; final: boolean; counted: boolean },
    ): boolean {
      const row =
        fenced(ctx, input.id, input.job_id) ??
        (input.final ? neverStarted(ctx, input.id, input.job_id) : null);
      if (row === null) return false;
      const now = ctx.now();
      ctx.db.run(
        `UPDATE ${table} SET status = ?, error = ?, progress = NULL,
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
    },

    /** Ready or failed videos flagged with leftovers of earlier jobs (never one being processed). */
    staleHls(db: SqlDb, limit: number): StaleHlsVideo[] {
      return db.all<StaleHlsVideo>(
        `SELECT id, job_id, hls_prefix FROM ${table}
         WHERE deleted_at IS NULL AND status IN ('ready', 'failed') AND hls_stale = 1
         ORDER BY updated_at, id LIMIT ?`,
        limit,
      );
    },

    /** Clears the flag of the videos cleaned, unless a new job started on them meanwhile. */
    clearStaleHls(
      db: SqlDb,
      items: ReadonlyArray<{ id: string; job_id: string | null }>,
    ): { cleared: number } {
      let cleared = 0;
      for (const item of items) {
        cleared += db.all<{ id: string }>(
          `UPDATE ${table} SET hls_stale = 0
           WHERE id = ? AND job_id IS ? AND status IN ('ready', 'failed') AND hls_stale = 1 RETURNING id`,
          item.id,
          item.job_id,
        ).length;
      }
      return { cleared };
    },
  };
}

/** A live video whose earlier jobs may have left files outside `hls_prefix`. */
export interface StaleHlsVideo {
  id: string;
  job_id: string | null;
  /** `hls/<jobId>` of the ready video (kept), null for a failed one. */
  hls_prefix: string | null;
}
