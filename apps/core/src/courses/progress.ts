import type { SqlDb } from '../crm/db/sql';

/**
 * Student progress outside the portal ops (spec §1.6, §6): the denormalized
 * counters of the enrollments, the course percentage, and the rows in the
 * contact lifecycle (merge, erasure, access export). Plain SQL, no CRM
 * imports: `content.ts`, `purge.ts` and `portal/gdpr.ts` call these.
 *
 * Counters follow the live structure of the course: `completed_lessons`
 * counts completed lessons that are published and not in the trash (the
 * percentage and the completion use the same lessons, DC-9), `watched_s` the
 * time watched on lessons not in the trash. They change in the transaction of
 * the progress; a lesson published, unpublished, deleted or restored (alone
 * or with its module) shifts them for the contacts with progress on it; a
 * course or event deleted or restored rebuilds them in batches on the
 * TenantDb alarm (`course_recalc`, migration 0046). Nothing here reads or
 * writes every enrollment of a course in one request (M8, L5).
 */

/** A lesson that counts (alias `l`, module `m`): published, live, in a live module. */
const COUNTED_LESSON = `l.status = 'published' AND l.deleted_at IS NULL AND m.deleted_at IS NULL`;
const LIVE_LESSON = `l.deleted_at IS NULL AND m.deleted_at IS NULL`;

