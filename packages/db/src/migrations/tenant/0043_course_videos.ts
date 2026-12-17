import type { Migration } from '../types';

/**
 * Courses module, lesson videos (plan: corsi M3, spec §1.3).
 *
 * One row per uploaded source. `locale` NULL is the course base language; a
 * lesson has at most one live `ready` video per locale (what students see)
 * and at most one live video in any other state per locale (the upload or the
 * substitute being processed). When a substitute becomes `ready` the old one
 * goes to the trash in the same transaction. `status` is validated by the app
 * (`uploading|queued|processing|ready|failed`), no CHECK so it can grow.
 *
 * Keys on R2 (bucket FILES): source `tenants/<tid>/courses/videos/<id>/source.<ext>`
 * (a re-processing row reuses the source key of the video it replaces), HLS
 * under `tenants/<tid>/courses/videos/<id>/hls/<jobId>/`; `hls_prefix` is
 * `hls/<jobId>` of the job that completed.
 *
 * Added to the spec columns: `hls_files` / `hls_bytes` count what the current
 * job uploaded (limits of the transcode gateway, reset at each start) and
 * `hls_stale` marks videos whose earlier jobs left files under other
 * `hls/<jobId>` prefixes, removed by the trash purge.
 */
export const t0043CourseVideos: Migration = {
  id: 43,
  name: 'course_videos',
  statements: [
    `CREATE TABLE course_videos (
      id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL REFERENCES course_lessons (id),
      locale TEXT,
      status TEXT NOT NULL DEFAULT 'uploading',
      source_key TEXT NOT NULL,
      source_filename TEXT NOT NULL,
      source_size INTEGER NOT NULL,
      source_container TEXT,
      duration_s REAL,
      width INTEGER,
      height INTEGER,
      renditions TEXT NOT NULL DEFAULT '[]',
      hls_prefix TEXT,
      poster_file TEXT,
      job_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      progress REAL,
      error TEXT,
      compute_s REAL,
      replaces_id TEXT,
      queued_at INTEGER,
      started_at INTEGER,
      ready_at INTEGER,
      heartbeat_at INTEGER,
      hls_files INTEGER NOT NULL DEFAULT 0,
      hls_bytes INTEGER NOT NULL DEFAULT 0,
      hls_stale INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE UNIQUE INDEX course_videos_ready_slot ON course_videos (lesson_id, COALESCE(locale, ''))
      WHERE deleted_at IS NULL AND status = 'ready'`,
    `CREATE UNIQUE INDEX course_videos_pending_slot ON course_videos (lesson_id, COALESCE(locale, ''))
      WHERE deleted_at IS NULL AND status <> 'ready'`,
    `CREATE INDEX course_videos_status ON course_videos (status, updated_at) WHERE deleted_at IS NULL`,
    // Children of a lesson, trash included (purge and foreign key checks, like 0042).
    `CREATE INDEX course_videos_lesson_all ON course_videos (lesson_id)`,
  ],
};
