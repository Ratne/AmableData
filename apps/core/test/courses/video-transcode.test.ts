import { beforeEach, describe, expect, it } from 'vitest';
import { monotonicFactory, ulid } from 'ulid';
import {
  dispatch,
  endVideoAttempt,
  runTranscodeCron,
  TRANSCODE_LADDER,
} from '../../src/courses/transcode/dispatch';
import type { TranscodeGatewayEnv } from '../../src/courses/transcode/gateway';
import {
  claimVideoJob,
  enqueueVideoJob,
  VIDEO_JOB_LEASE_MS,
} from '../../src/courses/transcode/jobs';
import { HLS_MAX_BYTES_PER_SECOND, HLS_MAX_FILES } from '../../src/courses/transcode/store';
import { SHUTDOWN_FAIL } from '../../../../containers/video-transcoder/lib.mjs';
import { createHarness, type Harness } from '../helpers/harness';
import { fakeR2, installFixedLengthStream } from '../pages/helpers';
import { containerOf, fakeTranscoder, SOURCES, videoTenants } from './video-helpers';

const TENANT = 'tenant_videos';
const MIB = 1024 * 1024;

installFixedLengthStream();

let h: Harness;
let env: TranscodeGatewayEnv;
let files: ReturnType<typeof fakeR2>;
let tenants: ReturnType<typeof videoTenants>;
let transcoder: ReturnType<typeof fakeTranscoder>;

beforeEach(async () => {
  h = await createHarness();
  files = fakeR2();
  tenants = videoTenants();
  transcoder = fakeTranscoder();
  env = {
    DB: h.env.DB,
    TENANT_DB: tenants.namespace,
    FILES: files,
    VIDEO_TRANSCODER: transcoder.namespace,
  };
});

const tenant = () => tenants.tenant(TENANT);
const nextId = monotonicFactory();

/** TENANT_DB whose calls of `ops` fail as if the workspace could not be reached. */
function unreachable(ops: readonly string[]): TranscodeGatewayEnv['TENANT_DB'] {
  return {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const real = tenants.namespace.get(id);
      return {
        crm: (op: never, actor: never, input: never) =>
          ops.includes(op) ? Promise.reject(new Error('unreachable')) : real.crm(op, actor, input),
      };
    },
  } as unknown as TranscodeGatewayEnv['TENANT_DB'];
}

function newLesson(): string {
  const t = tenant();
  const course = t.op('courses.create', { title: 'Corso' });
  const module = t.op('courses.modules.create', { course_id: course.id, title: 'Modulo' });
  return t.op('courses.lessons.create', { module_id: module.id, title: 'Lezione' }).id;
}

/** An uploaded video waiting for a slot, as after the upload completion. */
async function queuedVideo(
  options: { lessonId?: string; locale?: string | null; bytes?: Uint8Array } = {},
) {
  const lessonId = options.lessonId ?? newLesson();
  // Ordered ids: jobs queued in the same millisecond keep the order of the test.
  const videoId = nextId();
  const key = `tenants/${TENANT}/courses/videos/${videoId}/source.mp4`;
  const bytes = options.bytes ?? SOURCES.mp4();
  await files.put(key, bytes);
  tenant().op('courses.videos.createUpload', {
    id: videoId,
    lesson_id: lessonId,
    locale: options.locale ?? null,
    source_key: key,
    source_filename: 'lezione.mp4',
    source_size: bytes.byteLength,
  });
  tenant().op('courses.videos.uploaded', {
    id: videoId,
    source_size: bytes.byteLength,
    source_container: 'mp4',
  });
  await enqueueVideoJob(env.DB, { tenantId: TENANT, videoId, now: Date.now() });
  return { videoId, lessonId, key };
}

const video = (id: string) =>
  tenant().db.all<Record<string, unknown>>(`SELECT * FROM course_videos WHERE id = ?`, id)[0]!;
const job = (id: string) =>
  env.DB.prepare(`SELECT * FROM video_jobs WHERE video_id = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
const running = async () =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM video_jobs WHERE status = 'running'`).first<{
      n: number;
    }>()
  )?.n;
