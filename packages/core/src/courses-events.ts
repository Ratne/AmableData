/**
 * Domain events of the courses module, written to the tenant outbox in the
 * same transaction as the change. Student events name the contact, so they
 * land on its timeline and enroll it in automations; `course.lesson_published`
 * has no contact (the engine fans it out to the lesson audience).
 */

export interface CoursesEventPayloads {
  /** First activity of the contact in the course (a player tick or a completion). */
  'course.started': { contactId: string; courseId: string };
  /** First completion of the lesson by the contact; an undo and a new completion do not repeat it. */
  'course.lesson_completed': {
    contactId: string;
    courseId: string;
    moduleId: string;
    lessonId: string;
    /** `auto`: the player reached the threshold or the end; `manual`: "mark as completed". */
    mode: 'auto' | 'manual';
  };
  /** Every published lesson of the course completed, once per enrollment. */
  'course.completed': { contactId: string; courseId: string };
  /** A lesson became published while its course was already published (not at the course launch). */
  'course.lesson_published': {
    courseId: string;
    moduleId: string;
    lessonId: string;
    /** ISO time of this publication (with the lesson id, a stable id for the fan-out). */
    publishedAt: string;
  };
}

export type CoursesOutboxEventType = keyof CoursesEventPayloads;

export const COURSES_OUTBOX_EVENT_TYPES = [
  'course.started',
  'course.lesson_completed',
  'course.completed',
  'course.lesson_published',
] as const satisfies readonly CoursesOutboxEventType[];

type MissingCoursesEvent = Exclude<
  CoursesOutboxEventType,
  (typeof COURSES_OUTBOX_EVENT_TYPES)[number]
>;
const coursesEventListIsComplete: MissingCoursesEvent extends never ? true : never = true;
void coursesEventListIsComplete;
