import { COURSE_ACCESS_MAX_TAGS, COURSE_FILE_ROLES } from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { McpServer } from '@modelcontextprotocol/server';

export const COURSES_REFERENCE_URI = 'amable://reference/courses';
const title = 'Courses reference';

const permissions: readonly Permission[] = ['courses:read', 'courses:write', 'courses:publish'];

export function canReadCoursesReference(granted: ReadonlySet<Permission>): boolean {
  return permissions.some((permission) => granted.has(permission));
}

/** How courses, access rules and lesson files work (static, no workspace data). */
const coursesReference = {
  structure:
    'Events group courses; a course may also stand outside any event. A course has modules, a module has lessons, a lesson has files. Every level is ordered by position: PUT .../order takes every live child id exactly once.',
  publishing:
    'Courses and lessons are draft or published (courses:publish). A student sees a lesson only when the lesson and its course are published, no level above it is in the trash and the access rules grant it. A module or course with no visible lesson is hidden, an event with no visible course too.',
  access: {
    shape: `access: { match: any|all, include: tag_id[], exclude: tag_id[] } on events, courses, modules and lessons (max ${String(COURSE_ACCESS_MAX_TAGS)} + ${String(COURSE_ACCESS_MAX_TAGS)}; it replaces the rules, [] clears).`,
    exclude:
      'An exclude tag the contact has denies the level and everything below it, whatever else grants.',
    grant:
      'With no include anywhere along event, course, module and lesson, the lesson is open to every contact of the portal. Otherwise one satisfied include level is enough: a tag on the course opens the whole course, a tag on one lesson opens only that lesson.',
    match: 'any: the contact has at least one include tag. all: the contact has every include tag.',
    deleted_tags:
      'Fail closed: an include on a deleted tag keeps the level restricted (with any only live tags count, with all the level can no longer be satisfied). Excludes on deleted tags are ignored.',
    automations:
      'Grant and revoke access with the apply_tag and remove_tag automation steps. For access that expires, add a delay step before remove_tag.',
    preview:
      'POST /courses/{id}/preview-as {contact_id} (courses:read + contacts:read) returns what the contact sees, read only.',
  },
  files: {
    roles: COURSE_FILE_ROLES,
    upload:
      'POST /courseLessons/{id}/files/uploads {filename, size}, then PUT each part (raw bytes, part_size each but the last) and POST .../complete {upload_id, parts, filename, role, locale?}. Max 500 MB; the type is detected from the content.',
    tracks:
      'chapter and subtitle files must be WebVTT (starting with WEBVTT, max 2 MB). One track per lesson, role and locale (null = the course language): a new upload sends the previous one to the trash.',
    download:
      'GET /courseLessonFiles/{id}/content. HTML, SVG and other types that could run script are always downloaded, never shown.',
  },
  videos: {
    upload:
      'POST /courseLessons/{id}/video/uploads {filename, size, locale?} (max 10 GiB), then PUT /courseVideos/{video_id}/uploads/parts/{n}?upload_id= (raw bytes, part_size each but the last) and POST /courseVideos/{video_id}/uploads/complete {upload_id, parts}. MP4, MOV, WebM or Matroska, detected from the content.',
    processing:
      'After the upload the video is queued, then processed into HLS (1080p/720p/480p, never above the source): status uploading, queued, processing, ready or failed. GET /courseVideos/{id} shows status, progress and error.',
    slots:
      'One ready video and at most one pending video per lesson and locale (null = the course language): a new upload sends the pending one to the trash; the ready one stays visible until the new one is ready.',
    retry:
      'POST /courseVideos/{id}/retry for a failed video; POST /courseVideos/{id}/retranscode processes a ready video again from its original.',
  },
  translations:
    'PUT /courseTranslations/{entity_kind}/{entity_id}/{locale} {title?, description?, content?} overrides the texts in one language; all null removes the translation.',
  trash:
    'DELETE moves an item and everything below it to the trash; restore brings back what was deleted with it. After 30 days the trash is purged for good, files included. GET /courseTrash lists the events and courses in the trash (with course_id: the modules and lessons of that course), newest first.',
  progress: {
    enrollment:
      "A contact is enrolled in a course at its first activity in the student portal (a video played or a lesson marked completed). A lesson completes when the video reaches the portal threshold (completion_threshold, default 90%) or its end, or by the student's button (undoable).",
    percent:
      'percent = completed lessons over the published lessons of the course, rounded down; a course is completed when every published lesson is.',
    students:
      'GET /courses/{id}/students?q&sort=last_activity|progress|watched&direction&include_total (courses:read + contacts:read), keyset paged with next_cursor. GET /courses/{id}/students/export is the same list as CSV (contacts:export or reports:export, plus contacts:read).',
    report:
      'GET /courses/{id}/report: per lesson, students who started and completed it, average seconds played and average point reached in the video.',
    contact:
      'GET /contacts/{id}/courses (get_contact_courses): every course and lesson of one contact.',
  },
  tools: {
    list_courses: 'The courses with module and lesson counts.',
    get_course_outline: 'Modules and lessons of one course.',
    get_contact_courses: 'Course progress of one contact.',
    call_operation:
      'Everything else (create, edit, order, publish, files, videos, translations, preview-as, students, report): find the ids with search_operations "course".',
  },
};

export function registerCoursesResources(
  server: McpServer,
  granted: ReadonlySet<Permission>,
): void {
  if (!canReadCoursesReference(granted)) return;
  server.registerResource(
    'courses',
    COURSES_REFERENCE_URI,
    { title, mimeType: 'application/json' },
    () => ({
      contents: [
        {
          uri: COURSES_REFERENCE_URI,
          mimeType: 'application/json',
          text: JSON.stringify(coursesReference),
        },
      ],
    }),
  );
}
