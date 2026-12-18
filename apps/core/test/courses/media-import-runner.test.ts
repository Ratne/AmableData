import {
  COURSE_FILE_MAX_BYTES,
  COURSE_VIDEO_MAX_BYTES,
  type CourseFileRole,
} from '@amable/api-types';
import { ulid } from 'ulid';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  IMPORT_MAX_ATTEMPTS,
  IMPORT_MAX_RESTARTS,
  importLoopbackAllowed,
  importUrlProblem,
  newImportJob,
  runImport,
  type ImportDeps,
  type ImportJob,
  type ImportOutcome,
} from '../../src/courses/imports';
import { actorIo, type MediaActor } from '../../src/courses/media-io';
import { createHarness, type Harness } from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';
import { fakeOrigin, sequence, type OriginFile } from './import-helpers';
import { videoTenants } from './video-helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const TENANT = 'tenant_imports';
const ACTOR: MediaActor = { type: 'api_key', user: 'user_1', key: 'key_1', app: null };
const PART = 8;
const files = fakeR2();
const tenants = videoTenants();
let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = files;
});

const t = () => tenants.tenant(TENANT);
const enc = (text: string) => new TextEncoder().encode(text);
/** An MP4 head (detected by the completion) followed by counting bytes: 52 bytes, 7 parts. */
const mp4 = (tail = 40) => {
  const head = new Uint8Array([0, 0, 0, 0x18, ...enc('ftypisom')]);
  const out = new Uint8Array(head.byteLength + tail);
  out.set(head);
  out.set(sequence(tail), head.byteLength);
  return out;
};

function newLesson(): string {
  const course = t().op('courses.create', { title: 'Corso' });
  const module = t().op('courses.modules.create', { course_id: course.id, title: 'Modulo' });
  return t().op('courses.lessons.create', { module_id: module.id, title: 'Lezione' }).id;
}

function videoJob(url: string, maxBytes = COURSE_VIDEO_MAX_BYTES): ImportJob {
  const lessonId = newLesson();
  const id = ulid();
  const key = `tenants/${TENANT}/courses/videos/${id}/source.mp4`;
  t().op('courses.videos.createUpload', {
    id,
    lesson_id: lessonId,
    locale: null,
    source_key: key,
    source_filename: 'v.mp4',
    source_size: 0,
    importing: true,
  });
  return newImportJob(
    {
      tenantId: TENANT,
      kind: 'video',
      id,
      lessonId,
      url,
      key,
      filename: 'v.mp4',
      role: 'attachment',
      locale: null,
      maxBytes,
      actor: ACTOR,
    },
    Date.now(),
  );
}

function fileJob(url: string, filename: string, role: CourseFileRole = 'attachment'): ImportJob {
  const lessonId = newLesson();
  const id = ulid();
  return newImportJob(
    {
      tenantId: TENANT,
      kind: 'file',
      id,
      lessonId,
      url,
      key: `tenants/${TENANT}/courses/files/${id}.${filename.split('.').pop() ?? 'bin'}`,
      filename,
      role,
      locale: null,
      maxBytes: COURSE_FILE_MAX_BYTES,
      actor: ACTOR,
    },
    Date.now(),
  );
}

/** Deps of one import; `stored` is what its Durable Object would read at the next alarm. */
function depsOf(
  origin: { fetch: ImportDeps['fetch'] },
  extra: Partial<ImportDeps> = {},
): ImportDeps & { stored: () => ImportJob | null } {
  let stored: ImportJob | null = null;
  let clock = 0;
  return {
    io: actorIo(h.env, TENANT, ACTOR, null),
    fetch: origin.fetch,
    allowLoopback: false,
    now: () => (clock += 1),
    save: async (job) => {
      stored = structuredClone(job);
    },
    partBytes: PART,
    stored: () => stored,
    ...extra,
  };
}

/** Runs the alarms until the import ends, each from the state saved by the previous one. */
async function drain(
  deps: ReturnType<typeof depsOf>,
  first: ImportJob,
  max = 40,
): Promise<{ kinds: ImportOutcome['kind'][]; outcome: ImportOutcome; job: ImportJob }> {
  let job = first;
  const kinds: ImportOutcome['kind'][] = [];
  for (let i = 0; i < max; i += 1) {
    const outcome = await runImport(deps, job);
    kinds.push(outcome.kind);
    if (outcome.kind !== 'continue' && outcome.kind !== 'retry') return { kinds, outcome, job };
    job = structuredClone(deps.stored() ?? job);
  }
  throw new Error(`no end after ${String(max)} runs: ${kinds.join(',')}`);
}

