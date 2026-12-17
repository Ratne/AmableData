import type { Migration } from '../types';

/**
 * Courses module, large courses (plan: corsi M8, L5): nothing proportional to
 * the students of a course runs in a request.
 *
 * - `course_lesson_stats` / `course_stats`: the aggregates of the per-lesson
 *   report (started, completed, rows with a video length, sum of the time
 *   watched and of the furthest point over the length on those rows) and the
 *   course totals (students, completed), over contacts not in the trash.
 *   Triggers keep them: every write of `course_progress` and
 *   `course_enrollments` (ticks, completions, merge, erasure, purge, counter
 *   updates) and every move of a contact in or out of the trash. The report
 *   reads one row per lesson.
 * - `course_recalc`: courses whose counters (and with `stats = 1` also the
 *   aggregates) are rebuilt in batches by the TenantDb alarm, contact by
 *   contact from `after`: a course or event deleted or restored, a backup
 *   restored. While a rebuild of the aggregates runs, the triggers count only
 *   the contacts it already passed (`contact_id <= after`); the rebuild adds
 *   the others.
 * - Indexes: enrollments of a course in contact order (the rebuild), and the
 *   completed / not completed enrollments by count (partial): the completion
 *   state after a lesson change touches only the rows that change.
 *
 * The aggregates of the existing progress are filled here once.
 */

/** Live contact and not left to a running rebuild (`X` = NEW or OLD). */
const counted = (x: 'NEW' | 'OLD') =>
  `EXISTS (SELECT 1 FROM crm_contacts c WHERE c.id = ${x}.contact_id AND c.deleted_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM course_recalc r WHERE r.course_id = ${x}.course_id AND r.stats = 1
     AND ${x}.contact_id > r.after)`;

/** What a progress row adds to its lesson (`X` = NEW or OLD, or a table alias). */
const done = (x: string) => `(${x}.completed_at IS NOT NULL)`;
const video = (x: string) => `(COALESCE(${x}.duration_s, 0) > 0)`;
const watched = (x: string) => `(CASE WHEN ${x}.duration_s > 0 THEN ${x}.watched_s ELSE 0 END)`;
const ratio = (x: string) =>
  `(CASE WHEN ${x}.duration_s > 0 THEN MIN(1.0, ${x}.max_position_s / ${x}.duration_s) ELSE 0 END)`;

const ADD_LESSON = `ON CONFLICT (lesson_id) DO UPDATE SET started = started + excluded.started,
  completed = completed + excluded.completed, video_rows = video_rows + excluded.video_rows,
  watched_sum = watched_sum + excluded.watched_sum, ratio_sum = ratio_sum + excluded.ratio_sum`;
const ADD_COURSE = `ON CONFLICT (course_id) DO UPDATE SET students = students + excluded.students,
  completed = completed + excluded.completed`;
const LESSON_COLUMNS = `course_lesson_stats (lesson_id, course_id, started, completed, video_rows, watched_sum, ratio_sum)`;

/** One progress row in (+1) or out (-1) of the aggregates of its lesson. */
const lessonRow = (x: 'NEW' | 'OLD', sign: 1 | -1) =>
  `INSERT INTO ${LESSON_COLUMNS} VALUES (${x}.lesson_id, ${x}.course_id, ${sign}, ${sign} * ${done(x)},
     ${sign} * ${video(x)}, ${sign} * ${watched(x)}, ${sign} * ${ratio(x)}) ${ADD_LESSON};`;

/** One enrollment in (+1) or out (-1) of the totals of its course. */
const courseRow = (x: 'NEW' | 'OLD', sign: 1 | -1) =>
  `INSERT INTO course_stats (course_id, students, completed) VALUES (${x}.course_id, ${sign}, ${sign} * ${done(x)})
   ${ADD_COURSE};`;

