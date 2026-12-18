import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  COURSE_FILE_INLINE_MAX_BYTES,
  COURSE_FILE_MAX_BYTES,
  COURSE_TRACK_MAX_BYTES,
  COURSE_VIDEO_MAX_BYTES,
  courseFileInlineQuerySchema,
  courseFileUploadUrlInputSchema,
  courseFileUploadUrlSchema,
  courseLessonFileImportSchema,
  courseLessonFileSchema,
  courseVideoDetailSchema,
  courseVideoUploadUrlInputSchema,
  courseVideoUploadUrlSchema,
  errorResponseSchema,
  idParamSchema,
  importCourseFileSchema,
  importCourseVideoSchema,
} from '@amable/api-types';
import type { Context } from 'hono';
import { ulid } from 'ulid';
import { enforceLimit } from '../auth/helpers';
import { RATE_RULES } from '../auth/rate-limit';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { notFound } from '../crm/errors';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../middleware';
import { fileExtension } from '../pages/media';
import { isTrackRole } from './files';
import { fileKey, finishFileUpload } from './files-api';
import {
  filenameFromUrl,
  importerName,
  importLoopbackAllowed,
  importUrlProblem,
  importView,
  newImportJob,
} from './imports';
import { mediaActorOf, requestIo } from './media-io';
import { issueUploadLink } from './upload-links';
import { detail, startVideoUpload } from './videos-api';

type Ctx = Context<AppEnv>;

const filesTag = ['Course lesson files'];
const videosTag = ['Course videos'];
const errorJson = (description: string) => json(errorResponseSchema, description);

const tenantId = (c: Ctx): string => getTenant(c).tenant.id;
const limitKey = (c: Ctx): string => `${tenantId(c)}:${getAuth(c).user.id}`;

/** 422 with the reason when the URL cannot be imported (private address, scheme, port…). */
function checkUrl(c: Ctx, url: string): void {
  const problem = importUrlProblem(url, importLoopbackAllowed(c.env));
  if (problem !== null) throw new HttpError(422, 'invalid_url', { message: problem });
}

/** The importers of the installation; 503 on installations without them. */
function importers(c: Ctx) {
  const namespace = c.env.COURSE_IMPORTER;
  if (namespace === undefined) {
    throw new HttpError(503, 'import_unavailable', {
      message: 'imports from a URL are not available on this installation',
    });
  }
  return namespace;
}

/** The importer of one video or file of the tenant. */
function importerOf(c: Ctx, kind: 'video' | 'file', id: string) {
  const namespace = importers(c);
  return namespace.get(namespace.idFromName(importerName(tenantId(c), kind, id)));
}

async function liveLesson(c: Ctx, id: string): Promise<void> {
  const lesson = await callCrm(c, 'courses.lessons.get', { id });
  if (lesson.deleted_at !== null) throw notFound('course lesson', id);
}

/**
 * Ways in for agents (REST v2, relative to `/api/v2/t/{slug}`): import from a
 * URL (the server downloads in the background), signed upload links for local
 * files (curl), small attachments in one request. Every one ends in the same
 * completion code as a browser upload.
 */
