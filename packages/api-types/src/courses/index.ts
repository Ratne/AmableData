import { LOCALES } from '@amable/i18n/locale';
import { z } from 'zod';
import { idSchema, pageOf, richTextSchema, timestampSchema, type Page } from '../crm/common';
import { MEDIA_PART_BYTES, mediaPartSchema, mediaUploadQuerySchema } from '../pages/index';

/**
 * Courses REST v2 schemas: events → courses → modules → lessons, ordered by
 * `position`, with per-locale translations of the texts and access rules on
 * CRM tags at every level (`include` grants, `exclude` always wins and is
 * inherited down the hierarchy). Courses and lessons are `draft` or
 * `published`; students only ever see published content they have access to.
 */

export const COURSE_STATUSES = ['draft', 'published'] as const;
export type CourseStatus = (typeof COURSE_STATUSES)[number];

/** Entities that carry access rules and translations. */
export const COURSE_ENTITY_KINDS = ['event', 'course', 'module', 'lesson'] as const;
export type CourseEntityKind = (typeof COURSE_ENTITY_KINDS)[number];

export const COURSE_TAG_MATCH_MODES = ['any', 'all'] as const;
export type CourseTagMatchMode = (typeof COURSE_TAG_MATCH_MODES)[number];

export const COURSE_TITLE_MAX = 200;
/** Descriptions are plain text. */
export const COURSE_DESCRIPTION_MAX = 5000;
/** Lesson content: Tiptap JSON document, serialized size. */
export const COURSE_CONTENT_MAX_BYTES = 256 * 1024;
/** Per list (include / exclude) of an entity. */
export const COURSE_ACCESS_MAX_TAGS = 50;
export const COURSE_ORDER_MAX_IDS = 500;

/**
 * Outcome of the access rules for one contact and one lesson chain:
 * `open` (no level restricted), `granted` (a restricted level is satisfied),
 * `excluded` (an exclude tag the contact has), `not_granted`.
 */
export const COURSE_ACCESS_DECISIONS = ['open', 'granted', 'excluded', 'not_granted'] as const;
export type CourseAccessDecision = (typeof COURSE_ACCESS_DECISIONS)[number];

const listQuery = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
};
const includeDeletedQuery = z.enum(['true', 'false']).optional();
/** `true` also counts every match with the same filters (`total`, null otherwise). */
const includeTotalQuery = z.enum(['true', 'false']).optional();

const titleSchema = z.string().trim().min(1).max(COURSE_TITLE_MAX);
const descriptionSchema = z.string().trim().max(COURSE_DESCRIPTION_MAX);
/** A `media_files.file` name of the media library (an image), served at `/m/<slug>/<file>`. */
const imageFileSchema = z.string().trim().min(1).max(200).nullable();
const matchModeSchema = z.enum(COURSE_TAG_MATCH_MODES);
const statusSchema = z.enum(COURSE_STATUSES);
const localeSchema = z.enum(LOCALES);

// ----------------------------------------------------------------- access

/**
 * Access rules of one entity, replaced as a whole. `match` sets the entity's
 * `tag_match_mode`. Tags must exist and not be deleted; a tag cannot be both
 * included and excluded.
 */
export const courseAccessInputSchema = z.strictObject({
  match: matchModeSchema.optional(),
  /** Both lists are required so a partial object never wipes rules by accident (`[]` clears). */
  include: z.array(idSchema).max(COURSE_ACCESS_MAX_TAGS),
  exclude: z.array(idSchema).max(COURSE_ACCESS_MAX_TAGS),
});
export type CourseAccessInput = z.infer<typeof courseAccessInputSchema>;

export const courseAccessTagSchema = z.object({
  id: idSchema,
  name: z.string(),
  /** The tag was deleted: an include on it keeps the level closed, an exclude is ignored. */
  deleted: z.boolean(),
});

export const courseAccessSchema = z.object({
  match: matchModeSchema,
  include: z.array(courseAccessTagSchema),
  exclude: z.array(courseAccessTagSchema),
});
export type CourseAccess = z.infer<typeof courseAccessSchema>;

// ----------------------------------------------------------- translations

export const courseTranslationSchema = z.object({
  entity_kind: z.enum(COURSE_ENTITY_KINDS),
  entity_id: idSchema,
  locale: localeSchema,
  title: z.string().nullable(),
  description: z.string().nullable(),
  /** Lessons only. */
  content: richTextSchema.nullable(),
  updated_at: timestampSchema,
});
export type CourseTranslation = z.infer<typeof courseTranslationSchema>;

export const courseTranslationParamsSchema = z.object({
  entity_kind: z.enum(COURSE_ENTITY_KINDS),
  entity_id: idSchema,
  locale: localeSchema,
});

/** Replaces the translation; omitted fields are null and all null deletes it. */
export const putCourseTranslationSchema = z.strictObject({
  title: titleSchema.nullable().optional(),
  description: descriptionSchema.nullable().optional(),
  /** Lessons only. */
  content: richTextSchema.nullable().optional(),
});
export type PutCourseTranslationInput = z.infer<typeof putCourseTranslationSchema>;

export const courseTranslationResultSchema = z.object({
  /** null when every field was null: the translation was removed. */
  translation: courseTranslationSchema.nullable(),
});

