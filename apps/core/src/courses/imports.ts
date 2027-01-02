import { assertSafeUrl, safeFetchStream, SsrfBlockedError } from '@amable/auth/security';
import {
  MEDIA_PART_BYTES,
  type CourseFileRole,
  type CourseLessonFile,
  type CourseLessonFileImport,
} from '@amable/api-types';
import { CrmHttpError } from '../crm/api/core';
import { CrmError } from '../crm/errors';
import type { Env } from '../env';
import { finishFileUpload } from './files-api';
import type { MediaActor, MediaIo } from './media-io';
import { VIDEO_DOMAINS, type VideoKind } from './transcode/domains';
import { ensureVideoJob } from './transcode/jobs';
import { finishVideoUpload } from './videos-api';

/**
 * Videos (lessons and videos module) and lesson files imported from a URL
 * (`CourseImporter`, one Durable Object per import). The server downloads the file itself through the
 * SSRF-safe fetch (public http/https only, every redirect checked again, at
 * most 5), streams it into R2 multipart parts of 10 MiB (never the whole file
 * in memory) and saves a checkpoint after each part. A run lasts at most
 * `RUN_MS`: the rest of a download continues in the next alarm with
 * `Range: bytes=<received>-` (and `If-Range`, so a file that changed starts
 * over). A server without Range support must send the file in one run; an
 * interrupted download then starts again from the first byte, at most
 * `MAX_RESTARTS` times. The end is the same as a browser upload
 * (`finishVideoUpload` / `finishFileUpload`: magic bytes, WebVTT tracks, slot
 * rules, transcoding queue). The full URL lives only in the import's storage:
 * audit, status and errors carry its host.
 */

/** Wall time of one run (alarm handlers stop at 15 minutes). */
const RUN_MS = 10 * 60 * 1000;
/** A run that cannot resume gets the whole alarm. */
const RUN_HARD_MS = 14 * 60 * 1000;
/** No byte (or no answer) for this long: the connection is dropped and the run retried. */
const IDLE_MS = 60 * 1000;
/** Failed runs in a row before the import is given up. */
export const IMPORT_MAX_ATTEMPTS = 5;
/** Restarts from the first byte (server without Range support) before giving up. */
export const IMPORT_MAX_RESTARTS = 2;
const USER_AGENT = 'amabledata-course-import/1';

/** What an import starts from (route → `CourseImporter.start`). */
export interface ImportStart {
  tenantId: string;
  kind: 'video' | 'file';
  /** Module of the video; left out: a lesson video. */
  domain?: VideoKind;
  /** Video id, or id of the lesson file to create. */
  id: string;
  /** Lesson of the video or file, or the video of a new version (videos module). */
  lessonId: string;
  url: string;
  key: string;
  filename: string;
  role: CourseFileRole;
  locale: string | null;
  maxBytes: number;
  actor: MediaActor;
}

export interface ImportJob extends ImportStart {
  host: string;
  createdAt: number;
  updatedAt: number;
  uploadId: string | null;
  parts: Array<{ part: number; etag: string }>;
  /** Bytes in the uploaded parts (always a multiple of the part size until the end). */
  received: number;
  total: number | null;
  /** Strong ETag or Last-Modified of the first answer, sent back as `If-Range`. */
  validator: string | null;
  /** The server answered 206 or announced `Accept-Ranges: bytes`. */
  ranges: boolean;
  restarts: number;
  attempts: number;
  /** The last part is sent: the next run joins them (or finds them joined). */
  completing: boolean;
  lastError: string | null;
}

export type ImportOutcome =
  | { kind: 'continue' }
  | { kind: 'retry'; delayMs: number }
  | { kind: 'done'; file: CourseLessonFile | null }
  | { kind: 'failed'; error: string }
  | { kind: 'stopped' };

export interface ImportDeps {
  io: MediaIo;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  allowLoopback: boolean;
  now(): number;
  save(job: ImportJob): Promise<void>;
  /** Tests only: smaller parts and runs. */
  partBytes?: number;
  runMs?: number;
}

/** A reason the import cannot succeed by trying again. */
class ImportFailure extends Error {}

const domainOf = (job: ImportJob) => VIDEO_DOMAINS[job.domain ?? 'course'];

const permanent = (message: string) => new ImportFailure(message);

