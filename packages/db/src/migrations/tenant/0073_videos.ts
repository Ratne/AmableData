import type { Migration } from '../types';

/**
 * Videos module: videos with a permanent embed code, the versions of their
 * file, captions, player templates, galleries and daily statistics.
 *
 * `video_sources` has the columns of `course_videos` (0043), so the same
 * processing code writes both (`apps/core/src/courses/transcode/store.ts`).
 * A video has at most one live `ready` version (the one watched) and one live
 * version in any other state. A replaced version goes to the trash with
 * `retired_at`: who is watching it has 48 hours to finish.
 *
 * Statistics are daily totals (UTC), never one row per event:
 * `video_batches` remembers the messages already counted, `video_viewers_daily`
 * the viewers of a day (capped), `video_viewers` which contact a browser is.
 * The tables written at every message have no second index: each one is one
 * more row written; the daily clean-up reads them whole.
 */
export const t0073Videos: Migration = {
  id: 73,
  name: 'videos',
  statements: [
    `CREATE TABLE video_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE videos (
      id TEXT PRIMARY KEY,
      embed_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      folder_id TEXT,
      definition TEXT NOT NULL,
      template_id TEXT,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE INDEX videos_created ON videos (created_at) WHERE deleted_at IS NULL`,
    `CREATE INDEX videos_folder ON videos (folder_id) WHERE deleted_at IS NULL`,
    `CREATE INDEX videos_trash ON videos (deleted_at) WHERE deleted_at IS NOT NULL`,
    `CREATE TABLE video_sources (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL REFERENCES videos (id),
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
      queued_at INTEGER,
      started_at INTEGER,
      ready_at INTEGER,
      heartbeat_at INTEGER,
      hls_files INTEGER NOT NULL DEFAULT 0,
      hls_bytes INTEGER NOT NULL DEFAULT 0,
      hls_stale INTEGER NOT NULL DEFAULT 0,
      retired_at INTEGER,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE UNIQUE INDEX video_sources_ready_slot ON video_sources (video_id)
      WHERE deleted_at IS NULL AND status = 'ready'`,
    `CREATE UNIQUE INDEX video_sources_pending_slot ON video_sources (video_id)
      WHERE deleted_at IS NULL AND status <> 'ready'`,
    `CREATE INDEX video_sources_status ON video_sources (status, updated_at) WHERE deleted_at IS NULL`,
    `CREATE INDEX video_sources_video_all ON video_sources (video_id)`,
    `CREATE INDEX video_sources_trash ON video_sources (deleted_at) WHERE deleted_at IS NOT NULL`,
    `CREATE TABLE video_captions (
      video_id TEXT NOT NULL REFERENCES videos (id),
      locale TEXT NOT NULL,
      label TEXT NOT NULL,
      vtt TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (video_id, locale)
    )`,
    `CREATE TABLE video_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      settings TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE TABLE video_galleries (
      id TEXT PRIMARY KEY,
      embed_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      layout TEXT NOT NULL,
      items TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )`,
    `CREATE TABLE video_stats_daily (
      video_id TEXT NOT NULL,
      day TEXT NOT NULL,
      loads INTEGER NOT NULL DEFAULT 0,
      previews INTEGER NOT NULL DEFAULT 0,
      plays INTEGER NOT NULL DEFAULT 0,
      completes INTEGER NOT NULL DEFAULT 0,
      watched_s REAL NOT NULL DEFAULT 0,
      muted_s REAL NOT NULL DEFAULT 0,
      viewers INTEGER NOT NULL DEFAULT 0,
      returning_viewers INTEGER NOT NULL DEFAULT 0,
      viewers_capped INTEGER NOT NULL DEFAULT 0,
      events INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (video_id, day)
    ) WITHOUT ROWID`,
    `CREATE TABLE video_retention_daily (
      source_id TEXT NOT NULL,
      day TEXT NOT NULL,
      video_id TEXT NOT NULL,
      steps TEXT NOT NULL,
      muted_steps TEXT NOT NULL,
      PRIMARY KEY (source_id, day)
    ) WITHOUT ROWID`,
    `CREATE INDEX video_retention_video ON video_retention_daily (video_id, day)`,
    // `kind`: domain, device (plays), cta (views in `n`, clicks), moment.
    `CREATE TABLE video_breakdown_daily (
      video_id TEXT NOT NULL,
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      value TEXT NOT NULL,
      n INTEGER NOT NULL DEFAULT 0,
      clicks INTEGER NOT NULL DEFAULT 0,
      click_s REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (video_id, day, kind, value)
    ) WITHOUT ROWID`,
    `CREATE TABLE video_viewers_daily (
      video_id TEXT NOT NULL,
      day TEXT NOT NULL,
      viewer TEXT NOT NULL,
      PRIMARY KEY (video_id, day, viewer)
    ) WITHOUT ROWID`,
    `CREATE TABLE video_batches (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    // Contact behind a browser: `verified` 1 from a signed link or a form, 0 from the address in the URL.
    `CREATE TABLE video_viewers (
      viewer TEXT PRIMARY KEY,
      contact_id TEXT NOT NULL,
      verified INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE INDEX video_viewers_contact ON video_viewers (contact_id)`,
    // Events already recorded on a contact: at most once a day each.
    `CREATE TABLE video_contact_events (
      contact_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL,
      day TEXT NOT NULL,
      PRIMARY KEY (contact_id, video_id, kind, detail, day)
    ) WITHOUT ROWID`,
  ],
};
