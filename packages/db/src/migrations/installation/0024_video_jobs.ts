import type { Migration } from '../types';

/**
 * Transcoding queue of the lesson videos (plan: corsi M3, spec §1.4), shared by
 * every workspace of the installation (one container application). `status`
 * is `queued` or `running`; a running job holds a slot until it completes,
 * fails or its lease expires (watchdog of the 5-minute cron). `failing` (no
 * slot): failed for good, waiting for the cron to record it in a workspace
 * that could not be reached (`apps/core/src/courses/transcode/jobs.ts`). `job_id` changes
 * at every start: the transcode gateway answers 409 to any other job id. The
 * state shown to the admins stays in the tenant's `course_videos`.
 */
export const m0024VideoJobs: Migration = {
  id: 24,
  name: 'video_jobs',
  statements: [
    `CREATE TABLE video_jobs (
      video_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      status TEXT NOT NULL,
      job_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      enqueued_at INTEGER NOT NULL,
      started_at INTEGER,
      lease_until INTEGER,
      last_error TEXT
    )`,
    `CREATE INDEX video_jobs_status ON video_jobs (status, enqueued_at)`,
  ],
};
