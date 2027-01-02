import { COURSE_HLS_FILE_RE } from '@amable/api-types';
import { z } from 'zod';
import type { Env } from '../../env';
import { rangedObject } from '../hls';
import {
  auditVideo,
  dispatch,
  endVideoAttempt,
  tenantVideoOp,
  type TranscodeEnv,
} from './dispatch';
import { VIDEO_DOMAINS, videoFolder, type VideoKind } from './domains';
import { dropVideoJob, extendVideoJob, runningVideoJob } from './jobs';
import type { VideoJobSource } from './store';

/**
 * The only channel of a transcoding container (spec §4.3): its HTTP calls to
 * `http://transcode.internal` are intercepted by the `TranscodeGateway`
 * entrypoint (`./transcoder.ts`), created per job with the job in its props,
 * so the container holds no secret and reaches nothing else. Every call is
 * fenced: the job must still be the current one of the video in D1 and in the
 * TenantDb (status `processing`), else 409 and the container stops. Object
 * keys are built here from the props only.
 */

export const TRANSCODE_HOST = 'transcode.internal';

export interface TranscodeGatewayProps {
  tenantId: string;
  videoId: string;
  jobId: string;
  /** Left out by the jobs started before the videos module: a lesson video. */
  kind?: VideoKind;
}

export type TranscodeGatewayEnv = TranscodeEnv & Pick<Env, 'FILES'>;

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const TENANT_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MIB = 1024 * 1024;
/** Largest file per kind; checked against the declared length before anything is stored. */
const MAX_BYTES = { ts: 64 * MIB, m3u8: 1 * MIB, jpg: 5 * MIB } as const;
const CONTENT_TYPES = {
  ts: 'video/mp2t',
  m3u8: 'application/vnd.apple.mpegurl',
  jpg: 'image/jpeg',
} as const;
const MAX_JSON_BYTES = 64 * 1024;

const renditionSchema = z.strictObject({
  name: z.string().regex(/^\d{3,4}p$/),
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
  bandwidth: z.number().int().min(1).max(1_000_000_000),
  playlist: z.string().max(20),
});
const completeSchema = z
  .strictObject({
    duration_s: z.number().positive().max(86_400),
    width: z.number().int().min(1).max(8192),
    height: z.number().int().min(1).max(8192),
    renditions: z.array(renditionSchema).min(1).max(8),
  })
  .superRefine((body, ctx) => {
    const names = new Set<string>();
    body.renditions.forEach((rendition, i) => {
      if (rendition.playlist !== `${rendition.name}.m3u8`)
        ctx.addIssue({
          code: 'custom',
          path: ['renditions', i, 'playlist'],
          message: 'must be <name>.m3u8',
        });
      if (names.has(rendition.name))
        ctx.addIssue({
          code: 'custom',
          path: ['renditions', i, 'name'],
          message: 'duplicate rendition',
        });
      names.add(rendition.name);
    });
  });
/** `duration_s`: the probed duration, sent once before the first file (byte limit of the job). */
const heartbeatSchema = z.object({
  progress: z.number().min(0).max(1),
  duration_s: z.number().positive().max(86_400).optional(),
});
const failSchema = z.object({
  error: z
    .string()
    .max(10_000)
    .transform((text) => text.slice(0, 2000)),
  retriable: z.boolean(),
  reason: z.string().max(100).optional(),
});

const json = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const superseded = (): Response => json(409, { error: 'superseded' });