const video = (id: string) => t().op('courses.videos.get', { id });

async function auditOf(action: string, target: string) {
  const row = await h.env.DB.prepare(
    'SELECT actor_user_id, actor_type, actor_key_id, details FROM audit_log WHERE action = ? AND target = ?',
  )
    .bind(action, target)
    .first<{ actor_user_id: string; actor_type: string; actor_key_id: string; details: string }>();
  return row;
}

describe('URL checks (SSRF)', () => {
  it.each([
    ['http://10.0.0.5/v.mp4', 'blocked URL: private address'],
    ['http://192.168.1.20/v.mp4', 'blocked URL: private address'],
    ['http://127.0.0.1/v.mp4', 'blocked URL: private address'],
    ['http://[::1]/v.mp4', 'blocked URL: private address'],
    ['http://localhost/v.mp4', 'blocked URL: internal hostname'],
    ['http://169.254.169.254/latest/meta-data/', 'blocked URL: private address'],
    ['http://metadata.google.internal/computeMetadata/v1/', 'blocked URL: internal hostname'],
    ['https://media.example.com:8443/v.mp4', 'blocked URL: port 8443 not allowed'],
    ['ftp://media.example.com/v.mp4', 'blocked URL: scheme ftp: not allowed'],
    ['file:///etc/passwd', 'blocked URL: scheme file: not allowed'],
    ['https://user:pass@media.example.com/v.mp4', 'blocked URL: credentials in URL'],
  ])('refuses %s, also when it reaches the importer', async (url, reason) => {
    expect(importUrlProblem(url, false)).toBe(reason);
    const origin = fakeOrigin({});
    const job = videoJob(url);
    const { kinds, outcome } = await drain(depsOf(origin), job);
    expect(kinds).toEqual(['failed']);
    expect(outcome).toEqual({ kind: 'failed', error: reason });
    // Nothing left the server.
    expect(origin.log).toEqual([]);
    const row = video(job.id);
    expect(row.deleted_at).not.toBeNull();
    expect(row.status).toBe('failed');
    expect(row.error).toBe(`Import failed: ${reason}.`);
  });

  it('accepts loopback only in dev with the explicit variable, and never follows redirects there', async () => {
    expect(
      importLoopbackAllowed({ ENVIRONMENT: 'dev', COURSE_IMPORTS_ALLOW_LOOPBACK: 'true' }),
    ).toBe(true);
    expect(
      importLoopbackAllowed({ ENVIRONMENT: 'production', COURSE_IMPORTS_ALLOW_LOOPBACK: 'true' }),
    ).toBe(false);
    expect(
      importLoopbackAllowed({ ENVIRONMENT: 'test', COURSE_IMPORTS_ALLOW_LOOPBACK: 'true' }),
    ).toBe(false);
    expect(importLoopbackAllowed({ ENVIRONMENT: 'dev' })).toBe(false);
    expect(importUrlProblem('http://127.0.0.1:8906/v.mp4', true)).toBeNull();
    expect(importUrlProblem('http://localhost:8906/v.mp4', true)).toBeNull();
    // Only loopback is opened: other private ranges stay refused.
    expect(importUrlProblem('http://10.0.0.5:8906/v.mp4', true)).toBe(
      'blocked URL: port 8906 not allowed',
    );

    const source = mp4();
    const origin = fakeOrigin({ 'http://127.0.0.1:8906/v.mp4': { bytes: source } });
    const ok = videoJob('http://127.0.0.1:8906/v.mp4');
    expect((await drain(depsOf(origin, { allowLoopback: true }), ok)).outcome.kind).toBe('done');
    expect(origin.log.every((r) => r.redirect === 'manual')).toBe(true);
    expect(files.objects.get(ok.key)).toEqual(source);

    const bounce = fakeOrigin({
      'http://127.0.0.1:8906/v.mp4': { redirect: 'http://127.0.0.1:8906/other.mp4' },
    });
    const job = videoJob('http://127.0.0.1:8906/v.mp4');
    expect((await drain(depsOf(bounce, { allowLoopback: true }), job)).outcome).toEqual({
      kind: 'failed',
      error: 'redirects are not followed for local addresses',
    });
    // Without the dev switch the same URL never leaves.
    const closed = fakeOrigin({ 'http://127.0.0.1:8906/v.mp4': { bytes: source } });
    expect(
      (await drain(depsOf(closed), videoJob('http://127.0.0.1:8906/v.mp4'))).outcome.kind,
    ).toBe('failed');
    expect(closed.log).toEqual([]);
  });

  it('checks every redirect hop again: a public URL that redirects to a private address is refused there', async () => {
    const origin = fakeOrigin({
      'https://media.example.com/v.mp4': { redirect: 'https://cdn.example.net/v.mp4' },
      'https://cdn.example.net/v.mp4': { redirect: 'http://192.168.1.10/v.mp4' },
      'http://192.168.1.10/v.mp4': { bytes: mp4() },
    });
    const job = videoJob('https://media.example.com/v.mp4');
    const { outcome } = await drain(depsOf(origin), job);
    expect(outcome).toEqual({ kind: 'failed', error: 'blocked URL: private address' });
    expect(origin.log.map((r) => r.url)).toEqual([
      'https://media.example.com/v.mp4',
      'https://cdn.example.net/v.mp4',
    ]);
    expect(origin.log.every((r) => r.redirect === 'manual')).toBe(true);
  });

  it('follows at most 5 redirects', async () => {
    const hops = (n: number): Record<string, OriginFile> => {
      const out: Record<string, OriginFile> = {};
      for (let i = 0; i < n; i += 1) {
        out[`https://h${String(i)}.example.com/v.mp4`] = {
          redirect: `https://h${String(i + 1)}.example.com/v.mp4`,
        };
      }
      out[`https://h${String(n)}.example.com/v.mp4`] = { bytes: mp4() };
      return out;
    };
    const five = fakeOrigin(hops(5));
    const ok = videoJob('https://h0.example.com/v.mp4');
    expect((await drain(depsOf(five), ok)).outcome.kind).toBe('done');
    expect(five.log).toHaveLength(6);
    const six = fakeOrigin(hops(6));
    expect((await drain(depsOf(six), videoJob('https://h0.example.com/v.mp4'))).outcome).toEqual({
      kind: 'failed',
      error: 'blocked URL: too many redirects',
    });
  });
});

