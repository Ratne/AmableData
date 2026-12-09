import { z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import {
  MEDIA_MAX_BYTES,
  MEDIA_VIDEO_MAX_BYTES,
  deletedResponseSchema,
  importMediaSchema,
  listMediaQuerySchema,
  mediaFileSchema,
  pageOf,
  updateMediaSchema,
  uploadMediaQuerySchema,
} from '@amable/api-types';
import { ResponseTooLargeError, SsrfBlockedError, safeFetch } from '@amable/auth/security';
import { ulid } from 'ulid';
import { enforceLimit } from '../../auth/helpers';
import { RATE_RULES } from '../../auth/rate-limit';
import { callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../../middleware';
import {
  cleanFilename,
  fileHeaders,
  mediaExtension,
  peekStream,
  sniffImageType,
  sniffVideoType,
  type MediaContentType,
  type MediaVideoType,
} from '../media';
import { looksLikeSvg, sanitizeSvg, SvgError } from '../svg';
import { mediaTag, pageIdParam, serializeMedia, errorJson } from './shared';

/**
 * Video upload: streamed to R2 through a FixedLengthStream (R2 needs the
 * length up front, and the put fails if the client sends more or fewer bytes
 * than declared), so a 50 MB file never sits in Worker memory. No sha256
 * (it would need the whole body): videos are not de-duplicated on import.
 */
async function uploadVideo(
  c: Context<AppEnv>,
  type: MediaVideoType,
  stream: ReadableStream<Uint8Array>,
  size: number,
) {
  if (!(size > 0)) {
    await stream.cancel();
    return c.json(
      { error: 'length_required', message: 'Content-Length is required for videos' },
      411,
    );
  }
  const id = ulid();
  const file = `${id}.${mediaExtension(type)}`;
  const key = `tenants/${getTenant(c).tenant.id}/media/${file}`;
  const sized = new FixedLengthStream(size);
  const abort = new AbortController();
  const piping = stream.pipeTo(sized.writable, { signal: abort.signal }).catch(() => undefined);
  try {
    await c.env.FILES.put(key, sized.readable, { httpMetadata: { contentType: type } });
  } catch {
    // Stop the pipe: if R2 stopped reading, pipeTo would wait forever.
    abort.abort();
    return c.json(
      { error: 'upload_interrupted', message: 'the video upload did not complete' },
      400,
    );
  }
  await piping;
  try {
    const row = await callCrm(c, 'pages.createMedia', {
      id,
      r2_key: key,
      file,
      filename: cleanFilename(c.req.query('filename') ?? ''),
      content_type: type,
      size,
      sha256: null,
      folder_id: c.req.query('folder_id'),
    });
    await audit(c, 'pages.media_uploaded', { target: id });
    return c.json(serializeMedia(c, row), 201);
  } catch (error) {
    await c.env.FILES.delete(key).catch(() => undefined);
    throw error;
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function storeImage(
  c: Context<AppEnv>,
  bytes: Uint8Array,
  image: { type: MediaContentType; sha256: string; filename: string; folder_id?: string | undefined },
) {
  const id = ulid();
  const file = `${id}.${mediaExtension(image.type)}`;
  const key = `tenants/${getTenant(c).tenant.id}/media/${file}`;
  await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: image.type } });
  try {
    const row = await callCrm(c, 'pages.createMedia', {
      id,
      r2_key: key,
      file,
      filename: cleanFilename(image.filename),
      content_type: image.type,
      size: bytes.byteLength,
      sha256: image.sha256,
      folder_id: image.folder_id,
    });
    await audit(c, 'pages.media_uploaded', { target: id });
    return row;
  } catch (error) {
    await c.env.FILES.delete(key).catch(() => undefined);
    throw error;
  }
}

export function registerMediaRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/media',
      tags: mediaTag,
      summary: 'Media library, newest first',
      request: { query: listMediaQuerySchema },
      responses: { 200: json(pageOf(mediaFileSchema), 'Media files') },
    }),
    async (c) => {
      const page = await callCrm(c, 'pages.listMedia', c.req.valid('query'));
      return c.json(
        { data: page.rows.map((r) => serializeMedia(c, r)), next_cursor: page.next_cursor },
        200,
      );
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'put',
      path: '/media',
      tags: mediaTag,
      summary:
        'Upload an image (raw body, max 10 MB; PNG, JPEG, GIF, WebP, AVIF, SVG without scripts or outside references) or a video (max 50 MB; MP4, WebM, streamed to storage, Content-Length required); the type is detected from the content',
      request: {
        query: uploadMediaQuerySchema,
        body: {
          required: true,
          content: {
            'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
          },
        },
      },
      responses: {
        201: json(mediaFileSchema, 'The uploaded file'),
        400: errorJson('Video upload interrupted'),
        411: errorJson('Video without Content-Length'),
        413: errorJson('Larger than 10 MB (image) or 50 MB (video)'),
        415: errorJson('Not a supported image or video'),
      },
    }),
    async (c) => {
      const declared = Number(c.req.header('content-length') ?? '0');
      if (declared > MEDIA_VIDEO_MAX_BYTES)
        return c.json(
          { error: 'payload_too_large', message: 'max 10 MB for images, 50 MB for videos' },
          413,
        );
      if (c.req.raw.body === null) {
        return c.json({ error: 'unsupported_media_type', message: 'empty upload' }, 415);
      }
      const { head, stream } = await peekStream(c.req.raw.body, 12);
      const video = sniffVideoType(head);
      if (video !== null) return uploadVideo(c, video, stream, declared);
      if (declared > MEDIA_MAX_BYTES) {
        await stream.cancel();
        return c.json({ error: 'payload_too_large', message: 'max 10 MB' }, 413);
      }
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      if (bytes.byteLength > MEDIA_MAX_BYTES)
        return c.json({ error: 'payload_too_large', message: 'max 10 MB' }, 413);
      let type = sniffImageType(bytes);
      let stored = bytes;
      if (type === null && looksLikeSvg(bytes)) {
        try {
          stored = sanitizeSvg(bytes);
          type = 'image/svg+xml';
        } catch (error) {
          if (!(error instanceof SvgError)) throw error;
        }
      }
      if (type === null) {
        return c.json(
          {
            error: 'unsupported_media_type',
            message: 'only PNG, JPEG, GIF, WebP, AVIF and SVG images, MP4 and WebM videos',
          },
          415,
        );
      }
      const row = await storeImage(c, stored, {
        type,
        sha256: await sha256Hex(stored),
        filename: c.req.valid('query').filename,
        folder_id: c.req.valid('query').folder_id,
      });
      return c.json(serializeMedia(c, row), 201);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/media/import',
      tags: mediaTag,
      summary: 'Copy a public image into the media library',
      description:
        'Also requires `templates:write`: used when an HTML email is imported. Max 10 MB; PNG, JPEG, GIF, WebP and AVIF. An image already in the library is returned without storing it again. Rate limited per user.',
      request: { body: jsonBody(importMediaSchema) },
      responses: {
        200: json(mediaFileSchema, 'The same image was already in the library'),
        201: json(mediaFileSchema, 'The copied file'),
        413: errorJson('Larger than 10 MB'),
        415: errorJson('Not a supported image'),
        422: errorJson('The address cannot be read'),
      },
    }),
    async (c) => {
      const tenant = getTenant(c);
      if (!tenant.can('templates:write'))
        throw new HttpError(403, 'forbidden', { missing: ['templates:write'] });
      await enforceLimit(
        c.get('services').limiter,
        RATE_RULES.mediaImport,
        `${tenant.tenant.id}:${getAuth(c).user.id}`,
      );
      const { url, folder_id } = c.req.valid('json');
      let bytes: Uint8Array;
      try {
        const response = await safeFetch(
          url,
          { method: 'GET', headers: { accept: 'image/*' } },
          {
            fetchFn: (input, init) => fetch(input, init),
            timeoutMs: 15_000,
            maxBytes: MEDIA_MAX_BYTES,
          },
        );
        if (response.status !== 200)
          return c.json(
            { error: 'fetch_failed', message: `the address answered ${String(response.status)}` },
            422,
          );
        bytes = response.body;
      } catch (error) {
        if (error instanceof ResponseTooLargeError)
          return c.json({ error: 'payload_too_large', message: 'max 10 MB' }, 413);
        const message =
          error instanceof SsrfBlockedError
            ? `blocked URL: ${error.message}`
            : 'no answer from the address';
        return c.json({ error: 'fetch_failed', message }, 422);
      }
      const type = sniffImageType(bytes);
      if (type === null) {
        return c.json(
          { error: 'unsupported_media_type', message: 'only PNG, JPEG, GIF, WebP and AVIF images' },
          415,
        );
      }
      const sha256 = await sha256Hex(bytes);
      const existing = await callCrm(c, 'pages.mediaBySha', { sha256 });
      if (existing !== null) return c.json(serializeMedia(c, existing), 200);
      const row = await storeImage(c, bytes, { type, sha256, filename: new URL(url).pathname, folder_id });
      return c.json(serializeMedia(c, row), 201);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'delete',
      path: '/media/{id}',
      tags: mediaTag,
      summary:
        'Move a media file to the trash: its link stops working (pages still using it show a broken image, browsers that already loaded an image or video can keep it); restorable for 30 days',
      request: { params: pageIdParam },
      responses: { 200: json(deletedResponseSchema, 'Deleted') },
    }),
    async (c) => {
      const row = await callCrm(c, 'pages.deleteMedia', { id: c.req.valid('param').id });
      await audit(c, 'pages.media_deleted', {
        target: row.id,
        details: { filename: row.filename },
      });
      return c.json({ id: row.id, deleted: true as const }, 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'post',
      path: '/media/{id}/restore',
      tags: mediaTag,
      summary: 'Restore a media file from the trash (its link works again)',
      request: { params: pageIdParam },
      responses: { 200: json(mediaFileSchema, 'The file') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const row = await callCrm(c, 'pages.getDeletedMedia', { id });
      // Files deleted before the trash existed left the storage right away.
      if ((await c.env.FILES.head(row.r2_key)) === null)
        return c.json(
          { error: 'not_found', message: 'the file is no longer stored' },
          404,
        ) as never;
      const restored = await callCrm(c, 'pages.restoreMedia', { id });
      await audit(c, 'pages.media_restored', { target: id, details: { filename: row.filename } });
      return c.json(serializeMedia(c, restored), 200);
    },
  );
  router.openapi(
    crmRoute('pages:write', {
      method: 'patch',
      path: '/media/{id}',
      tags: mediaTag,
      summary: 'Rename a media file (its link does not change)',
      request: { params: pageIdParam, body: jsonBody(updateMediaSchema) },
      responses: { 200: json(mediaFileSchema, 'The file') },
    }),
    async (c) => {
      const row = await callCrm(c, 'pages.renameMedia', {
        id: c.req.valid('param').id,
        filename: cleanFilename(c.req.valid('json').filename),
      });
      await audit(c, 'pages.media_renamed', {
        target: row.id,
        details: { filename: row.filename },
      });
      return c.json(serializeMedia(c, row), 200);
    },
  );
  router.openapi(
    crmRoute('pages:read', {
      method: 'get',
      path: '/media/{id}/content',
      tags: mediaTag,
      summary: 'The file itself (authenticated; for the editor library)',
      request: { params: pageIdParam },
      responses: { 200: { description: 'File bytes' } },
    }),
    async (c) => {
      const row = await callCrm(c, 'pages.getMedia', { id: c.req.valid('param').id });
      const object = await c.env.FILES.get(row.r2_key);
      if (object === null) return c.json({ error: 'not_found', message: 'file missing' }, 404);
      return new Response(object.body, {
        headers: {
          ...fileHeaders(row.content_type, row.filename),
          'content-length': String(row.size),
          'cache-control': 'private, max-age=3600',
        },
      }) as never;
    },
  );
}
