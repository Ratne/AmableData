import { z } from 'zod';
import {
  completeCourseVideoUploadSchema,
  completeSignedUploadSchema,
  COURSE_VIDEO_CONTAINERS,
  courseVideoHlsParamSchema,
  courseVideoPartSchema,
  courseVideoRenditionSchema,
  courseVideoUploadUrlSchema,
  importCourseVideoSchema,
} from '../courses/index';
import { idSchema, timestampSchema } from '../crm/common';
import { mediaUploadQuerySchema } from '../pages/index';
import {
  videoDefinitionPatchSchema,
  videoDefinitionSchema,
  videoPlayerSettingsPatchSchema,
  videoPlayerSettingsSchema,
} from './definition';

export * from './definition';
export * from './public';
export * from './steps';

/**
 * Videos REST v2: videos published with an embed code on any page, their
 * source versions (the first upload and every replacement), captions, player
 * templates, galleries and viewing statistics.
 */

export const VIDEO_STATUSES = ['empty', 'processing', 'ready', 'failed'] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];
export const VIDEO_SOURCE_STATUSES = [
  'uploading',
  'importing',
  'queued',
  'processing',
  'ready',
  'failed',
] as const;
export type VideoSourceStatus = (typeof VIDEO_SOURCE_STATUSES)[number];

/** Captions kept as text in the tenant database: an hour of speech is about 100 KB. */
export const VIDEO_CAPTION_MAX_CHARS = 500_000;
export const VIDEO_MAX_CAPTIONS = 30;
export const VIDEO_GALLERY_MAX_ITEMS = 200;
export const VIDEO_STATS_MAX_DAYS = 90;
export const VIDEO_STATS_DEFAULT_DAYS = 30;
/** How long the previous version stays available to who is watching it when a video is replaced. */
export const VIDEO_REPLACED_GRACE_MS = 48 * 3600 * 1000;

const nameSchema = z.string().trim().min(1).max(200);
/** Public id of a video or gallery: 21 random characters, kept for ever. */
export const VIDEO_EMBED_ID_RE = /^[A-Za-z0-9_-]{21}$/;

export const videoSourceSchema = z.object({
  id: idSchema,
  status: z.enum(VIDEO_SOURCE_STATUSES),
  source_filename: z.string(),
  source_size: z.number().int(),
  source_container: z.enum(COURSE_VIDEO_CONTAINERS).nullable(),
  duration_s: z.number().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  renditions: z.array(courseVideoRenditionSchema),
  poster_file: z.string().nullable(),
  /** 0..1 while importing or processing; null when unknown. */
  progress: z.number().nullable(),
  attempts: z.number().int(),
  error: z.string().nullable(),
  created_at: timestampSchema,
  ready_at: timestampSchema.nullable(),
});
export type VideoSource = z.infer<typeof videoSourceSchema>;

export const videoCaptionSchema = z.object({
  /** BCP 47 language, e.g. `it` or `pt-BR`. */
  locale: z.string(),
  label: z.string(),
  updated_at: timestampSchema,
});
export type VideoCaption = z.infer<typeof videoCaptionSchema>;

export const videoSummarySchema = z.object({
  id: idSchema,
  embed_id: z.string(),
  name: z.string(),
  folder_id: idSchema.nullable(),
  /** `processing` while the first version is uploaded or processed; a replacement never leaves `ready`. */
  status: z.enum(VIDEO_STATUSES),
  duration_s: z.number().nullable(),
  /** The version visitors watch, for its files under `/videoVersions/{id}/hls/`. */
  source_id: idSchema.nullable(),
  /** `poster.jpg` when the processing made one. */
  poster_file: z.string().nullable(),
  /** Image chosen in the settings; empty when the automatic one is used. */
  poster_url: z.string(),
  cta_count: z.number().int(),
  expires_at: timestampSchema.nullable(),
  /** Plays with sound in the last 30 days. */
  plays: z.number().int(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  deleted_at: timestampSchema.nullable(),
});
export type VideoSummary = z.infer<typeof videoSummarySchema>;

export const videoSchema = videoSummarySchema.extend({
  definition: videoDefinitionSchema,
  template_id: idSchema.nullable(),
  /** The version visitors watch. */
  source: videoSourceSchema.nullable(),
  /** A new version being uploaded or processed, or the one that failed. */
  pending: videoSourceSchema.nullable(),
  captions: z.array(videoCaptionSchema),
  /** False when this installation has no video processing: versions stay queued. */
  transcoder_available: z.boolean(),
  /** Calls to action, moments and chapters that start after the end of the video. */
  warnings: z.array(z.object({ path: z.string(), message: z.string() })),
});
export type Video = z.infer<typeof videoSchema>;

export const videoListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  per_page: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  /** A folder id, or `none` for videos without folder. */
  folder_id: z.union([z.literal('none'), idSchema]).optional(),
  status: z.enum(VIDEO_STATUSES).optional(),
  /** `true`: only the trash. */
  trash: z.enum(['true', 'false']).optional(),
});
export type VideoListQuery = z.infer<typeof videoListQuerySchema>;
export const videoListSchema = z.object({
  data: z.array(videoSummarySchema),
  total: z.number().int(),
  page: z.number().int(),
  per_page: z.number().int(),
});
export type VideoList = z.infer<typeof videoListSchema>;