export function registerCourseIngestRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/video/import',
      tags: videosTag,
      summary: 'Import a lesson video from a public URL (the server downloads it, up to 10 GiB)',
      description:
        'Answers at once with the video `importing`; the download runs in the background (resumed with HTTP `Range` when the server supports it) and then the video is processed like an upload: read `GET /courseVideos/{id}` for `status` and `progress` (`queued`, `processing`, `ready`). A failed import leaves the video in the trash with `status: failed` and the reason in `error`. Same slot rules as an upload: a video of the same language still uploading, importing, waiting or being processed goes to the trash; the ready one stays served until this one is ready.',
      request: { params: idParamSchema, body: jsonBody(importCourseVideoSchema) },
      responses: {
        202: json(courseVideoDetailSchema, 'The video, importing'),
        422: errorJson(
          'Invalid or blocked URL (private, loopback, metadata address, scheme, port)',
        ),
        503: errorJson('Imports from a URL are not available on this installation'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaImport, limitKey(c));
      const { id: lessonId } = c.req.valid('param');
      const { url, locale = null } = c.req.valid('json');
      checkUrl(c, url);
      importers(c);
      const filename = c.req.valid('json').filename ?? filenameFromUrl(url, 'video.mp4');
      const { video, key, replaced } = await startVideoUpload(c, lessonId, {
        filename,
        size: 0,
        locale,
        importing: true,
      });
      const start = {
        tenantId: tenantId(c),
        kind: 'video' as const,
        id: video.id,
        lessonId,
        url,
        key,
        filename,
        role: 'attachment' as const,
        locale,
        maxBytes: COURSE_VIDEO_MAX_BYTES,
        actor: mediaActorOf(c),
      };
      try {
        await importerOf(c, 'video', video.id).start(start);
      } catch (error) {
        await callCrm(c, 'courses.videos.abortUpload', {
          id: video.id,
          error: 'Import failed: the download could not start.',
        }).catch(() => undefined);
        throw error;
      }
      const host = new URL(url).host;
      await audit(c, 'courses.video_import_started', {
        target: video.id,
        details: {
          lesson_id: lessonId,
          locale,
          filename,
          source_host: host,
          replaced_id: replaced?.id ?? null,
        },
      });
      return c.json(detail(c, video), 202);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/files/import',
      tags: filesTag,
      summary: 'Import a lesson file from a public URL (the server downloads it, up to 500 MB)',
      description:
        'Answers at once with the import `importing`; read `GET /courseLessonFileImports/{id}` until `done` (with the `file`) or `failed` (with the reason in `error`). The end is the same as an upload: the type comes from the content, `chapter` / `subtitle` tracks must be WebVTT (max 2 MB) and replace the track of the same language.',
      request: { params: idParamSchema, body: jsonBody(importCourseFileSchema) },
      responses: {
        202: json(courseLessonFileImportSchema, 'The import, started'),
        422: errorJson(
          'Invalid or blocked URL (private, loopback, metadata address, scheme, port)',
        ),
        503: errorJson('Imports from a URL are not available on this installation'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaImport, limitKey(c));
      const { id: lessonId } = c.req.valid('param');
      const { url, role = 'attachment', locale = null } = c.req.valid('json');
      checkUrl(c, url);
      importers(c);
      await liveLesson(c, lessonId);
      const filename = c.req.valid('json').filename ?? filenameFromUrl(url, 'file.bin');
      const id = ulid();
      const start = {
        tenantId: tenantId(c),
        kind: 'file' as const,
        id,
        lessonId,
        url,
        key: fileKey(tenantId(c), `${id}.${fileExtension(filename)}`),
        filename,
        role,
        locale,
        // A track stops at 2 MB instead of downloading up to 500 MB to refuse it.
        maxBytes: isTrackRole(role) ? COURSE_TRACK_MAX_BYTES : COURSE_FILE_MAX_BYTES,
        actor: mediaActorOf(c),
      };
      await importerOf(c, 'file', id).start(start);
      const job = newImportJob(start, Date.now());
      await audit(c, 'courses.file_import_started', {
        target: id,
        details: { lesson_id: lessonId, filename, role, locale, source_host: job.host },
      });
      return c.json(importView(job, 'importing', null, null), 202);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseLessonFileImports/{id}',
      tags: filesTag,
      summary: 'Where the import of a lesson file from a URL stands',
      description:
        '`importing` (with `received_bytes` of `total_bytes`; `error` shows the last failed attempt while it retries), `done` (with the `file`) or `failed` (reason in `error`). Kept for 7 days after the end.',
      request: { params: idParamSchema },
      responses: { 200: json(courseLessonFileImportSchema, 'The import') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      // Without importers no import can exist.
      const status =
        c.env.COURSE_IMPORTER === undefined ? null : await importerOf(c, 'file', id).status();
      if (status === null) throw notFound('course lesson file import', id);
      return c.json(status, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/video/upload-url',
      tags: videosTag,
      summary: 'Signed links to upload a local lesson video with plain HTTP (curl), valid 24 hours',
      description:
        'For agents with a shell: no API key in the links, a signed token that only lets send the parts, complete or cancel this one upload. `PUT` each part (`Content-Length` required; every part but the last has exactly `part_size` bytes), then `POST` the `{part, etag}` list to `complete_url`: the video is then processed like a browser upload. `curl` is a ready example. Same slot rules as an upload.',
      request: { params: idParamSchema, body: jsonBody(courseVideoUploadUrlInputSchema) },
      responses: {
        201: json(courseVideoUploadUrlSchema, 'The links'),
        413: errorJson('Larger than 10 GiB'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaUpload, limitKey(c));
      const { id: lessonId } = c.req.valid('param');
      const { filename, size, locale = null } = c.req.valid('json');
      if (size > COURSE_VIDEO_MAX_BYTES) {
        return c.json({ error: 'payload_too_large', message: 'videos are at most 10 GiB' }, 413);
      }
      const { video, uploadId, replaced } = await startVideoUpload(c, lessonId, {
        filename,
        size,
        locale,
      });
      const link = await issueUploadLink(
        c,
        {
          t: tenantId(c),
          k: 'video',
          i: video.id,
          l: lessonId,
          u: uploadId ?? '',
          s: size,
          a: mediaActorOf(c),
        },
        filename,
      );
      await audit(c, 'courses.video_upload_link_issued', {
        target: video.id,
        details: {
          lesson_id: lessonId,
          locale,
          filename,
          size,
          expires_at: link.expires_at,
          replaced_id: replaced?.id ?? null,
        },
      });
      return c.json({ video_id: video.id, replaced_id: replaced?.id ?? null, ...link }, 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/files/upload-url',
      tags: filesTag,
      summary: 'Signed links to upload a local lesson file with plain HTTP (curl), valid 24 hours',
      description:
        'Same protocol as the video links: `PUT` the parts with `Content-Length`, then `POST` the `{part, etag}` list to `complete_url`; the file is then added like a browser upload (`role`, `locale` as given here).',
      request: { params: idParamSchema, body: jsonBody(courseFileUploadUrlInputSchema) },
      responses: {
        201: json(courseFileUploadUrlSchema, 'The links'),
        413: errorJson('A chapter or subtitle track larger than 2 MB'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaUpload, limitKey(c));
      const { id: lessonId } = c.req.valid('param');
      const { filename, size, role = 'attachment', locale = null } = c.req.valid('json');
      if (isTrackRole(role) && size > COURSE_TRACK_MAX_BYTES) {
        return c.json(
          {
            error: 'payload_too_large',
            message: 'chapter and subtitle tracks are at most 2 MB',
          },
          413,
        );
      }
      await liveLesson(c, lessonId);
      const upload = `${ulid()}.${fileExtension(filename)}`;
      const started = await c.env.FILES.createMultipartUpload(fileKey(tenantId(c), upload));
      const link = await issueUploadLink(
        c,
        {
          t: tenantId(c),
          k: 'file',
          i: upload,
          l: lessonId,
          u: started.uploadId,
          s: size,
          a: mediaActorOf(c),
          f: { n: filename, r: role, lc: locale },
        },
        filename,
      );
      const fileId = upload.slice(0, 26);
      await audit(c, 'courses.file_upload_link_issued', {
        target: fileId,
        details: { lesson_id: lessonId, filename, size, role, locale, expires_at: link.expires_at },
      });
      return c.json({ file_id: fileId, ...link }, 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/files/inline',
      tags: filesTag,
      summary: 'Add a small lesson file (up to 3 MiB) sent as the raw request body',
      description:
        'One request instead of the parts protocol (through MCP: `body_base64`, keep the file below about 2.9 MiB). Name, `role` and `locale` in the query; the type comes from the content, tracks must be WebVTT, like any upload.',
      request: {
        params: idParamSchema,
        query: courseFileInlineQuerySchema,
        body: {
          required: true,
          content: {
            'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
          },
        },
      },
      responses: {
        201: json(courseLessonFileSchema, 'The file'),
        413: errorJson('Larger than 3 MiB (use an upload link)'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaUpload, limitKey(c));
      const { id: lessonId } = c.req.valid('param');
      const { filename, role = 'attachment', locale = null } = c.req.valid('query');
      const tooLarge = () =>
        c.json(
          {
            error: 'payload_too_large',
            message: 'inline files are at most 3 MiB: use an upload link',
          },
          413,
        );
      if (Number(c.req.header('content-length') ?? '0') > COURSE_FILE_INLINE_MAX_BYTES)
        return tooLarge();
      await liveLesson(c, lessonId);
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength > COURSE_FILE_INLINE_MAX_BYTES) return tooLarge();
      if (bytes.byteLength === 0) throw new HttpError(400, 'empty_file');
      const id = ulid();
      const key = fileKey(tenantId(c), `${id}.${fileExtension(filename)}`);
      await c.env.FILES.put(key, bytes);
      const file = await finishFileUpload(
        requestIo(c),
        { id, lesson_id: lessonId, key, filename, role, locale },
        bytes.byteLength,
        { details: { via: 'inline' } },
      );
      return c.json(file, 201);
    },
  );
}
