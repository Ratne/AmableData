import type { Migration } from '../types';

/**
 * Courses module (plan: corsi M1): time of the last move to `published` of a
 * course and of a lesson. Kept when the entity goes back to draft; the stable
 * ids of the `course.lesson_published` events are built on it.
 */
export const t0041CoursesPublishedAt: Migration = {
  id: 41,
  name: 'courses_published_at',
  statements: [
    `ALTER TABLE courses ADD COLUMN published_at INTEGER`,
    `ALTER TABLE course_lessons ADD COLUMN published_at INTEGER`,
  ],
};
