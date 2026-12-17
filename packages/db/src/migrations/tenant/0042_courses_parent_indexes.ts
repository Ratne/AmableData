import type { Migration } from '../types';

/**
 * Courses module (plan: corsi): plain indexes on the parent columns. The
 * indexes of 0040 cover live rows only (`WHERE deleted_at IS NULL`); the
 * purge of the trash checks that no row, live or deleted, still references a
 * parent, and SQLite looks up the children of a parent row it deletes for the
 * foreign keys. Without these both scan the whole child table each time.
 */
export const t0042CoursesParentIndexes: Migration = {
  id: 42,
  name: 'courses_parent_indexes',
  statements: [
    `CREATE INDEX course_lesson_files_lesson_all ON course_lesson_files (lesson_id)`,
    `CREATE INDEX course_lessons_module_all ON course_lessons (module_id)`,
    `CREATE INDEX course_modules_course_all ON course_modules (course_id)`,
    `CREATE INDEX courses_event_all ON courses (event_id)`,
  ],
};
