import type { CuratedSpec } from '../tools';
import { COURSES_REFERENCE_URI } from '../reference/courses';

/** Courses: the catalog, the structure of one course and the progress of a contact. */
export const courseSpecs: readonly CuratedSpec[] = [
  {
    name: 'list_courses',
    operation: 'GET /courses',
    title: 'List courses',
    hint: `Use event_id=none for the courses outside any event, status to filter, and follow next_cursor. Students see a lesson only when it and its course are published and the tag rules grant access: see ${COURSES_REFERENCE_URI}.`,
  },
  {
    name: 'get_course_outline',
    operation: 'GET /courses/{id}/outline',
    title: 'Modules and lessons of a course',
    hint: 'Modules and lessons in admin order with status, access rules and attachment counts. To check what one contact sees, call POST /courses/{id}/preview-as through call_operation.',
  },
  {
    name: 'get_contact_courses',
    operation: 'GET /contacts/{id}/courses',
    title: 'Course progress of a contact',
    hint: 'The courses the contact started in the student portal, latest activity first: percent of the published lessons completed, time watched, and every lesson with started, completed (auto by the player or manual) and how far the video got. The students of one course: GET /courses/{id}/students through call_operation.',
  },
];
