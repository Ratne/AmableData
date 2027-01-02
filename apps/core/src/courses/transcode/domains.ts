import type { CourseVideo } from '@amable/api-types';
import type { CrmOpOutput } from '../../crm/ops';
import type { AuditDetails } from '../../middleware/audit';

/**
 * The two modules with uploaded videos: lesson videos (`course`) and versions
 * of the videos module (`video`). Same uploads, imports and processing; each
 * has its own table, R2 folder, TenantDb operations and audit names.
 */
export type VideoKind = 'course' | 'video';

export const VIDEO_DOMAINS = {
  course: {
    kind: 'course',
    /** Folder on R2, under `tenants/<tid>/`: `<folder>/<id>/source.<ext>` and `<folder>/<id>/hls/<jobId>/`. */
    folder: 'courses/videos',
    entity: 'course video',
    /** `<audit>_ready`, `<audit>_failed`, `<audit>_uploaded`… */
    audit: 'courses.video',
    ops: {
      get: 'courses.videos.get',
      uploaded: 'courses.videos.uploaded',
      abortUpload: 'courses.videos.abortUpload',
      importProgress: 'courses.videos.importProgress',
      start: 'courses.videos.start',
      fence: 'courses.videos.fence',
      reserveFile: 'courses.videos.reserveFile',
      heartbeat: 'courses.videos.heartbeat',
      complete: 'courses.videos.complete',
      fail: 'courses.videos.fail',
    },
  },
  video: {
    kind: 'video',
    folder: 'videos',
    entity: 'video version',
    audit: 'videos.version',
    ops: {
      get: 'videos.sources.get',
      uploaded: 'videos.sources.uploaded',
      abortUpload: 'videos.sources.abortUpload',
      importProgress: 'videos.sources.importProgress',
      start: 'videos.sources.start',
      fence: 'videos.sources.fence',
      reserveFile: 'videos.sources.reserveFile',
      heartbeat: 'videos.sources.heartbeat',
      complete: 'videos.sources.complete',
      fail: 'videos.sources.fail',
    },
  },
} as const;
export type VideoDomain = (typeof VIDEO_DOMAINS)[VideoKind];
/** A video of the domain once its upload is over. */
export type UploadedVideo<D extends VideoDomain> = CrmOpOutput<D['ops']['uploaded']>;

/** Folder of a video on R2. */
export const videoFolder = (domain: VideoDomain, tenantId: string, id: string): string =>
  `tenants/${tenantId}/${domain.folder}/${id}/`;

/** What a video belongs to, for the audit. */
export const videoScope = (
  video: Pick<CourseVideo, 'lesson_id' | 'locale'> | { video_id: string },
): AuditDetails =>
  'lesson_id' in video
    ? { lesson_id: video.lesson_id, locale: video.locale }
    : { video_id: video.video_id };
