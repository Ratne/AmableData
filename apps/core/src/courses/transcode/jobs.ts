import type { VideoKind } from './domains';

/**
 * Transcoding queue on the installation D1 (`video_jobs`, migration 0024): the
 * source of truth of the scheduling for every workspace (one container
 * application per installation). A job is `queued` or `running`; a running job
 * holds a slot under a lease that its heartbeats move. A job is `failing` when
 * its video failed for good but the workspace could not record it yet: no slot,
 * never started again, the cron records the failure. Every statement is a
 * single conditional write, so concurrent dispatchers, the watchdog and the
 * gateway never step on each other: a job id that no longer matches changes
 * nothing.
 */

/** A running job without a heartbeat for this long is given up by the watchdog. */
export const VIDEO_JOB_LEASE_MS = 10 * 60 * 1000;
/** Attempts of one run of a video (a manual retry starts a new run). */
export const VIDEO_JOB_MAX_ATTEMPTS = 3;

export interface VideoJobRow {
  video_id: string;
  tenant_id: string;
  /** Lesson video or version of the videos module (0026). */
  kind: VideoKind;
  status: 'queued' | 'running' | 'failing';
  job_id: string | null;
  attempts: number;
  enqueued_at: number;
  started_at: number | null;
  lease_until: number | null;
  last_error: string | null;
}

/** Without `kind` a lesson video. */
interface VideoJobInput {
  tenantId: string;
  videoId: string;
  kind?: VideoKind;
  now: number;
}

/** Puts a video in the queue for a new run (new upload, retry, re-processing). */
export async function enqueueVideoJob(
  db: D1Database,
  input: VideoJobInput,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO video_jobs (video_id, tenant_id, kind, status, attempts, enqueued_at)
       VALUES (?, ?, ?, 'queued', 0, ?)
       ON CONFLICT (video_id) DO UPDATE SET tenant_id = excluded.tenant_id, kind = excluded.kind,
         status = 'queued', job_id = NULL, attempts = 0, enqueued_at = excluded.enqueued_at,
         started_at = NULL, lease_until = NULL, last_error = NULL`,
    )
    .bind(input.videoId, input.tenantId, input.kind ?? 'course', input.now)
    .run();
}

/** Queues a video unless it already has a job (a completion sent again keeps the running job). */
export async function ensureVideoJob(
  db: D1Database,
  input: VideoJobInput,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO video_jobs (video_id, tenant_id, kind, status, attempts, enqueued_at)
       VALUES (?, ?, ?, 'queued', 0, ?)`,
    )
    .bind(input.videoId, input.tenantId, input.kind ?? 'course', input.now)
    .run();
}

/**
 * Takes the oldest queued job if fewer than `concurrency` are running, in one
 * atomic UPDATE: two dispatchers can never fill more slots than there are.
 * Workspaces with fewer running jobs go first, so one workspace with many
 * videos does not hold every slot while others wait.
 */
export async function claimVideoJob(
  db: D1Database,
  input: { concurrency: number; jobId: string; now: number },
): Promise<VideoJobRow | null> {
  return db
    .prepare(
      `UPDATE video_jobs SET status = 'running', job_id = ?, attempts = attempts + 1, started_at = ?,
         lease_until = ?, last_error = NULL
       WHERE video_id = (
           SELECT q.video_id FROM video_jobs q WHERE q.status = 'queued'
           ORDER BY (SELECT COUNT(*) FROM video_jobs r WHERE r.status = 'running' AND r.tenant_id = q.tenant_id),
             q.enqueued_at, q.video_id
           LIMIT 1)
         AND status = 'queued'
         AND (SELECT COUNT(*) FROM video_jobs WHERE status = 'running') < ?
       RETURNING *`,
    )
    .bind(input.jobId, input.now, input.now + VIDEO_JOB_LEASE_MS, input.concurrency)
    .first<VideoJobRow>();
}