/** Name of the `CourseImporter` of one video or file of a tenant. */
export function importerName(tenantId: string, kind: ImportStart['kind'], id: string): string {
  return `${tenantId}:${kind}:${id}`;
}

export function newImportJob(start: ImportStart, now: number): ImportJob {
  return {
    ...start,
    host: new URL(start.url).host,
    createdAt: now,
    updatedAt: now,
    uploadId: null,
    parts: [],
    received: 0,
    total: null,
    validator: null,
    ranges: false,
    restarts: 0,
    attempts: 0,
    completing: false,
    lastError: null,
  };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackUrl(url: URL): boolean {
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname)
  );
}

/** Loopback addresses only with ENVIRONMENT=dev and `COURSE_IMPORTS_ALLOW_LOOPBACK=true` (local tests). */
export function importLoopbackAllowed(
  env: Pick<Env, 'ENVIRONMENT' | 'COURSE_IMPORTS_ALLOW_LOOPBACK'>,
): boolean {
  return env.ENVIRONMENT === 'dev' && env.COURSE_IMPORTS_ALLOW_LOOPBACK === 'true';
}

/** Why a URL cannot be imported (checked again at every hop of the download), else null. */
export function importUrlProblem(url: string, allowLoopback: boolean): string | null {
  try {
    if (allowLoopback && isLoopbackUrl(new URL(url))) return null;
    assertSafeUrl(url);
    return null;
  } catch (error) {
    return error instanceof SsrfBlockedError ? `blocked URL: ${error.message}` : 'invalid URL';
  }
}

/**
 * File name from the last part of the URL path when it looks like one (short,
 * with an extension), else `fallback`: a segment like `/download/<token>` must
 * not reach the audit, the video or the import status.
 */
export function filenameFromUrl(url: string, fallback: string): string {
  try {
    const last = new URL(url).pathname.split('/').pop() ?? '';
    const name = decodeURIComponent(last).trim();
    return name.length <= 100 && /\.[a-z0-9]{2,5}$/i.test(name) ? name : fallback;
  } catch {
    return fallback;
  }
}

/** Status of a file import (`GET /courseLessonFileImports/{id}`). */
export function importView(
  job: ImportJob,
  status: CourseLessonFileImport['status'],
  file: CourseLessonFile | null,
  error: string | null,
): CourseLessonFileImport {
  return {
    id: job.id,
    lesson_id: job.lessonId,
    status,
    source_host: job.host,
    filename: job.filename,
    role: job.role,
    locale: job.locale as CourseLessonFileImport['locale'],
    received_bytes: job.received,
    total_bytes: job.total,
    error,
    file,
    created_at: new Date(job.createdAt).toISOString(),
    updated_at: new Date(job.updatedAt).toISOString(),
  };
}

/** `bytes <start>-<end>/<total|*>` of a 206 answer. */
function parseContentRange(value: string | null): { start: number; total: number | null } | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(value?.trim() ?? '');
  if (match === null) return null;
  return { start: Number(match[1]), total: match[3] === '*' ? null : Number(match[3]) };
}

function strongValidator(headers: Headers): string | null {
  const etag = headers.get('etag');
  if (etag !== null && !etag.startsWith('W/')) return etag;
  return headers.get('last-modified');
}

function sizeText(bytes: number): string {
  if (bytes < 1024 ** 2) return `${String(bytes)} bytes`;
  const gib = bytes / 1024 ** 3;
  return gib >= 1
    ? `${String(Math.round(gib * 10) / 10)} GiB`
    : `${String(Math.round(bytes / 1024 ** 2))} MB`;
}

/** Opens the download: SSRF checks at every hop, loopback only in dev (no redirects there). */
async function open(
  deps: ImportDeps,
  url: string,
  headers: Headers,
  signal: AbortSignal,
): Promise<Response> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw permanent('invalid URL');
  }
  if (deps.allowLoopback && isLoopbackUrl(target)) {
    const response = await deps.fetch(url, { headers, redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw permanent('redirects are not followed for local addresses');
    }
    return response;
  }
  try {
    const { response } = await safeFetchStream(
      url,
      { method: 'GET', headers },
      { fetchFn: deps.fetch, maxRedirects: 5, signal },
    );
    return response;
  } catch (error) {
    if (error instanceof SsrfBlockedError) throw permanent(`blocked URL: ${error.message}`);
    throw error;
  }
}

