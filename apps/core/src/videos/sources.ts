import type { CourseVideoRendition, VideoSource } from '@amable/api-types';
import { pendingVideoIds } from '../courses/videos';
import type { VideoKind } from '../courses/transcode/domains';
import {
  videoFileStore,
  type CompleteJobInput,
  type ReplacedVideo,
  type VideoFileRow,
} from '../courses/transcode/store';
import type { CrmContext } from '../crm/context';
import { CrmError, notFound } from '../crm/errors';
import { parseJson, toIso } from '../crm/util';
import { liveVideo } from './model';

/**
 * Versions of a video (`video_sources`, 0073): the first file and every
 * replacement. At most one live `ready` version (the one visitors watch) and
 * one live version in any other state. The bytes live on R2 under
 * `tenants/<tid>/videos/<versionId>/`; uploads, imports and processing are the
 * ones of the lesson videos (`../courses/transcode/store.ts`).
 */

export interface SourceRow extends VideoFileRow {
  video_id: string;
  retired_at: number | null;
}

export const sourceStore = videoFileStore<SourceRow>('video_sources', 'video version');

/** A version with its storage facts (REST layer and transcoding only, never in responses). */
export interface VideoSourceRecord extends VideoSource {
  video_id: string;
  source_key: string;
  hls_prefix: string | null;
  job_id: string | null;
  compute_s: number | null;
  deleted_at: string | null;
}

export function sourceRecord(row: SourceRow): VideoSourceRecord {
  return {
    id: row.id,
    video_id: row.video_id,
    status: row.status,
    source_filename: row.source_filename,
    source_size: row.source_size,
    source_container: row.source_container,
    duration_s: row.duration_s,
    width: row.width,
    height: row.height,
    renditions: parseJson<CourseVideoRendition[]>(row.renditions, []),
    poster_file: row.poster_file,
    progress: row.progress,
    attempts: row.attempts,
    error: row.error,
    created_at: toIso(row.created_at),
    ready_at: toIso(row.ready_at),
    source_key: row.source_key,
    hls_prefix: row.hls_prefix,
    job_id: row.job_id,
    compute_s: row.compute_s,
    deleted_at: toIso(row.deleted_at),
  };
}

/** What the API answers about a version. */
export function sourceView(record: VideoSourceRecord): VideoSource {
  const {
    video_id: _video,
    source_key: _key,
    hls_prefix: _prefix,
    job_id: _job,
    compute_s: _compute,
    deleted_at: _deleted,
    ...view
  } = record;
  return view;
}

/** The version visitors watch and the one still to become ready (or that failed). */
export function currentSources(
  ctx: CrmContext,
  videoId: string,
): { ready: SourceRow | null; pending: SourceRow | null } {
  const rows = ctx.db.all<SourceRow>(
    `SELECT * FROM video_sources WHERE video_id = ? AND deleted_at IS NULL`,
    videoId,
  );
  return {
    ready: rows.find((row) => row.status === 'ready') ?? null,
    pending: rows.find((row) => row.status !== 'ready') ?? null,
  };
}

function pendingSource(ctx: CrmContext, videoId: string): SourceRow {
  liveVideo(ctx, videoId);
  const { pending } = currentSources(ctx, videoId);
  if (pending === null) throw notFound('pending version of video', videoId);
  return pending;
}

/**
 * Records a new version: `uploading` until its parts are joined, `importing`
 * while the server downloads it. The version pending until now goes to the
 * trash; the ready one stays online until the new one is ready.
 */