describe('size limits', () => {
  it('refuses a declared Content-Length over the limit before reading anything', async () => {
    const origin = fakeOrigin({
      'https://media.example.com/big.mp4': { bytes: mp4(), length: COURSE_VIDEO_MAX_BYTES + 1 },
    });
    const deps = depsOf(origin);
    const job = videoJob('https://media.example.com/big.mp4');
    expect((await drain(deps, job)).outcome).toEqual({
      kind: 'failed',
      error: 'the file is larger than 10 GiB',
    });
    expect(deps.stored()?.parts ?? []).toEqual([]);
    expect(video(job.id).error).toBe('Import failed: the file is larger than 10 GiB.');
  });

  it('stops a stream without Content-Length as soon as it passes the limit, and drops its parts', async () => {
    const origin = fakeOrigin({
      'https://media.example.com/endless.mp4': { bytes: mp4(200), length: false },
    });
    const deps = depsOf(origin);
    const job = videoJob('https://media.example.com/endless.mp4', 64);
    expect((await drain(deps, job)).outcome).toEqual({
      kind: 'failed',
      error: 'the file is larger than 64 bytes',
    });
    const stored = deps.stored();
    expect(stored?.received).toBeLessThanOrEqual(64);
    expect(files.objects.has(job.key)).toBe(false);
    // The multipart upload is aborted: its id no longer takes parts.
    await expect(
      files
        .resumeMultipartUpload(job.key, stored?.uploadId ?? '')
        .uploadPart(1, new ArrayBuffer(1)),
    ).rejects.toThrow('NoSuchUpload');
  });

  it('refuses an empty file', async () => {
    const origin = fakeOrigin({
      'https://media.example.com/empty.mp4': { bytes: new Uint8Array() },
    });
    expect(
      (await drain(depsOf(origin), videoJob('https://media.example.com/empty.mp4'))).outcome,
    ).toEqual({
      kind: 'failed',
      error: 'the file is empty',
    });
  });
});

