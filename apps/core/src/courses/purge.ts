import type { SqlDb } from '../crm/db/sql';

/**
 * Purge of the courses trash (archive job, `apps/core/src/archive/scheduler.ts`):
 * rows deleted more than 30 days ago leave the TenantDb, leaves first so the
 * foreign keys always hold (files, videos, lessons, modules, courses, events).
 * A level is purged only once nothing references it any more; the worker
 * deletes the R2 objects of a batch before forgetting its rows, so a failed
 * delete is tried again on the next pass. Access rules and translations are
 * polymorphic (no foreign key) and go with their entity.
 *
 * Videos: the worker empties the `hls/` folder of each video (every job) and
 * deletes the source unless a video not yet due still uses it (re-processing
 * reuses the source of the video it replaces). Live videos whose earlier jobs
 * left files under other `hls/<jobId>` prefixes are flagged (`hls_stale`) and
 * cleaned in the same pass once they are ready or failed.
 */

export const COURSE_PURGE_KINDS = ['file', 'video', 'lesson', 'module', 'course', 'event'] as const;
export type CoursePurgeKind = (typeof COURSE_PURGE_KINDS)[number];

interface Level {
  kind: CoursePurgeKind;
  table: string;
  /** Rows referencing this level: it is purged only when none is left. */
  children: ReadonlyArray<{ table: string; fk: string }>;
  /** `entity_kind` of its access rules and translations. */
  entity: 'event' | 'course' | 'module' | 'lesson' | null;
  /** SQL of the single R2 key to delete with a row (`? = before`), if any. */
  key: string | null;
}

/** The source of a video, unless another video that is not due uses it too. */
const VIDEO_SOURCE_KEY = `CASE WHEN EXISTS (SELECT 1 FROM course_videos o WHERE o.source_key = course_videos.source_key
  AND o.id <> course_videos.id AND (o.deleted_at IS NULL OR o.deleted_at >= ?)) THEN NULL ELSE source_key END`;

// Leaves first. Progress rows go with their lesson and course (`forgetCourseItems`, bounded per call).
const LEVELS: readonly Level[] = [
  { kind: 'file', table: 'course_lesson_files', children: [], entity: null, key: 'r2_key' },
  { kind: 'video', table: 'course_videos', children: [], entity: null, key: VIDEO_SOURCE_KEY },
  {
    kind: 'lesson',
    table: 'course_lessons',
    children: [
      { table: 'course_lesson_files', fk: 'lesson_id' },
      { table: 'course_videos', fk: 'lesson_id' },
    ],
    entity: 'lesson',
    key: null,
  },
  {
    kind: 'module',
    table: 'course_modules',
    children: [{ table: 'course_lessons', fk: 'module_id' }],
    entity: 'module',
    key: null,
  },
  {
    kind: 'course',
    table: 'courses',
    children: [{ table: 'course_modules', fk: 'course_id' }],
    entity: 'course',
    key: null,
  },
  {
    kind: 'event',
    table: 'course_events',
    children: [{ table: 'courses', fk: 'event_id' }],
    entity: 'event',
    key: null,
  },
];

const unreferenced = (level: Level): string =>
  level.children
    .map(
      (child) =>
        ` AND NOT EXISTS (SELECT 1 FROM ${child.table} c WHERE c.${child.fk} = ${level.table}.id)`,
    )
    .join('');

export interface ExpiredCourseItems {
  /** Level of the batch (null when nothing is due). */
  kind: CoursePurgeKind | null;
  /** `r2_key` of files, source of videos when no longer used, null for the other levels. */
  items: Array<{ id: string; r2_key: string | null }>;
}

/** The next batch to purge: rows of the deepest level that are due and no longer referenced. */
export function expiredCourseItems(db: SqlDb, before: number, limit: number): ExpiredCourseItems {
  for (const level of LEVELS) {
    const items = db.all<{ id: string; r2_key: string | null }>(
      `SELECT id, ${level.key ?? 'NULL'} AS r2_key FROM ${level.table}
       WHERE deleted_at < ?${unreferenced(level)} ORDER BY deleted_at, id LIMIT ?`,
      ...(level.key === VIDEO_SOURCE_KEY ? [before] : []),
      before,
      limit,
    );
    if (items.length > 0) return { kind: level.kind, items };
  }
  return { kind: null, items: [] };
}

/** Progress and enrollment rows a purge call deletes at most: a large course leaves over several calls (L5). */
export const COURSE_PURGE_STUDENT_ROWS = 5000;