function createUpload(
  ctx: CrmContext,
  input: {
    id: string;
    video_id: string;
    source_key: string;
    source_filename: string;
    source_size: number;
    importing?: boolean;
  },
): { source: VideoSourceRecord; replaced: ReplacedVideo | null } {
  liveVideo(ctx, input.video_id);
  const now = ctx.now();
  const replaced = sourceStore.clearPending(
    ctx,
    currentSources(ctx, input.video_id).pending ?? undefined,
    now,
  );
  ctx.db.run(
    `INSERT INTO video_sources (id, video_id, status, source_key, source_filename, source_size, created_by,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    input.video_id,
    input.importing === true ? 'importing' : 'uploading',
    input.source_key,
    input.source_filename,
    input.source_size,
    ctx.actor.id,
    now,
    now,
  );
  return { source: sourceRecord(sourceStore.any(ctx, input.id)), replaced };
}

/**
 * An upload cancelled or refused frees its place; an import that failed stays
 * the pending version, with the reason, until a new file is sent.
 */
function abortUpload(
  ctx: CrmContext,
  input: { id: string; error?: string },
): { id: string; deleted: true } {
  const result = sourceStore.abortUpload(ctx, input);
  if (input.error !== undefined) {
    ctx.db.run(`UPDATE video_sources SET deleted_at = NULL WHERE id = ?`, input.id);
  }
  return result;
}

/** Drops the version pending (in any state): the one watched stays. */
function deletePending(ctx: CrmContext, input: { video_id: string }): VideoSourceRecord {
  const row = pendingSource(ctx, input.video_id);
  sourceStore.stopImport(ctx, row, 'Import stopped: the version was deleted.');
  sourceStore.trash(ctx, row.id, ctx.now());
  return sourceRecord(row);
}

/** The version is ready: visitors get it from now on, the previous one is kept for who is watching it. */
function completeJob(
  ctx: CrmContext,
  input: CompleteJobInput,
): { video: VideoSourceRecord; replaced_id: string | null } | null {
  const done = sourceStore.complete(ctx, input, (row, now) => {
    const old = currentSources(ctx, row.video_id).ready;
    if (old === null) return null;
    ctx.db.run(
      `UPDATE video_sources SET deleted_at = ?, retired_at = ?, updated_at = ? WHERE id = ?`,
      now,
      now,
      now,
      old.id,
    );
    return old.id;
  });
  return done === null
    ? null
    : { video: sourceRecord(done.row), replaced_id: done.replaced_id };
}

/**
 * The video goes to the trash: what was waiting or processing ends `failed`
 * (back from the trash it can be processed again), what was still arriving is
 * dropped. Returns the version whose job must stop.
 */
export function stopPending(ctx: CrmContext, videoId: string): ReplacedVideo | null {
  const { pending } = currentSources(ctx, videoId);
  if (pending === null || pending.status === 'failed') return null;
  const now = ctx.now();
  if (pending.status === 'uploading' || pending.status === 'importing') {
    return sourceStore.clearPending(ctx, pending, now);
  }
  ctx.db.run(
    `UPDATE video_sources SET status = 'failed', error = ?, progress = NULL, updated_at = ? WHERE id = ?`,
    'Processing stopped: the video was deleted.',
    now,
    pending.id,
  );
  return { id: pending.id, status: pending.status, job_id: pending.job_id };
}

/**
 * Every video of the workspace waiting for or in processing, lessons included:
 * after a backup restore their jobs are queued again.
 */
export function pendingVideoJobs(ctx: CrmContext): Array<{ id: string; kind: VideoKind }> {
  return [
    ...pendingVideoIds(ctx).map((id) => ({ id, kind: 'course' as const })),
    ...sourceStore.pendingIds(ctx).map((id) => ({ id, kind: 'video' as const })),
  ];
}

export const videoSourceOps = {
  'videos.sources.get': (ctx: CrmContext, input: { id: string }): VideoSourceRecord =>
    sourceRecord(sourceStore.any(ctx, input.id)),
  'videos.sources.pending': (ctx: CrmContext, input: { video_id: string }): VideoSourceRecord =>
    sourceRecord(pendingSource(ctx, input.video_id)),
  /** The version watched, for the preview of the admins. */
  'videos.sources.ready': (ctx: CrmContext, input: { video_id: string }): VideoSourceRecord => {
    const { ready } = currentSources(ctx, input.video_id);
    if (ready === null) throw new CrmError('not_found', 'the video is not processed');
    return sourceRecord(ready);
  },
  'videos.sources.createUpload': createUpload,
  'videos.sources.deletePending': deletePending,
  'videos.sources.retry': (ctx: CrmContext, input: { video_id: string }): VideoSourceRecord =>
    sourceRecord(sourceStore.retry(ctx, pendingSource(ctx, input.video_id))),
  'videos.sources.uploaded': (
    ctx: CrmContext,
    input: { id: string; source_size: number; source_container: string },
  ): VideoSourceRecord => sourceRecord(sourceStore.uploaded(ctx, input)),
  'videos.sources.abortUpload': abortUpload,
  'videos.sources.importProgress': sourceStore.importProgress,
  'videos.sources.start': sourceStore.start,
  'videos.sources.fence': sourceStore.fence,
  'videos.sources.reserveFile': sourceStore.reserveFile,
  'videos.sources.heartbeat': sourceStore.heartbeat,
  'videos.sources.complete': completeJob,
  'videos.sources.fail': sourceStore.fail,
} as const;
