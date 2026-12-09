import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  completeMediaUploadSchema,
  createMediaUploadSchema,
  deletedResponseSchema,
  MEDIA_FILE_MAX_BYTES,
  MEDIA_PART_BYTES,
  mediaFileSchema,
  mediaPartParamSchema,
  mediaPartSchema,
  mediaUploadParamSchema,
  mediaUploadQuerySchema,
  mediaUploadSchema,
} from '@amable/api-types';
import { ulid } from 'ulid';
import { enforceLimit } from '../../auth/helpers';
import { RATE_RULES } from '../../auth/rate-limit';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../../middleware';
import { cleanFilename, fileExtension, resolveFileType } from '../media';
import { errorJson, mediaTag, serializeMedia, type Ctx } from './shared';

/**
 * Upload of any file in parts (R2 multipart). Nothing is stored about an upload
 * in progress: the object key comes from the tenant of the request and the file
 * name issued here, and the R2 upload id only works for that key. R2 drops
 * uploads left incomplete after 7 days.
 */
const keyOf = (c: Ctx, file: string): string => `tenants/${getTenant(c).tenant.id}/media/${file}`;

/** Expired, already completed or cancelled, or parts that do not match: the upload starts again. */
const refused = (): HttpError => new HttpError(409, 'upload_not_found');

export function registerMediaUploadRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/media/uploads',
      tags: mediaTag,
      summary: 'Start the upload of any file up to 500 MB, sent in parts',
      request: { body: jsonBody(createMediaUploadSchema) },
      responses: { 201: json(mediaUploadSchema, 'Where and how to send the parts') },
    }),
    async (c) => {
      await enforceLimit(
        c.get('services').limiter,
        RATE_RULES.mediaUpload,
        `${getTenant(c).tenant.id}:${getAuth(c).user.id}`,
      );
      const { filename } = c.req.valid('json');
      const file = `${ulid()}.${fileExtension(filename)}`;
      const upload = await c.env.FILES.createMultipartUpload(keyOf(c, file));
      return c.json({ file, upload_id: upload.uploadId, part_size: MEDIA_PART_BYTES }, 201);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'put',
      path: '/media/uploads/{file}/parts/{part}',
      tags: mediaTag,
      summary: 'Send one part (raw body). Every part but the last has the size of `part_size`',
      request: {
        params: mediaPartParamSchema,
        query: mediaUploadQuerySchema,
        body: {
          required: true,
          content: {
            'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
          },
        },
      },
      responses: {
        200: json(mediaPartSchema, 'Keep it for the completion'),
        409: errorJson('Unknown or expired upload'),
        413: errorJson('Larger than a part'),
      },
    }),
    async (c) => {
      const { file, part } = c.req.valid('param');
      const tooLarge = () => c.json({ error: 'payload_too_large', message: 'part too large' }, 413);
      if (Number(c.req.header('content-length') ?? '0') > MEDIA_PART_BYTES) return tooLarge();
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength > MEDIA_PART_BYTES) return tooLarge();
      if (bytes.byteLength === 0) throw new HttpError(400, 'empty_part');
      const upload = c.env.FILES.resumeMultipartUpload(
        keyOf(c, file),
        c.req.valid('query').upload_id,
      );
      const sent = await upload.uploadPart(part, bytes).catch((error: unknown) => {
        console.error('[media] part failed', error);
        throw refused();
      });
      return c.json({ part: sent.partNumber, etag: sent.etag }, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/media/uploads/{file}/complete',
      tags: mediaTag,
      summary:
        'Join the parts and add the file to the library (the type is detected from the content)',
      request: { params: mediaUploadParamSchema, body: jsonBody(completeMediaUploadSchema) },
      responses: {
        201: json(mediaFileSchema, 'The uploaded file'),
        409: errorJson('Unknown or expired upload'),
        413: errorJson('Larger than 500 MB'),
      },
    }),
    async (c) => {
      const { file } = c.req.valid('param');
      const { upload_id, parts, filename, folder_id: asked } = c.req.valid('json');
      // A folder deleted while a long upload was running: the file goes unfiled rather than being lost.
      const folder_id =
        asked === undefined ? undefined : await callCrm(c, 'pages.mediaFolders.get', { id: asked }).then((f) => f.id, () => undefined);
      // A retry after a lost response finds the file already there.
      const existing = await callCrm(c, 'pages.mediaByFile', { file });
      if (existing !== null) return c.json(serializeMedia(c, existing), 201);
      const key = keyOf(c, file);
      const object = await c.env.FILES.resumeMultipartUpload(key, upload_id)
        .complete(parts.map(({ part, etag }) => ({ partNumber: part, etag })))
        .catch((error: unknown) => {
          console.error('[media] completion failed', error);
          throw refused();
        });
      try {
        if (object.size > MEDIA_FILE_MAX_BYTES) {
          await c.env.FILES.delete(key);
          return c.json({ error: 'payload_too_large', message: 'max 500 MB' }, 413);
        }
        const start = await c.env.FILES.get(key, {
          range: { offset: 0, length: Math.min(64, object.size) },
        });
        const head = start === null ? new Uint8Array() : new Uint8Array(await start.arrayBuffer());
        const row = await callCrm(c, 'pages.createMedia', {
          id: file.slice(0, 26),
          r2_key: key,
          file,
          filename: cleanFilename(filename),
          content_type: resolveFileType(head, fileExtension(file)),
          size: object.size,
          sha256: null,
          folder_id,
        });
        await audit(c, 'pages.media_uploaded', {
          target: row.id,
          details: { filename: row.filename, size: row.size },
        });
        return c.json(serializeMedia(c, row), 201);
      } catch (error) {
        if ((await callCrm(c, 'pages.mediaByFile', { file }).catch(() => undefined)) === null)
          await c.env.FILES.delete(key).catch(() => undefined);
        throw error;
      }
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'delete',
      path: '/media/uploads/{file}',
      tags: mediaTag,
      summary: 'Cancel an upload in progress',
      request: { params: mediaUploadParamSchema, query: mediaUploadQuerySchema },
      responses: { 200: json(deletedResponseSchema, 'Cancelled') },
    }),
    async (c) => {
      const { file } = c.req.valid('param');
      await c.env.FILES.resumeMultipartUpload(keyOf(c, file), c.req.valid('query').upload_id)
        .abort()
        .catch(() => undefined);
      return c.json({ id: file, deleted: true as const }, 200);
    },
  );
}