export const courseTranslationDeletedSchema = z.object({
  entity_kind: z.enum(COURSE_ENTITY_KINDS),
  entity_id: idSchema,
  locale: localeSchema,
  deleted: z.literal(true),
});

// ---------------------------------------------------------------- outputs

const entityFields = {
  id: idSchema,
  title: z.string(),
  description: z.string(),
  tag_match_mode: matchModeSchema,
  access: courseAccessSchema,
  created_by: z.string().nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  /** Set while in the trash (restorable for 30 days). */
  deleted_at: timestampSchema.nullable(),
};
const translationsField = { translations: z.array(courseTranslationSchema) };

/**
 * `uploading` (parts being sent), `importing` (the server downloads it from a
 * URL), `queued` (waiting for a transcoding slot), `processing`, `ready` (HLS
 * renditions available), `failed`. A lesson has at most one live `ready` video
 * and one live video in another state per language.
 */
export const COURSE_VIDEO_STATUSES = [
  'uploading',
  'importing',
  'queued',
  'processing',
  'ready',
  'failed',
] as const;
export type CourseVideoStatus = (typeof COURSE_VIDEO_STATUSES)[number];

/** A live video of a lesson, as listed with the lesson (outline and detail). */
export const courseVideoSummarySchema = z.object({
  id: idSchema,
  /** Language of the video; null = the course language (base). */
  locale: localeSchema.nullable(),
  status: z.enum(COURSE_VIDEO_STATUSES),
  /** 0..1 while processing. */
  progress: z.number().nullable(),
  duration_s: z.number().nullable(),
  /** The ready video this one replaces once it is ready itself. */
  replaces_id: idSchema.nullable(),
});
export type CourseVideoSummary = z.infer<typeof courseVideoSummarySchema>;

export const courseEventSchema = z.object({
  ...entityFields,
  image_file: z.string().nullable(),
  position: z.number().int(),
  /** Courses of the event not in the trash. */
  course_count: z.number().int(),
});
export type CourseEvent = z.infer<typeof courseEventSchema>;
export const courseEventDetailSchema = courseEventSchema.extend(translationsField);
export type CourseEventDetail = z.infer<typeof courseEventDetailSchema>;

export const courseSchema = z.object({
  ...entityFields,
  event_id: idSchema.nullable(),
  image_file: z.string().nullable(),
  /** Language the base texts are written in. */
  locale: localeSchema,
  status: statusSchema,
  /** Last move to published (kept when back to draft). */
  published_at: timestampSchema.nullable(),
  position: z.number().int(),
  module_count: z.number().int(),
  lesson_count: z.number().int(),
  published_lesson_count: z.number().int(),
  /** Live videos of the live lessons: ready, waiting or being processed, failed. */
  video_counts: z.object({
    ready: z.number().int(),
    processing: z.number().int(),
    failed: z.number().int(),
  }),
});
export type Course = z.infer<typeof courseSchema>;
export const courseDetailSchema = courseSchema.extend(translationsField);
export type CourseDetail = z.infer<typeof courseDetailSchema>;

export const courseModuleSchema = z.object({
  ...entityFields,
  course_id: idSchema,
  position: z.number().int(),
  /** Students see the lessons newest first (display only; admin order unchanged). */
  lessons_desc: z.boolean(),
  lesson_count: z.number().int(),
});
export type CourseModule = z.infer<typeof courseModuleSchema>;
export const courseModuleDetailSchema = courseModuleSchema.extend(translationsField);
export type CourseModuleDetail = z.infer<typeof courseModuleDetailSchema>;

export const courseLessonSchema = z.object({
  ...entityFields,
  module_id: idSchema,
  course_id: idSchema,
  status: statusSchema,
  published_at: timestampSchema.nullable(),
  position: z.number().int(),
  /** Attachments not in the trash. */
  file_count: z.number().int(),
  /** Live videos, per language: the ready one and the one being uploaded or processed. */
  videos: z.array(courseVideoSummarySchema),
});
export type CourseLesson = z.infer<typeof courseLessonSchema>;
export const courseLessonDetailSchema = courseLessonSchema.extend({
  /** Tiptap JSON document. */
  content: richTextSchema.nullable(),
  ...translationsField,
});
export type CourseLessonDetail = z.infer<typeof courseLessonDetailSchema>;

export const courseOutlineSchema = z.object({
  course: courseSchema,
  /** Admin order (position); `lessons_desc` only changes what students see. */
  modules: z.array(courseModuleSchema.extend({ lessons: z.array(courseLessonSchema) })),
});
export type CourseOutline = z.infer<typeof courseOutlineSchema>;

// ------------------------------------------------------------------ lists

export const listCourseEventsQuerySchema = z.object({
  ...listQuery,
  /** Matches the title. */
  q: z.string().trim().max(200).optional(),
  /** Also events in the trash. */
  include_deleted: includeDeletedQuery,
  include_total: includeTotalQuery,
});
export type ListCourseEventsQuery = z.infer<typeof listCourseEventsQuerySchema>;