/** Reads the next chunk; nothing for `IDLE_MS` aborts the download. */
async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idle: AbortController,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  const timer = setTimeout(
    () => idle.abort(new Error('no data from the server for 60 seconds')),
    IDLE_MS,
  );
  try {
    return await reader.read();
  } finally {
    clearTimeout(timer);
  }
}

async function uploadPart(deps: ImportDeps, job: ImportJob, bytes: Uint8Array): Promise<void> {
  const uploadId = job.uploadId;
  if (uploadId === null) throw new Error('no multipart upload');
  const part = job.parts.length + 1;
  const sent = await deps.io.env.FILES.resumeMultipartUpload(job.key, uploadId).uploadPart(
    part,
    bytes,
  );
  job.parts.push({ part, etag: sent.etag });
  job.received += bytes.byteLength;
  job.attempts = 0;
  job.lastError = null;
  job.updatedAt = deps.now();
  await deps.save(job);
  if (job.kind === 'video') {
    const live = await deps.io.crm(domainOf(job).ops.importProgress, {
      id: job.id,
      received: job.received,
      total: job.total,
    });
    if (!live) throw new StoppedError();
  }
}

/** The video left the import (deleted, replaced): nothing more to do. */
class StoppedError extends Error {}

/** Back to the first byte (the multipart upload is kept: its parts are sent again). */
function reset(job: ImportJob): void {
  job.parts = [];
  job.received = 0;
  job.total = null;
  job.validator = null;
}

/** A download that starts over from the first byte (server without Range, or a changed file). */
function restart(job: ImportJob, reason: string): void {
  job.restarts += 1;
  if (job.restarts > IMPORT_MAX_RESTARTS) {
    throw permanent(
      `${reason}: the download was interrupted ${String(job.restarts)} times and ${job.host} does not support resuming (HTTP Range). Host the file where Range requests work, or upload it with an upload link`,
    );
  }
  reset(job);
}

/**
 * Downloads from `job.received` on: `more` when the run ended at a part
 * boundary to continue in the next one, `end` when every byte is in R2.
 */
