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
    'Events group courses; a course may also stand outside any event. A course has modules, a module has lessons, a lesson has a video per language and files. Every level is ordered by position: PUT .../order takes every live child id exactly once.',
  publishing:
    'Courses and lessons are draft or published (courses:publish). A student sees a lesson only when the lesson and its course are published, no level above it is in the trash and the access rules grant it. A module or course with no visible lesson is hidden, an event with no visible course too.',
  access: {
    shape: `access: { match: any|all, include: tag_id[], exclude: tag_id[] } on events, courses, modules and lessons (max ${String(COURSE_ACCESS_MAX_TAGS)} + ${String(COURSE_ACCESS_MAX_TAGS)}; it replaces the rules, [] clears). Set it with create_* or update_course, update_course_module, update_course_lesson, on an event with call_operation publishing.patch_course_events_id; tag ids from list_tags.`,
    exclude:
      'An exclude tag the contact has denies the level and everything below it, whatever else grants.',
    grant:
      'With no include anywhere along event, course, module and lesson, the lesson is open to every contact of the portal. Otherwise one satisfied include level is enough: a tag on the course opens the whole course, a tag on one lesson opens only that lesson.',
    match: 'any: the contact has at least one include tag. all: the contact has every include tag.',
    deleted_tags:
      'Fail closed: an include on a deleted tag keeps the level restricted (with any only live tags count, with all the level can no longer be satisfied). Excludes on deleted tags are ignored.',
    automations:
      'Grant and revoke access with the apply_tag and remove_tag automation steps (e.g. goal product_purchased or order_paid, then apply_tag with the include tag; tag_contact does it for one contact now). For access that expires, add a delay step before remove_tag. Course goals: course_started, lesson_completed, course_completed, lesson_published.',
    preview:
      'preview_course_as_contact {id, contact_id} (courses:read + contacts:read) returns what the contact sees, read only.',
  },
  content: {
    shape:
      'Lesson content is a Tiptap JSON document: {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Hello"}]}]}, at most 256 KB. Only type, attrs, marks, content and text are kept; scripts, styles and unsafe URLs are dropped.',
    nodes:
      'paragraph, heading (attrs.level 1-4), bulletList, orderedList, listItem, taskList, taskItem (attrs.checked), blockquote, codeBlock, horizontalRule, hardBreak, image (attrs.src a root-relative path such as /m/<slug>/<file>, the path part of the url upload_media returns; attrs.alt). data: URIs are removed and an absolute URL, even of the portal host, shows only attrs.alt. Other nodes show their text only.',
    marks:
      'bold, italic, underline, strike, code, highlight, superscript, subscript, link (attrs.href http, https, mailto or tel).',
    content_text:
      'create_course_lesson and update_course_lesson also take content_text: plain text where blank lines split paragraphs, single newlines become line breaks and URLs become links. Send content or content_text, not both. Operations run with call_operation (translations too) take only content.',
    description: 'description is plain text (max 5000) on every level.',
    image_file:
      'image_file on events and courses is the file name of a media library image: the last part of the url upload_media returns, not the url.',
  },
  files: {
    roles: COURSE_FILE_ROLES,
    ways_in: {
      small:
        'add_lesson_file {id, filename, role?, locale?, body_base64}: one call, up to 3 MiB (keep it below about 2.9 MiB through MCP: base64 adds a third).',
      url: 'import_lesson_file {id, url, role?, locale?, filename?}: the server downloads a public http(s) URL in the background (max 500 MB, tracks 2 MB); poll call_operation publishing.get_course_lesson_file_imports_id (path_params.id = the import id) until done (with the file) or failed (reason in error). Without filename the last part of the URL is used when it looks like a file name, else file.bin: pass filename when the URL does not end with one. Agent keys need the outbound class too.',
      local:
        'call_operation publishing.post_course_lessons_id_files_upload_url {path_params: {id: lesson_id}, body: {filename, size, role?, locale?}}: signed links (24 hours, no API key) and a curl script; see uploads. size is the exact size in bytes; tracks at most 2 MB.',
    },
    list: 'call_operation publishing.get_course_lessons_id_files {path_params: {id: lesson_id}}: the files of a lesson in their order, paged with next_cursor.',
    tracks:
      'chapter and subtitle files must be WebVTT (starting with WEBVTT, max 2 MB). One track per lesson, role and locale (null = the course language): a new one sends the previous one to the trash.',
    type: 'Images and videos are recognised from their content; other files take the type of their file extension (a .pdf must start with %PDF-). HTML, SVG and other types that could run script are always downloaded, never shown.',
    download:
      'call_operation publishing.get_course_lesson_files_id_content returns files up to 256 KiB inline (base64, text types as text); larger ones only report their size. HTML, SVG and other types that could run script are always downloaded, never shown.',
  },
  videos: {
    ways_in: {
      url: 'import_lesson_video {id, url, locale?, filename?}: the server downloads a public http(s) URL in the background (max 10 GiB, resumed with HTTP Range when the origin supports it). Agent keys need the outbound class too.',
      local:
        'start_lesson_video_upload {id, filename, size, locale?}: signed links (24 hours, no API key) and a curl script; see uploads.',
    },
    formats: 'MP4, MOV, WebM or Matroska, detected from the content.',
    processing:
      'status importing (progress = share downloaded) or uploading, then queued, processing (progress 0..1), ready or failed (reason in error). Read it with get_lesson_video, or the videos of every lesson with get_course_outline. Processing makes HLS 1080p/720p/480p, never above the source.',
    slots:
      'One ready video and at most one pending video per lesson and locale (null = the course language): a new import or upload sends the pending one to the trash; the ready one stays visible until the new one is ready.',
    retry:
      'call_operation publishing.post_course_videos_id_retry for a video that failed while processing; publishing.post_course_videos_id_retranscode processes a ready video again from its original; publishing.delete_course_videos_id removes a video.',
    failed_import:
      'A failed URL import (or one stopped because the video was replaced or deleted) is failed with deleted_at set: it drops out of get_course_outline and retry answers 404, so read it with get_lesson_video by id, fix the source and import or upload again.',
  },
  uploads: {
    why: 'An MCP call carries at most 4 MiB, so a local video or large file travels outside it, with plain HTTP.',
    links:
      'start_lesson_video_upload and the file upload operation (files.ways_in.local) return upload_url_template ({part} = 1..parts), part_size, parts, complete_url, abort_url, expires_at and curl.',
    steps: [
      'PUT each part to upload_url_template with the raw bytes and Content-Length: every part but the last has exactly part_size bytes. Each answer is {part, etag}.',
      'POST {"parts":[{part, etag}, ...]} to complete_url: the file is then checked and added (videos are queued for processing).',
      'DELETE abort_url cancels.',
    ],
    curl: 'The curl field is a ready bash/zsh script (dd + curl): set F= to the local path if the file is not in the working directory, run it, then check the result with get_lesson_video or, for a file, call_operation publishing.get_course_lessons_id_files. It completes only when every part was sent: after "part N failed" run it again with the same link (until expires_at). complete_url refuses a list without every part from 1 to parts (422 incomplete_upload).',
    scope:
      'The links work only for that one upload, for 24 hours. Never paste them into records, messages or logs.',
  },
  translations: {
    set: 'call_operation publishing.put_course_translations_entity_kind_entity_id_locale {path_params: {entity_kind: event|course|module|lesson, entity_id, locale}, body: {title?, description?, content?}} replaces the texts in one language, so send every translated field: omitted fields fall back to the base text, all null removes the translation.',
    content:
      'Lessons only, always a Tiptap JSON document (nodes and marks in content); content_text is not accepted here. To keep the formatting, read content with get_course_lesson and translate its text nodes.',
    example: {
      id: 'publishing.put_course_translations_entity_kind_entity_id_locale',
      path_params: { entity_kind: 'lesson', entity_id: '<lesson_id>', locale: 'it' },
      body: {
        title: 'Fotocamera',
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tempi e diaframmi' }] }],
        },
      },
    },
    read: 'get_course_lesson returns the translations of a lesson; for the other levels call_operation publishing.get_course_events_id, publishing.get_courses_id or publishing.get_course_modules_id.',
  },
  trash:
    'DELETE moves an item and everything below it to the trash; restore brings back what was deleted with it. After 30 days the trash is purged for good, files included. GET /courseTrash lists the events and courses in the trash (with course_id: the modules and lessons of that course), newest first.',
  progress: {
    enrollment:
      "A contact is enrolled in a course at its first activity in the student portal (a video played or a lesson marked completed). A lesson completes when the video reaches the portal threshold (completion_threshold, default 90%) or its end, or by the student's button (undoable).",
    percent:
      'percent = completed lessons over the published lessons of the course, rounded down; a course is completed when every published lesson is.',
    students:
      'list_course_students {id, q?, sort=last_activity|progress|watched, direction?, include_total?} (courses:read + contacts:read), keyset paged with next_cursor. The same list as CSV: call_operation publishing.get_courses_id_students_export (contacts:export or reports:export, plus contacts:read).',
    report:
      'call_operation publishing.get_courses_id_report {path_params: {id: course_id}} (courses:read): per lesson, students who started and completed it, average seconds played and average point reached in the video.',
    contact: 'get_contact_courses: every course and lesson of one contact.',
  },
  portal: {
    status:
      'Students use the courses in the student portal: call_operation publishing.get_portal_settings (enabled must be true; sign-in methods, completion_threshold, branding) and publishing.get_portal_status (its address, null until a portal domain is verified).',
    settings:
      'publishing.put_portal_settings replaces the settings (risk class admin): prefer the web app.',
    contact:
      'publishing.get_contacts_id_portal: the portal account and sessions of a contact. publishing.post_contacts_id_portal_revoke_sessions signs the contact out everywhere; publishing.post_contacts_id_portal_reset_identity unlinks the account, deleting password and pending sign-in links (risk class irreversible, ask the user first).',
  },
  risk: {
    write: 'Creating drafts (events, courses, modules, lessons), duplicating and ordering.',
    publish:
      'Publishing and unpublishing, editing or deleting what students may see (texts, content, access rules, translations), restoring, adding files and videos.',
    outbound:
      'import_lesson_file and import_lesson_video also need outbound: the server fetches the URL.',
    admin: 'Portal settings.',
    irreversible: 'Resetting the portal identity of a contact.',
  },
  workflows: {
    build_course: [
      'Optional: create_course_event {title} for a group of courses.',
      'create_course {title, event_id?, description?, locale?}.',
      'create_course_module {course_id, title} for each module.',
      'create_course_lesson {module_id, title, description?, content | content_text}.',
      'Add the media of each lesson (video_from_url, video_from_local_file, add_lesson_file).',
      'Check with get_course_outline, then publish (publish).',
    ],
    video_from_url: [
      'import_lesson_video {id: lesson_id, url}: answers at once with the video importing.',
      'Poll get_lesson_video {id: video_id} (every 30 to 60 seconds) until ready or failed (see check_processing).',
    ],
    video_from_local_file: [
      'start_lesson_video_upload {id: lesson_id, filename, size} with the exact size in bytes.',
      'Run the curl script of the answer in a shell where the file is (F= is the path).',
      'Poll get_lesson_video {id: video_id} until ready or failed.',
    ],
    attachment: [
      'Up to about 2.9 MiB: add_lesson_file with body_base64.',
      'From a URL: import_lesson_file, then call_operation publishing.get_course_lesson_file_imports_id with the returned id until done or failed.',
      'A larger local file: call_operation publishing.post_course_lessons_id_files_upload_url {path_params: {id: lesson_id}, body: {filename, size}}, then run the curl script of the answer; the file is in publishing.get_course_lessons_id_files once completed.',
      'Subtitles or chapters: role subtitle or chapter, a WebVTT file, locale for the language.',
    ],
    check_processing: [
      'get_course_outline lists every lesson with its videos (status, progress) and file_count.',
      'get_lesson_video shows progress, error and transcoder_available (false: this installation cannot process videos, they stay queued).',
      'failed with deleted_at set (a URL import that failed or stopped): read error, fix the source and import or upload again. failed while processing: call_operation publishing.post_course_videos_id_retry.',
    ],
    access: [
      'list_tags (create one with call_operation crm.post_tags if needed).',
      'update_course {id, access: {match: "any", include: [tag_id], exclude: []}} for the whole course; update_course_module or update_course_lesson for a narrower scope, call_operation publishing.patch_course_events_id {path_params: {id: event_id}, body: {access}} for a whole event.',
      'Grant it to one contact with tag_contact, or to buyers with an automation: goal product_purchased or order_paid, then an apply_tag step (see the automations reference).',
    ],
    publish: [
      'publish_course_lesson for every lesson that is ready to be seen.',
      'publish_course: its published lessons become visible to the contacts with access.',
      'Back to draft (students stop seeing it): call_operation publishing.post_courses_id_unpublish or publishing.post_course_lessons_id_unpublish with path_params.id.',
    ],
    what_a_contact_sees: [
      'search_contacts to find the contact id.',
      'preview_course_as_contact {id: course_id, contact_id}: visible and the access outcome of every module and lesson.',
      'not_granted: the contact lacks an include tag; excluded: the contact has an exclude tag; draft lessons and courses are never visible.',
    ],
    translate: [
      'Read the base texts: get_course_lesson for each lesson, get_course_outline for the course and its modules, call_operation publishing.get_course_events_id for the event.',
      'call_operation publishing.put_course_translations_entity_kind_entity_id_locale for the event, the course, each module and each lesson, as in translations.example.',
      'Tracks and videos in another language: pass locale when you add them.',
    ],
    read_progress: [
      'get_contact_courses {id: contact_id}: every course one contact started.',
      'list_course_students {id: course_id, sort: "progress"}: the students of a course.',
      'call_operation publishing.get_courses_id_report {path_params: {id: course_id}}: started, completed and watched per lesson.',
    ],
  },
  call_operation: {
    events: {
      get: 'publishing.get_course_events_id',
      update: 'publishing.patch_course_events_id',
      delete: 'publishing.delete_course_events_id',
      restore: 'publishing.post_course_events_id_restore',
      reorder: 'publishing.put_course_events_order',
      reorder_courses: 'publishing.put_course_events_id_courses_order',
    },
    courses: {
      get: 'publishing.get_courses_id',
      unpublish: 'publishing.post_courses_id_unpublish',
      duplicate: 'publishing.post_courses_id_duplicate',
      delete: 'publishing.delete_courses_id',
      restore: 'publishing.post_courses_id_restore',
      reorder: 'publishing.put_courses_order',
      reorder_modules: 'publishing.put_courses_id_modules_order',
      trash: 'publishing.get_course_trash',
    },
    modules: {
      get: 'publishing.get_course_modules_id',
      delete: 'publishing.delete_course_modules_id',
      restore: 'publishing.post_course_modules_id_restore',
      reorder_lessons: 'publishing.put_course_modules_id_lessons_order',
    },
    lessons: {
      unpublish: 'publishing.post_course_lessons_id_unpublish',
      delete: 'publishing.delete_course_lessons_id',
      restore: 'publishing.post_course_lessons_id_restore',
    },
    translations: {
      set: 'publishing.put_course_translations_entity_kind_entity_id_locale',
      delete: 'publishing.delete_course_translations_entity_kind_entity_id_locale',
    },
    files: {
      list: 'publishing.get_course_lessons_id_files',
      import_status: 'publishing.get_course_lesson_file_imports_id',
      upload_url: 'publishing.post_course_lessons_id_files_upload_url',
      update: 'publishing.patch_course_lesson_files_id',
      delete: 'publishing.delete_course_lesson_files_id',
      restore: 'publishing.post_course_lesson_files_id_restore',
      download: 'publishing.get_course_lesson_files_id_content',
    },
    videos: {
      retry: 'publishing.post_course_videos_id_retry',
      retranscode: 'publishing.post_course_videos_id_retranscode',
      delete: 'publishing.delete_course_videos_id',
    },
    students: {
      report: 'publishing.get_courses_id_report',
      export_csv: 'publishing.get_courses_id_students_export',
    },
    portal: {
      status: 'publishing.get_portal_status',
      settings: 'publishing.get_portal_settings',
      update_settings: 'publishing.put_portal_settings',
      contact: 'publishing.get_contacts_id_portal',
      revoke_sessions: 'publishing.post_contacts_id_portal_revoke_sessions',
      reset_identity: 'publishing.post_contacts_id_portal_reset_identity',
    },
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
