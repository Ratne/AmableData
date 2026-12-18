import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  completeCourseFileUploadSchema,
  COURSE_FILE_MAX_BYTES,
  COURSE_TRACK_MAX_BYTES,
  courseFilePartParamSchema,
  courseFilePartSchema,
  courseFileUploadParamSchema,
  courseFileUploadQuerySchema,
  courseFileUploadSchema,
  courseLessonFileSchema,
  createCourseFileUploadSchema,
  deletedResponseSchema,
  errorResponseSchema,
  idParamSchema,
  listCourseLessonFilesQuerySchema,
  MEDIA_PART_BYTES,
  pageWithTotalOf,
  updateCourseLessonFileSchema,
  type CourseFileRole,
  type CourseLessonFile,
} from '@amable/api-types';
import type { Context } from 'hono';
import { ulid } from 'ulid';
import { enforceLimit } from '../auth/helpers';
import { RATE_RULES } from '../auth/rate-limit';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { CrmError, invalid, notFound } from '../crm/errors';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../middleware';
import { cleanFilename, fileExtension, fileHeaders, resolveFileType } from '../pages/media';
import type { AuditDetails } from '../middleware/audit';
import { isTrackRole } from './files';
import { rangedObject } from './hls';
import { requestIo, type MediaIo } from './media-io';

type Ctx = Context<AppEnv>;

const filesTag = ['Course lesson files'];
const errorJson = (description: string) => json(errorResponseSchema, description);

/** Chapter and subtitle tracks, once checked to be WebVTT. */
const VTT_CONTENT_TYPE = 'text/vtt; charset=utf-8';

/**
 * Lesson files on R2, private: `tenants/<tid>/courses/files/<id>.<ext>`, never
 * under the public `/m/` path. Uploads follow the media library protocol
 * (`pages/api/media-uploads.ts`): nothing is stored while an upload runs, the
 * key comes from the tenant of the request and the name issued at the start.
 */
export const fileKey = (tenantId: string, upload: string): string =>
  `tenants/${tenantId}/courses/files/${upload}`;
const keyOf = (c: Ctx, upload: string): string => fileKey(getTenant(c).tenant.id, upload);

/** Expired, already completed or cancelled, or parts that do not match: the upload starts again. */
const refused = (): HttpError => new HttpError(409, 'upload_not_found');

/** WebVTT: UTF-8 text that starts (after an optional BOM) with `WEBVTT`, then a space, tab, line break or the end. */
export function isWebVtt(bytes: Uint8Array): boolean {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return false;
  }
  return /^WEBVTT(?:[ \t\r\n]|$)/.test(text);
}

/**
 * Type of a stored file for a role, from its bytes (never from the client):
 * tracks must be WebVTT of at most 2 MB (413 / 422), anything else goes
 * through `resolveFileType`, so HTML, SVG and scripts are only downloaded.
 */
async function storedType(
  files: R2Bucket,
  key: string,
  size: number,
  role: CourseFileRole,
): Promise<string> {
  if (!isTrackRole(role)) {
    const start = await files.get(key, {
      range: { offset: 0, length: Math.min(64, size) },
    });
    const head = start === null ? new Uint8Array() : new Uint8Array(await start.arrayBuffer());
    return resolveFileType(head, fileExtension(key));
  }
  if (size > COURSE_TRACK_MAX_BYTES) {
    throw new CrmError('payload_too_large', 'chapter and subtitle tracks are at most 2 MB');
  }
  const object = await files.get(key);
  if (object === null || !isWebVtt(new Uint8Array(await object.arrayBuffer()))) {
    throw invalid(
      'role',
      'chapter and subtitle tracks must be WebVTT files (starting with WEBVTT)',
    );
  }
  return VTT_CONTENT_TYPE;
}

/** What a stored lesson file becomes in the lesson. */
export interface LessonFileTarget {
  id: string;
  lesson_id: string;
  key: string;
  filename: string;
  role: CourseFileRole;
  locale: string | null;
}

/**
 * End of every lesson file upload, once its bytes are on R2 (browser parts,
 * signed links, URL import, inline body): size limit, type from the bytes
 * (WebVTT for tracks), then the lesson row; a track replaces the one of its
 * slot. On any refusal the stored bytes are removed (unless a retry already
 * recorded the file).
 */
export async function finishFileUpload(
  io: MediaIo,
  target: LessonFileTarget,
  size: number,
  via: { action?: string; details?: AuditDetails } = {},
): Promise<CourseLessonFile> {
  const { id, lesson_id: lessonId, key, role, locale } = target;
  try {
    if (size > COURSE_FILE_MAX_BYTES) {
      throw new CrmError('payload_too_large', 'lesson files are at most 500 MB');
    }
    const { replaced_id, ...file } = await io.crm('courses.files.create', {
      id,
      lesson_id: lessonId,
      r2_key: key,
      filename: cleanFilename(target.filename),
      content_type: await storedType(io.env.FILES, key, size, role),
      size,
      role,
      locale,
    });
    await io.audit(via.action ?? 'courses.file_uploaded', file.id, {
      lesson_id: lessonId,
      filename: file.filename,
      size: file.size,
      role,
      locale,
      replaced_id,
      ...via.details,
    });
    return file;
  } catch (error) {
    if ((await io.crm('courses.files.byId', { id }).catch(() => undefined)) === null)
      await io.env.FILES.delete(key).catch(() => undefined);
    throw error;
  }
}