export const listCoursesQuerySchema = z.object({
  ...listQuery,
  /** An event id, or `none` for the courses outside any event. Omitted: every course. */
  event_id: z.union([z.literal('none'), idSchema]).optional(),
  status: statusSchema.optional(),
  q: z.string().trim().max(200).optional(),
  include_deleted: includeDeletedQuery,
  include_total: includeTotalQuery,
});
export type ListCoursesQuery = z.infer<typeof listCoursesQuerySchema>;

/** A page of a courses list with the number of matches (`include_total=true`, else null). */
export function pageWithTotalOf<T extends z.ZodType>(item: T) {
  return pageOf(item).extend({ total: z.number().int().nullable() });
}
export type PageWithTotal<T> = Page<T> & { total: number | null };

export const courseOutlineQuerySchema = z.object({
  /** Also modules and lessons in the trash. */
  include_deleted: includeDeletedQuery,
});

/**
 * The trash: without `course_id` the events and courses, with it the modules
 * and lessons of that course; newest first.
 */
export const listCourseTrashQuerySchema = z.object({
  ...listQuery,
  course_id: idSchema.optional(),
  include_total: includeTotalQuery,
});
export type ListCourseTrashQuery = z.infer<typeof listCourseTrashQuerySchema>;

/**
 * An item of the trash. Courses deleted together with their event, and lessons
 * together with their module, are not listed: they come back with it
 * (`with_children`).
 */
export const courseTrashItemSchema = z.object({
  kind: z.enum(COURSE_ENTITY_KINDS),
  id: idSchema,
  title: z.string(),
  deleted_at: timestampSchema,
  /**
   * Event of a course or module of a lesson (null for events, modules and courses outside any
   * event). `deleted`: it is in the trash too, so it must be restored first.
   */
  parent: z.object({ id: idSchema, title: z.string(), deleted: z.boolean() }).nullable(),
  /** Courses of an event, lessons of a module deleted together with it. */
  with_children: z.number().int(),
});
export type CourseTrashItem = z.infer<typeof courseTrashItemSchema>;
export const courseTrashPageSchema = pageWithTotalOf(courseTrashItemSchema);

// ----------------------------------------------------------------- inputs

const accessFields = {
  tag_match_mode: matchModeSchema.optional(),
  access: courseAccessInputSchema.optional(),
};

export const createCourseEventSchema = z.strictObject({
  title: titleSchema,
  description: descriptionSchema.optional(),
  image_file: imageFileSchema.optional(),
  ...accessFields,
});
export type CreateCourseEventInput = z.infer<typeof createCourseEventSchema>;

export const updateCourseEventSchema = z.strictObject({
  title: titleSchema.optional(),
  description: descriptionSchema.optional(),
  image_file: imageFileSchema.optional(),
  ...accessFields,
});
export type UpdateCourseEventInput = z.infer<typeof updateCourseEventSchema>;

export const createCourseSchema = z.strictObject({
  title: titleSchema,
  event_id: idSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  image_file: imageFileSchema.optional(),
  /** Default: the workspace language. */
  locale: localeSchema.optional(),
  ...accessFields,
});
export type CreateCourseInput = z.infer<typeof createCourseSchema>;

export const updateCourseSchema = z.strictObject({
  title: titleSchema.optional(),
  /** Moves the course to another event (or out of any event), at the end. */
  event_id: idSchema.nullable().optional(),
  description: descriptionSchema.optional(),
  image_file: imageFileSchema.optional(),
  locale: localeSchema.optional(),
  ...accessFields,
});
export type UpdateCourseInput = z.infer<typeof updateCourseSchema>;

export const duplicateCourseSchema = z.strictObject({
  /** Default: the title of the course followed by " (copy)". */
  title: titleSchema.optional(),
});
export type DuplicateCourseInput = z.infer<typeof duplicateCourseSchema>;

export const createCourseModuleSchema = z.strictObject({
  course_id: idSchema,
  title: titleSchema,
  description: descriptionSchema.optional(),
  lessons_desc: z.boolean().optional(),
  ...accessFields,
});
export type CreateCourseModuleInput = z.infer<typeof createCourseModuleSchema>;

export const updateCourseModuleSchema = z.strictObject({
  title: titleSchema.optional(),
  description: descriptionSchema.optional(),
  lessons_desc: z.boolean().optional(),
  ...accessFields,
});
export type UpdateCourseModuleInput = z.infer<typeof updateCourseModuleSchema>;

export const createCourseLessonSchema = z.strictObject({
  module_id: idSchema,
  title: titleSchema,
  description: descriptionSchema.optional(),
  content: richTextSchema.nullable().optional(),
  ...accessFields,
});
export type CreateCourseLessonInput = z.infer<typeof createCourseLessonSchema>;

export const updateCourseLessonSchema = z.strictObject({
  /** Another module of the same course (the lesson goes last). */
  module_id: idSchema.optional(),
  title: titleSchema.optional(),
  description: descriptionSchema.optional(),
  content: richTextSchema.nullable().optional(),
  ...accessFields,
});
export type UpdateCourseLessonInput = z.infer<typeof updateCourseLessonSchema>;

/** New order: exactly the children (not in the trash) of the parent. */
export const courseOrderSchema = z.strictObject({
  ids: z.array(idSchema).min(1).max(COURSE_ORDER_MAX_IDS),
});
export type CourseOrderInput = z.infer<typeof courseOrderSchema>;
export const courseOrderResultSchema = z.object({ ids: z.array(idSchema) });