async function download(deps: ImportDeps, job: ImportJob): Promise<'more' | 'end'> {
  const partBytes = deps.partBytes ?? MEDIA_PART_BYTES;
  const runMs = deps.runMs ?? RUN_MS;
  // Every byte arrived in an earlier run that stopped before joining the parts.
  if (job.received > 0 && job.received === job.total && job.uploadId !== null) return 'end';
  if (job.uploadId === null) {
    job.uploadId = (await deps.io.env.FILES.createMultipartUpload(job.key)).uploadId;
    await deps.save(job);
  }
  const headers = new Headers({
    accept: '*/*',
    'accept-encoding': 'identity',
    'user-agent': USER_AGENT,
  });
  if (job.received > 0) {
    headers.set('range', `bytes=${String(job.received)}-`);
    if (job.validator !== null) headers.set('if-range', job.validator);
  }
  const idle = new AbortController();
  const signal = AbortSignal.any([idle.signal, AbortSignal.timeout(RUN_HARD_MS)]);
  const headersTimer = setTimeout(() => idle.abort(new Error('no answer for 60 seconds')), IDLE_MS);
  let response: Response;
  try {
    response = await open(deps, job.url, headers, signal);
  } finally {
    clearTimeout(headersTimer);
  }
  const drop = () => response.body?.cancel().catch(() => undefined);
  const encoded = (response.headers.get('content-encoding') ?? 'identity') !== 'identity';
  if (response.status === 206 && job.received > 0) {
    const range = parseContentRange(response.headers.get('content-range'));
    // Another size than the first answer: another file (no validator caught it), never spliced.
    const resized =
      range !== null && range.total !== null && job.total !== null && range.total !== job.total;
    if (range === null || range.start !== job.received || resized) {
      await drop();
      restart(
        job,
        resized ? 'the file changed on the server' : 'the server answered an unexpected range',
      );
      await deps.save(job);
      return 'more';
    }
    job.ranges = true;
    job.total = range.total ?? job.total;
  } else if (response.status === 200 || response.status === 206) {
    // Range ignored (or the file changed, If-Range): the whole file again, from this answer.
    const resumed = job.received > 0;
    if (resumed) {
      try {
        restart(job, 'the server sent the whole file again');
      } catch (error) {
        await drop();
        throw error;
      }
    }
    const length = response.headers.get('content-length');
    job.total = !encoded && length !== null && /^\d+$/.test(length) ? Number(length) : null;
    // A whole file for a Range request: `Accept-Ranges` is not to be trusted, this run gets all the time.
    job.ranges =
      !resumed &&
      !encoded &&
      (response.headers.get('accept-ranges') ?? '').toLowerCase() === 'bytes';
    job.validator = strongValidator(response.headers);
  } else if (response.status === 416 && job.received > 0) {
    await drop();
    restart(job, 'the file changed on the server');
    await deps.save(job);
    return 'more';
  } else {
    await drop();
    const status = response.status;
    const message = `the server answered ${String(status)}`;
    if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) {
      throw permanent(message);
    }
    throw new Error(message);
  }
  if (job.total !== null && job.total > job.maxBytes) {
    await drop();
    throw permanent(`the file is larger than ${sizeText(job.maxBytes)}`);
  }
  if (job.total === 0) {
    await drop();
    throw permanent('the file is empty');
  }
  if (response.body === null) throw new Error('the server sent no body');
  const reader = response.body.getReader();
  const started = deps.now();
  let buffer = new Uint8Array(partBytes);
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await readChunk(reader, idle);
      if (done) break;
      if (job.received + filled + value.byteLength > job.maxBytes) {
        throw permanent(`the file is larger than ${sizeText(job.maxBytes)}`);
      }
      let offset = 0;
      while (offset < value.byteLength) {
        const take = Math.min(partBytes - filled, value.byteLength - offset);
        buffer.set(value.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled < partBytes) continue;
        await uploadPart(deps, job, buffer);
        buffer = new Uint8Array(partBytes);
        filled = 0;
        // Resumable: the rest in the next run (fresh time and CPU limits).
        if (job.ranges && deps.now() - started >= runMs) return 'more';
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const end = job.received + filled;
  if (job.total !== null && end < job.total) {
    // Truncated: the partial part is dropped, the next run resumes at a part boundary.
    throw new Error(`the download stopped at ${String(end)} of ${String(job.total)} bytes`);
  }
  if (filled > 0) await uploadPart(deps, job, buffer.subarray(0, filled));
  if (job.received === 0) throw permanent('the file is empty');
  job.total = job.received;
  return 'end';
}

const errorText = (error: unknown): string =>
  error instanceof CrmHttpError || error instanceof CrmError || error instanceof Error
    ? error.message
    : String(error);

/** Joins the parts (or finds them joined by an earlier run) and finishes like a browser upload. */
async function complete(deps: ImportDeps, job: ImportJob): Promise<ImportOutcome> {
  const { io } = deps;
  if (!job.completing) {
    job.completing = true;
    await deps.save(job);
  }
  const files = io.env.FILES;
  /** Size of the joined file, null while it is not there whole. */
  const joined = async (): Promise<number | null> => {
    const head = await files.head(job.key);
    return head !== null && head.size === job.received ? head.size : null;
  };
  let size = await joined();
  if (size === null) {
    if (job.uploadId === null) throw new Error('no multipart upload');
    try {
      size = (
        await files
          .resumeMultipartUpload(job.key, job.uploadId)
          .complete(job.parts.map(({ part, etag }) => ({ partNumber: part, etag })))
      ).size;
    } catch (error) {
      // Joined, but the answer was lost.
      size = await joined();
      if (size === null) {
        // The parts are gone (expired upload): removed, then downloaded again from the
        // first byte, a bounded number of times.
        await dropParts(deps, job);
        job.uploadId = null;
        job.completing = false;
        job.restarts += 1;
        if (job.restarts > IMPORT_MAX_RESTARTS) {
          throw permanent(
            `the downloaded parts could not be joined (${String(job.restarts)} times)`,
          );
        }
        reset(job);
        await deps.save(job);
        throw error;
      }
    }
  }
  if (job.kind === 'video') {
    const domain = domainOf(job);
    const current = await io.crm(domain.ops.get, { id: job.id });
    if (current.deleted_at !== null || current.status !== 'importing') return { kind: 'stopped' };
    const done = await finishVideoUpload(io, domain, current, size, {
      source_host: job.host,
    });
    if (done.refused !== null)
      return { kind: 'failed', error: `Import refused: ${done.refused.message}.` };
    return { kind: 'done', file: null };
  }
  try {
    const file = await finishFileUpload(
      io,
      {
        id: job.id,
        lesson_id: job.lessonId,
        key: job.key,
        filename: job.filename,
        role: job.role,
        locale: job.locale,
      },
      size,
      { action: 'courses.file_imported', details: { source_host: job.host } },
    );
    return { kind: 'done', file };
  } catch (error) {
    // Refused by the lesson (type, size, slot, lesson gone): trying again changes nothing.
    if (error instanceof CrmHttpError || error instanceof CrmError)
      throw permanent(errorText(error));
    throw error;
  }
}