/**
 * Joins the parts of an upload (`upload` = `<file id>.<ext>`) and finishes it.
 * A retry after a lost response finds the file already there.
 */
export async function completeFileUpload(
  io: MediaIo,
  input: {
    lesson_id: string;
    upload: string;
    upload_id: string;
    parts: ReadonlyArray<{ part: number; etag: string }>;
    filename: string;
    role: CourseFileRole;
    locale: string | null;
  },
  via: AuditDetails = {},
): Promise<CourseLessonFile> {
  const fileId = input.upload.slice(0, 26);
  const existing = await io.crm('courses.files.byId', { id: fileId });
  if (existing !== null) {
    if (existing.lesson_id !== input.lesson_id) throw refused();
    const { r2_key: _key, ...file } = existing;
    return file;
  }
  const key = fileKey(io.tenantId, input.upload);
  const object = await io.env.FILES.resumeMultipartUpload(key, input.upload_id)
    .complete(input.parts.map(({ part, etag }) => ({ partNumber: part, etag })))
    .catch((error: unknown) => {
      console.error('[courses] completion failed', error);
      throw refused();
    });
  return finishFileUpload(
    io,
    {
      id: fileId,
      lesson_id: input.lesson_id,
      key,
      filename: input.filename,
      role: input.role,
      locale: input.locale,
    },
    object.size,
    { details: via },
  );
}