// ---------------------------------------------------------------- preview

export const coursePreviewAsSchema = z.strictObject({ contact_id: idSchema });

const previewItem = { id: idSchema, title: z.string() };

/** What a contact would see: the whole catalog and, for one course, every lesson with its outcome. */
export const coursePreviewSchema = z.object({
  contact_id: idSchema,
  catalog: z.object({
    events: z.array(z.object({ ...previewItem, courses: z.array(z.object(previewItem)) })),
    /** Visible courses outside any event. */
    courses: z.array(z.object(previewItem)),
  }),
  course: z.object({
    ...previewItem,
    status: statusSchema,
    visible: z.boolean(),
    modules: z.array(
      z.object({
        ...previewItem,
        visible: z.boolean(),
        lessons: z.array(
          z.object({
            ...previewItem,
            status: statusSchema,
            access: z.enum(COURSE_ACCESS_DECISIONS),
            visible: z.boolean(),
          }),
        ),
      }),
    ),
  }),
});
export type CoursePreview = z.infer<typeof coursePreviewSchema>;

// ------------------------------------------------------------ lesson files

/**
 * `attachment`: a file to download. `chapter` / `subtitle`: a WebVTT track of
 * the lesson video, at most one per lesson, role and locale.
 */
export const COURSE_FILE_ROLES = ['attachment', 'chapter', 'subtitle'] as const;
export type CourseFileRole = (typeof COURSE_FILE_ROLES)[number];
/** Lesson files are sent in parts of `part_size` (same protocol as the media library). */
export const COURSE_FILE_MAX_BYTES = 500 * 1024 * 1024;
/** Chapter and subtitle tracks: WebVTT text. */
export const COURSE_TRACK_MAX_BYTES = 2 * 1024 * 1024;

const fileRoleSchema = z.enum(COURSE_FILE_ROLES);
const fileNameSchema = z.string().trim().min(1).max(255);
const uploadNameSchema = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}\.[a-z0-9]{2,5}$/)
  .describe('`upload` from the start of the upload.');

export const courseLessonFileSchema = z.object({
  id: idSchema,
  lesson_id: idSchema,
  role: fileRoleSchema,
  /** Language of the file; null = the course language (base). */
  locale: localeSchema.nullable(),
  filename: z.string(),
  /** Detected by the server from the content (never taken from the client). */
  content_type: z.string(),
  size: z.number().int(),
  position: z.number().int(),
  created_by: z.string().nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  /** Set while in the trash (restorable for 30 days). */
  deleted_at: timestampSchema.nullable(),
});
export type CourseLessonFile = z.infer<typeof courseLessonFileSchema>;

export const listCourseLessonFilesQuerySchema = z.object({
  ...listQuery,
  /** Also files in the trash. */
  include_deleted: includeDeletedQuery,
  include_total: includeTotalQuery,
});
export type ListCourseLessonFilesQuery = z.infer<typeof listCourseLessonFilesQuerySchema>;

export const createCourseFileUploadSchema = z.strictObject({
  filename: fileNameSchema,
  size: z.number().int().min(1).max(COURSE_FILE_MAX_BYTES),
});
export const courseFileUploadSchema = z.object({
  upload: uploadNameSchema,
  upload_id: z.string(),
  part_size: z.number().int(),
});
export type CourseFileUpload = z.infer<typeof courseFileUploadSchema>;

export const courseFileUploadParamSchema = z.object({ id: idSchema, upload: uploadNameSchema });
export const courseFilePartParamSchema = z.object({
  id: idSchema,
  upload: uploadNameSchema,
  part: z.coerce.number().pipe(mediaPartSchema.shape.part),
});
export const courseFileUploadQuerySchema = mediaUploadQuerySchema;
export const courseFilePartSchema = mediaPartSchema;

export const completeCourseFileUploadSchema = z.strictObject({
  upload_id: mediaUploadQuerySchema.shape.upload_id,
  parts: z
    .array(mediaPartSchema)
    .min(1)
    .max(Math.ceil(COURSE_FILE_MAX_BYTES / MEDIA_PART_BYTES)),
  filename: fileNameSchema,
  role: fileRoleSchema,
  locale: localeSchema.nullable().optional(),
});
export type CompleteCourseFileUploadInput = z.infer<typeof completeCourseFileUploadSchema>;

export const updateCourseLessonFileSchema = z.strictObject({
  filename: fileNameSchema.optional(),
  /** To `chapter` / `subtitle` only when the file is WebVTT of at most 2 MB. */
  role: fileRoleSchema.optional(),
  locale: localeSchema.nullable().optional(),
  position: z.number().int().min(0).max(100_000).optional(),
});
export type UpdateCourseLessonFileInput = z.infer<typeof updateCourseLessonFileSchema>;

// ------------------------------------------- agent ingestion (URL, signed URL, inline)

/** Public http(s) address the server downloads (never private, loopback or metadata addresses). */
const importUrlSchema = z
  .url()
  .max(2048)
  .describe(
    'Public http(s) address of the file. Redirects are followed (at most 5, each checked again); private, loopback and cloud metadata addresses are refused.',
  );