export const createVideoSchema = z.strictObject({
  name: nameSchema,
  folder_id: idSchema.nullable().optional(),
  /** Player settings to start from; omitted: the default template of the workspace, if any. */
  template_id: idSchema.nullable().optional(),
  definition: videoDefinitionPatchSchema.optional(),
});
export type CreateVideoInput = z.infer<typeof createVideoSchema>;
export const updateVideoSchema = z.strictObject({
  name: nameSchema.optional(),
  folder_id: idSchema.nullable().optional(),
  /** Each section given is merged; lists are replaced whole. Calls to action of type `html` need `videos:html`. */
  definition: videoDefinitionPatchSchema.optional(),
});
export type UpdateVideoInput = z.infer<typeof updateVideoSchema>;
export const applyVideoTemplateSchema = z.strictObject({ template_id: idSchema });

// ---------------------------------------------------------------- uploads

export const createVideoUploadSchema = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  /** Bytes of the file, at most 10 GiB. */
  size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type CreateVideoUploadInput = z.infer<typeof createVideoUploadSchema>;
export const videoUploadSchema = z.object({
  source_id: idSchema,
  upload_id: z.string(),
  part_size: z.number().int(),
});
export type VideoUpload = z.infer<typeof videoUploadSchema>;
export const videoPartParamSchema = z.object({
  id: idSchema,
  part: z.coerce.number().pipe(courseVideoPartSchema.shape.part),
});
export const videoUploadQuerySchema = mediaUploadQuerySchema;
export const cancelVideoUploadQuerySchema = mediaUploadQuerySchema.partial();
export const videoVersionFileParamSchema = courseVideoHlsParamSchema;
export const videoPartSchema = courseVideoPartSchema;
export const completeVideoUploadSchema = completeCourseVideoUploadSchema;
export const completeVideoLinkSchema = completeSignedUploadSchema;
export const importVideoSchema = importCourseVideoSchema.omit({ locale: true });
export type ImportVideoInput = z.infer<typeof importVideoSchema>;
export const videoUploadUrlSchema = courseVideoUploadUrlSchema
  .omit({ video_id: true, replaced_id: true })
  .extend({ source_id: idSchema });
export type VideoUploadUrl = z.infer<typeof videoUploadUrlSchema>;

export const videoCaptionParamSchema = z.object({
  id: idSchema,
  locale: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/, 'expected a language such as it or pt-BR'),
});
export const putVideoCaptionSchema = z.strictObject({
  /** Name in the menu of the player, e.g. `Italiano`. */
  label: z.string().trim().min(1).max(60),
  /** WebVTT or SRT text. */
  content: z.string().min(1).max(VIDEO_CAPTION_MAX_CHARS),
});
export type PutVideoCaptionInput = z.infer<typeof putVideoCaptionSchema>;

// ------------------------------------------------------ folders, templates

export const videoFolderSchema = z.object({
  id: idSchema,
  name: z.string(),
  video_count: z.number().int(),
  created_at: timestampSchema,
});
export type VideoFolder = z.infer<typeof videoFolderSchema>;
export const videoFolderListSchema = z.object({ data: z.array(videoFolderSchema) });
export const videoFolderInputSchema = z.strictObject({ name: nameSchema });

