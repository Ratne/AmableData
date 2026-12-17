import type { Migration } from '../types';

/**
 * Courses module, student progress (plan: corsi M5, spec §1.6 and §6).
 *
 * - `course_progress`: one row per contact and lesson, written by the portal
 *   ticks of the player and by "mark as completed". `course_id` is copied
 *   from the lesson (lessons never move to another course) so the per-course
 *   reads and the counters use one index. `completed_event_at` is set once,
 *   the first time the lesson is completed: `course.lesson_completed` never
 *   fires twice for the same contact and lesson, an undo changes only
 *   `completed_at`.
 * - `course_enrollments`: one row per contact and course, created by the first
 *   activity in the course (`course.started`). `completed_lessons` (published
 *   live lessons completed) and `watched_s` (live lessons) are denormalized
 *   for the sorted student lists; they are written in the same transaction as
 *   the progress and recomputed when lessons are published, unpublished,
 *   deleted or restored. `completed_event_at`: `course.completed` once.
 *
 * No foreign keys, like the other polymorphic course rows: merge, erasure and
 * the trash purge delete or move these rows explicitly.
 */
export const t0045CourseProgress: Migration = {
  id: 45,
  name: 'course_progress',
  statements: [
    `CREATE TABLE course_progress (
      contact_id TEXT NOT NULL,
      lesson_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      video_id TEXT,
      last_position_s REAL NOT NULL DEFAULT 0,
      max_position_s REAL NOT NULL DEFAULT 0,
      watched_s REAL NOT NULL DEFAULT 0,
      duration_s REAL,
      last_tick_at INTEGER,
      completed_at INTEGER,
      completed_by TEXT,
      completed_event_at INTEGER,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (contact_id, lesson_id)
    )`,
    `CREATE INDEX course_progress_course ON course_progress (course_id, contact_id)`,
    `CREATE INDEX course_progress_lesson ON course_progress (lesson_id)`,
    `CREATE TABLE course_enrollments (
      contact_id TEXT NOT NULL,
      course_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      completed_at INTEGER,
      completed_event_at INTEGER,
      last_activity_at INTEGER NOT NULL,
      completed_lessons INTEGER NOT NULL DEFAULT 0,
      watched_s REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (contact_id, course_id)
    )`,
    `CREATE INDEX course_enrollments_activity ON course_enrollments (course_id, last_activity_at, contact_id)`,
    `CREATE INDEX course_enrollments_progress ON course_enrollments (course_id, completed_lessons, contact_id)`,
    `CREATE INDEX course_enrollments_watched ON course_enrollments (course_id, watched_s, contact_id)`,
  ],
};