/** Every row of the contact in (+1, restored) or out (-1, moved to the trash). */
const contactSign = `(CASE WHEN NEW.deleted_at IS NULL THEN 1 ELSE -1 END)`;
const notRebuilt = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM course_recalc r WHERE r.course_id = ${alias}.course_id AND r.stats = 1
     AND ${alias}.contact_id > r.after)`;

export const t0046CourseStats: Migration = {
  id: 46,
  name: 'course_stats',
  statements: [
    `CREATE TABLE course_lesson_stats (
      lesson_id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL,
      started INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      video_rows INTEGER NOT NULL DEFAULT 0,
      watched_sum REAL NOT NULL DEFAULT 0,
      ratio_sum REAL NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX course_lesson_stats_course ON course_lesson_stats (course_id)`,
    `CREATE TABLE course_stats (
      course_id TEXT PRIMARY KEY,
      students INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE course_recalc (
      course_id TEXT PRIMARY KEY,
      after TEXT NOT NULL DEFAULT '',
      stats INTEGER NOT NULL DEFAULT 0,
      queued_at INTEGER NOT NULL
    )`,
    `CREATE INDEX course_enrollments_course ON course_enrollments (course_id, contact_id)`,
    `CREATE INDEX course_enrollments_done ON course_enrollments (course_id, completed_lessons)
       WHERE completed_at IS NOT NULL`,
    `CREATE INDEX course_enrollments_open ON course_enrollments (course_id, completed_lessons)
       WHERE completed_at IS NULL`,
    `INSERT INTO ${LESSON_COLUMNS}
     SELECT p.lesson_id, p.course_id, COUNT(*), SUM(${done('p')}), SUM(${video('p')}), SUM(${watched('p')}),
       SUM(${ratio('p')})
     FROM course_progress p JOIN crm_contacts c ON c.id = p.contact_id
     WHERE c.deleted_at IS NULL GROUP BY p.lesson_id`,
    `INSERT INTO course_stats (course_id, students, completed)
     SELECT e.course_id, COUNT(*), SUM(${done('e')})
     FROM course_enrollments e JOIN crm_contacts c ON c.id = e.contact_id
     WHERE c.deleted_at IS NULL GROUP BY e.course_id`,
    `CREATE TRIGGER course_progress_stats_insert AFTER INSERT ON course_progress
     WHEN ${counted('NEW')}
     BEGIN ${lessonRow('NEW', 1)} END`,
    `CREATE TRIGGER course_progress_stats_delete AFTER DELETE ON course_progress
     WHEN ${counted('OLD')}
     BEGIN ${lessonRow('OLD', -1)} END`,
    `CREATE TRIGGER course_progress_stats_update
     AFTER UPDATE OF completed_at, watched_s, max_position_s, duration_s ON course_progress
     WHEN ${counted('NEW')}
     BEGIN ${lessonRow('OLD', -1)} ${lessonRow('NEW', 1)} END`,
    `CREATE TRIGGER course_enrollments_stats_insert AFTER INSERT ON course_enrollments
     WHEN ${counted('NEW')}
     BEGIN ${courseRow('NEW', 1)} END`,
    `CREATE TRIGGER course_enrollments_stats_delete AFTER DELETE ON course_enrollments
     WHEN ${counted('OLD')}
     BEGIN ${courseRow('OLD', -1)} END`,
    `CREATE TRIGGER course_enrollments_stats_update AFTER UPDATE OF completed_at ON course_enrollments
     WHEN ${done('OLD')} <> ${done('NEW')} AND ${counted('NEW')}
     BEGIN
       INSERT INTO course_stats (course_id, students, completed)
       VALUES (NEW.course_id, 0, ${done('NEW')} - ${done('OLD')}) ${ADD_COURSE};
     END`,
    `CREATE TRIGGER crm_contacts_course_stats AFTER UPDATE OF deleted_at ON crm_contacts
     WHEN (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)
     BEGIN
       INSERT INTO ${LESSON_COLUMNS}
       SELECT p.lesson_id, p.course_id, ${contactSign} * COUNT(*), ${contactSign} * SUM(${done('p')}),
         ${contactSign} * SUM(${video('p')}), ${contactSign} * SUM(${watched('p')}),
         ${contactSign} * SUM(${ratio('p')})
       FROM course_progress p WHERE p.contact_id = NEW.id AND ${notRebuilt('p')}
       GROUP BY p.lesson_id ${ADD_LESSON};
       INSERT INTO course_stats (course_id, students, completed)
       SELECT e.course_id, ${contactSign} * COUNT(*), ${contactSign} * SUM(${done('e')})
       FROM course_enrollments e WHERE e.contact_id = NEW.id AND ${notRebuilt('e')}
       GROUP BY e.course_id ${ADD_COURSE};
     END`,
  ],
};