/** A JSON body with its `Content-Length` (the container always sends it), else null: never read unbounded. */
async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T | null> {
  const declared = request.headers.get('content-length');
  if (declared === null || !/^\d+$/.test(declared) || Number(declared) > MAX_JSON_BYTES) {
    await request.body?.cancel();
    return null;
  }
  const text = await request.text();
  if (text.length > MAX_JSON_BYTES) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const domainOf = (props: TranscodeGatewayProps) => VIDEO_DOMAINS[props.kind ?? 'course'];

/** Prefix of every object of the job: `tenants/<tid>/<folder>/<videoId>/hls/<jobId>/`. */
function jobPrefix(props: TranscodeGatewayProps): string {
  return `${videoFolder(domainOf(props), props.tenantId, props.videoId)}hls/${props.jobId}/`;
}

/** The source of the video while the job is current in D1 and in the TenantDb, else null. */
async function fence(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
): Promise<VideoJobSource | null> {
  if ((await runningVideoJob(env.DB, props.videoId, props.jobId)) === null) return null;
  return tenantVideoOp(env, props.tenantId, domainOf(props).ops.fence, {
    id: props.videoId,
    job_id: props.jobId,
  });
}

/** A limit broken by the container: the job fails for good (another attempt would break it again). */
async function overLimit(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  error: string,
): Promise<Response> {
  await endVideoAttempt(env, { ...props, error, retriable: false, counted: true });
  return json(413, { error: 'payload_too_large', message: error });
}

/** `GET /source`: the original, whole or one `Range` (the container resumes long downloads). */
async function source(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  request: Request,
): Promise<Response> {
  const video = await fence(env, props);
  if (video === null) return superseded();
  return rangedObject(
    env.FILES,
    video.source_key,
    video.source_size,
    request.headers.get('range'),
    {
      'content-type': 'application/octet-stream',
    },
  );
}

/** `PUT /files/<name>`: one HLS file streamed to R2, within the limits of the job. */
async function putFile(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  request: Request,
  name: string,
): Promise<Response> {
  if (!COURSE_HLS_FILE_RE.test(name)) return json(400, { error: 'bad_name' });
  const kind = name.endsWith('.ts') ? 'ts' : name.endsWith('.m3u8') ? 'm3u8' : 'jpg';
  const declared = request.headers.get('content-length');
  if (declared === null || !/^\d+$/.test(declared)) {
    await request.body?.cancel();
    return json(411, { error: 'length_required' });
  }
  const length = Number(declared);
  if (length > MAX_BYTES[kind]) {
    await request.body?.cancel();
    return overLimit(env, props, `${name} is larger than ${String(MAX_BYTES[kind] / MIB)} MiB`);
  }
  if ((await runningVideoJob(env.DB, props.videoId, props.jobId)) === null) {
    await request.body?.cancel();
    return superseded();
  }
  const reserved = await tenantVideoOp(env, props.tenantId, domainOf(props).ops.reserveFile, {
    id: props.videoId,
    job_id: props.jobId,
    bytes: length,
  });
  if (reserved !== 'ok') await request.body?.cancel();
  if (reserved === 'fenced') return superseded();
  if (reserved === 'files') return overLimit(env, props, 'too many files for one video');
  if (reserved === 'bytes')
    return overLimit(env, props, 'the renditions are larger than allowed for this source');
  const key = `${jobPrefix(props)}${name}`;
  const options = { httpMetadata: { contentType: CONTENT_TYPES[kind] } };
  if (request.body === null) {
    if (length > 0) return json(400, { error: 'upload_interrupted' });
    await env.FILES.put(key, new Uint8Array(), options);
    return json(201, { ok: true });
  }
  // R2 needs the length up front; the put fails when the body is longer or shorter.
  const sized = new FixedLengthStream(length);
  let seen = 0;
  let ended = false;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      controller.enqueue(chunk);
    },
    flush() {
      ended = true;
    },
  });
  const abort = new AbortController();
  const piping = request.body
    .pipeThrough(counter)
    .pipeTo(sized.writable, { signal: abort.signal })
    .catch(() => undefined);
  try {
    await env.FILES.put(key, sized.readable, options);
  } catch (error) {
    abort.abort();
    // Another length than declared: the container's fault, the same upload would fail again.
    if (seen > length || (ended && seen !== length)) {
      return json(400, { error: 'upload_interrupted' });
    }
    // Storage failed: 503 (retriable), the container sends the file again.
    throw error;
  }
  await piping;
  return json(201, { ok: true });
}

/** `POST /heartbeat {progress}`: the lease moves on, the admins see the progress. */
async function heartbeat(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  request: Request,
): Promise<Response> {
  const body = await readJson(request, heartbeatSchema);
  if (body === null) return json(400, { error: 'bad_request' });
  if (!(await extendVideoJob(env.DB, { ...props, now: Date.now() }))) return superseded();
  const current = await tenantVideoOp(env, props.tenantId, domainOf(props).ops.heartbeat, {
    id: props.videoId,
    job_id: props.jobId,
    progress: body.progress,
    duration_s: body.duration_s ?? null,
  });
  if (!current) return superseded();
  // Activity of the Durable Object that keeps the container running.
  const transcoder = env.VIDEO_TRANSCODER;
  if (transcoder !== undefined) {
    await transcoder
      .get(transcoder.idFromName(props.videoId))
      .touch(props.jobId)
      .catch(() => undefined);
  }
  return json(200, { ok: true });
}

