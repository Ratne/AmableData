import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  completeCourseVideoUploadSchema,
  COURSE_VIDEO_MAX_BYTES,
  courseVideoDetailSchema,
  courseVideoHlsParamSchema,
  courseVideoPartParamSchema,
  courseVideoPartSchema,
  courseVideoUploadQuerySchema,
  courseVideoUploadSchema,
  createCourseVideoUploadSchema,
  deletedResponseSchema,
  errorResponseSchema,
  idParamSchema,
  MEDIA_PART_BYTES,
  type CourseVideo,
} from '@amable/api-types';
import type { Context } from 'hono';
import { ulid } from 'ulid';
import { enforceLimit } from '../auth/helpers';
import { RATE_RULES } from '../auth/rate-limit';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { notFound } from '../crm/errors';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../middleware';
import { fileExtension, fileHeaders } from '../pages/media';
import { reportApiError } from '../platform/telemetry/api';
import {
  detectVideoContainer,
  hlsContentType,
  rangedObject,
  rewritePlaylist,
  VIDEO_CONTAINER_TYPES,
} from './hls';
import { cancelVideoJob, dispatch } from './transcode/dispatch';
import { enqueueVideoJob, ensureVideoJob, videoJobOf } from './transcode/jobs';
import type { CourseVideoRecord } from './videos';

type Ctx = Context<AppEnv>;

const videosTag = ['Course videos'];
const errorJson = (description: string) => json(errorResponseSchema, description);

/** Head read at the end of an upload to detect the container (EBML DocType included). */
const SNIFF_BYTES = 4096;
const HLS_PREFIX_RE = /^hls\/[0-9A-HJKMNP-TV-Z]{26}$/;

/** Expired, already completed or cancelled, or parts that do not match: the upload starts again. */
const refused = (): HttpError => new HttpError(409, 'upload_not_found');

const tenantId = (c: Ctx): string => getTenant(c).tenant.id;

/** Folder of a video on R2; the source keeps the extension of the uploaded name. */
const videoDir = (c: Ctx, videoId: string): string =>
  `tenants/${tenantId(c)}/courses/videos/${videoId}/`;

function detail(c: Ctx, video: CourseVideo | CourseVideoRecord) {
  const {
    source_key: _key,
    hls_prefix: _prefix,
    job_id: _job,
    ...out
  } = video as CourseVideoRecord;
  return { ...out, transcoder_available: c.env.VIDEO_TRANSCODER !== undefined };
}

/** Fills free transcoding slots after the response (the cron does it otherwise, e.g. in tests). */
function kick(c: Ctx): void {
  try {
    c.executionCtx.waitUntil(
      dispatch(c.env).catch((error: unknown) => console.error('[videos] dispatch failed', error)),
    );
  } catch {
    // No execution context: the 5-minute cron starts the job.
  }
}

/** The live video while its upload is open, else 409 (finished, cancelled or replaced). */
async function uploadingVideo(c: Ctx, id: string): Promise<CourseVideoRecord> {
  const video = await callCrm(c, 'courses.videos.get', { id });
  if (video.deleted_at !== null) throw notFound('course video', id);
  if (video.status !== 'uploading') throw refused();
  return video;
}

