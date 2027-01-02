import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  cancelVideoUploadQuerySchema,
  completeVideoUploadSchema,
  COURSE_VIDEO_MAX_BYTES,
  createVideoUploadSchema,
  errorResponseSchema,
  idParamSchema,
  importVideoSchema,
  MEDIA_PART_BYTES,
  videoPartParamSchema,
  videoPartSchema,
  videoSchema,
  videoUploadQuerySchema,
  videoUploadSchema,
  videoUploadUrlSchema,
  videoVersionFileParamSchema,
  type Video,
} from '@amable/api-types';
import type { Context } from 'hono';
import { ulid } from 'ulid';
import { enforceLimit } from '../auth/helpers';
import { RATE_RULES } from '../auth/rate-limit';
import { rangedObject, VIDEO_CONTAINER_TYPES } from '../courses/hls';
import {
  filenameFromUrl,
  importerName,
  importLoopbackAllowed,
  importUrlProblem,
} from '../courses/imports';
import { mediaActorOf, requestIo } from '../courses/media-io';
import { cancelVideoJob } from '../courses/transcode/dispatch';
import { VIDEO_DOMAINS, videoFolder } from '../courses/transcode/domains';
import { enqueueVideoJob, ensureVideoJob, videoJobOf } from '../courses/transcode/jobs';
import { issueUploadLink } from '../courses/upload-links';
import {
  completeVideoUpload,
  dropVideoParts,
  kick,
  previewHls,
  receiveVideoPart,
  uploadingVideo,
} from '../courses/videos-api';
import { callCrm, crmRoute, json, jsonBody } from '../crm/api/core';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../middleware';
import { fileExtension, fileHeaders } from '../pages/media';
import type { VideoSourceRecord } from './sources';
import type { VideoRecord } from './videos';

/**
 * Files of the videos (REST v2): the first version and every replacement come
 * in the same three ways as the lesson videos (browser parts, URL import,
 * signed links) and share their code (`../courses/`). A video that already has
 * a version online keeps it, and its embed code, until the new one is ready.
 */

type Ctx = Context<AppEnv>;

const tag = ['Video files'];
const errorJson = (description: string) => json(errorResponseSchema, description);
const tenantId = (c: Ctx): string => getTenant(c).tenant.id;
const limitKey = (c: Ctx): string => `${tenantId(c)}:${getAuth(c).user.id}`;
const tooLarge = { error: 'payload_too_large', message: 'videos are at most 10 GiB' };

export const videoOut = (c: Ctx, video: VideoRecord): Video => ({
  ...video,
  transcoder_available: c.env.VIDEO_TRANSCODER !== undefined,
});
const current = async (c: Ctx, id: string): Promise<Video> =>
  videoOut(c, await callCrm(c, 'videos.get', { id }));

/** Records the new version; the one pending until now is dropped with its processing. */
async function startVersion(
  c: Ctx,
  videoId: string,
  input: { filename: string; size: number; importing?: true },
): Promise<{ source: VideoSourceRecord; uploadId: string; replacedId: string | null }> {
  const id = ulid();
  const key = `${videoFolder(VIDEO_DOMAINS.video, tenantId(c), id)}source.${fileExtension(input.filename)}`;
  const started = input.importing ? null : await c.env.FILES.createMultipartUpload(key);
  let created;
  try {
    created = await callCrm(c, 'videos.sources.createUpload', {
      id,
      video_id: videoId,
      source_key: key,
      source_filename: input.filename,
      source_size: input.size,
      ...(input.importing ? { importing: true } : {}),
    });
  } catch (error) {
    if (started !== null) await dropVideoParts(c, key, started.uploadId);
    throw error;
  }
  if (created.replaced !== null) {
    await cancelVideoJob(c.env, created.replaced.id);
    // A slot may be free now.
    kick(c);
  }
  return {
    source: created.source,
    uploadId: started?.uploadId ?? '',
    replacedId: created.replaced?.id ?? null,
  };
}