export const videoTemplateSchema = z.object({
  id: idSchema,
  name: z.string(),
  settings: videoPlayerSettingsSchema,
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type VideoTemplate = z.infer<typeof videoTemplateSchema>;
export const videoTemplateListSchema = z.object({ data: z.array(videoTemplateSchema) });
export const createVideoTemplateSchema = z.strictObject({
  name: nameSchema,
  /** Copies the player settings of this video. */
  video_id: idSchema.optional(),
  settings: videoPlayerSettingsPatchSchema.optional(),
});
export type CreateVideoTemplateInput = z.infer<typeof createVideoTemplateSchema>;
export const updateVideoTemplateSchema = z.strictObject({
  name: nameSchema.optional(),
  settings: videoPlayerSettingsPatchSchema.optional(),
});
export type UpdateVideoTemplateInput = z.infer<typeof updateVideoTemplateSchema>;

export const videoSettingsSchema = z.object({
  /** Player settings of new videos; null: the built-in ones. */
  default_template_id: idSchema.nullable(),
  /**
   * Treats the `em` / `email` parameter of the page as proof of who is
   * watching: automations start from it. Anyone can forward such a link, so it is off by default.
   */
  trust_email_param: z.boolean(),
});
export type VideoSettings = z.infer<typeof videoSettingsSchema>;
export const updateVideoSettingsSchema = z.strictObject({
  default_template_id: idSchema.nullable().optional(),
  trust_email_param: z.boolean().optional(),
});
export type UpdateVideoSettingsInput = z.infer<typeof updateVideoSettingsSchema>;

// -------------------------------------------------------------- galleries

export const videoGalleryItemSchema = z.strictObject({
  video_id: idSchema,
  /** Empty: the name of the video. */
  title: z.string().trim().max(200).default(''),
});
export const videoGallerySchema = z.object({
  id: idSchema,
  embed_id: z.string(),
  name: z.string(),
  layout: z.enum(['grid', 'playlist']),
  items: z.array(videoGalleryItemSchema),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type VideoGallery = z.infer<typeof videoGallerySchema>;
export const videoGalleryListSchema = z.object({ data: z.array(videoGallerySchema) });
export const createVideoGallerySchema = z.strictObject({
  name: nameSchema,
  layout: videoGallerySchema.shape.layout.default('grid'),
  items: z.array(videoGalleryItemSchema).max(VIDEO_GALLERY_MAX_ITEMS).default([]),
});
export type CreateVideoGalleryInput = z.infer<typeof createVideoGallerySchema>;
export const updateVideoGallerySchema = z.strictObject({
  name: nameSchema.optional(),
  layout: videoGallerySchema.shape.layout.optional(),
  items: z.array(videoGalleryItemSchema).max(VIDEO_GALLERY_MAX_ITEMS).optional(),
});
export type UpdateVideoGalleryInput = z.infer<typeof updateVideoGallerySchema>;

// ------------------------------------------------------ embed, statistics

export const videoEmbedSchema = z.object({
  embed_id: z.string(),
  /** The code to paste in a page. */
  html: z.string(),
  /** For the places that do not accept scripts: no page script, no revealed content. */
  iframe: z.string(),
  /** Example of page content shown at a second of the video. */
  reveal: z.string(),
  /** Example of the page script (`window.amableVideo`). */
  script: z.string(),
  script_url: z.string(),
});
export type VideoEmbed = z.infer<typeof videoEmbedSchema>;

export const videoStatsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(VIDEO_STATS_MAX_DAYS).default(VIDEO_STATS_DEFAULT_DAYS),
});

const count = z.number().int();
export const videoStatsSchema = z.object({
  days: count,
  /** First and last day (UTC), included. */
  from: z.string(),
  to: z.string(),
  totals: z.object({
    /** Players shown on a page. */
    loads: count,
    /** Silent automatic starts: never counted as plays. */
    previews: count,
    /** First playback with sound of a visit. */
    plays: count,
    completes: count,
    /** Seconds watched with sound, and silent. */
    watched_s: count,
    muted_s: count,
    avg_watch_s: z.number(),
    /** Plays over loads, 0..1. */
    play_rate: z.number(),
    /** Plays over silent starts, 0..1; null without silent starts. */
    unmute_rate: z.number().nullable(),
    completion_rate: z.number(),
    /** Sum of the different viewers of each day. */
    viewers: count,
    returning: count,
    /** Some day went over the number of viewers counted one by one. */
    viewers_capped: z.boolean(),
  }),
  series: z.array(
    z.object({
      day: z.string(),
      loads: count,
      previews: count,
      plays: count,
      completes: count,
      watched_s: count,
      viewers: count,
    }),
  ),
  /** Visits that watched each step of the current version; null before the first ones. */
  retention: z
    .object({
      duration_s: z.number(),
      step_s: z.number(),
      points: z.array(z.object({ at_s: z.number(), viewers: count, muted: count })),
    })
    .nullable(),
  ctas: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      start_s: z.number().nullable(),
      views: count,
      clicks: count,
      click_rate: z.number(),
      /** Average second of the video at the click. */
      avg_click_s: z.number().nullable(),
      /** No longer on the video. */
      removed: z.boolean(),
    }),
  ),
  moments: z.array(
    z.object({ id: z.string(), name: z.string(), at_s: z.number().nullable(), count, removed: z.boolean() }),
  ),
  domains: z.array(z.object({ value: z.string(), plays: count })),
  devices: z.array(z.object({ value: z.string(), plays: count })),
  /** When a new version replaced the previous one, in the period. */
  replaced_at: z.array(timestampSchema),
  /** Last views counted; null without any. */
  updated_at: timestampSchema.nullable(),
});
export type VideoStats = z.infer<typeof videoStatsSchema>;