/**
 * Deletes up to `limit` student rows of a lesson (progress) or a course
 * (progress, then enrollments); the number deleted, and whether any is left.
 */
function dropStudentRows(
  db: SqlDb,
  kind: 'lesson' | 'course',
  id: string,
  limit: number,
): { dropped: number; left: boolean } {
  const tables =
    kind === 'lesson'
      ? [{ table: 'course_progress', column: 'lesson_id' }]
      : [
          { table: 'course_progress', column: 'course_id' },
          { table: 'course_enrollments', column: 'course_id' },
        ];
  let dropped = 0;
  for (const { table, column } of tables) {
    const take = limit - dropped;
    if (take > 0) {
      dropped += db.all(
        `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} = ? LIMIT ?) RETURNING 1`,
        id,
        take,
      ).length;
    }
    if (db.all(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`, id).length > 0) {
      return { dropped, left: true };
    }
  }
  return { dropped, left: false };
}

/**
 * Deletes the rows of a batch (checked again: still due, still unreferenced)
 * with their rules, translations and student rows. Student rows go first and
 * at most `COURSE_PURGE_STUDENT_ROWS` per call: a lesson or course with more
 * stays (still due) and `more` asks for another call, which resumes there.
 */
export function forgetCourseItems(
  db: SqlDb,
  kind: CoursePurgeKind,
  ids: readonly string[],
  before: number,
): { deleted: number; more: boolean } {
  const level = LEVELS.find((l) => l.kind === kind);
  if (level === undefined) return { deleted: 0, more: false };
  let deleted = 0;
  let budget = COURSE_PURGE_STUDENT_ROWS;
  for (const id of ids) {
    const due = db.all(
      `SELECT 1 FROM ${level.table} WHERE id = ? AND deleted_at < ?${unreferenced(level)}`,
      id,
      before,
    );
    if (due.length === 0) continue;
    // Student progress has no foreign key: it goes with its lesson, enrollments with their course.
    if (kind === 'lesson' || kind === 'course') {
      const students = dropStudentRows(db, kind, id, budget);
      budget -= students.dropped;
      if (students.left) return { deleted, more: true };
    }
    db.run(`DELETE FROM ${level.table} WHERE id = ?`, id);
    deleted += 1;
    if (kind === 'lesson') db.run(`DELETE FROM course_lesson_stats WHERE lesson_id = ?`, id);
    if (kind === 'course') {
      db.run(`DELETE FROM course_lesson_stats WHERE course_id = ?`, id);
      db.run(`DELETE FROM course_stats WHERE course_id = ?`, id);
      db.run(`DELETE FROM course_recalc WHERE course_id = ?`, id);
    }
    if (level.entity === null) continue;
    db.run(
      `DELETE FROM course_access_tags WHERE entity_kind = ? AND entity_id = ?`,
      level.entity,
      id,
    );
    db.run(
      `DELETE FROM course_translations WHERE entity_kind = ? AND entity_id = ?`,
      level.entity,
      id,
    );
  }
  return { deleted, more: false };
}

/** A live video whose earlier jobs may have left files outside `hls_prefix`. */
export interface StaleHlsVideo {
  id: string;
  job_id: string | null;
  /** `hls/<jobId>` of the ready video (kept), null for a failed one. */
  hls_prefix: string | null;
}

/** Ready or failed videos flagged with leftovers of earlier jobs (never one being processed). */
export function staleHlsVideos(db: SqlDb, limit: number): StaleHlsVideo[] {
  return db.all<StaleHlsVideo>(
    `SELECT id, job_id, hls_prefix FROM course_videos
     WHERE deleted_at IS NULL AND status IN ('ready', 'failed') AND hls_stale = 1
     ORDER BY updated_at, id LIMIT ?`,
    limit,
  );
}

/** Clears the flag of the videos cleaned, unless a new job started on them meanwhile. */
export function clearStaleHls(
  db: SqlDb,
  items: ReadonlyArray<{ id: string; job_id: string | null }>,
): { cleared: number } {
  let cleared = 0;
  for (const item of items) {
    cleared += db.all<{ id: string }>(
      `UPDATE course_videos SET hls_stale = 0
       WHERE id = ? AND job_id IS ? AND status IN ('ready', 'failed') AND hls_stale = 1 RETURNING id`,
      item.id,
      item.job_id,
    ).length;
  }
  return { cleared };
}