/** Name shown to the admins; omitted = the last part of the URL path. Its extension names the stored file. */
const importFilenameSchema = fileNameSchema.optional();

export const importCourseFileSchema = z.strictObject({
  url: importUrlSchema,
  role: fileRoleSchema.optional(),
  locale: localeSchema.nullable().optional(),
  filename: importFilenameSchema,
});
export type ImportCourseFileInput = z.infer<typeof importCourseFileSchema>;

/** `importing` while the server downloads, then `done` (the file is in the lesson) or `failed` (see `error`). */
export const COURSE_FILE_IMPORT_STATUSES = ['importing', 'done', 'failed'] as const;
export const courseLessonFileImportSchema = z.object({
  id: idSchema,
  lesson_id: idSchema,
  status: z.enum(COURSE_FILE_IMPORT_STATUSES),
  /** Host name of the URL (the full address is never stored nor shown). */
  source_host: z.string(),
  filename: z.string(),
  role: fileRoleSchema,
  locale: localeSchema.nullable(),
  received_bytes: z.number().int(),
  /** From the server's `Content-Length`; null while unknown. */
  total_bytes: z.number().int().nullable(),
  error: z.string().nullable(),
  /** The lesson file once `done`. */
  file: courseLessonFileSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type CourseLessonFileImport = z.infer<typeof courseLessonFileImportSchema>;

export const courseFileUploadUrlInputSchema = z.strictObject({
  filename: fileNameSchema,
  size: z.number().int().min(1).max(COURSE_FILE_MAX_BYTES),
  role: fileRoleSchema.optional(),
  locale: localeSchema.nullable().optional(),
});
export type CourseFileUploadUrlInput = z.infer<typeof courseFileUploadUrlInputSchema>;

/** Signed upload links last at most this long. */
export const COURSE_UPLOAD_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** Where and how to send a local file with plain HTTP (e.g. curl): no API key, the links carry a signed token. */
const signedUploadFields = {
  /** `PUT` each part here, `{part}` = 1..`parts`, raw bytes with `Content-Length`; answers `{part, etag}`. */
  upload_url_template: z.string(),
  /** Every part but the last has exactly this many bytes. */
  part_size: z.number().int(),
  parts: z.number().int(),
  /** `POST {"parts": [{part, etag}, …]}` once every part is sent. */
  complete_url: z.string(),
  /** `DELETE` cancels the upload. */
  abort_url: z.string(),
  expires_at: timestampSchema,
  /** A shell example (bash or zsh, `dd` and `curl`) that sends the file and completes it. */
  curl: z.string(),
};
export const courseFileUploadUrlSchema = z.object({
  /** Id of the lesson file once completed. */
  file_id: idSchema,
  ...signedUploadFields,
});
export type CourseFileUploadUrl = z.infer<typeof courseFileUploadUrlSchema>;

/** Attachments sent in one request (raw body): through MCP keep them below about 2.9 MiB (base64 adds a third). */
export const COURSE_FILE_INLINE_MAX_BYTES = 3 * 1024 * 1024;
export const courseFileInlineQuerySchema = z.object({
  filename: fileNameSchema,
  role: fileRoleSchema.optional(),
  locale: localeSchema.optional(),
});

// ----------------------------------------------------------------- videos

/** Largest video source: 10 GiB, sent in parts of `MEDIA_PART_BYTES` (10 MiB, at most 1024 parts). */
export const COURSE_VIDEO_MAX_BYTES = 10 * 1024 * 1024 * 1024;
export const COURSE_VIDEO_MAX_PARTS = Math.ceil(COURSE_VIDEO_MAX_BYTES / MEDIA_PART_BYTES);
/** Source containers, detected from the bytes at the end of the upload. */
export const COURSE_VIDEO_CONTAINERS = ['mp4', 'mov', 'webm', 'mkv'] as const;
export type CourseVideoContainer = (typeof COURSE_VIDEO_CONTAINERS)[number];
/**
 * Files of a processed video (HLS): the master playlist, one playlist and
 * numbered segments per rendition (`720p.m3u8`, `720p_00001.ts`) and the
 * poster. Anything else is never stored nor served.
 */
export const COURSE_HLS_FILE_RE = /^(?:master|\d{3,4}p)\.m3u8$|^\d{3,4}p_\d{5}\.ts$|^poster\.jpg$/;
/**
 * Upper bound of the processing cost per second of a job: list price of a
 * `standard-4` container (4 vCPU, 12 GiB, 20 GB disk) fully busy. CPU is
 * billed on actual use, so the real cost is at most this.
 */
export const COURSE_VIDEO_COST_PER_SECOND_USD = 0.0001114;

export const courseVideoRenditionSchema = z.object({
  /** `1080p`, `720p`, `480p` (or the short side of a smaller source). */
  name: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  /** Peak bits per second, as in the master playlist. */
  bandwidth: z.number().int(),
  playlist: z.string(),
});
export type CourseVideoRendition = z.infer<typeof courseVideoRenditionSchema>;

export const courseVideoSchema = z.object({
  id: idSchema,
  lesson_id: idSchema,
  locale: localeSchema.nullable(),
  status: z.enum(COURSE_VIDEO_STATUSES),
  source_filename: z.string(),
  source_size: z.number().int(),
  /** Detected from the bytes once the upload is complete. */
  source_container: z.enum(COURSE_VIDEO_CONTAINERS).nullable(),
  duration_s: z.number().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  renditions: z.array(courseVideoRenditionSchema),
  /** `poster.jpg` when the processing made one (admin preview under `/hls/`). */
  poster_file: z.string().nullable(),
  /** 0..1 while processing; while importing, the share downloaded (null when the size is unknown). */
  progress: z.number().nullable(),
  /** Processing attempts of the current run (at most 3, then `failed`). */
  attempts: z.number().int(),
  error: z.string().nullable(),
  /** Duration of the processing job that made the video ready. */
  compute_s: z.number().nullable(),
  /** Upper bound in USD from `compute_s` (see `COURSE_VIDEO_COST_PER_SECOND_USD`). */
  estimated_cost_usd: z.number().nullable(),
  replaces_id: idSchema.nullable(),
  queued_at: timestampSchema.nullable(),
  started_at: timestampSchema.nullable(),
  ready_at: timestampSchema.nullable(),
  created_by: z.string().nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  deleted_at: timestampSchema.nullable(),
});
export type CourseVideo = z.infer<typeof courseVideoSchema>;

export const courseVideoDetailSchema = courseVideoSchema.extend({
  /** False when this installation has no video processing: the video stays queued. */
  transcoder_available: z.boolean(),
});
export type CourseVideoDetail = z.infer<typeof courseVideoDetailSchema>;

export const createCourseVideoUploadSchema = z.strictObject({
  filename: fileNameSchema,
  /** Bytes of the file; above `COURSE_VIDEO_MAX_BYTES` the upload is refused (413). */
  size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  /** Language of the video; null or omitted = the course language. */
  locale: localeSchema.nullable().optional(),
});
export type CreateCourseVideoUploadInput = z.infer<typeof createCourseVideoUploadSchema>;

export const courseVideoUploadSchema = z.object({
  video_id: idSchema,
  upload_id: z.string(),
  part_size: z.number().int(),
  /** The pending video of the same lesson and language that went to the trash. */
  replaced_id: idSchema.nullable(),
});
export type CourseVideoUpload = z.infer<typeof courseVideoUploadSchema>;

export const courseVideoPartSchema = z.object({
  part: z.number().int().min(1).max(COURSE_VIDEO_MAX_PARTS),
  etag: z.string().min(1).max(200),
});
export type CourseVideoPart = z.infer<typeof courseVideoPartSchema>;
export const courseVideoPartParamSchema = z.object({
  id: idSchema,
  part: z.coerce.number().pipe(courseVideoPartSchema.shape.part),
});
export const courseVideoUploadQuerySchema = mediaUploadQuerySchema;

export const completeCourseVideoUploadSchema = z.strictObject({
  upload_id: mediaUploadQuerySchema.shape.upload_id,
  parts: z.array(courseVideoPartSchema).min(1).max(COURSE_VIDEO_MAX_PARTS),
});
export type CompleteCourseVideoUploadInput = z.infer<typeof completeCourseVideoUploadSchema>;

/** Body of the `complete_url` of a signed upload (lesson video or file). */
export const completeSignedUploadSchema = z.strictObject({
  parts: z.array(courseVideoPartSchema).min(1).max(COURSE_VIDEO_MAX_PARTS),
});

export const importCourseVideoSchema = z.strictObject({
  url: importUrlSchema,
  /** Language of the video; null or omitted = the course language. */
  locale: localeSchema.nullable().optional(),
  filename: importFilenameSchema,
});
export type ImportCourseVideoInput = z.infer<typeof importCourseVideoSchema>;

export const courseVideoUploadUrlInputSchema = z.strictObject({
  filename: fileNameSchema,
  size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  locale: localeSchema.nullable().optional(),
});
export type CourseVideoUploadUrlInput = z.infer<typeof courseVideoUploadUrlInputSchema>;

export const courseVideoUploadUrlSchema = z.object({
  video_id: idSchema,
  /** The pending video of the same lesson and language that went to the trash. */
  replaced_id: idSchema.nullable(),
  ...signedUploadFields,
});
export type CourseVideoUploadUrl = z.infer<typeof courseVideoUploadUrlSchema>;

export const courseVideoHlsParamSchema = z.object({
  id: idSchema,
  file: z
    .string()
    .regex(COURSE_HLS_FILE_RE)
    .describe('`master.m3u8`, a rendition playlist, a segment or `poster.jpg`.'),
});

// ----------------------------------------------------------------- portal

/** Longest portal title and welcome text (plain text, shown as text, never as HTML). */
export const PORTAL_TITLE_MAX = 100;
export const PORTAL_WELCOME_MAX = 2000;
export const PORTAL_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/** Share of a video watched that completes a lesson, unless the admin changes it. */
export const PORTAL_COMPLETION_DEFAULT = 0.9;

// Control characters (line breaks included) never belong in a title.
const NO_CONTROL_RE = /^[^\u0000-\u001f\u007f]*$/;
// The welcome text keeps its line breaks and tabs, nothing else below U+0020.
const TEXT_RE = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;

const portalTitleSchema = z
  .string()
  .trim()
  .max(PORTAL_TITLE_MAX)
  .regex(NO_CONTROL_RE, 'no line breaks or control characters');
const portalWelcomeSchema = z
  .string()
  .trim()
  .max(PORTAL_WELCOME_MAX)
  .regex(TEXT_RE, 'no control characters');

/** Title and welcome text of the portal in one language; null shows the base text. */
export const portalTextsSchema = z.object({
  title: z.string().nullable(),
  welcome: z.string().nullable(),
});
export type PortalTexts = z.infer<typeof portalTextsSchema>;

/** Student portal settings (tenant_meta `portal.*`). */
export const portalSettingsSchema = z.object({
  enabled: z.boolean(),
  title: z.string().nullable(),
  welcome: z.string().nullable(),
  /** Title and welcome text per language; a language without them shows the base texts. */
  translations: z.partialRecord(localeSchema, portalTextsSchema),
  primary_color: z.string().nullable(),
  use_workspace_logo: z.boolean(),
  /** Portal language when the student and the browser give none; null = the workspace language. */
  default_locale: localeSchema.nullable(),
  password_login: z.boolean(),
  completion_threshold: z.number(),
  turnstile: z.boolean(),
});
export type PortalSettings = z.infer<typeof portalSettingsSchema>;

/** PUT replaces the settings: an omitted field takes its default (null texts, threshold 0.9). */
export const updatePortalSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  title: portalTitleSchema.nullable().optional(),
  welcome: portalWelcomeSchema.nullable().optional(),
  /** Per language; empty texts are dropped (the base text shows). */
  translations: z
    .partialRecord(
      localeSchema,
      z.strictObject({
        title: portalTitleSchema.nullable().optional(),
        welcome: portalWelcomeSchema.nullable().optional(),
      }),
    )
    .optional(),
  primary_color: z.string().regex(PORTAL_COLOR_RE, 'expected #rrggbb').nullable().optional(),
  use_workspace_logo: z.boolean().default(true),
  default_locale: localeSchema.nullable().optional(),
  password_login: z.boolean().default(true),
  completion_threshold: z.number().min(0.5).max(1).default(PORTAL_COMPLETION_DEFAULT),
  turnstile: z.boolean().default(false),
});
export type UpdatePortalSettingsInput = z.infer<typeof updatePortalSettingsSchema>;