const expireLease = (id: string) =>
  env.DB.prepare(`UPDATE video_jobs SET lease_until = ? WHERE video_id = ?`)
    .bind(Date.now() - 1, id)
    .run();

/** The container of the last job started for `videoId`. */
function containerFor(videoId: string) {
  const startedJob = transcoder.started.filter((s) => s.body.videoId === videoId).at(-1);
  if (startedJob === undefined) throw new Error(`no job started for ${videoId}`);
  return {
    jobId: startedJob.body.jobId,
    ...containerOf(env, { tenantId: startedJob.tenantId, videoId, jobId: startedJob.body.jobId }),
  };
}

async function audits(action: string, target: string) {
  const rows = await env.DB.prepare(
    'SELECT details, actor_type FROM audit_log WHERE action = ? AND target = ?',
  )
    .bind(action, target)
    .all<{ details: string | null; actor_type: string }>();
  return rows.results.map((r) => ({
    actor: r.actor_type,
    ...(JSON.parse(r.details ?? '{}') as object),
  }));
}

describe('transcoding slots (D1)', () => {
  it('claims atomically: concurrent dispatchers never fill more slots than there are', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const id = ulid();
      ids.push(id);
      await enqueueVideoJob(env.DB, { tenantId: TENANT, videoId: id, now: 1000 + i });
    }
    const claims = await Promise.all(
      Array.from({ length: 10 }, () =>
        claimVideoJob(env.DB, { concurrency: 2, jobId: ulid(), now: Date.now() }),
      ),
    );
    const won = claims.filter((c) => c !== null);
    expect(won.map((c) => c?.video_id)).toEqual(ids.slice(0, 2));
    expect(
      won.every((c) => c?.status === 'running' && c.attempts === 1 && c.lease_until !== null),
    ).toBe(true);
    expect(await running()).toBe(2);
    expect(
      await claimVideoJob(env.DB, { concurrency: 2, jobId: ulid(), now: Date.now() }),
    ).toBeNull();
    expect(
      await claimVideoJob(env.DB, { concurrency: 3, jobId: ulid(), now: Date.now() }),
    ).toMatchObject({
      video_id: ids[2],
    });
  });

  it('starts queued videos up to VIDEO_TRANSCODE_CONCURRENCY with the job contract', async () => {
    const a = await queuedVideo();
    const b = await queuedVideo();
    const c = await queuedVideo();
    expect(await dispatch(env)).toEqual({ started: 2 });
    expect(transcoder.started.map((s) => s.body.videoId)).toEqual([a.videoId, b.videoId]);
    const first = transcoder.started[0]!;
    expect(first).toEqual({
      tenantId: TENANT,
      body: {
        version: 1,
        jobId: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
        videoId: a.videoId,
        sourceContainer: 'mp4',
        sourceSize: SOURCES.mp4().byteLength,
        ladder: [
          { name: '1080p', short: 1080, bitrate: 5000 },
          { name: '720p', short: 720, bitrate: 2800 },
          { name: '480p', short: 480, bitrate: 1400 },
        ],
        limits: { maxSegments: 20000 },
      },
    });
    expect(TRANSCODE_LADDER).toHaveLength(3);
    expect(video(a.videoId)).toMatchObject({
      status: 'processing',
      attempts: 1,
      job_id: first.body.jobId,
      progress: 0,
    });
    expect(await job(a.videoId)).toMatchObject({ status: 'running', job_id: first.body.jobId });
    expect(video(c.videoId)).toMatchObject({ status: 'queued' });
    // Full: nothing more until a slot is freed; a larger setting takes the third.
    expect(await dispatch(env)).toEqual({ started: 0 });
    expect(await dispatch({ ...env, VIDEO_TRANSCODE_CONCURRENCY: '3' })).toEqual({ started: 1 });
  });

  it('leaves videos queued without the VIDEO_TRANSCODER binding', async () => {
    const a = await queuedVideo();
    expect(await runTranscodeCron({ ...env, VIDEO_TRANSCODER: undefined })).toEqual({
      expired: 0,
      started: 0,
    });
    expect(await job(a.videoId)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(video(a.videoId)).toMatchObject({ status: 'queued' });
  });

  it('drops the job of a video that can no longer be processed and goes on', async () => {
    const gone = await queuedVideo();
    const next = await queuedVideo();
    tenant().op('courses.videos.delete', { id: gone.videoId });
    expect(await dispatch(env)).toEqual({ started: 1 });
    expect(await job(gone.videoId)).toBeNull();
    expect(transcoder.started.map((s) => s.body.videoId)).toEqual([next.videoId]);
  });

  it('counts a transcoder that cannot be reached as a failed attempt', async () => {
    const a = await queuedVideo();
    transcoder.failNextStarts(new Error('no capacity'));
    expect(await dispatch(env)).toEqual({ started: 0 });
    expect(await job(a.videoId)).toMatchObject({ status: 'queued', attempts: 1, job_id: null });
    expect(video(a.videoId)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(String(video(a.videoId)['error'])).toContain('no capacity');
    transcoder.failNextStarts(null);
    expect(await dispatch(env)).toEqual({ started: 1 });
    expect(video(a.videoId)).toMatchObject({ status: 'processing', attempts: 2 });
  });

  it('watchdog: a job without news is retried, the third time the video fails', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    for (const attempt of [1, 2]) {
      await expireLease(a.videoId);
      const tick = await runTranscodeCron(env);
      expect(tick).toEqual({ expired: 1, started: 1 });
      expect(await job(a.videoId)).toMatchObject({ status: 'running', attempts: attempt + 1 });
      expect(video(a.videoId)).toMatchObject({ status: 'processing', attempts: attempt + 1 });
    }
    expect(video(a.videoId)['hls_stale']).toBe(1);
    await expireLease(a.videoId);
    expect(await runTranscodeCron(env)).toEqual({ expired: 1, started: 0 });
    expect(await job(a.videoId)).toBeNull();
    expect(video(a.videoId)).toMatchObject({
      status: 'failed',
      attempts: 3,
      error: 'No progress from the processing for 10 minutes.',
    });
    expect(await audits('courses.video_failed', a.videoId)).toEqual([
      expect.objectContaining({ actor: 'system', attempts: 3 }),
    ]);
  });

  it('a shutdown gives the attempt back, a non retriable error fails at once, an old job changes nothing', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const first = transcoder.started[0]!.body.jobId;
    const props = { tenantId: TENANT, videoId: a.videoId };
    expect(
      await endVideoAttempt(env, {
        ...props,
        jobId: first,
        error: 'shutdown',
        retriable: true,
        counted: false,
      }),
    ).toBe('queued');
    expect(await job(a.videoId)).toMatchObject({
      status: 'queued',
      attempts: 0,
      last_error: 'shutdown',
    });
    expect(video(a.videoId)).toMatchObject({ status: 'queued', attempts: 0 });
    // The job that was given back is no longer current.
    expect(
      await endVideoAttempt(env, {
        ...props,
        jobId: first,
        error: 'late',
        retriable: false,
        counted: true,
      }),
    ).toBe('stale');
    expect(video(a.videoId)).toMatchObject({ status: 'queued' });
    await dispatch(env);
    const second = transcoder.started[1]!.body.jobId;
    expect(
      await endVideoAttempt(env, {
        ...props,
        jobId: second,
        error: 'over 4K',
        retriable: false,
        counted: true,
      }),
    ).toBe('failed');
    expect(await job(a.videoId)).toBeNull();
    expect(video(a.videoId)).toMatchObject({ status: 'failed', attempts: 1, error: 'over 4K' });
  });

  it('serves the workspaces with fewer running jobs first', async () => {
    for (const [videoId, tenantId, at] of [
      ['A1', 'tenant_a', 1],
      ['A2', 'tenant_a', 2],
      ['A3', 'tenant_a', 3],
      ['B1', 'tenant_b', 4],
    ] as const) {
      await enqueueVideoJob(env.DB, { tenantId, videoId, now: at });
    }
    const claim = async () =>
      (await claimVideoJob(env.DB, { concurrency: 3, jobId: ulid(), now: Date.now() }))?.video_id;
    expect(await claim()).toBe('A1');
    // tenant_a holds a slot: the later job of tenant_b goes first, then the order of the queue.
    expect(await claim()).toBe('B1');
    expect(await claim()).toBe('A2');
  });

  it('a start that never reached the workspace still fails the video on the last attempt', async () => {
    const a = await queuedVideo();
    env.TENANT_DB = unreachable(['courses.videos.start']);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await dispatch(env)).toEqual({ started: 0 });
    }
    expect(await job(a.videoId)).toBeNull();
    expect(video(a.videoId)).toMatchObject({ status: 'failed', job_id: null });
    expect(String(video(a.videoId)['error'])).toContain('workspace unreachable');
    expect(await audits('courses.video_failed', a.videoId)).toEqual([
      expect.objectContaining({ actor: 'system', attempts: 3 }),
    ]);
  });

  it('a failure the workspace could not record waits as failing, without a slot, until the cron records it', async () => {
    const a = await queuedVideo();
    const b = await queuedVideo();
    const c = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const healthy = env.TENANT_DB;
    env.TENANT_DB = unreachable(['courses.videos.fail']);
    expect(
      (await container.post('/fail', { error: 'corrupt source', retriable: false })).status,
    ).toBe(200);
    await container.settle();
    expect(await job(a.videoId)).toMatchObject({
      status: 'failing',
      job_id: container.jobId,
      last_error: 'corrupt source',
    });
    expect(video(a.videoId)).toMatchObject({ status: 'processing' });
    // Its slot went to the next video; it is never started again and its container is refused.
    expect(transcoder.started.map((s) => s.body.videoId)).toEqual([
      a.videoId,
      b.videoId,
      c.videoId,
    ]);
    expect((await container.post('/heartbeat', { progress: 0.5 })).status).toBe(409);
    expect(await runTranscodeCron(env)).toEqual({ expired: 0, started: 0 });
    expect(await job(a.videoId)).toMatchObject({ status: 'failing' });
    env.TENANT_DB = healthy;
    expect(await runTranscodeCron(env)).toEqual({ expired: 0, started: 0 });
    expect(await job(a.videoId)).toBeNull();
    expect(video(a.videoId)).toMatchObject({ status: 'failed', error: 'corrupt source' });
    expect(await audits('courses.video_failed', a.videoId)).toEqual([
      expect.objectContaining({ actor: 'system', attempts: 1, job_id: container.jobId }),
    ]);
  });

  it('a shutdown on the last attempt does not fail the video', async () => {
    const a = await queuedVideo();
    await env.DB.prepare(`UPDATE video_jobs SET attempts = 2 WHERE video_id = ?`)
      .bind(a.videoId)
      .run();
    await dispatch(env);
    const jobId = transcoder.started[0]!.body.jobId;
    expect(await job(a.videoId)).toMatchObject({ attempts: 3 });
    const props = { tenantId: TENANT, videoId: a.videoId, jobId };
    expect(
      await endVideoAttempt(env, { ...props, error: 'SIGTERM', retriable: true, counted: false }),
    ).toBe('queued');
    expect(await job(a.videoId)).toMatchObject({ status: 'queued', attempts: 2 });
    await dispatch(env);
    const next = transcoder.started[1]!.body.jobId;
    expect(
      await endVideoAttempt(env, {
        ...props,
        jobId: next,
        error: 'crash',
        retriable: true,
        counted: true,
      }),
    ).toBe('failed');
  });
});