/** The job of a video in any state, else null. */
export async function videoJobOf(db: D1Database, videoId: string): Promise<VideoJobRow | null> {
  return db
    .prepare(`SELECT * FROM video_jobs WHERE video_id = ?`)
    .bind(videoId)
    .first<VideoJobRow>();
}

/** The job while `jobId` is its current running job, else null. */
export async function runningVideoJob(
  db: D1Database,
  videoId: string,
  jobId: string,
): Promise<VideoJobRow | null> {
  return db
    .prepare(`SELECT * FROM video_jobs WHERE video_id = ? AND job_id = ? AND status = 'running'`)
    .bind(videoId, jobId)
    .first<VideoJobRow>();
}

/** Heartbeat: the lease moves on; false when the job is no longer current. */
export async function extendVideoJob(
  db: D1Database,
  input: { videoId: string; jobId: string; now: number },
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE video_jobs SET lease_until = ? WHERE video_id = ? AND job_id = ? AND status = 'running'
       RETURNING video_id`,
    )
    .bind(input.now + VIDEO_JOB_LEASE_MS, input.videoId, input.jobId)
    .first<{ video_id: string }>();
  return row !== null;
}

/**
 * The running job goes back to the queue (same place in line) for another
 * attempt; `giveBack` returns the attempt it used (shutdown, tenant
 * unreachable). False when the job is no longer current.
 */
export async function requeueVideoJob(
  db: D1Database,
  input: { videoId: string; jobId: string; error: string; giveBack: boolean },
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE video_jobs SET status = 'queued', job_id = NULL, started_at = NULL, lease_until = NULL,
         last_error = ?, attempts = CASE WHEN ? = 1 THEN MAX(attempts - 1, 0) ELSE attempts END
       WHERE video_id = ? AND job_id = ? AND status = 'running'
       RETURNING video_id`,
    )
    .bind(input.error.slice(0, 2000), input.giveBack ? 1 : 0, input.videoId, input.jobId)
    .first<{ video_id: string }>();
  return row !== null;
}

/**
 * Removes the job of a video: with `jobId` only while that job is current
 * (end of a run, running or failing), without it whatever its state (video
 * deleted or replaced). Returns what was removed.
 */
export async function dropVideoJob(
  db: D1Database,
  videoId: string,
  jobId?: string,
): Promise<Pick<VideoJobRow, 'status' | 'job_id'> | null> {
  return jobId === undefined
    ? db
        .prepare(`DELETE FROM video_jobs WHERE video_id = ? RETURNING status, job_id`)
        .bind(videoId)
        .first()
    : db
        .prepare(
          `DELETE FROM video_jobs WHERE video_id = ? AND job_id = ? AND status IN ('running', 'failing')
           RETURNING status, job_id`,
        )
        .bind(videoId, jobId)
        .first();
}

/**
 * The running job failed for good but the workspace did not record it: it
 * leaves its slot and waits as `failing` for the cron to record the failure.
 */
export async function markVideoJobFailing(
  db: D1Database,
  input: { videoId: string; jobId: string; error: string },
): Promise<void> {
  await db
    .prepare(
      `UPDATE video_jobs SET status = 'failing', lease_until = NULL, last_error = ?
       WHERE video_id = ? AND job_id = ? AND status = 'running'`,
    )
    .bind(input.error.slice(0, 2000), input.videoId, input.jobId)
    .run();
}

/** Failures still to be recorded in their workspace. */
export async function failingVideoJobs(db: D1Database, limit: number): Promise<VideoJobRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM video_jobs WHERE status = 'failing' ORDER BY enqueued_at LIMIT ?`)
    .bind(limit)
    .all<VideoJobRow>();
  return results;
}

/** Running jobs whose lease ran out (no heartbeat for `VIDEO_JOB_LEASE_MS`). */
export async function expiredVideoJobs(
  db: D1Database,
  now: number,
  limit: number,
): Promise<VideoJobRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM video_jobs WHERE status = 'running' AND lease_until < ? ORDER BY lease_until LIMIT ?`,
    )
    .bind(now, limit)
    .all<VideoJobRow>();
  return results;
}