export const PORTAL_SESSION_ORIGINS = ['link', 'password'] as const;
export type PortalSessionOrigin = (typeof PORTAL_SESSION_ORIGINS)[number];

export const contactPortalSessionSchema = z.object({
  id: idSchema,
  origin: z.enum(PORTAL_SESSION_ORIGINS),
  /** Coarse label ("Chrome on macOS"), always shown. */
  device: z.string(),
  /** Null without `contacts:read_sensitive` (see `masked`). */
  ip: z.string().nullable(),
  user_agent: z.string().nullable(),
  country: z.string().nullable(),
  created_at: timestampSchema,
  last_seen_at: timestampSchema,
  expires_at: timestampSchema,
  revoked_at: timestampSchema.nullable(),
  /** Not revoked and not expired (idle or absolute). */
  active: z.boolean(),
});
export type ContactPortalSession = z.infer<typeof contactPortalSessionSchema>;

/** Portal identity of one contact, as the admin sees it. */
export const contactPortalSchema = z.object({
  contact_id: idSchema,
  account: z
    .object({
      email: z.string(),
      locale: localeSchema.nullable(),
      bound_at: timestampSchema,
      has_password: z.boolean(),
    })
    .nullable(),
  /** Sessions newest first (at most 50), revoked and expired ones included until the purge. */
  sessions: z.array(contactPortalSessionSchema),
  /** Network details hidden: the caller lacks `contacts:read_sensitive`. */
  masked: z.boolean(),
  /**
   * No account yet and the primary email is also the primary email of another
   * contact: no link is sent to an ambiguous address until the duplicates are merged or fixed.
   */
  ambiguous_email: z.boolean(),
  /** Live, not merged, with at least one visible lesson (who may log in). */
  eligible: z.boolean(),
  /**
   * No account yet and no sign-in link can reach the contact: `no_primary_email` (no address or
   * only secondary ones, e.g. kept so after a phone match: mark the right one primary),
   * `email_in_use` (the primary email already signs in to another contact's account).
   */
  link_blocked: z.enum(['no_primary_email', 'email_in_use']).nullable(),
});
export type ContactPortal = z.infer<typeof contactPortalSchema>;