describe('resumable downloads', () => {
  it('resumes with Range and If-Range after a dropped connection, byte for byte', async () => {
    const source = mp4();
    const url = 'https://media.example.com/v.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source, ranges: true, etag: '"v1"', cuts: [20] } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    const { kinds, outcome } = await drain(deps, job);
    expect(kinds).toEqual(['retry', 'done']);
    expect(outcome.kind).toBe('done');
    // Two whole parts (16 bytes) were kept: the second answer starts there.
    expect(origin.log.map((r) => [r.range, r.ifRange])).toEqual([
      [null, null],
      ['bytes=16-', '"v1"'],
    ]);
    expect(files.objects.get(job.key)).toEqual(source);
    const row = video(job.id);
    expect(row.status).toBe('queued');
    expect(row.source_container).toBe('mp4');
    expect(row.source_size).toBe(source.byteLength);
    const queued = await h.env.DB.prepare('SELECT status FROM video_jobs WHERE video_id = ?')
      .bind(job.id)
      .first<{ status: string }>();
    expect(queued?.status).toBe('queued');
  });

  it('splits a long download over several runs at part boundaries', async () => {
    const source = mp4();
    const url = 'https://media.example.com/long.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source, ranges: true, etag: '"long"' } });
    const deps = depsOf(origin, { runMs: 1 });
    const job = videoJob(url);
    const { kinds } = await drain(deps, job);
    const parts = Math.ceil(source.byteLength / PART);
    expect(kinds).toEqual([...Array<string>(parts - 1).fill('continue'), 'done']);
    expect(origin.log.map((r) => r.range)).toEqual([
      null,
      ...Array.from({ length: parts - 1 }, (_, i) => `bytes=${String((i + 1) * PART)}-`),
    ]);
    expect(files.objects.get(job.key)).toEqual(source);
  });

  it('reports the download progress on the video while it imports', async () => {
    const url = 'https://media.example.com/progress.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4(), ranges: true, cuts: [28] } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    const row = video(job.id);
    expect(row.status).toBe('importing');
    expect(row.source_size).toBe(52);
    expect(row.progress).toBeCloseTo(24 / 52);
  });

  it('starts again from the first byte when the server ignores Range', async () => {
    const source = mp4();
    const url = 'https://media.example.com/norange.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source, cuts: [20] } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    const { kinds, job: last } = await drain(deps, job);
    expect(kinds).toEqual(['retry', 'done']);
    expect(origin.log.map((r) => r.range)).toEqual([null, 'bytes=16-']);
    expect(last.restarts).toBe(1);
    expect(files.objects.get(job.key)).toEqual(source);
  });

  it('gives up with a clear reason when a server without Range keeps dropping the connection', async () => {
    const url = 'https://media.example.com/flaky.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4(), cuts: [20, 20, 20, 20, 20, 20] } });
    const job = videoJob(url);
    const { outcome } = await drain(depsOf(origin), job);
    expect(outcome.kind).toBe('failed');
    const error = outcome.kind === 'failed' ? outcome.error : '';
    expect(error).toContain(
      `interrupted ${String(IMPORT_MAX_RESTARTS + 1)} times and media.example.com does not support resuming (HTTP Range)`,
    );
    expect(video(job.id).error).toContain('does not support resuming');
  });

  it('starts again when the file changed between runs (If-Range)', async () => {
    const url = 'https://media.example.com/changed.mp4';
    const file: OriginFile = { bytes: mp4(), ranges: true, etag: '"v1"', cuts: [20] };
    const origin = fakeOrigin({ [url]: file });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    const fresh = mp4(60).map((b, i) => (i < 12 ? b : (b + 7) % 256));
    file.bytes = fresh;
    file.etag = '"v2"';
    const { outcome } = await drain(deps, structuredClone(deps.stored() ?? job));
    expect(outcome.kind).toBe('done');
    expect(origin.log[1]).toMatchObject({ range: 'bytes=16-', ifRange: '"v1"' });
    expect(files.objects.get(job.key)).toEqual(fresh);
  });

  it('starts again when a 206 answer does not start where asked', async () => {
    const url = 'https://media.example.com/liar.mp4';
    const file: OriginFile = { bytes: mp4(), ranges: true, cuts: [20] };
    const origin = fakeOrigin({ [url]: file });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    file.rangeStart = 0;
    const second = structuredClone(deps.stored() ?? job);
    expect((await runImport(deps, second)).kind).toBe('continue');
    file.rangeStart = undefined;
    const { outcome } = await drain(deps, structuredClone(deps.stored() ?? job));
    expect(outcome.kind).toBe('done');
    expect(origin.log.map((r) => r.range)).toEqual([null, 'bytes=16-', null]);
    expect(files.objects.get(job.key)).toEqual(file.bytes);
  });

  it('resumes an answer that ended before its Content-Length', async () => {
    const source = mp4();
    const url = 'https://media.example.com/short.mp4';
    const file: OriginFile = { bytes: source, ranges: true, shortAt: 30 };
    const origin = fakeOrigin({ [url]: file });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    expect(deps.stored()?.lastError).toBe('the download stopped at 30 of 52 bytes');
    file.shortAt = undefined;
    expect((await drain(deps, structuredClone(deps.stored() ?? job))).outcome.kind).toBe('done');
    expect(origin.log.map((r) => r.range)).toEqual([null, 'bytes=24-']);
    expect(files.objects.get(job.key)).toEqual(source);
  });

  it('finds the parts already joined when a run stopped after the join', async () => {
    const source = mp4();
    const url = 'https://media.example.com/joined.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    // The TenantDb is unreachable right after the join: the run fails after R2 completed.
    const crm = deps.io.crm;
    let fail = true;
    const io = {
      ...deps.io,
      crm: ((op, input) => {
        if (fail && op === 'courses.videos.uploaded') {
          fail = false;
          return Promise.reject(new Error('workspace unreachable'));
        }
        return crm(op, input);
      }) as typeof crm,
    };
    const { kinds } = await drain({ ...deps, io }, job);
    expect(kinds).toEqual(['retry', 'done']);
    expect(origin.log).toHaveLength(1);
    expect(video(job.id).status).toBe('queued');
  });

  it('queues the processing job when a run stopped between the received video and its job', async () => {
    const url = 'https://media.example.com/half.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4() } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    // The video is marked received, then the answer is lost: no job was queued in that run.
    const crm = deps.io.crm;
    let lose = true;
    const io = {
      ...deps.io,
      crm: (async (op, input) => {
        const out = await crm(op, input);
        if (lose && op === 'courses.videos.uploaded') {
          lose = false;
          throw new Error('connection lost');
        }
        return out;
      }) as typeof crm,
    };
    const { kinds } = await drain({ ...deps, io }, job);
    expect(kinds).toEqual(['retry', 'done']);
    expect(video(job.id).status).toBe('queued');
    const queued = await h.env.DB.prepare('SELECT status FROM video_jobs WHERE video_id = ?')
      .bind(job.id)
      .first<{ status: string }>();
    expect(queued?.status).toBe('queued');
  });

  /** FILES whose multipart `complete` misbehaves as `onComplete` says (call number from 1). */
  function joinFails(onComplete: (call: number) => 'lost' | 'gone' | 'ok') {
    let calls = 0;
    const bucket = {
      ...files,
      resumeMultipartUpload: (key: string, uploadId: string) => {
        const upload = files.resumeMultipartUpload(key, uploadId);
        return {
          ...upload,
          complete: async (parts: R2UploadedPart[]) => {
            const how = onComplete((calls += 1));
            if (how === 'gone') throw new Error('NoSuchUpload');
            const done = await upload.complete(parts);
            if (how === 'lost') throw new Error('network connection lost');
            return done;
          },
        };
      },
    } as typeof files;
    return actorIo({ ...h.env, FILES: bucket }, TENANT, ACTOR, null);
  }

  it('uses the joined file when the answer of the join was lost, without downloading again', async () => {
    const source = mp4();
    const url = 'https://media.example.com/join-lost.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    const { kinds } = await drain(
      { ...deps, io: joinFails((n) => (n === 1 ? 'lost' : 'ok')) },
      job,
    );
    expect(kinds).toEqual(['done']);
    expect(origin.log).toHaveLength(1);
    expect(files.objects.get(job.key)).toEqual(source);
    expect(video(job.id).status).toBe('queued');
  });

  it('aborts parts that cannot be joined and downloads again, a bounded number of times', async () => {
    const source = mp4();
    const url = 'https://media.example.com/join-gone.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    const first = joinFails((n) => (n === 1 ? 'gone' : 'ok'));
    expect((await runImport({ ...deps, io: first }, job)).kind).toBe('retry');
    const stale = job.uploadId ?? '';
    const stored = structuredClone(deps.stored() ?? job);
    expect(stored).toMatchObject({ uploadId: null, received: 0, restarts: 1, completing: false });
    // The old multipart upload is aborted, not left behind.
    await expect(
      files.resumeMultipartUpload(job.key, stale).uploadPart(1, new ArrayBuffer(1)),
    ).rejects.toThrow('NoSuchUpload');
    expect((await drain({ ...deps, io: first }, stored)).outcome.kind).toBe('done');
    expect(origin.log).toHaveLength(2);
    expect(files.objects.get(job.key)).toEqual(source);

    // Never joinable: it gives up instead of downloading forever.
    const never = fakeOrigin({ [url]: { bytes: source } });
    const neverDeps = depsOf(never);
    const doomed = videoJob(url);
    const { outcome } = await drain({ ...neverDeps, io: joinFails(() => 'gone') }, doomed);
    expect(outcome).toEqual({
      kind: 'failed',
      error: `the downloaded parts could not be joined (${String(IMPORT_MAX_RESTARTS + 1)} times)`,
    });
    expect(never.log).toHaveLength(IMPORT_MAX_RESTARTS + 1);
  });

  it('starts again when a resumed answer belongs to a file of another size', async () => {
    const url = 'https://media.example.com/resized.mp4';
    // No ETag nor Last-Modified: If-Range cannot tell a changed file.
    const file: OriginFile = { bytes: mp4(), ranges: true, cuts: [20] };
    const origin = fakeOrigin({ [url]: file });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    const fresh = mp4(60).map((b, i) => (i < 12 ? b : (b + 3) % 256));
    file.bytes = fresh;
    const { outcome } = await drain(deps, structuredClone(deps.stored() ?? job));
    expect(outcome.kind).toBe('done');
    expect(origin.log.map((r) => r.range)).toEqual([null, 'bytes=16-', null]);
    // The new file whole, never old bytes spliced with new ones.
    expect(files.objects.get(job.key)).toEqual(fresh);
  });

  it('downloads in one run once a server that announces Range sent the whole file again', async () => {
    const source = mp4();
    const url = 'https://media.example.com/fake-ranges.mp4';
    const origin = fakeOrigin({ [url]: { bytes: source, ranges: true, ignoreRange: true } });
    const deps = depsOf(origin, { runMs: 1 });
    const { kinds, job: last } = await drain(deps, videoJob(url));
    expect(kinds).toEqual(['continue', 'done']);
    expect(origin.log.map((r) => r.range)).toEqual([null, `bytes=${String(PART)}-`]);
    expect(last.restarts).toBe(1);
    expect(last.ranges).toBe(false);
    expect(files.objects.get(last.key)).toEqual(source);
  });
});