/** Published live lessons of a course: the denominator of the percentage. */
export function publishedLessonCount(db: SqlDb, courseId: string): number {
  return (
    db.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM course_lessons l JOIN course_modules m ON m.id = l.module_id
       WHERE m.course_id = ? AND ${COUNTED_LESSON}`,
      courseId,
    )[0]?.n ?? 0
  );
}

/** Whole percent, rounded down: 100 only when every published lesson is completed. */
export function progressPercent(completed: number, published: number): number {
  return published <= 0 ? 0 : Math.min(100, Math.floor((completed * 100) / published));
}

/** Enrollments of a course, one contact or the contacts after `after` (up to `last`, or to the end). */
type EnrollmentScope = { contactId: string } | { after: string; last: string | null };

function scopeSql(courseId: string, scope: EnrollmentScope): { where: string; params: string[] } {
  if ('contactId' in scope) {
    // Its own row through the primary key.
    return { where: 'contact_id = ? AND course_id = ?', params: [scope.contactId, courseId] };
  }
  return scope.last === null
    ? { where: 'course_id = ? AND contact_id > ?', params: [courseId, scope.after] }
    : {
        where: 'course_id = ? AND contact_id > ? AND contact_id <= ?',
        params: [courseId, scope.after, scope.last],
      };
}

/**
 * Recomputes the counters of enrollments of a course from their progress
 * rows, and their completion state: `completed_at` is set (kept when already
 * set) once every published lesson is completed, cleared otherwise. One
 * contact (its own progress, the student ops and the merge) or a batch of the
 * rebuild (`runCourseRecalc`), never a whole course in a request. Events are
 * not this function's business: only the student ops send them.
 */
function recomputeScope(db: SqlDb, courseId: string, now: number, scope: EnrollmentScope): void {
  const published = publishedLessonCount(db, courseId);
  const { where, params } = scopeSql(courseId, scope);
  const own = `p.contact_id = course_enrollments.contact_id AND p.course_id = course_enrollments.course_id`;
  db.run(
    `UPDATE course_enrollments SET
       completed_lessons = (SELECT COUNT(*) FROM course_progress p
         JOIN course_lessons l ON l.id = p.lesson_id JOIN course_modules m ON m.id = l.module_id
         WHERE ${own} AND p.completed_at IS NOT NULL AND ${COUNTED_LESSON}),
       watched_s = (SELECT COALESCE(SUM(p.watched_s), 0) FROM course_progress p
         JOIN course_lessons l ON l.id = p.lesson_id JOIN course_modules m ON m.id = l.module_id
         WHERE ${own} AND ${LIVE_LESSON})
     WHERE ${where}`,
    ...params,
  );
  const complete = `(? > 0 AND completed_lessons >= ?)`;
  db.run(
    `UPDATE course_enrollments SET completed_at = CASE WHEN ${complete} THEN COALESCE(completed_at, ?) ELSE NULL END
     WHERE ${where} AND (completed_at IS NOT NULL) <> ${complete}`,
    published,
    published,
    now,
    ...params,
    published,
    published,
  );
}

/** The counters and completion of one contact's enrollment in a course. */
export function recomputeEnrollments(
  db: SqlDb,
  courseId: string,
  now: number,
  contactId: string,
): void {
  recomputeScope(db, courseId, now, { contactId });
}

/**
 * Completion state of the enrollments of a course after its published lessons
 * changed: through the partial indexes of migration 0046 only the rows whose
 * state changes are read and written (completed and now short of the
 * published count, or not completed and now reaching it).
 */
function settleCompletion(db: SqlDb, courseId: string, now: number): void {
  const published = publishedLessonCount(db, courseId);
  db.run(
    `UPDATE course_enrollments INDEXED BY course_enrollments_done SET completed_at = NULL
     WHERE course_id = ? AND completed_at IS NOT NULL AND completed_lessons < ?`,
    courseId,
    published > 0 ? published : Number.MAX_SAFE_INTEGER,
  );
  if (published === 0) return;
  db.run(
    `UPDATE course_enrollments INDEXED BY course_enrollments_open SET completed_at = ?
     WHERE course_id = ? AND completed_at IS NULL AND completed_lessons >= ?`,
    now,
    courseId,
    published,
  );
}

/** What happened to lessons of one course, already applied to their rows. */
export type LessonChange = 'publish' | 'unpublish' | 'delete' | 'restore';

/**
 * Counters after lessons of a course were published, unpublished, deleted or
 * restored (one lesson, or the lessons of a module that moved with it):
 * set-based, only the enrollments of contacts with progress on those lessons
 * move (a completed lesson that counts, the time watched on live lessons),
 * then the completion state of the rows it changes. Never a recompute of the
 * whole course.
 */
export function shiftEnrollments(
  db: SqlDb,
  courseId: string,
  lessonIds: readonly string[],
  change: LessonChange,
  now: number,
): void {
  if (lessonIds.length > 0) {
    const sign = change === 'publish' || change === 'restore' ? 1 : -1;
    // Publish / unpublish: completions only. Delete / restore: completions of published lessons and time.
    const live = change === 'delete' || change === 'restore';
    db.run(
      `UPDATE course_enrollments SET
         completed_lessons = MAX(0, completed_lessons + ? * d.done),
         watched_s = MAX(0, watched_s + ? * d.watched)
       FROM (SELECT p.contact_id,
           SUM(CASE WHEN p.completed_at IS NOT NULL${live ? ` AND l.status = 'published'` : ''} THEN 1 ELSE 0 END) AS done,
           SUM(p.watched_s) AS watched
         FROM course_progress p JOIN course_lessons l ON l.id = p.lesson_id
         WHERE p.lesson_id IN (SELECT value FROM json_each(?))${live ? '' : ' AND p.completed_at IS NOT NULL'}
         GROUP BY p.contact_id) AS d
       WHERE course_enrollments.course_id = ? AND course_enrollments.contact_id = d.contact_id`,
      sign,
      live ? sign : 0,
      JSON.stringify(lessonIds),
      courseId,
    );
  }
  settleCompletion(db, courseId, now);
}

// ------------------------------------------------------ batched rebuilds

/** Enrollments a rebuild handles per step: one bounded transaction. */
const RECALC_BATCH = 1000;

/**
 * Courses whose enrollments are rebuilt by the TenantDb alarm, in batches of
 * contacts (`runCourseRecalc`): a course or event deleted or restored (every
 * lesson of the course moves), and with `stats` the report aggregates too (a
 * backup restored). Queued again, a rebuild starts over; the aggregates of a
 * rebuild start from nothing, the triggers leave its contacts to it.
 */
export function queueCourseRecalc(
  db: SqlDb,
  courseIds: readonly string[],
  now: number,
  stats = false,
): void {
  if (courseIds.length === 0) return;
  const ids = JSON.stringify(courseIds);
  db.run(
    `INSERT INTO course_recalc (course_id, after, stats, queued_at)
     SELECT value, '', ?, ? FROM json_each(?) WHERE true
     ON CONFLICT (course_id) DO UPDATE SET after = '', stats = MAX(stats, excluded.stats)`,
    stats ? 1 : 0,
    now,
    ids,
  );
  const rebuilt = `SELECT course_id FROM course_recalc WHERE stats = 1 AND course_id IN (SELECT value FROM json_each(?))`;
  db.run(`DELETE FROM course_lesson_stats WHERE course_id IN (${rebuilt})`, ids);
  db.run(`DELETE FROM course_stats WHERE course_id IN (${rebuilt})`, ids);
}

/** After a backup restore: every course, counters and aggregates (a restore may mix pages of different moments). */
export function queueAllCourseRecalcs(db: SqlDb, now: number): void {
  db.run(
    `INSERT INTO course_recalc (course_id, after, stats, queued_at) SELECT id, '', 1, ? FROM courses WHERE true
     ON CONFLICT (course_id) DO UPDATE SET after = '', stats = 1`,
    now,
  );
  db.run(`DELETE FROM course_lesson_stats`);
  db.run(`DELETE FROM course_stats`);
}

/** A rebuild is waiting (the alarm runs it). */
export function hasCourseRecalc(db: SqlDb): boolean {
  return db.all(`SELECT 1 FROM course_recalc LIMIT 1`).length > 0;
}

/** Aggregates of the contacts of a rebuild batch (live contacts only, like the triggers). */
function addStats(
  db: SqlDb,
  courseId: string,
  scope: { after: string; last: string | null },
): void {
  const range = scope.last === null ? '' : ' AND p.contact_id <= ?';
  const params =
    scope.last === null ? [courseId, scope.after] : [courseId, scope.after, scope.last];
  db.run(
    `INSERT INTO course_lesson_stats (lesson_id, course_id, started, completed, video_rows, watched_sum, ratio_sum)
     SELECT p.lesson_id, p.course_id, COUNT(*), SUM(p.completed_at IS NOT NULL),
       SUM(COALESCE(p.duration_s, 0) > 0),
       SUM(CASE WHEN p.duration_s > 0 THEN p.watched_s ELSE 0 END),
       SUM(CASE WHEN p.duration_s > 0 THEN MIN(1.0, p.max_position_s / p.duration_s) ELSE 0 END)
     FROM course_progress p JOIN crm_contacts c ON c.id = p.contact_id
     WHERE p.course_id = ? AND p.contact_id > ?${range} AND c.deleted_at IS NULL
     GROUP BY p.lesson_id
     ON CONFLICT (lesson_id) DO UPDATE SET started = started + excluded.started,
       completed = completed + excluded.completed, video_rows = video_rows + excluded.video_rows,
       watched_sum = watched_sum + excluded.watched_sum, ratio_sum = ratio_sum + excluded.ratio_sum`,
    ...params,
  );
  db.run(
    `INSERT INTO course_stats (course_id, students, completed)
     SELECT e.course_id, COUNT(*), SUM(e.completed_at IS NOT NULL)
     FROM course_enrollments e JOIN crm_contacts c ON c.id = e.contact_id
     WHERE e.course_id = ? AND e.contact_id > ?${range.replace('p.', 'e.')} AND c.deleted_at IS NULL
     GROUP BY e.course_id
     ON CONFLICT (course_id) DO UPDATE SET students = students + excluded.students,
       completed = completed + excluded.completed`,
    ...params,
  );
}

/**
 * Runs queued rebuilds for at most `limit` enrollments, oldest first, in
 * batches: each recomputes the counters of the next contacts of its course
 * (and adds their aggregates), then moves the cursor, in the same
 * transaction. `more` while anything is left (the alarm comes back).
 */
export function runCourseRecalc(db: SqlDb, limit: number, now: number): { more: boolean } {
  let budget = Math.max(1, Math.trunc(limit));
  while (budget > 0) {
    const job = db.all<{ course_id: string; after: string; stats: number }>(
      `SELECT course_id, after, stats FROM course_recalc ORDER BY queued_at, course_id LIMIT 1`,
    )[0];
    if (job === undefined) return { more: false };
    const take = Math.min(RECALC_BATCH, budget);
    const ids = db.all<{ contact_id: string }>(
      `SELECT contact_id FROM course_enrollments WHERE course_id = ? AND contact_id > ?
       ORDER BY contact_id LIMIT ?`,
      job.course_id,
      job.after,
      take,
    );
    // A short batch is the last one: it also takes the rows past the last enrollment.
    const last = ids.length === take ? (ids[take - 1]?.contact_id ?? null) : null;
    db.transaction(() => {
      recomputeScope(db, job.course_id, now, { after: job.after, last });
      if (job.stats === 1) addStats(db, job.course_id, { after: job.after, last });
      if (last === null) db.run(`DELETE FROM course_recalc WHERE course_id = ?`, job.course_id);
      else db.run(`UPDATE course_recalc SET after = ? WHERE course_id = ?`, last, job.course_id);
    });
    budget -= Math.max(ids.length, 1);
  }
  return { more: hasCourseRecalc(db) };
}

// ------------------------------------------------------------ portal reads

/** The player resumes past this position, unless the lesson was almost over. */
const RESUME_MIN_S = 10;
const RESUME_MAX_RATIO = 0.95;

/** Where the player starts again (spec §6): the last position if > 10 s and < 95%, else null. */
export function resumeAt(lastPositionS: number, durationS: number | null): number | null {
  if (lastPositionS <= RESUME_MIN_S) return null;
  if (durationS !== null && durationS > 0 && lastPositionS >= durationS * RESUME_MAX_RATIO) {
    return null;
  }
  return lastPositionS;
}

export interface ProgressRow {
  contact_id: string;
  lesson_id: string;
  course_id: string;
  video_id: string | null;
  last_position_s: number;
  max_position_s: number;
  watched_s: number;
  duration_s: number | null;
  last_tick_at: number | null;
  completed_at: number | null;
  completed_by: string | null;
  completed_event_at: number | null;
  started_at: number;
  updated_at: number;
}

export function progressRow(db: SqlDb, contactId: string, lessonId: string): ProgressRow | null {
  return (
    db.all<ProgressRow>(
      `SELECT * FROM course_progress WHERE contact_id = ? AND lesson_id = ?`,
      contactId,
      lessonId,
    )[0] ?? null
  );
}

/** Lessons of a course the contact started, with their completion. */
export function lessonStatesOf(
  db: SqlDb,
  contactId: string,
  courseId: string,
): Map<string, { completed: boolean }> {
  return new Map(
    db
      .all<{ lesson_id: string; completed_at: number | null }>(
        `SELECT lesson_id, completed_at FROM course_progress WHERE course_id = ? AND contact_id = ?`,
        courseId,
        contactId,
      )
      .map((r) => [r.lesson_id, { completed: r.completed_at !== null }]),
  );
}

/** `completed_lessons` of the contact's enrollments in these courses (none: absent). */
export function completedLessonsOf(
  db: SqlDb,
  contactId: string,
  courseIds: readonly string[],
): Map<string, number> {
  if (courseIds.length === 0) return new Map();
  return new Map(
    db
      .all<{ course_id: string; completed_lessons: number }>(
        `SELECT course_id, completed_lessons FROM course_enrollments
         WHERE contact_id = ? AND course_id IN (SELECT value FROM json_each(?))`,
        contactId,
        JSON.stringify(courseIds),
      )
      .map((r) => [r.course_id, r.completed_lessons]),
  );
}

// ------------------------------------------------------- contact lifecycle

/** GDPR erasure: no progress is kept. */
export function eraseProgressOf(db: SqlDb, contactId: string): void {
  db.run(`DELETE FROM course_progress WHERE contact_id = ?`, contactId);
  db.run(`DELETE FROM course_enrollments WHERE contact_id = ?`, contactId);
}

/**
 * Merge: the source's progress and enrollments move to the target. A lesson or
 * course both have becomes one row: the time watched of both, a completion of
 * either (with its sent event: the same person gets no second
 * `course.lesson_completed` or `course.completed`), the earliest start, and
 * the video positions of the newest tick (the furthest of both on the same
 * video). The source's rows are deleted and the target's counters of those
 * courses recomputed.
 */
export function mergeProgress(db: SqlDb, targetId: string, sourceId: string, now: number): void {
  const courses = db.all<{ course_id: string }>(
    `SELECT course_id FROM course_enrollments WHERE contact_id = ?
     UNION SELECT course_id FROM course_progress WHERE contact_id = ?`,
    sourceId,
    sourceId,
  );
  // In DO UPDATE, bare columns are the target's row and `excluded.` the source's.
  const newer = `COALESCE(excluded.last_tick_at, 0) > COALESCE(last_tick_at, 0)`;
  const fromNewer = (column: string) =>
    `${column} = CASE WHEN ${newer} THEN excluded.${column} ELSE ${column} END`;
  db.run(
    `INSERT INTO course_progress (contact_id, lesson_id, course_id, video_id, last_position_s,
       max_position_s, watched_s, duration_s, last_tick_at, completed_at, completed_by, completed_event_at,
       started_at, updated_at)
     SELECT ?, lesson_id, course_id, video_id, last_position_s, max_position_s, watched_s, duration_s,
       last_tick_at, completed_at, completed_by, completed_event_at, started_at, updated_at
     FROM course_progress WHERE contact_id = ?
     ON CONFLICT (contact_id, lesson_id) DO UPDATE SET
       max_position_s = CASE WHEN excluded.video_id IS video_id
         THEN MAX(max_position_s, excluded.max_position_s)
         WHEN ${newer} THEN excluded.max_position_s ELSE max_position_s END,
       ${fromNewer('video_id')}, ${fromNewer('last_position_s')}, ${fromNewer('duration_s')},
       ${fromNewer('last_tick_at')},
       watched_s = watched_s + excluded.watched_s,
       completed_by = CASE WHEN completed_at IS NULL AND excluded.completed_at IS NOT NULL
         THEN excluded.completed_by ELSE COALESCE(completed_by, excluded.completed_by) END,
       completed_at = COALESCE(completed_at, excluded.completed_at),
       completed_event_at = COALESCE(completed_event_at, excluded.completed_event_at),
       started_at = MIN(started_at, excluded.started_at),
       updated_at = MAX(updated_at, excluded.updated_at)`,
    targetId,
    sourceId,
  );
  db.run(
    `INSERT INTO course_enrollments (contact_id, course_id, started_at, completed_at,
       completed_event_at, last_activity_at, completed_lessons, watched_s)
     SELECT ?, course_id, started_at, completed_at, completed_event_at, last_activity_at,
       completed_lessons, watched_s
     FROM course_enrollments WHERE contact_id = ?
     ON CONFLICT (contact_id, course_id) DO UPDATE SET
       started_at = MIN(started_at, excluded.started_at),
       completed_at = COALESCE(completed_at, excluded.completed_at),
       completed_event_at = COALESCE(completed_event_at, excluded.completed_event_at),
       last_activity_at = MAX(last_activity_at, excluded.last_activity_at)`,
    targetId,
    sourceId,
  );
  eraseProgressOf(db, sourceId);
  for (const course of courses) recomputeEnrollments(db, course.course_id, now, targetId);
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** Right of access: enrollments and per-lesson progress of a contact, with titles. */
export function progressDataOf(db: SqlDb, contactId: string) {
  const enrollments = db.all<{
    course_id: string;
    course_title: string | null;
    started_at: number;
    completed_at: number | null;
    last_activity_at: number;
    completed_lessons: number;
    watched_s: number;
  }>(
    `SELECT e.course_id, c.title AS course_title, e.started_at, e.completed_at, e.last_activity_at,
       e.completed_lessons, e.watched_s
     FROM course_enrollments e LEFT JOIN courses c ON c.id = e.course_id
     WHERE e.contact_id = ? ORDER BY e.started_at, e.course_id`,
    contactId,
  );
  const lessons = db.all<{
    course_id: string;
    lesson_id: string;
    lesson_title: string | null;
    last_position_s: number;
    max_position_s: number;
    watched_s: number;
    duration_s: number | null;
    completed_at: number | null;
    completed_by: string | null;
    started_at: number;
    updated_at: number;
  }>(
    `SELECT p.course_id, p.lesson_id, l.title AS lesson_title, p.last_position_s, p.max_position_s,
       p.watched_s, p.duration_s, p.completed_at, p.completed_by, p.started_at, p.updated_at
     FROM course_progress p LEFT JOIN course_lessons l ON l.id = p.lesson_id
     WHERE p.contact_id = ? ORDER BY p.started_at, p.lesson_id`,
    contactId,
  );
  return {
    enrollments: enrollments.map((e) => ({
      ...e,
      started_at: iso(e.started_at),
      completed_at: iso(e.completed_at),
      last_activity_at: iso(e.last_activity_at),
    })),
    lessons: lessons.map((p) => ({
      ...p,
      // `undone` is internal (an undo that the player must not redo): not a completion.
      completed_by: p.completed_at === null ? null : p.completed_by,
      completed_at: iso(p.completed_at),
      started_at: iso(p.started_at),
      updated_at: iso(p.updated_at),
    })),
  };
}