/** Where the portal is reachable, for the admin page (`GET /portal/status`). */
export const portalStatusSchema = z.object({
  /** The `portal` domain of the workspace (Settings > Domains), null when none is connected. */
  domain: z
    .object({
      hostname: z.string(),
      status: z.enum(['pending', 'verified', 'failed']),
      verified_at: timestampSchema.nullable(),
    })
    .nullable(),
  /** Address of the portal: the verified domain (in local dev also the edge mirror); null otherwise. */
  url: z.string().nullable(),
  /** The installation has Turnstile keys: the `turnstile` setting has an effect. */
  turnstile_available: z.boolean(),
});
export type PortalStatus = z.infer<typeof portalStatusSchema>;

export const portalSessionsRevokedSchema = z.object({ revoked: z.number().int() });
export const portalIdentityResetSchema = z.object({
  /** The contact had an account (now unlinked). */
  unlinked: z.boolean(),
  revoked_sessions: z.number().int(),
});

// ------------------------------------------------------------- statistics

/** Sort keys of the students of a course: last activity, completed lessons, time watched. */
export const COURSE_STUDENT_SORTS = ['last_activity', 'progress', 'watched'] as const;
export type CourseStudentSort = (typeof COURSE_STUDENT_SORTS)[number];

/** Filter and sort of the students of a course. */
export const courseStudentsFilterSchema = z.object({
  /** Part of the name or of the primary email. */
  q: z.string().trim().max(200).optional(),
  sort: z.enum(COURSE_STUDENT_SORTS).default('last_activity'),
  direction: z.enum(['asc', 'desc']).default('desc'),
});
export type CourseStudentsFilter = z.infer<typeof courseStudentsFilterSchema>;

