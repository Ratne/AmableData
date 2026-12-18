import { textToDoc } from '../../booking/messages';
import type { JsonObject } from '../catalog';
import type { DispatchInput } from '../dispatch';
import type { CuratedSpec } from '../tools';
import { COURSES_REFERENCE_URI } from '../reference/courses';

const CONTENT_TEXT: JsonObject = {
  type: 'string',
  description:
    'Plain text instead of content: blank lines split paragraphs, single newlines become line breaks, URLs become links.',
};

/** `content_text` becomes the Tiptap document `content` (the same conversion as the platform's plain-text messages). */
function withContentText(
  input: DispatchInput,
  args: Record<string, unknown>,
): DispatchInput | string {
  const text = args['content_text'];
  if (text === undefined) return input;
  if (typeof text !== 'string') return 'content_text must be a string.';
  if (args['content'] !== undefined) return 'Send content or content_text, not both.';
  const body = input.body as Record<string, unknown> | undefined;
  return { ...input, body: { ...body, content: textToDoc(text) } };
}

const contentText = {
  extraProperties: { content_text: CONTENT_TEXT },
  prepare: withContentText,
} satisfies Partial<CuratedSpec>;

/** Courses: events, courses, modules, lessons, their media, students and progress. */
export const courseSpecs: readonly CuratedSpec[] = [
  {
    name: 'list_course_events',
    operation: 'GET /courseEvents',
    title: 'List course events',
    hint: 'The courses of one event: list_courses with event_id.',
  },
  {
    name: 'create_course_event',
    operation: 'POST /courseEvents',
    title: 'Create a course event',
    hint: 'An event groups courses; students see it once it holds a visible course. Tag ids: list_tags. image_file: the file name of a media library image (last part of the upload_media url). Edit it or its access rules: call_operation publishing.patch_course_events_id.',
  },
  {
    name: 'list_courses',
    operation: 'GET /courses',
    title: 'List courses',
    hint: `Use event_id=none for the courses outside any event, status to filter, and follow next_cursor. Students see a lesson only when it and its course are published and the tag rules grant access: see ${COURSES_REFERENCE_URI}.`,
  },
  {
    name: 'create_course',
    operation: 'POST /courses',
    title: 'Create a course (draft)',
    hint: 'Omit event_id for a course outside any event. image_file: the file name of a media library image (last part of the upload_media url). Then create_course_module and create_course_lesson.',
  },
  {
    name: 'update_course',
    operation: 'PATCH /courses/{id}',
    title: 'Update a course or its access rules',
    hint: 'Send only the fields to change. Tag ids: list_tags. image_file: the file name of a media library image (last part of the upload_media url).',
  },
  {
    name: 'get_course_outline',
    operation: 'GET /courses/{id}/outline',
    title: 'Modules and lessons of a course',
    hint: 'Modules and lessons in admin order with status, videos (status, progress) and attachment counts. What one contact sees: preview_course_as_contact.',
  },
  {
    name: 'publish_course',
    operation: 'POST /courses/{id}/publish',
    title: 'Publish a course',
    hint: 'Only its published lessons become visible, to the contacts the access rules let in. Check one contact with preview_course_as_contact. Back to draft: call_operation publishing.post_courses_id_unpublish.',
  },
  {
    name: 'preview_course_as_contact',
    operation: 'POST /courses/{id}/preview-as',
    title: 'What a contact sees of the courses',
    hint: 'The catalog visible to the contact and, for this course, each module and lesson with visible and the access outcome (open, granted, excluded, not_granted). Students also need the portal enabled: see portal in the reference.',
  },
  {
    name: 'create_course_module',
    operation: 'POST /courseModules',
    title: 'Add a module to a course',
  },
  {
    name: 'update_course_module',
    operation: 'PATCH /courseModules/{id}',
    title: 'Update a module or its access rules',
    hint: 'Send only the fields to change.',
  },
  {
    name: 'create_course_lesson',
    operation: 'POST /courseLessons',
    title: 'Add a lesson to a module (draft)',
    hint: `content: Tiptap JSON {"type":"doc","content":[…]} (nodes in ${COURSES_REFERENCE_URI}), or content_text. Then a video (import_lesson_video, start_lesson_video_upload), files, publish_course_lesson.`,
    ...contentText,
  },
  {
    name: 'get_course_lesson',
    operation: 'GET /courseLessons/{id}',
    title: 'Get a lesson with its content',
    hint: 'Its files: call_operation publishing.get_course_lessons_id_files.',
  },
  {
    name: 'update_course_lesson',
    operation: 'PATCH /courseLessons/{id}',
    title: 'Update a lesson, its content or access rules',
    hint: `Send only the fields to change; content (Tiptap JSON) or content_text replaces the content. Translations: call_operation publishing.put_course_translations_entity_kind_entity_id_locale, see translations in ${COURSES_REFERENCE_URI}.`,
    ...contentText,
  },
  {
    name: 'publish_course_lesson',
    operation: 'POST /courseLessons/{id}/publish',
    title: 'Publish a lesson',
    hint: 'Students see it once its course is published too and the access rules let them in. Back to draft: call_operation publishing.post_course_lessons_id_unpublish.',
  },
  {
    name: 'add_lesson_file',
    operation: 'POST /courseLessons/{id}/files/inline',
    title: 'Attach a small file to a lesson',
    hint: 'Larger files: import_lesson_file (URL) or, for a local file, call_operation publishing.post_course_lessons_id_files_upload_url (signed links and a curl script).',
  },
  {
    name: 'import_lesson_file',
    operation: 'POST /courseLessons/{id}/files/import',
    title: 'Attach a file to a lesson from a URL',
    hint: 'Poll call_operation publishing.get_course_lesson_file_imports_id with the returned id until done or failed.',
  },
  {
    name: 'import_lesson_video',
    operation: 'POST /courseLessons/{id}/video/import',
    title: 'Add a lesson video from a URL',
    hint: 'Poll get_lesson_video until ready or failed.',
  },
  {
    name: 'start_lesson_video_upload',
    operation: 'POST /courseLessons/{id}/video/upload-url',
    title: 'Upload a local video to a lesson (signed links for curl)',
    hint: 'size = bytes of the file. Run the returned curl script (F= is the local path), then poll get_lesson_video with video_id. MP4, MOV, WebM or Matroska.',
  },
  {
    name: 'get_lesson_video',
    operation: 'GET /courseVideos/{id}',
    title: 'Status of a lesson video',
    hint: 'status importing, uploading, queued, processing, ready or failed (reason in error). Failed with deleted_at set (a URL import that failed or stopped): fix the source and import or upload again. Failed while processing: call_operation publishing.post_course_videos_id_retry.',
  },
  {
    name: 'list_course_students',
    operation: 'GET /courses/{id}/students',
    title: 'Students of a course with their progress',
    hint: 'Started, completed and watched per lesson: call_operation publishing.get_courses_id_report.',
  },
  {
    name: 'get_contact_courses',
    operation: 'GET /contacts/{id}/courses',
    title: 'Course progress of a contact',
    hint: 'The courses the contact started in the student portal, latest activity first: percent of the published lessons completed, time watched, and every lesson with started, completed (auto by the player or manual) and how far the video got. The students of one course: list_course_students.',
  },
];