describe('transcode gateway', () => {
  it('runs a whole job: source with Range, files under the job prefix, ready, next job started', async () => {
    const a = await queuedVideo();
    const b = await queuedVideo();
    const c = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const prefix = `tenants/${TENANT}/courses/videos/${a.videoId}/hls/${container.jobId}/`;

    const whole = await container.call('GET', '/source');
    expect(whole.status).toBe(200);
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(SOURCES.mp4());
    const part = await container.call('GET', '/source', { headers: { range: 'bytes=4-7' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('ftyp');

    const heartbeat = await container.post('/heartbeat', { progress: 0.5 });
    expect(heartbeat.status).toBe(200);
    expect(video(a.videoId)['progress']).toBe(0.5);
    expect(transcoder.touched).toEqual([container.jobId]);

    const done = await container.transcode();
    expect(done.status).toBe(200);
    await container.settle();
    expect(video(a.videoId)).toMatchObject({
      status: 'ready',
      hls_prefix: `hls/${container.jobId}`,
      poster_file: 'poster.jpg',
      duration_s: 10,
      width: 1280,
      height: 720,
      progress: 1,
      hls_files: 5,
    });
    expect(JSON.parse(String(video(a.videoId)['renditions']))).toEqual([
      { name: '720p', width: 1280, height: 720, bandwidth: 3_000_000, playlist: '720p.m3u8' },
    ]);
    expect(Number(video(a.videoId)['compute_s'])).toBeGreaterThanOrEqual(0);
    expect([...files.objects.keys()].filter((k) => k.startsWith(prefix)).sort()).toEqual(
      ['720p.m3u8', '720p_00000.ts', '720p_00001.ts', 'master.m3u8', 'poster.jpg'].map(
        (f) => `${prefix}${f}`,
      ),
    );
    const segment = await files.get(`${prefix}720p_00000.ts`);
    expect(
      (segment as unknown as { httpMetadata: { contentType: string } }).httpMetadata.contentType,
    ).toBe('video/mp2t');
    expect(await job(a.videoId)).toBeNull();
    expect(await audits('courses.video_ready', a.videoId)).toEqual([
      expect.objectContaining({ actor: 'system', job_id: container.jobId, renditions: '720p' }),
    ]);
    // The freed slot went to the next video in line.
    expect(transcoder.started.map((s) => s.body.videoId)).toEqual([
      a.videoId,
      b.videoId,
      c.videoId,
    ]);
    // Done: any further call of this job is refused.
    expect((await container.post('/heartbeat', { progress: 1 })).status).toBe(409);
  });

  it('a substitute that becomes ready sends the old ready video to the trash', async () => {
    const first = await queuedVideo();
    await dispatch(env);
    expect((await containerFor(first.videoId).transcode()).status).toBe(200);
    const second = await queuedVideo({ lessonId: first.lessonId });
    await dispatch(env);
    expect(video(first.videoId)).toMatchObject({ status: 'ready', deleted_at: null });
    expect((await containerFor(second.videoId).transcode()).status).toBe(200);
    expect(video(second.videoId)).toMatchObject({ status: 'ready', deleted_at: null });
    expect(video(first.videoId)['deleted_at']).not.toBeNull();
    expect(await audits('courses.video_ready', second.videoId)).toEqual([
      expect.objectContaining({ replaced_id: first.videoId }),
    ]);
  });

  it('fences every call: after a retry the old job gets 409 and changes nothing', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const old = containerFor(a.videoId);
    await expireLease(a.videoId);
    await runTranscodeCron(env);
    const current = containerFor(a.videoId);
    expect(current.jobId).not.toBe(old.jobId);
    expect((await old.call('GET', '/source')).status).toBe(409);
    expect((await old.put('720p_00000.ts', new Uint8Array(4))).status).toBe(409);
    expect((await old.post('/heartbeat', { progress: 0.9 })).status).toBe(409);
    expect((await old.post('/fail', { error: 'boom', retriable: false })).status).toBe(409);
    expect(
      (
        await old.post('/complete', {
          duration_s: 1,
          width: 2,
          height: 2,
          renditions: [{ name: '720p', width: 2, height: 2, bandwidth: 1, playlist: '720p.m3u8' }],
        })
      ).status,
    ).toBe(409);
    expect([...files.objects.keys()].some((k) => k.includes(`/hls/${old.jobId}/`))).toBe(false);
    expect(video(a.videoId)).toMatchObject({
      status: 'processing',
      job_id: current.jobId,
      progress: 0,
    });
    expect((await current.call('GET', '/source')).status).toBe(200);
    // The queue is the source of truth: a job no longer there is refused even while the video says processing.
    await env.DB.prepare(`UPDATE video_jobs SET job_id = 'SOMETHING-ELSE' WHERE video_id = ?`)
      .bind(a.videoId)
      .run();
    expect((await current.call('GET', '/source')).status).toBe(409);
    expect((await current.put('720p_00000.ts', new Uint8Array(4))).status).toBe(409);
    expect(video(a.videoId)).toMatchObject({
      status: 'processing',
      job_id: current.jobId,
      hls_files: 0,
    });
    await env.DB.prepare(`UPDATE video_jobs SET job_id = ? WHERE video_id = ?`)
      .bind(current.jobId, a.videoId)
      .run();
    // A video deleted meanwhile fences its job too.
    tenant().op('courses.videos.delete', { id: a.videoId });
    expect((await current.call('GET', '/source')).status).toBe(409);
  });

  it('needs a Content-Length and a valid name, decides the content type', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const noLength = await container.call('PUT', '/files/720p_00000.ts', {
      body: new Uint8Array(8) as BodyInit,
    });
    expect(noLength.status).toBe(411);
    for (const name of [
      'source.mp4',
      '..%2Fsource.mp4',
      'master.m3u8.tmp',
      '720p_1.ts',
      'poster.png',
      'x/720p.m3u8',
    ]) {
      expect((await container.put(name, new Uint8Array(4))).status, name).toBe(400);
    }
    expect(files.objects.size).toBe(1);
    expect(
      (await container.put('master.m3u8', '#EXTM3U\n', { 'content-type': 'text/html' })).status,
    ).toBe(201);
    const master = await files.get(
      `tenants/${TENANT}/courses/videos/${a.videoId}/hls/${container.jobId}/master.m3u8`,
    );
    expect(
      (master as unknown as { httpMetadata: { contentType: string } }).httpMetadata.contentType,
    ).toBe('application/vnd.apple.mpegurl');
    // More bytes than declared never land on R2.
    const lying = await container.call('PUT', '/files/720p_00000.ts', {
      body: new Uint8Array(20) as BodyInit,
      headers: { 'content-length': '10' },
    });
    expect(lying.status).toBe(400);
    // A declared length without a body stores nothing.
    const empty = await container.call('PUT', '/files/720p_00001.ts', {
      headers: { 'content-length': '10' },
    });
    expect(empty.status).toBe(400);
    expect([...files.objects.keys()].some((k) => k.endsWith('720p_00001.ts'))).toBe(false);
    expect(video(a.videoId)).toMatchObject({ status: 'processing' });
  });

  it.each([
    ['720p_00000.ts', 64 * MIB],
    ['720p.m3u8', 1 * MIB],
    ['poster.jpg', 5 * MIB],
  ])('refuses %s over its size limit (413) and fails the job for good', async (name, limit) => {
    const a = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const res = await container.call('PUT', `/files/${name}`, {
      body: new Uint8Array(4) as BodyInit,
      headers: { 'content-length': String(limit + 1) },
    });
    expect(res.status).toBe(413);
    expect(video(a.videoId)).toMatchObject({ status: 'failed' });
    expect(await job(a.videoId)).toBeNull();
    expect(files.objects.size).toBe(1);
  });

  it('caps a job at 3 times the source in bytes and at 20,000 files', async () => {
    const small = await queuedVideo({ bytes: SOURCES.mp4().slice(0, 100) });
    await dispatch(env);
    const container = containerFor(small.videoId);
    expect((await container.put('720p_00000.ts', new Uint8Array(250))).status).toBe(201);
    expect((await container.put('720p_00001.ts', new Uint8Array(51))).status).toBe(413);
    expect(video(small.videoId)).toMatchObject({
      status: 'failed',
      error: 'the renditions are larger than allowed for this source',
    });

    const many = await queuedVideo();
    await dispatch(env);
    const other = containerFor(many.videoId);
    tenant().db.run(
      `UPDATE course_videos SET hls_files = ? WHERE id = ?`,
      HLS_MAX_FILES - 1,
      many.videoId,
    );
    expect((await other.put('720p_00000.ts', new Uint8Array(1))).status).toBe(201);
    expect((await other.put('720p_00001.ts', new Uint8Array(1))).status).toBe(413);
    expect(video(many.videoId)).toMatchObject({
      status: 'failed',
      error: 'too many files for one video',
    });
  });

  it('checks the completion strictly and needs the playlists on storage', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const rendition = {
      name: '720p',
      width: 1280,
      height: 720,
      bandwidth: 3_000_000,
      playlist: '720p.m3u8',
    };
    const body = { duration_s: 10, width: 1280, height: 720, renditions: [rendition] };
    for (const bad of [
      { ...body, extra: true },
      { ...body, renditions: [] },
      { ...body, renditions: [{ ...rendition, playlist: '480p.m3u8' }] },
      { ...body, renditions: [rendition, rendition] },
      { ...body, renditions: [{ ...rendition, name: '../x' }] },
      { ...body, duration_s: -1 },
    ]) {
      expect((await container.post('/complete', bad)).status).toBe(400);
    }
    expect(await container.post('/complete', body)).toMatchObject({ status: 422 });
    await container.put('master.m3u8', '#EXTM3U\n');
    const missing = await container.post('/complete', body);
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({ error: 'missing_file', file: '720p.m3u8' });
    expect(video(a.videoId)).toMatchObject({ status: 'processing' });
    await container.put('720p.m3u8', '#EXTM3U\n');
    expect((await container.post('/complete', body)).status).toBe(200);
    expect(video(a.videoId)).toMatchObject({ status: 'ready', poster_file: null });
  });

  it('a shutdown during a rollout is retried without counting; other failures count', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const first = containerFor(a.videoId);
    const shutdown = await first.post('/fail', {
      error: 'SIGTERM',
      retriable: true,
      reason: 'shutdown',
    });
    expect(shutdown.status).toBe(200);
    await first.settle();
    // Given back, then started again by the dispatch that follows the end of a job.
    expect(await job(a.videoId)).toMatchObject({ status: 'running', attempts: 1 });
    const second = containerFor(a.videoId);
    expect(second.jobId).not.toBe(first.jobId);
    expect((await second.post('/fail', { error: 'x'.repeat(5000), retriable: true })).status).toBe(
      200,
    );
    await second.settle();
    expect(await job(a.videoId)).toMatchObject({ status: 'running', attempts: 2 });
    expect(String((await job(a.videoId))?.['last_error'] ?? '')).toBe('');
    const third = containerFor(a.videoId);
    expect((await third.post('/fail', { error: 'corrupt source', retriable: false })).status).toBe(
      200,
    );
    expect(video(a.videoId)).toMatchObject({
      status: 'failed',
      error: 'corrupt source',
      attempts: 2,
    });
    expect((await third.post('/heartbeat', { progress: 2 })).status).toBe(400);
    expect((await third.call('GET', '/nope')).status).toBe(404);
  });

  it('the shutdown sent by the container (error "shutdown", no reason) gives the attempt back', async () => {
    // Exact body of containers/video-transcoder/server.mjs on SIGTERM (bug found in the M3 run with Docker).
    const a = await queuedVideo();
    await dispatch(env);
    const first = containerFor(a.videoId);
    expect((await first.post('/fail', SHUTDOWN_FAIL)).status).toBe(200);
    await first.settle();
    expect(await job(a.videoId)).toMatchObject({ status: 'running', attempts: 1 });
    expect(containerFor(a.videoId).jobId).not.toBe(first.jobId);
    expect(video(a.videoId)).toMatchObject({ status: 'processing', attempts: 1 });
  });

  it('a shutdown of a container its Durable Object stopped itself counts (6-hour cap, failed boot)', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const first = containerFor(a.videoId);
    transcoder.stopped.add(first.jobId);
    expect((await first.post('/fail', SHUTDOWN_FAIL)).status).toBe(200);
    await first.settle();
    expect(await job(a.videoId)).toMatchObject({ status: 'running', attempts: 2 });
    expect(transcoder.touched).toContain(first.jobId);
  });

  it('a storage error on PUT answers 503 (the container sends the file again), the video goes on', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const put = files.put.bind(files);
    let failures = 1;
    files.put = (async (...args: Parameters<typeof put>) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('R2 internal error');
      }
      return put(...args);
    }) as typeof files.put;
    expect((await container.put('720p_00000.ts', new Uint8Array(40).fill(1))).status).toBe(503);
    expect(video(a.videoId)).toMatchObject({ status: 'processing' });
    expect(await job(a.videoId)).toMatchObject({ status: 'running', job_id: container.jobId });
    expect((await container.put('720p_00000.ts', new Uint8Array(40).fill(1))).status).toBe(201);
    expect(
      files.objects.get(
        `tenants/${TENANT}/courses/videos/${a.videoId}/hls/${container.jobId}/720p_00000.ts`,
      ),
    ).toEqual(new Uint8Array(40).fill(1));
  });

  it('sizes the byte limit on the duration the job reported (compact sources), 6 hours at most', async () => {
    const small = await queuedVideo({ bytes: SOURCES.mp4().slice(0, 100) });
    await dispatch(env);
    const container = containerFor(small.videoId);
    // 0.001 s at the ladder bitrates: 1797 bytes, far above 3 times this 100 byte source.
    expect(HLS_MAX_BYTES_PER_SECOND).toBe(1_797_000);
    expect((await container.post('/heartbeat', { progress: 0.1, duration_s: 0.001 })).status).toBe(
      200,
    );
    expect(video(small.videoId)['duration_s']).toBe(0.001);
    expect((await container.put('720p_00000.ts', new Uint8Array(1500))).status).toBe(201);
    expect((await container.put('720p_00001.ts', new Uint8Array(400))).status).toBe(413);
    expect(video(small.videoId)).toMatchObject({
      status: 'failed',
      error: 'the renditions are larger than allowed for this source',
    });

    const long = await queuedVideo();
    await dispatch(env);
    const other = containerFor(long.videoId);
    expect((await other.post('/heartbeat', { progress: 0.1, duration_s: 86_400 })).status).toBe(
      200,
    );
    tenant().db.run(
      `UPDATE course_videos SET hls_bytes = ? WHERE id = ?`,
      6 * 3600 * HLS_MAX_BYTES_PER_SECOND - 10,
      long.videoId,
    );
    expect((await other.put('720p_00000.ts', new Uint8Array(10))).status).toBe(201);
    expect((await other.put('720p_00001.ts', new Uint8Array(1))).status).toBe(413);
  });

  it('reads JSON bodies only with a Content-Length of at most 64 KiB', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    const container = containerFor(a.videoId);
    const body = JSON.stringify({ progress: 0.2 });
    expect((await container.call('POST', '/heartbeat', { body })).status).toBe(400);
    expect(
      (
        await container.call('POST', '/heartbeat', {
          body,
          headers: { 'content-length': String(64 * 1024 + 1) },
        })
      ).status,
    ).toBe(400);
    expect(video(a.videoId)['progress']).toBe(0);
    expect((await container.post('/heartbeat', { progress: 0.2 })).status).toBe(200);
    expect(video(a.videoId)['progress']).toBe(0.2);
  });

  it('extends the lease on heartbeats', async () => {
    const a = await queuedVideo();
    await dispatch(env);
    await env.DB.prepare(`UPDATE video_jobs SET lease_until = 1 WHERE video_id = ?`)
      .bind(a.videoId)
      .run();
    const before = Date.now();
    expect((await containerFor(a.videoId).post('/heartbeat', { progress: 0.1 })).status).toBe(200);
    expect(Number((await job(a.videoId))?.['lease_until'])).toBeGreaterThanOrEqual(
      before + VIDEO_JOB_LEASE_MS,
    );
    expect((await runTranscodeCron(env)).expired).toBe(0);
  });

  it('refuses props that are not a job', async () => {
    const res = await containerOf(env, { tenantId: TENANT, videoId: 'x', jobId: ulid() }).call(
      'GET',
      '/source',
    );
    expect(res.status).toBe(500);
  });
});