/** Upload, import and processing routes, relative to `/api/v2/t/{slug}`. */
export function registerVideoUploadRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/uploads',
      tags: tag,
      summary: 'Start the upload of the file of a video, or of its replacement (up to 10 GiB)',
      description:
        'On a video that is already online this replaces its file: same embed code, same statistics, and visitors keep the current version until the new one is ready. Another version still uploading or being processed is dropped.',
      request: { params: idParamSchema, body: jsonBody(createVideoUploadSchema) },
      responses: {
        201: json(videoUploadSchema, 'Where and how to send the parts'),
        413: errorJson('Larger than 10 GiB'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaUpload, limitKey(c));
      const { id } = c.req.valid('param');
      const { filename, size } = c.req.valid('json');
      if (size > COURSE_VIDEO_MAX_BYTES) return c.json(tooLarge, 413);
      const { source, uploadId, replacedId } = await startVersion(c, id, { filename, size });
      await audit(c, 'videos.version_upload_started', {
        target: source.id,
        details: { video_id: id, filename, size, replaced_id: replacedId },
      });
      return c.json({ source_id: source.id, upload_id: uploadId, part_size: MEDIA_PART_BYTES }, 201);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'put',
      path: '/videos/{id}/uploads/parts/{part}',
      tags: tag,
      summary: 'Send one part of a video file (raw body). Every part but the last has the size of `part_size`',
      request: {
        params: videoPartParamSchema,
        query: videoUploadQuerySchema,
        body: {
          required: true,
          content: {
            'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
          },
        },
      },
      responses: {
        200: json(videoPartSchema, 'Keep it for the completion'),
        409: errorJson('Unknown, finished or cancelled upload'),
        413: errorJson('Larger than a part'),
      },
    }),
    async (c) => {
      const { id, part } = c.req.valid('param');
      const refusedPart = { error: 'payload_too_large', message: 'part too large' };
      if (Number(c.req.header('content-length') ?? '0') > MEDIA_PART_BYTES) {
        return c.json(refusedPart, 413);
      }
      const pending = await callCrm(c, 'videos.sources.pending', { video_id: id });
      const { source_key } = await uploadingVideo(requestIo(c), VIDEO_DOMAINS.video, pending.id);
      const sent = await receiveVideoPart(c, {
        key: source_key,
        uploadId: c.req.valid('query').upload_id,
        part,
      });
      return sent === 'too_large' ? c.json(refusedPart, 413) : c.json(sent, 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/uploads/complete',
      tags: tag,
      summary: 'Complete the upload of a video: join the parts, the file waits for its processing',
      description:
        'The container (MP4, MOV, WebM, Matroska) is detected from the content; anything else is refused (415) and removed. Sent again after a lost response, it returns the video as it is, until that version is online (then 404: nothing is pending).',
      request: { params: idParamSchema, body: jsonBody(completeVideoUploadSchema) },
      responses: {
        200: json(videoSchema, 'The video, with the new version in `pending`'),
        409: errorJson('Unknown, finished or cancelled upload'),
        413: errorJson('Larger than 10 GiB'),
        415: errorJson('Not an MP4, MOV, WebM or Matroska video'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { upload_id, parts } = c.req.valid('json');
      const pending = await callCrm(c, 'videos.sources.pending', { video_id: id });
      const done = await completeVideoUpload(
        requestIo(c),
        VIDEO_DOMAINS.video,
        pending.id,
        upload_id,
        parts,
      );
      if (done.refused !== null) {
        const { status, error, message } = done.refused;
        return c.json({ error, message }, status);
      }
      return c.json(await current(c, id), 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'delete',
      path: '/videos/{id}/uploads',
      tags: tag,
      summary: 'Cancel the version of a video not online yet: upload, import, processing or failed',
      description:
        'The version online is never touched. Send the `upload_id` of an open upload to free its parts at once.',
      request: { params: idParamSchema, query: cancelVideoUploadQuerySchema },
      responses: { 200: json(videoSchema, 'The video without the pending version') },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const { upload_id } = c.req.valid('query');
      const dropped = await callCrm(c, 'videos.sources.deletePending', { video_id: id });
      if (dropped.status === 'uploading' && upload_id !== undefined) {
        await dropVideoParts(c, dropped.source_key, upload_id);
      }
      if (dropped.status === 'queued' || dropped.status === 'processing') {
        await cancelVideoJob(c.env, dropped.id);
        // A slot may be free now.
        kick(c);
      }
      await audit(c, 'videos.version_dropped', {
        target: dropped.id,
        details: { video_id: id, status: dropped.status },
      });
      return c.json(await current(c, id), 200);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/import',
      tags: tag,
      summary: 'Import or replace the file of a video from a public URL (the server downloads it, up to 10 GiB)',
      description:
        'Answers at once; the download runs in the background, then the file is processed like an upload: read `GET /videos/{id}` until `pending` becomes `source`. A failed import stays in `pending` with the reason in `error`. Same rules as an upload for a video already online.',
      request: { params: idParamSchema, body: jsonBody(importVideoSchema) },
      responses: {
        202: json(videoSchema, 'The video, with the version being imported in `pending`'),
        422: errorJson('Invalid or blocked URL (private, loopback, metadata address, scheme, port)'),
        503: errorJson('Imports from a URL are not available on this installation'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaImport, limitKey(c));
      const { id } = c.req.valid('param');
      const { url, filename = filenameFromUrl(url, 'video.mp4') } = c.req.valid('json');
      const problem = importUrlProblem(url, importLoopbackAllowed(c.env));
      if (problem !== null) throw new HttpError(422, 'invalid_url', { message: problem });
      const importers = c.env.COURSE_IMPORTER;
      if (importers === undefined) {
        throw new HttpError(503, 'imports_unavailable', {
          message: 'imports from a URL are not available on this installation',
        });
      }
      const { source, replacedId } = await startVersion(c, id, { filename, size: 0, importing: true });
      try {
        await importers.get(importers.idFromName(importerName(tenantId(c), 'video', source.id))).start({
          tenantId: tenantId(c),
          kind: 'video',
          domain: 'video',
          id: source.id,
          lessonId: id,
          url,
          key: source.source_key,
          filename,
          role: 'attachment',
          locale: null,
          maxBytes: COURSE_VIDEO_MAX_BYTES,
          actor: mediaActorOf(c),
        });
      } catch (error) {
        await callCrm(c, 'videos.sources.abortUpload', {
          id: source.id,
          error: 'Import failed: the download could not start.',
        }).catch(() => undefined);
        throw error;
      }
      await audit(c, 'videos.version_import_started', {
        target: source.id,
        details: {
          video_id: id,
          filename,
          source_host: new URL(url).host,
          replaced_id: replacedId,
        },
      });
      return c.json(await current(c, id), 202);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/upload-url',
      tags: tag,
      summary: 'Signed links to upload or replace the file of a video from a local file with plain HTTP (curl), valid 24 hours',
      description:
        'For agents with a shell: no API key in the links, a signed token that only lets send the parts, complete or cancel this one upload. `PUT` each part (`Content-Length` required; every part but the last has exactly `part_size` bytes), then `POST` the `{part, etag}` list to `complete_url`. `curl` is a ready example.',
      request: { params: idParamSchema, body: jsonBody(createVideoUploadSchema) },
      responses: {
        201: json(videoUploadUrlSchema, 'The links'),
        413: errorJson('Larger than 10 GiB'),
      },
    }),
    async (c) => {
      await enforceLimit(c.get('services').limiter, RATE_RULES.mediaUpload, limitKey(c));
      const { id } = c.req.valid('param');
      const { filename, size } = c.req.valid('json');
      if (size > COURSE_VIDEO_MAX_BYTES) return c.json(tooLarge, 413);
      const { source, uploadId, replacedId } = await startVersion(c, id, { filename, size });
      const link = await issueUploadLink(
        c,
        {
          t: tenantId(c),
          k: 'version',
          i: source.id,
          l: id,
          u: uploadId,
          s: size,
          a: mediaActorOf(c),
        },
        filename,
      );
      await audit(c, 'videos.version_upload_link_issued', {
        target: source.id,
        details: {
          video_id: id,
          filename,
          size,
          expires_at: link.expires_at,
          replaced_id: replacedId,
        },
      });
      return c.json({ source_id: source.id, ...link }, 201);
    },
  );
  router.openapi(
    crmRoute('videos:write', {
      method: 'post',
      path: '/videos/{id}/retry',
      tags: tag,
      summary: 'Retry the processing of the failed file of a video (three new attempts)',
      request: { params: idParamSchema },
      responses: {
        200: json(videoSchema, 'The video, with the version queued'),
        409: errorJson('The version is not failed'),
      },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const pending = await callCrm(c, 'videos.sources.pending', { video_id: id });
      const job = { tenantId: tenantId(c), videoId: pending.id, kind: 'video' as const, now: Date.now() };
      if (
        (pending.status === 'queued' || pending.status === 'processing') &&
        (await videoJobOf(c.env.DB, pending.id)) === null
      ) {
        // An earlier step failed half way: the version waits without a job.
        await ensureVideoJob(c.env.DB, job);
      } else {
        await callCrm(c, 'videos.sources.retry', { video_id: id });
        await enqueueVideoJob(c.env.DB, job);
      }
      await audit(c, 'videos.version_retried', { target: pending.id, details: { video_id: id } });
      kick(c);
      return c.json(await current(c, id), 200);
    },
  );
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoVersions/{id}/hls/{file}',
      tags: tag,
      summary: 'A file of a processed version (admin preview: playlists, segments, poster)',
      description:
        'The id is the one in `source_id`. Visitors get the video from its embed code, never from here.',
      request: { params: videoVersionFileParamSchema },
      responses: { 200: { description: 'File bytes' } },
    }),
    async (c) => {
      const { id, file } = c.req.valid('param');
      const version = await callCrm(c, 'videos.sources.get', { id });
      const response = await previewHls(
        c,
        videoFolder(VIDEO_DOMAINS.video, tenantId(c), id),
        version.hls_prefix,
        file,
      );
      return (response ??
        c.json({ error: 'not_found', message: 'the version is not processed' }, 404)) as never;
    },
  );
  router.openapi(
    crmRoute('videos:read', {
      method: 'get',
      path: '/videoVersions/{id}/source',
      tags: tag,
      summary: 'The original file of a version (supports Range)',
      request: { params: idParamSchema },
      responses: { 200: { description: 'Video bytes' } },
    }),
    async (c) => {
      const version = await callCrm(c, 'videos.sources.get', c.req.valid('param'));
      if (version.source_container === null || version.source_key === '') {
        return c.json({ error: 'not_found', message: 'the file is not available' }, 404);
      }
      return (await rangedObject(
        c.env.FILES,
        version.source_key,
        version.source_size,
        c.req.header('range'),
        {
          ...fileHeaders(VIDEO_CONTAINER_TYPES[version.source_container], version.source_filename),
          'cache-control': 'private, max-age=3600',
        },
      )) as never;
    },
  );
}