/** Lesson videos REST v2 routes (relative to `/api/v2/t/{slug}`). */
export function registerCourseVideoRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/video/uploads',
      tags: videosTag,
      summary: 'Start the upload of a lesson video up to 10 GiB, sent in parts',
      description:
        'One video per lesson and `locale` (null = the course language). A video of the same language still uploading, waiting or being processed goes to the trash (`replaced_id`); the ready one stays visible to the students until the new one is ready.',
      request: { params: idParamSchema, body: jsonBody(createCourseVideoUploadSchema) },
      responses: {
        201: json(courseVideoUploadSchema, 'Where and how to send the parts'),
        413: errorJson('Larger than 10 GiB'),
      },
    }),
    async (c) => {
      await enforceLimit(
        c.get('services').limiter,
        RATE_RULES.mediaUpload,
        `${tenantId(c)}:${getAuth(c).user.id}`,
      );
      const { id: lessonId } = c.req.valid('param');
      const { filename, size, locale = null } = c.req.valid('json');
      if (size > COURSE_VIDEO_MAX_BYTES) {
        return c.json({ error: 'payload_too_large', message: 'videos are at most 10 GiB' }, 413);
      }
      const lesson = await callCrm(c, 'courses.lessons.get', { id: lessonId });
      if (lesson.deleted_at !== null) throw notFound('course lesson', lessonId);
      const videoId = ulid();
      const key = `${videoDir(c, videoId)}source.${fileExtension(filename)}`;
      const started = await c.env.FILES.createMultipartUpload(key);
      let created;
      try {
        created = await callCrm(c, 'courses.videos.createUpload', {
          id: videoId,
          lesson_id: lessonId,
          locale,
          source_key: key,
          source_filename: filename,
          source_size: size,
        });
      } catch (error) {
        await c.env.FILES.resumeMultipartUpload(key, started.uploadId)
          .abort()
          .catch(() => undefined);
        throw error;
      }
      const replaced = created.replaced;
      if (replaced !== null) {
        await cancelVideoJob(c.env, replaced.id);
        // A slot may be free now.
        kick(c);
      }
      await audit(c, 'courses.video_upload_started', {
        target: videoId,
        details: { lesson_id: lessonId, locale, filename, size, replaced_id: replaced?.id ?? null },
      });
      return c.json(
        {
          video_id: videoId,
          upload_id: started.uploadId,
          part_size: MEDIA_PART_BYTES,
          replaced_id: replaced?.id ?? null,
        },
        201,
      );
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courseVideos/{id}/uploads/parts/{part}',
      tags: videosTag,
      summary: 'Send one part (raw body). Every part but the last has the size of `part_size`',
      request: {
        params: courseVideoPartParamSchema,
        query: courseVideoUploadQuerySchema,
        body: {
          required: true,
          content: {
            'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
          },
        },
      },
      responses: {
        200: json(courseVideoPartSchema, 'Keep it for the completion'),
        409: errorJson('Unknown, finished or cancelled upload'),
        413: errorJson('Larger than a part'),
      },
    }),
    async (c) => {
      const { id, part } = c.req.valid('param');
      const tooLarge = () => c.json({ error: 'payload_too_large', message: 'part too large' }, 413);
      if (Number(c.req.header('content-length') ?? '0') > MEDIA_PART_BYTES) return tooLarge();
      const video = await uploadingVideo(c, id);
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength > MEDIA_PART_BYTES) return tooLarge();
      if (bytes.byteLength === 0) throw new HttpError(400, 'empty_part');
      const sent = await c.env.FILES.resumeMultipartUpload(
        video.source_key,
        c.req.valid('query').upload_id,
      )
        .uploadPart(part, bytes)
        .catch((error: unknown) => {
          console.error('[videos] part failed', error);
          throw refused();
        });
      return c.json({ part: sent.partNumber, etag: sent.etag }, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseVideos/{id}/uploads/complete',
      tags: videosTag,
      summary: 'Join the parts: the video waits for its processing (HLS renditions)',
      description:
        'The container (MP4, MOV, WebM, Matroska) is detected from the content; anything else is refused (415) and removed. Sent again after a lost response, it returns the video as it is.',
      request: { params: idParamSchema, body: jsonBody(completeCourseVideoUploadSchema) },
      responses: {
        200: json(courseVideoDetailSchema, 'The video, queued for processing'),
        409: errorJson('Unknown, finished or cancelled upload'),
        413: errorJson('Larger than 10 GiB'),
        415: errorJson('Not an MP4, MOV, WebM or Matroska video'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { upload_id, parts } = c.req.valid('json');
      const current = await callCrm(c, 'courses.videos.get', { id });
      if (current.deleted_at !== null) throw notFound('course video', id);
      if (current.status !== 'uploading') {
        // A retry after a lost response: the job may be missing if the first call failed after the video.
        if (current.status === 'queued') {
          await ensureVideoJob(c.env.DB, { tenantId: tenantId(c), videoId: id, now: Date.now() });
          kick(c);
        }
        return c.json(detail(c, current), 200);
      }
      const object = await c.env.FILES.resumeMultipartUpload(current.source_key, upload_id)
        .complete(parts.map(({ part, etag }) => ({ partNumber: part, etag })))
        .catch((error: unknown) => {
          console.error('[videos] completion failed', error);
          throw refused();
        });
      const refuse = async (status: 413 | 415, error: string, message: string) => {
        await c.env.FILES.delete(current.source_key).catch(() => undefined);
        await callCrm(c, 'courses.videos.abortUpload', { id });
        await audit(c, 'courses.video_refused', { target: id, details: { reason: error } });
        return c.json({ error, message }, status);
      };
      if (object.size > COURSE_VIDEO_MAX_BYTES) {
        return refuse(413, 'payload_too_large', 'videos are at most 10 GiB');
      }
      const start = await c.env.FILES.get(current.source_key, {
        range: { offset: 0, length: Math.min(SNIFF_BYTES, object.size) },
      });
      const head = start === null ? new Uint8Array() : new Uint8Array(await start.arrayBuffer());
      const container = detectVideoContainer(head);
      if (container === null) {
        return refuse(415, 'unsupported_media_type', 'only MP4, MOV, WebM and Matroska videos');
      }
      const video = await callCrm(c, 'courses.videos.uploaded', {
        id,
        source_size: object.size,
        source_container: container,
      });
      await enqueueVideoJob(c.env.DB, { tenantId: tenantId(c), videoId: id, now: Date.now() });
      await audit(c, 'courses.video_uploaded', {
        target: id,
        details: { lesson_id: video.lesson_id, locale: video.locale, size: object.size, container },
      });
      kick(c);
      return c.json(detail(c, video), 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseVideos/{id}/uploads',
      tags: videosTag,
      summary: 'Cancel a video upload in progress (the video goes to the trash)',
      request: { params: idParamSchema, query: courseVideoUploadQuerySchema },
      responses: {
        200: json(deletedResponseSchema, 'Cancelled'),
        409: errorJson('The upload is already complete'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const video = await uploadingVideo(c, id);
      await c.env.FILES.resumeMultipartUpload(video.source_key, c.req.valid('query').upload_id)
        .abort()
        .catch(() => undefined);
      const result = await callCrm(c, 'courses.videos.abortUpload', { id });
      await audit(c, 'courses.video_upload_cancelled', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseVideos/{id}',
      tags: videosTag,
      summary: 'Get a lesson video: status, progress, renditions, error and estimated cost',
      description:
        '`transcoder_available: false` means this installation has no video processing: the video stays queued.',
      request: { params: idParamSchema },
      responses: { 200: json(courseVideoDetailSchema, 'The video') },
    }),
    async (c) =>
      c.json(detail(c, await callCrm(c, 'courses.videos.get', c.req.valid('param'))), 200),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseVideos/{id}/retry',
      tags: videosTag,
      summary: 'Process a failed video again (three new attempts)',
      description:
        'A video left waiting or processing without a job in the processing queue (an earlier step failed half way) is queued again as it is.',
      request: { params: idParamSchema },
      responses: {
        200: json(courseVideoDetailSchema, 'The video, queued'),
        409: errorJson('The video is not failed'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const current = await callCrm(c, 'courses.videos.get', { id });
      if (
        current.deleted_at === null &&
        (current.status === 'queued' || current.status === 'processing') &&
        (await videoJobOf(c.env.DB, id)) === null
      ) {
        await ensureVideoJob(c.env.DB, { tenantId: tenantId(c), videoId: id, now: Date.now() });
        await audit(c, 'courses.video_retried', {
          target: id,
          details: { status: current.status },
        });
        kick(c);
        return c.json(detail(c, current), 200);
      }
      const video = await callCrm(c, 'courses.videos.retry', { id });
      await enqueueVideoJob(c.env.DB, { tenantId: tenantId(c), videoId: id, now: Date.now() });
      await audit(c, 'courses.video_retried', { target: id });
      kick(c);
      return c.json(detail(c, video), 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseVideos/{id}/retranscode',
      tags: videosTag,
      summary: 'Process a ready video again from its original: a new video replaces it once ready',
      description:
        'The ready video stays visible to the students meanwhile. A video of the same language still uploading, waiting or being processed goes to the trash.',
      request: { params: idParamSchema },
      responses: {
        201: json(courseVideoDetailSchema, 'The new video, queued'),
        409: errorJson('The video is not ready'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const newId = ulid();
      const { video, replaced } = await callCrm(c, 'courses.videos.retranscode', {
        id,
        new_id: newId,
      });
      if (replaced !== null) await cancelVideoJob(c.env, replaced.id);
      await enqueueVideoJob(c.env.DB, { tenantId: tenantId(c), videoId: newId, now: Date.now() });
      await audit(c, 'courses.video_retranscoded', {
        target: newId,
        details: { replaces_id: id, replaced_id: replaced?.id ?? null },
      });
      kick(c);
      return c.json(detail(c, video), 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseVideos/{id}',
      tags: videosTag,
      summary: 'Move a lesson video to the trash: students stop seeing it, its processing stops',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { status, job_id: _job, ...result } = await callCrm(c, 'courses.videos.delete', { id });
      if (status === 'queued' || status === 'processing') {
        await cancelVideoJob(c.env, id);
        // A slot may be free now.
        kick(c);
      }
      await audit(c, 'courses.video_deleted', { target: id, details: { status } });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseVideos/{id}/hls/{file}',
      tags: videosTag,
      summary: 'A file of the processed video (admin preview: playlists, segments, poster)',
      description:
        'Playlists point to this same route; segments support `Range`. Students get the video from the portal, never from here.',
      request: { params: courseVideoHlsParamSchema },
      responses: { 200: { description: 'File bytes' } },
    }),
    async (c) => {
      const { id, file } = c.req.valid('param');
      const video = await callCrm(c, 'courses.videos.get', { id });
      const prefix = video.hls_prefix;
      if (prefix === null || !HLS_PREFIX_RE.test(prefix)) {
        return c.json({ error: 'not_found', message: 'the video is not processed' }, 404);
      }
      const key = `${videoDir(c, id)}${prefix}/${file}`;
      const headers = {
        'content-type': hlsContentType(file),
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=3600',
      };
      if (!file.endsWith('.m3u8')) {
        const head = await c.env.FILES.head(key);
        if (head === null) return c.json({ error: 'not_found', message: 'file missing' }, 404);
        return (await rangedObject(
          c.env.FILES,
          key,
          head.size,
          c.req.header('range'),
          headers,
        )) as never;
      }
      const object = await c.env.FILES.get(key);
      if (object === null) return c.json({ error: 'not_found', message: 'file missing' }, 404);
      const base = c.req.path.slice(0, c.req.path.lastIndexOf('/'));
      const playlist = rewritePlaylist(await object.text(), (name) => `${base}/${name}`);
      if (playlist === null) {
        reportApiError(c, new Error(`invalid URI in the playlist ${file} of video ${id}`));
        return c.json({ error: 'bad_gateway', message: 'invalid playlist' }, 502);
      }
      return new Response(playlist, { headers }) as never;
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseVideos/{id}/source',
      tags: videosTag,
      summary: 'The original video (admin preview only, supports Range)',
      request: { params: idParamSchema },
      responses: { 200: { description: 'Video bytes' } },
    }),
    async (c) => {
      const video = await callCrm(c, 'courses.videos.get', c.req.valid('param'));
      if (video.source_container === null) {
        return c.json({ error: 'not_found', message: 'the upload is not complete' }, 404);
      }
      return (await rangedObject(
        c.env.FILES,
        video.source_key,
        video.source_size,
        c.req.header('range'),
        {
          ...fileHeaders(VIDEO_CONTAINER_TYPES[video.source_container], video.source_filename),
          'cache-control': 'private, max-age=3600',
        },
      )) as never;
    },
  );
}