describe('failures', () => {
  it('counts a workspace that cannot be reached at the start of a run as a failed attempt', async () => {
    const url = 'https://media.example.com/unreachable.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4() } });
    const deps = depsOf(origin);
    const crm = deps.io.crm;
    let down = 1;
    const io = {
      ...deps.io,
      crm: ((op, input) => {
        if (down > 0 && op === 'courses.videos.get') {
          down -= 1;
          return Promise.reject(new Error('workspace unreachable'));
        }
        return crm(op, input);
      }) as typeof crm,
    };
    const job = videoJob(url);
    const { kinds } = await drain({ ...deps, io }, job);
    expect(kinds).toEqual(['retry', 'done']);
    expect(origin.log).toHaveLength(1);
  });

  it('fails at once on a 404 and audits the host only, never the URL', async () => {
    const url = 'https://media.example.com/private/v.mp4?token=SECRET123';
    const origin = fakeOrigin({});
    const job = videoJob(url);
    const { kinds, outcome } = await drain(depsOf(origin), job);
    expect(kinds).toEqual(['failed']);
    expect(outcome).toEqual({ kind: 'failed', error: 'the server answered 404' });
    const row = await auditOf('courses.video_import_failed', job.id);
    expect(row?.actor_type).toBe('api_key');
    expect(row?.actor_key_id).toBe('key_1');
    expect(row?.actor_user_id).toBe('user_1');
    expect(JSON.parse(row?.details ?? '{}')).toEqual({
      lesson_id: job.lessonId,
      source_host: 'media.example.com',
      reason: 'the server answered 404',
    });
    expect(row?.details).not.toContain('SECRET123');
    expect(row?.details).not.toContain('/private/');
  });

  it('retries server errors with a growing delay, then gives up', async () => {
    const url = 'https://media.example.com/down.mp4?sig=SECRET';
    const origin = fakeOrigin({ [url]: { status: 503 } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    const delays: number[] = [];
    let current = job;
    for (;;) {
      const outcome = await runImport(deps, current);
      if (outcome.kind !== 'retry') {
        expect(outcome).toEqual({
          kind: 'failed',
          error: `the server answered 503 (after ${String(IMPORT_MAX_ATTEMPTS)} attempts)`,
        });
        break;
      }
      delays.push(outcome.delayMs);
      current = structuredClone(deps.stored() ?? current);
    }
    expect(delays).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(origin.log).toHaveLength(IMPORT_MAX_ATTEMPTS);
  });

  it('stops when the video is deleted during the import, without a failure', async () => {
    const url = 'https://media.example.com/deleted.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4(), ranges: true, cuts: [20] } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    t().op('courses.videos.delete', { id: job.id });
    // Whoever polls the video sees it stopped, not importing for ever.
    expect(video(job.id)).toMatchObject({
      status: 'failed',
      error: 'Import stopped: the video was deleted.',
      progress: null,
    });
    expect((await runImport(deps, structuredClone(deps.stored() ?? job))).kind).toBe('stopped');
    expect(origin.log).toHaveLength(1);
    expect(await auditOf('courses.video_import_failed', job.id)).toBeNull();
    await expect(
      files
        .resumeMultipartUpload(job.key, deps.stored()?.uploadId ?? '')
        .uploadPart(3, new ArrayBuffer(1)),
    ).rejects.toThrow('NoSuchUpload');
  });

  it('stops a video replaced by a newer one in its slot: failed, with the reason', async () => {
    const url = 'https://media.example.com/replaced.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4(), ranges: true, cuts: [20] } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    const newer = ulid();
    t().op('courses.videos.createUpload', {
      id: newer,
      lesson_id: job.lessonId,
      locale: null,
      source_key: `tenants/${TENANT}/courses/videos/${newer}/source.mp4`,
      source_filename: 'newer.mp4',
      source_size: 10,
    });
    const row = video(job.id);
    expect(row).toMatchObject({
      status: 'failed',
      error: 'Import stopped: replaced by a newer video.',
      progress: null,
    });
    expect(row.deleted_at).not.toBeNull();
    expect((await runImport(deps, structuredClone(deps.stored() ?? job))).kind).toBe('stopped');
    expect(origin.log).toHaveLength(1);
  });

  it('stops a video whose lesson went to the trash: it comes back failed and cannot be retried', async () => {
    const url = 'https://media.example.com/lesson-gone.mp4';
    const origin = fakeOrigin({ [url]: { bytes: mp4(), ranges: true, cuts: [20] } });
    const deps = depsOf(origin);
    const job = videoJob(url);
    expect((await runImport(deps, job)).kind).toBe('retry');
    t().op('courses.lessons.delete', { id: job.lessonId });
    expect((await runImport(deps, structuredClone(deps.stored() ?? job))).kind).toBe('stopped');
    t().op('courses.lessons.restore', { id: job.lessonId });
    const row = video(job.id);
    expect(row.deleted_at).toBeNull();
    expect(row.status).toBe('failed');
    expect(() => t().op('courses.videos.retry', { id: job.id })).toThrow(
      'conflict: the video was never received: upload or import it again',
    );
  });
});

describe('the end of an import is the end of an upload', () => {
  it('refuses a video that is not MP4, MOV, WebM or Matroska (magic bytes) and removes it', async () => {
    const url = 'https://media.example.com/fake.mp4';
    const origin = fakeOrigin({ [url]: { bytes: enc('just some text pretending to be a video') } });
    const job = videoJob(url);
    expect((await drain(depsOf(origin), job)).outcome).toEqual({
      kind: 'failed',
      error: 'Import refused: only MP4, MOV, WebM and Matroska videos.',
    });
    const row = video(job.id);
    expect(row.deleted_at).not.toBeNull();
    expect(row.status).toBe('failed');
    expect(row.error).toBe('Import refused: only MP4, MOV, WebM and Matroska videos.');
    expect(files.objects.has(job.key)).toBe(false);
    expect(JSON.parse((await auditOf('courses.video_refused', job.id))?.details ?? '{}')).toEqual({
      reason: 'unsupported_media_type',
      source_host: 'media.example.com',
    });
    const queued = await h.env.DB.prepare('SELECT 1 FROM video_jobs WHERE video_id = ?')
      .bind(job.id)
      .first();
    expect(queued).toBeNull();
  });

  it('adds an attachment with the type read from its bytes and audits the import', async () => {
    const url = 'https://docs.example.com/slides.pdf';
    const pdf = enc('%PDF-1.7\n'.padEnd(40, 'x'));
    const origin = fakeOrigin({ [url]: { bytes: pdf } });
    const job = fileJob(url, 'slides.pdf');
    const { outcome } = await drain(depsOf(origin), job);
    expect(outcome.kind).toBe('done');
    const file = outcome.kind === 'done' ? outcome.file : null;
    expect(file).toMatchObject({
      id: job.id,
      lesson_id: job.lessonId,
      filename: 'slides.pdf',
      content_type: 'application/pdf',
      size: pdf.byteLength,
      role: 'attachment',
    });
    expect(files.objects.get(job.key)).toEqual(pdf);
    expect(
      JSON.parse((await auditOf('courses.file_imported', job.id))?.details ?? '{}'),
    ).toMatchObject({
      lesson_id: job.lessonId,
      source_host: 'docs.example.com',
      role: 'attachment',
    });
  });

  it('refuses a subtitle track that is not WebVTT and removes its bytes', async () => {
    const url = 'https://docs.example.com/subs.srt';
    const origin = fakeOrigin({ [url]: { bytes: enc('1\n00:00:00,000 --> 00:00:01,000\nHi\n') } });
    const job = fileJob(url, 'subs.vtt', 'subtitle');
    const { outcome } = await drain(depsOf(origin), job);
    expect(outcome).toEqual({
      kind: 'failed',
      error: 'chapter and subtitle tracks must be WebVTT files (starting with WEBVTT)',
    });
    expect(files.objects.has(job.key)).toBe(false);
    expect(t().op('courses.files.byId', { id: job.id })).toBeNull();
  });

  it('replaces the subtitle track of the same language, like an upload', async () => {
    const vtt = (cue: string) => enc(`WEBVTT\n\n00:00.000 --> 00:01.000\n${cue}\n`);
    const first = fileJob('https://docs.example.com/a.vtt', 'a.vtt', 'subtitle');
    const origin = fakeOrigin({
      'https://docs.example.com/a.vtt': { bytes: vtt('One') },
      'https://docs.example.com/b.vtt': { bytes: vtt('Two') },
    });
    expect((await drain(depsOf(origin), first)).outcome.kind).toBe('done');
    const second = newImportJob(
      { ...first, id: ulid(), url: 'https://docs.example.com/b.vtt', key: `${first.key}.2.vtt` },
      Date.now(),
    );
    const { outcome } = await drain(depsOf(origin), second);
    expect(outcome.kind === 'done' ? outcome.file?.content_type : null).toBe(
      'text/vtt; charset=utf-8',
    );
    expect(t().op('courses.files.byId', { id: first.id })?.deleted_at).not.toBeNull();
    expect(
      JSON.parse((await auditOf('courses.file_imported', second.id))?.details ?? '{}'),
    ).toMatchObject({ replaced_id: first.id });
  });
});