/** Lesson files REST v2 routes (relative to `/api/v2/t/{slug}`). */
export function registerCourseFileRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseLessons/{id}/files',
      tags: filesTag,
      summary: 'List the attachments and tracks of a lesson in their order',
      description:
        '`include_deleted=true` also lists the trash. `include_total=true` also counts the matches (`total`).',
      request: { params: idParamSchema, query: listCourseLessonFilesQuerySchema },
      responses: { 200: json(pageWithTotalOf(courseLessonFileSchema), 'A page of files') },
    }),
    async (c) =>
      c.json(
        await callCrm(c, 'courses.files.list', {
          lesson_id: c.req.valid('param').id,
          ...c.req.valid('query'),
        }),
        200,
      ),
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/files/uploads',
      tags: filesTag,
      summary: 'Start the upload of a lesson file up to 500 MB, sent in parts',
      request: { params: idParamSchema, body: jsonBody(createCourseFileUploadSchema) },
      responses: { 201: json(courseFileUploadSchema, 'Where and how to send the parts') },
    }),
    async (c) => {
      await enforceLimit(
        c.get('services').limiter,
        RATE_RULES.mediaUpload,
        `${getTenant(c).tenant.id}:${getAuth(c).user.id}`,
      );
      const { id } = c.req.valid('param');
      const lesson = await callCrm(c, 'courses.lessons.get', { id });
      if (lesson.deleted_at !== null) throw notFound('course lesson', id);
      const upload = `${ulid()}.${fileExtension(c.req.valid('json').filename)}`;
      const started = await c.env.FILES.createMultipartUpload(keyOf(c, upload));
      return c.json({ upload, upload_id: started.uploadId, part_size: MEDIA_PART_BYTES }, 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'put',
      path: '/courseLessons/{id}/files/uploads/{upload}/parts/{part}',
      tags: filesTag,
      summary: 'Send one part (raw body). Every part but the last has the size of `part_size`',
      request: {
        params: courseFilePartParamSchema,
        query: courseFileUploadQuerySchema,
        body: {
          required: true,
          content: {
            'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
          },
        },
      },
      responses: {
        200: json(courseFilePartSchema, 'Keep it for the completion'),
        409: errorJson('Unknown or expired upload'),
        413: errorJson('Larger than a part'),
      },
    }),
    async (c) => {
      const { upload, part } = c.req.valid('param');
      const tooLarge = () => c.json({ error: 'payload_too_large', message: 'part too large' }, 413);
      if (Number(c.req.header('content-length') ?? '0') > MEDIA_PART_BYTES) return tooLarge();
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength > MEDIA_PART_BYTES) return tooLarge();
      if (bytes.byteLength === 0) throw new HttpError(400, 'empty_part');
      const sent = await c.env.FILES.resumeMultipartUpload(
        keyOf(c, upload),
        c.req.valid('query').upload_id,
      )
        .uploadPart(part, bytes)
        .catch((error: unknown) => {
          console.error('[courses] part failed', error);
          throw refused();
        });
      return c.json({ part: sent.partNumber, etag: sent.etag }, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessons/{id}/files/uploads/{upload}/complete',
      tags: filesTag,
      summary:
        'Join the parts and add the file to the lesson (the type is detected from the content)',
      description:
        '`role`: `attachment`, or `chapter` / `subtitle` for a WebVTT track (starting with `WEBVTT`, max 2 MB). A track replaces the one of the same role and `locale` (null = the course language), which goes to the trash.',
      request: {
        params: courseFileUploadParamSchema,
        body: jsonBody(completeCourseFileUploadSchema),
      },
      responses: {
        201: json(courseLessonFileSchema, 'The uploaded file'),
        409: errorJson('Unknown or expired upload'),
        413: errorJson('Larger than 500 MB, or a track larger than 2 MB'),
      },
    }),
    async (c) => {
      const { id: lessonId, upload } = c.req.valid('param');
      const { upload_id, parts, filename, role, locale = null } = c.req.valid('json');
      const file = await completeFileUpload(requestIo(c), {
        lesson_id: lessonId,
        upload,
        upload_id,
        parts,
        filename,
        role,
        locale,
      });
      return c.json(file, 201);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseLessons/{id}/files/uploads/{upload}',
      tags: filesTag,
      summary: 'Cancel an upload in progress',
      request: { params: courseFileUploadParamSchema, query: courseFileUploadQuerySchema },
      responses: { 200: json(deletedResponseSchema, 'Cancelled') },
    }),
    async (c) => {
      const { upload } = c.req.valid('param');
      await c.env.FILES.resumeMultipartUpload(keyOf(c, upload), c.req.valid('query').upload_id)
        .abort()
        .catch(() => undefined);
      return c.json({ id: upload, deleted: true as const }, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'patch',
      path: '/courseLessonFiles/{id}',
      tags: filesTag,
      summary: 'Rename a lesson file, change its role, language or position',
      description:
        'Moving to `chapter` / `subtitle` checks that the file is WebVTT (max 2 MB). A track slot (role and `locale`) already taken is a 409.',
      request: { params: idParamSchema, body: jsonBody(updateCourseLessonFileSchema) },
      responses: { 200: json(courseLessonFileSchema, 'The file') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const current = await callCrm(c, 'courses.files.get', { id });
      if (current.deleted_at !== null) throw notFound('course lesson file', id);
      const content_type =
        body.role === undefined || isTrackRole(body.role) === isTrackRole(current.role)
          ? undefined
          : await storedType(c.env.FILES, current.r2_key, current.size, body.role);
      const file = await callCrm(c, 'courses.files.update', {
        id,
        data: {
          ...body,
          ...(body.filename === undefined ? {} : { filename: cleanFilename(body.filename) }),
          ...(content_type === undefined ? {} : { content_type }),
        },
      });
      await audit(c, 'courses.file_updated', {
        target: id,
        details: { lesson_id: file.lesson_id, fields: Object.keys(body).join(',') },
      });
      return c.json(file, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'delete',
      path: '/courseLessonFiles/{id}',
      tags: filesTag,
      summary: 'Move a lesson file to the trash (restorable for 30 days)',
      request: { params: idParamSchema },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const result = await callCrm(c, 'courses.files.delete', { id });
      await audit(c, 'courses.file_deleted', { target: id });
      return c.json(result, 200);
    },
  );
  router.openapi(
    crmRoute('courses:write', {
      method: 'post',
      path: '/courseLessonFiles/{id}/restore',
      tags: filesTag,
      summary: 'Restore a lesson file from the trash (last among the lesson files)',
      description:
        'Its lesson must not be in the trash, and a track needs its slot free (409 otherwise).',
      request: { params: idParamSchema },
      responses: { 200: json(courseLessonFileSchema, 'The file') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const file = await callCrm(c, 'courses.files.restore', { id });
      await audit(c, 'courses.file_restored', { target: id });
      return c.json(file, 200);
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courseLessonFiles/{id}/content',
      tags: filesTag,
      summary: 'The file itself (authenticated; admin download and preview, supports Range)',
      description:
        'Shown in the browser only for types that cannot carry script (images, PDF, audio, video, plain text); HTML, SVG and anything else are downloaded, with `nosniff` and a sandboxing CSP. Streamed with `Content-Length`, `Accept-Ranges` and `ETag`: one `Range` (`bytes=first-last`, `first-`, `-suffix`) answers 206, a range past the end 416; several ranges or an `If-Range` that is not the current `ETag` get the whole file (200). Interrupted downloads resume.',
      request: { params: idParamSchema },
      responses: {
        200: { description: 'File bytes' },
        206: { description: 'The requested range of the file' },
        416: { description: 'The range is past the end of the file' },
      },
    }),
    async (c) => {
      const row = await callCrm(c, 'courses.files.get', c.req.valid('param'));
      return (await rangedObject(
        c.env.FILES,
        row.r2_key,
        row.size,
        c.req.header('range'),
        {
          ...fileHeaders(row.content_type, row.filename),
          'cache-control': 'private, max-age=3600',
        },
        c.req.header('if-range'),
      )) as never;
    },
  );
}