async function dropParts(deps: ImportDeps, job: ImportJob): Promise<void> {
  if (job.uploadId === null) return;
  await deps.io.env.FILES.resumeMultipartUpload(job.key, job.uploadId)
    .abort()
    .catch(() => undefined);
}

/** Gives the import up: parts removed, the video in the trash with the reason, audit with the host only. */
async function fail(deps: ImportDeps, job: ImportJob, reason: string): Promise<ImportOutcome> {
  const { io } = deps;
  await dropParts(deps, job);
  if (job.kind === 'video') {
    await io
      .crm(domainOf(job).ops.abortUpload, { id: job.id, error: `Import failed: ${reason}.` })
      .catch(() => undefined);
  }
  await io
    .audit(`${job.kind === 'file' ? 'courses.file' : domainOf(job).audit}_import_failed`, job.id, {
      [job.domain === 'video' ? 'video_id' : 'lesson_id']: job.lessonId,
      source_host: job.host,
      reason: reason.slice(0, 300),
    })
    .catch((error: unknown) => console.error('[imports] audit failed', error));
  return { kind: 'failed', error: reason };
}

/** Whether the import is still wanted: null to go on, else how it ended (an earlier run may have finished it). */
async function settled(deps: ImportDeps, job: ImportJob): Promise<ImportOutcome | null> {
  const { io } = deps;
  if (job.kind === 'video') {
    const video = await io.crm(domainOf(job).ops.get, { id: job.id }).catch((error: unknown) => {
      if (error instanceof CrmHttpError && error.shape.code === 'not_found') return null;
      throw error;
    });
    if (video === null || video.deleted_at !== null) {
      await dropParts(deps, job);
      return { kind: 'stopped' };
    }
    if (video.status === 'importing') return null;
    // An earlier run finished it (its answer was lost), maybe before queuing its job.
    if (video.status === 'queued') {
      await ensureVideoJob(io.env.DB, {
        tenantId: io.tenantId,
        videoId: job.id,
        kind: domainOf(job).kind,
        now: Date.now(),
      });
      io.kick();
    }
    return { kind: 'done', file: null };
  }
  const existing = await io.crm('courses.files.byId', { id: job.id });
  if (existing === null) return null;
  const { r2_key: _key, ...file } = existing;
  return { kind: 'done', file };
}

/** One run of an import (an alarm of its `CourseImporter`). */
export async function runImport(deps: ImportDeps, job: ImportJob): Promise<ImportOutcome> {
  try {
    const ended = await settled(deps, job);
    if (ended !== null) return ended;
    if (!job.completing && (await download(deps, job)) === 'more') return { kind: 'continue' };
    return await complete(deps, job);
  } catch (error) {
    if (error instanceof StoppedError) {
      await dropParts(deps, job);
      return { kind: 'stopped' };
    }
    if (error instanceof ImportFailure) return fail(deps, job, error.message);
    job.attempts += 1;
    const reason = errorText(error).replaceAll(job.url, `[${job.host}]`).slice(0, 300);
    job.lastError = reason;
    job.updatedAt = deps.now();
    if (job.attempts >= IMPORT_MAX_ATTEMPTS) {
      return fail(deps, job, `${reason} (after ${String(job.attempts)} attempts)`);
    }
    await deps.save(job);
    console.error(`[imports] ${job.kind} ${job.id} attempt ${String(job.attempts)}: ${reason}`);
    return { kind: 'retry', delayMs: Math.min(30_000 * 2 ** (job.attempts - 1), 10 * 60_000) };
  }
}