/**
 * `POST /complete`: the renditions are checked (strict body, master and
 * rendition playlists present on R2), the video becomes ready, the old ready
 * one goes to the trash, the slot is freed for the next job.
 */
async function complete(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  request: Request,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const body = await readJson(request, completeSchema);
  if (body === null) return json(400, { error: 'bad_request' });
  if ((await fence(env, props)) === null) return superseded();
  const prefix = jobPrefix(props);
  const needed = ['master.m3u8', ...body.renditions.map((r) => r.playlist)];
  for (const file of needed) {
    if ((await env.FILES.head(`${prefix}${file}`)) === null)
      return json(422, { error: 'missing_file', file });
  }
  const poster = (await env.FILES.head(`${prefix}poster.jpg`)) === null ? null : 'poster.jpg';
  const done = await tenantVideoOp(env, props.tenantId, domainOf(props).ops.complete, {
    id: props.videoId,
    job_id: props.jobId,
    duration_s: body.duration_s,
    width: body.width,
    height: body.height,
    renditions: body.renditions,
    poster_file: poster,
  });
  if (done === null) return superseded();
  await dropVideoJob(env.DB, props.videoId, props.jobId);
  await auditVideo(env, {
    tenantId: props.tenantId,
    action: `${domainOf(props).audit}_ready`,
    videoId: props.videoId,
    details: {
      job_id: props.jobId,
      replaced_id: done.replaced_id,
      compute_s: done.video.compute_s,
      renditions: body.renditions.map((r) => r.name).join(','),
    },
  });
  waitUntil(dispatch(env).catch((error: unknown) => console.error('[videos] dispatch', error)));
  return json(200, { ok: true });
}

/** True while the Durable Object of the video still runs this job (it did not stop it itself). */
async function stillRunning(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
): Promise<boolean> {
  const transcoder = env.VIDEO_TRANSCODER;
  if (transcoder === undefined) return false;
  return transcoder
    .get(transcoder.idFromName(props.videoId))
    .touch(props.jobId)
    .catch(() => false);
}

/**
 * `POST /fail {error, retriable, reason?}`: a shutdown does not count as an attempt. The
 * container sends `{error: 'shutdown', retriable: true}`; `reason: 'shutdown'` is the spec form.
 * Only a shutdown nobody here asked for (rollout) is given back: a container stopped by its
 * Durable Object (6-hour cap, failed boot) counts, so it can never requeue a job forever.
 */
async function fail(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  request: Request,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const body = await readJson(request, failSchema);
  if (body === null) return json(400, { error: 'bad_request' });
  const shutdown = body.retriable && (body.reason === 'shutdown' || body.error === 'shutdown');
  const outcome = await endVideoAttempt(env, {
    ...props,
    error: body.error,
    retriable: body.retriable,
    counted: !(shutdown && (await stillRunning(env, props))),
  });
  if (outcome === 'stale') return superseded();
  waitUntil(dispatch(env).catch((error: unknown) => console.error('[videos] dispatch', error)));
  return json(200, { ok: true, outcome });
}

/** Entry point of the gateway (see the `TranscodeGateway` entrypoint). */
export async function handleTranscodeRequest(
  env: TranscodeGatewayEnv,
  props: TranscodeGatewayProps,
  request: Request,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  if (
    !TENANT_RE.test(props.tenantId) ||
    !ULID_RE.test(props.videoId) ||
    !ULID_RE.test(props.jobId)
  ) {
    return json(500, { error: 'bad_job' });
  }
  const { pathname } = new URL(request.url);
  const method = request.method;
  try {
    if (method === 'GET' && pathname === '/source') return await source(env, props, request);
    if (method === 'PUT' && pathname.startsWith('/files/'))
      return await putFile(env, props, request, pathname.slice('/files/'.length));
    if (method === 'POST' && pathname === '/heartbeat') return await heartbeat(env, props, request);
    if (method === 'POST' && pathname === '/complete')
      return await complete(env, props, request, waitUntil);
    if (method === 'POST' && pathname === '/fail')
      return await fail(env, props, request, waitUntil);
    return json(404, { error: 'not_found' });
  } catch (error) {
    console.error(`[videos] gateway ${method} ${pathname} of ${props.videoId}:`, error);
    return json(503, { error: 'unavailable' });
  }
}
