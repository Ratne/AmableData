import { VIDEO_REPLACED_GRACE_MS } from '@amable/api-types';
import type { SqlDb } from '../crm/db/sql';
import { DAY_MS } from './model';
import { sourceStore } from './sources';

/**
 * Clean-up of the videos module (archive job, `../archive/scheduler.ts`): the
 * worker empties the storage folder of each version before its row is
 * forgotten, so a failed delete is tried again on the next pass.
 */

/** An upload never completed is given up (the storage drops its parts after the same time). */
const UPLOAD_MAX_MS = 7 * DAY_MS;
/** Messages, viewers and contact events are compared within a day: a few days cover late deliveries. */
const DEDUPE_MS = 4 * DAY_MS;
/** A browser not seen for this long is a new one. */
const VIEWER_MS = 400 * DAY_MS;
/** How often a browser still seen is written again. */
export const VIEWER_SEEN_MS = 30 * DAY_MS;
/** Videos forgotten per call, with their statistics. */
const VIDEOS_PER_CALL = 20;

/** Versions whose files can go: cancelled or replaced more than 48 hours ago, or of a video past its time in the trash. */
export function expiredSources(
  db: SqlDb,
  input: { before: number; now: number; limit: number },
): string[] {
  return db
    .all<{ id: string }>(
      `SELECT id FROM video_sources WHERE source_key <> '' AND (deleted_at < ?
         OR video_id IN (SELECT id FROM videos WHERE deleted_at < ?)) ORDER BY id LIMIT ?`,
      input.now - VIDEO_REPLACED_GRACE_MS,
      input.before,
      input.limit,
    )
    .map((row) => row.id);
}

/** The files of these versions are gone. A replaced version keeps its row: the statistics show when it happened. */
export function forgetSources(db: SqlDb, ids: readonly string[]): { forgotten: number } {
  for (const id of ids) {
    db.run(
      `UPDATE video_sources SET source_key = '', hls_prefix = NULL, poster_file = NULL
       WHERE id = ? AND retired_at IS NOT NULL`,
      id,
    );
    db.run(`DELETE FROM video_sources WHERE id = ? AND retired_at IS NULL`, id);
  }
  return { forgotten: ids.length };
}

/** Rows past their time; `more` asks for another call. */
export function purgeVideoRows(db: SqlDb, input: { before: number; now: number }): { more: boolean } {
  const { before, now } = input;
  const videos = db.all<{ id: string }>(
    `SELECT id FROM videos v WHERE deleted_at < ?
       AND NOT EXISTS (SELECT 1 FROM video_sources s WHERE s.video_id = v.id AND s.source_key <> '')
     ORDER BY deleted_at LIMIT ?`,
    before,
    VIDEOS_PER_CALL,
  );
  for (const { id } of videos) {
    for (const table of [
      'video_captions',
      'video_sources',
      'video_stats_daily',
      'video_retention_daily',
      'video_breakdown_daily',
      'video_viewers_daily',
      'video_contact_events',
    ]) {
      db.run(`DELETE FROM ${table} WHERE video_id = ?`, id);
    }
    db.run(
      `UPDATE video_galleries SET items = (SELECT json_group_array(json(value)) FROM json_each(items)
         WHERE value ->> 'video_id' <> ?) WHERE instr(items, ?) > 0`,
      id,
      id,
    );
    db.run(`DELETE FROM videos WHERE id = ?`, id);
  }
  db.run(
    `UPDATE video_sources SET status = 'failed', error = 'The upload was never completed.', updated_at = ?
     WHERE status = 'uploading' AND deleted_at IS NULL AND created_at < ?`,
    now,
    now - UPLOAD_MAX_MS,
  );
  const day = new Date(now - DEDUPE_MS).toISOString().slice(0, 10);
  db.run(`DELETE FROM video_batches WHERE created_at < ?`, now - DEDUPE_MS);
  db.run(`DELETE FROM video_viewers_daily WHERE day < ?`, day);
  db.run(`DELETE FROM video_contact_events WHERE day < ?`, day);
  db.run(`DELETE FROM video_viewers WHERE updated_at < ?`, now - VIEWER_MS);
  db.run(`DELETE FROM video_templates WHERE deleted_at < ?`, before);
  db.run(`DELETE FROM video_galleries WHERE deleted_at < ?`, before);
  return { more: videos.length === VIDEOS_PER_CALL };
}

export const staleVideoHls = sourceStore.staleHls;
export const clearStaleVideoHls = sourceStore.clearStaleHls;

/** Merge of two contacts: the browsers of the source are the target's from now on. */
export function mergeVideoViewers(db: SqlDb, targetId: string, sourceId: string): void {
  db.run(`UPDATE video_viewers SET contact_id = ? WHERE contact_id = ?`, targetId, sourceId);
  db.run(
    `UPDATE OR IGNORE video_contact_events SET contact_id = ? WHERE contact_id = ?`,
    targetId,
    sourceId,
  );
  db.run(`DELETE FROM video_contact_events WHERE contact_id = ?`, sourceId);
}

/** GDPR erasure: no browser leads to the contact any more (the daily totals hold nobody). */
export function eraseVideoViewers(db: SqlDb, contactId: string): void {
  db.run(`DELETE FROM video_viewers WHERE contact_id = ?`, contactId);
  db.run(`DELETE FROM video_contact_events WHERE contact_id = ?`, contactId);
}