/** The CSV export filters only: its rows come in contact order (stable while students watch). */
export const courseStudentsExportQuerySchema = courseStudentsFilterSchema.pick({ q: true });

export const listCourseStudentsQuerySchema = courseStudentsFilterSchema.extend({
  ...listQuery,
  /** `true` also counts every matching student (`total`). */
  include_total: z.enum(['true', 'false']).optional(),
});
export type ListCourseStudentsQuery = z.infer<typeof listCourseStudentsQuerySchema>;

/** A contact enrolled in a course (first activity in the portal), with its counters. */
export const courseStudentSchema = z.object({
  contact_id: idSchema,
  /** Display name of the contact (the email when it has no name). */
  name: z.string(),
  email: z.string().nullable(),
  started_at: timestampSchema,
  last_activity_at: timestampSchema,
  /** Every published lesson completed (null again if a new lesson is published). */
  completed_at: timestampSchema.nullable(),
  /** Completed lessons among the published ones. */
  completed_lessons: z.number().int(),
  /** `completed_lessons` over `published_lessons`, whole percent rounded down. */
  percent: z.number().int(),
  /** Seconds of video played on the lessons of the course. */
  watched_s: z.number(),
});
export type CourseStudent = z.infer<typeof courseStudentSchema>;

export const courseStudentsPageSchema = z.object({
  data: z.array(courseStudentSchema),
  next_cursor: z.string().nullable(),
  /** Matching students, only with `include_total=true`. */
  total: z.number().int().nullable(),
  /** Published lessons of the course: the denominator of `percent`. */
  published_lessons: z.number().int(),
});
export type CourseStudentsPage = z.infer<typeof courseStudentsPageSchema>;

/** One lesson of the course report (lessons not in the trash, admin order). */
export const courseReportLessonSchema = z.object({
  id: idSchema,
  module_id: idSchema,
  module_title: z.string(),
  title: z.string(),
  status: statusSchema,
  /** Students who opened the player or marked the lesson. */
  started: z.number().int(),
  /** Students with the lesson completed now. */
  completed: z.number().int(),
  /** Average seconds played by the students who played its video; null when nobody did. */
  avg_watched_s: z.number().nullable(),
  /** Average furthest point reached in the video, whole percent rounded down; null without video progress. */
  avg_percent: z.number().int().nullable(),
});
export type CourseReportLesson = z.infer<typeof courseReportLessonSchema>;

export const courseReportSchema = z.object({
  course_id: idSchema,
  published_lessons: z.number().int(),
  /** Enrolled contacts (not deleted). */
  students: z.number().int(),
  /** Of those, the ones with every published lesson completed. */
  completed: z.number().int(),
  lessons: z.array(courseReportLessonSchema),
});
export type CourseReport = z.infer<typeof courseReportSchema>;

/** Progress of one contact on one lesson (every lesson of the course not in the trash). */
export const contactLessonProgressSchema = z.object({
  lesson_id: idSchema,
  module_title: z.string(),
  title: z.string(),
  status: statusSchema,
  /** Null: never opened. */
  started_at: timestampSchema.nullable(),
  completed_at: timestampSchema.nullable(),
  /** How it was completed: the player (`auto`) or the student's button (`manual`). */
  completed_by: z.enum(['auto', 'manual']).nullable(),
  watched_s: z.number(),
  last_position_s: z.number(),
  /** Furthest point reached in the video, whole percent; null without a video length. */
  video_percent: z.number().int().nullable(),
});
export type ContactLessonProgress = z.infer<typeof contactLessonProgressSchema>;

export const contactCourseProgressSchema = z.object({
  course_id: idSchema,
  title: z.string(),
  status: statusSchema,
  started_at: timestampSchema,
  last_activity_at: timestampSchema,
  completed_at: timestampSchema.nullable(),
  completed_lessons: z.number().int(),
  published_lessons: z.number().int(),
  percent: z.number().int(),
  watched_s: z.number(),
  lessons: z.array(contactLessonProgressSchema),
});
export type ContactCourseProgress = z.infer<typeof contactCourseProgressSchema>;

/** `GET /contacts/{id}/courses`: the courses the contact started, latest activity first. */
export const contactCoursesSchema = z.object({
  contact_id: idSchema,
  courses: z.array(contactCourseProgressSchema),
});
export type ContactCourses = z.infer<typeof contactCoursesSchema>;
