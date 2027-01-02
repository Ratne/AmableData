import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import { transcodeJobBody } from '../../src/courses/transcode/dispatch';
import type { TranscodeGatewayEnv } from '../../src/courses/transcode/gateway';
import { claimVideoJob, enqueueVideoJob, requeueVideoJob } from '../../src/courses/transcode/jobs';
import type { Env } from '../../src/env';
import { SHUTDOWN_FAIL } from '../../../../containers/video-transcoder/lib.mjs';
import { createHarness } from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';
import { containerOf, SOURCES, videoTenants } from './video-helpers';

// The real Durable Object and entrypoint classes over a minimal stand-in of the runtime bases.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
  WorkerEntrypoint: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
const { VideoTranscoder, TranscodeGateway } =
  await import('../../src/courses/transcode/transcoder');

const TENANT = 'tenant_do';

/** `ctx.container` of the runtime: records the calls in order, plays a server on port 8080. */
function fakeContainer(
  options: {
    transcodeStatus?: number;
    healthyAfter?: number;
    running?: boolean;
    inactivityFails?: boolean;
  } = {},
) {
  const log: string[] = [];
  let healthChecks = 0;
  let exit: { resolve: () => void; reject: (error: unknown) => void } | null = null;
  const requests: Array<{ path: string; body: string | null }> = [];
  // What the server does on SIGTERM; destroy() waits for it (the worst case: it lands first).
  let onSigterm: (() => Promise<unknown>) | null = null;
  let shutdown: Promise<unknown> | null = null;
  const container = {
    running: options.running ?? false,
    start(startOptions: unknown) {
      log.push(`start ${JSON.stringify(startOptions)}`);
      container.running = true;
    },
    monitor() {
      log.push('monitor');
      return new Promise<void>((resolve, reject) => {
        exit = { resolve, reject };
      });
    },
    async destroy() {
      log.push('destroy');
      await shutdown;
      container.running = false;
      exit?.reject(new Error('destroyed'));
    },
    signal(signo: number) {
      log.push(`signal ${String(signo)}`);
      if (signo === 15 && onSigterm !== null) shutdown = onSigterm();
    },
    async setInactivityTimeout(ms: number) {
      log.push(`inactivity ${String(ms)}`);
      if (options.inactivityFails === true) throw new Error('inactivity timeout refused');
    },
    async interceptOutboundHttp(host: string, binding: { props: unknown }) {
      log.push(`intercept ${host} ${JSON.stringify(binding.props)}`);
    },
    getTcpPort(port: number) {
      return {
        async fetch(url: string, init?: RequestInit) {
          const path = new URL(url).pathname;
          requests.push({
            path: `${String(port)}${path}`,
            body: (init?.body as string | undefined) ?? null,
          });
          if (path === '/health') {
            healthChecks += 1;
            if (healthChecks <= (options.healthyAfter ?? 0)) throw new Error('connection refused');
            return new Response('ok');
          }
          return new Response(null, { status: options.transcodeStatus ?? 202 });
        },
      };
    },
  };
  return {
    container,
    log,
    requests,
    /** Plays the server's SIGTERM handler (`containers/video-transcoder/server.mjs`). */
    onSigterm(handler: () => Promise<unknown>) {
      onSigterm = handler;
    },
    /** The container process ends (0 = resolve, otherwise reject). */
    exit(code = 0) {
      container.running = false;
      if (code === 0) exit?.resolve();
      else exit?.reject(new Error(`exit ${String(code)}`));
    },
  };
}

function fakeState(container: unknown) {
  const storage = new Map<string, unknown>();
  let alarm: number | null = null;
  const pending: Promise<unknown>[] = [];
  const state = {
    container,
    storage: {
      get: async (key: string) => structuredClone(storage.get(key)),
      put: async (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
      delete: async (key: string) => storage.delete(key),
      setAlarm: async (at: number) => void (alarm = at),
      deleteAlarm: async () => void (alarm = null),
    },
    exports: {
      TranscodeGateway: ({ props }: { props: unknown }) => ({ props }),
    },
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      const p = fn();
      pending.push(p);
      return p;
    },
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
  };
  return { state, storage, alarm: () => alarm, pending };
}

async function setup(containerOptions: Parameters<typeof fakeContainer>[0] = {}) {
  const h = await createHarness();
  const tenants = videoTenants();
  const env = { ...h.env, TENANT_DB: tenants.namespace, FILES: fakeR2() } as Env;
  const t = tenants.tenant(TENANT);
  const course = t.op('courses.create', { title: 'C' });
  const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
  const lesson = t.op('courses.lessons.create', { module_id: module.id, title: 'L' });
  const videoId = ulid();
  const bytes = SOURCES.mp4();
  t.op('courses.videos.createUpload', {
    id: videoId,
    lesson_id: lesson.id,
    locale: null,
    source_key: `tenants/${TENANT}/courses/videos/${videoId}/source.mp4`,
    source_filename: 'a.mp4',
    source_size: bytes.byteLength,
  });
  t.op('courses.videos.uploaded', {
    id: videoId,
    source_size: bytes.byteLength,
    source_container: 'mp4',
  });
  await enqueueVideoJob(env.DB, { tenantId: TENANT, videoId, now: Date.now() });
  const claimed = await claimVideoJob(env.DB, { concurrency: 2, jobId: ulid(), now: Date.now() });
  const jobId = claimed?.job_id ?? '';
  const source = t.op('courses.videos.start', { id: videoId, job_id: jobId });
  const body = transcodeJobBody(videoId, jobId, source!);
  const fake = fakeContainer(containerOptions);
  const state = fakeState(fake.container);
  const object = new VideoTranscoder(state.state as unknown as DurableObjectState, env);
  const row = () =>
    t.db.all<Record<string, unknown>>(`SELECT * FROM course_videos WHERE id = ?`, videoId)[0]!;
  const job = () =>
    env.DB.prepare(`SELECT * FROM video_jobs WHERE video_id = ?`)
      .bind(videoId)
      .first<Record<string, unknown>>();
  /** The gateway reaches this very object (`touch`), the container posts through the real gateway. */
  const wire = () => {
    env.VIDEO_TRANSCODER = {
      idFromName: (name: string) => name,
      get: () => object,
    } as unknown as Env['VIDEO_TRANSCODER'];
    const replies: number[] = [];
    fake.onSigterm(() =>
      containerOf(env as TranscodeGatewayEnv, { tenantId: TENANT, videoId, jobId })
        .post('/fail', SHUTDOWN_FAIL)
        .then((res) => replies.push(res.status)),
    );
    return replies;
  };
  return { env, object, fake, state, body, videoId, jobId, row, job, t, wire };
}

describe('VideoTranscoder', () => {
  beforeEach(() => vi.useRealTimers());

  it('boots the container from the alarm: intercept first, no internet, health, job, inactivity timeout', async () => {
    const s = await setup({ healthyAfter: 2 });
    await s.object.startJob(TENANT, s.body);
    expect(s.state.alarm()).not.toBeNull();
    expect(s.fake.log).toEqual([]);
    await s.object.alarm();
    const props = { tenantId: TENANT, videoId: s.videoId, jobId: s.jobId, kind: 'course' };
    expect(s.fake.log).toEqual([
      `intercept transcode.internal ${JSON.stringify(props)}`,
      `start ${JSON.stringify({ enableInternet: false, env: { GATEWAY_ORIGIN: 'http://transcode.internal' } })}`,
      'monitor',
      `inactivity ${String(15 * 60 * 1000)}`,
    ]);
    expect(s.fake.requests.map((r) => r.path)).toEqual([
      '8080/health',
      '8080/health',
      '8080/health',
      '8080/transcode',
    ]);
    expect(JSON.parse(s.fake.requests.at(-1)?.body ?? '{}')).toEqual(s.body);
    expect(s.state.storage.get('job')).toMatchObject({ state: 'running', tenantId: TENANT });
    // Next alarm: the 6-hour cap of the job.
    expect(s.state.alarm()).toBeGreaterThan(Date.now() + 5.9 * 60 * 60 * 1000);
    expect(await s.object.touch(s.jobId)).toBe(true);
    expect(await s.object.touch('other')).toBe(false);
  });

  it('stops the container still running for the video before the new job', async () => {
    const s = await setup({ running: true });
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    const at = (prefix: string) => s.fake.log.findIndex((line) => line.startsWith(prefix));
    expect(at('signal 15')).toBeGreaterThanOrEqual(0);
    expect(at('signal 15')).toBeLessThan(at('destroy'));
    expect(at('destroy')).toBeLessThan(at('intercept transcode.internal'));
    expect(at('intercept transcode.internal')).toBeLessThan(at('start'));
    // The old container's exit is not an attempt of the new job.
    expect(await s.job()).toMatchObject({ status: 'running', job_id: s.jobId });
  });

  it('a container that exits without completing ends the attempt (retried)', async () => {
    const s = await setup();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    s.fake.exit(1);
    await vi.waitFor(async () =>
      expect(await s.job()).toMatchObject({ status: 'queued', attempts: 1 }),
    );
    expect(s.row()).toMatchObject({ status: 'queued', error: 'The processing stopped: exit 1' });
    expect(s.state.storage.has('job')).toBe(false);
  });

  it('a container that refuses the job (409, unknown version) is stopped and the attempt ends', async () => {
    const s = await setup({ transcodeStatus: 409 });
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    expect(s.fake.log).toContain('destroy');
    await vi.waitFor(async () =>
      expect(await s.job()).toMatchObject({ status: 'queued', attempts: 1 }),
    );
    expect(String(s.row()['error'])).toMatch(/did not start|stopped/);
  });

  it('cancel stops the container of the current job only', async () => {
    const s = await setup();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    await s.object.cancel('another-job');
    expect(s.fake.log).not.toContain('destroy');
    await s.object.cancel(s.jobId);
    expect(s.fake.log).toContain('signal 15');
    expect(s.fake.log).toContain('destroy');
    expect(s.state.storage.has('job')).toBe(false);
  });

  it('stops a job past 6 hours and fails the video for good', async () => {
    const s = await setup();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    const stored = s.state.storage.get('job') as { deadline: number };
    s.state.storage.set('job', { ...stored, deadline: Date.now() - 1 });
    await s.object.alarm();
    expect(s.fake.log).toContain('destroy');
    expect(s.row()).toMatchObject({
      status: 'failed',
      error: 'The processing took longer than 6 hours.',
    });
    expect(await s.job()).toBeNull();
  });

  it('6-hour cap: the attempt ends before the stop, so the shutdown /fail of the container cannot requeue it', async () => {
    const s = await setup();
    const replies = s.wire();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    const stored = s.state.storage.get('job') as { deadline: number };
    s.state.storage.set('job', { ...stored, deadline: Date.now() - 1 });
    await s.object.alarm();
    expect(s.fake.log).toContain('signal 15');
    expect(replies).toEqual([409]);
    expect(s.row()).toMatchObject({
      status: 'failed',
      error: 'The processing took longer than 6 hours.',
    });
    expect(await s.job()).toBeNull();
  });

  it('a boot that fails after the container took the job counts the attempt; its shutdown /fail is refused', async () => {
    const s = await setup({ inactivityFails: true });
    const replies = s.wire();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    expect(s.fake.log).toContain('signal 15');
    expect(replies).toEqual([409]);
    // Counted, then claimed again at once by the dispatch that follows: attempt 2 on a new job.
    expect(await s.job()).toMatchObject({ status: 'running', attempts: 2 });
    expect((await s.job())?.['job_id']).not.toBe(s.jobId);
    expect(s.state.storage.get('job')).toMatchObject({ state: 'booting' });
  });

  it('the exit of the container it replaced is not an attempt of the new job', async () => {
    const s = await setup();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    // The job went back to the queue and was claimed again while the first container still runs.
    await requeueVideoJob(s.env.DB, {
      videoId: s.videoId,
      jobId: s.jobId,
      error: 'x',
      giveBack: false,
    });
    const jobB =
      (await claimVideoJob(s.env.DB, { concurrency: 2, jobId: ulid(), now: Date.now() }))?.job_id ??
      '';
    const sourceB = s.t.op('courses.videos.start', { id: s.videoId, job_id: jobB });
    await s.object.startJob(TENANT, transcodeJobBody(s.videoId, jobB, sourceB!));
    // Stops the first container (its monitor rejects), boots the second.
    await s.object.alarm();
    await vi.waitFor(() =>
      expect(s.state.storage.get('job')).toMatchObject({ state: 'running', body: { jobId: jobB } }),
    );
    expect(await s.job()).toMatchObject({ status: 'running', job_id: jobB, attempts: 2 });
    expect(s.row()).toMatchObject({ status: 'processing', job_id: jobB, attempts: 2 });
  });

  it('without containers (local stack without --containers) the video fails with a clear message', async () => {
    const s = await setup();
    const state = fakeState(undefined);
    const object = new VideoTranscoder(state.state as unknown as DurableObjectState, s.env);
    await object.startJob(TENANT, s.body);
    await object.alarm();
    expect(s.row()).toMatchObject({
      status: 'failed',
      error: 'Video processing is not available on this installation.',
    });
  });

  it('re-arms inactivity timeout and monitor when restarted with the container running', async () => {
    const s = await setup();
    await s.object.startJob(TENANT, s.body);
    await s.object.alarm();
    s.fake.log.length = 0;
    const restarted = new VideoTranscoder(s.state.state as unknown as DurableObjectState, s.env);
    await Promise.all(s.state.pending);
    expect(s.fake.log).toEqual([`inactivity ${String(15 * 60 * 1000)}`, 'monitor']);
    expect(await restarted.touch(s.jobId)).toBe(true);
  });
});

describe('TranscodeGateway', () => {
  it('serves the container with the job of its props', async () => {
    const s = await setup();
    const gateway = new TranscodeGateway(
      {
        props: { tenantId: TENANT, videoId: s.videoId, jobId: s.jobId },
        waitUntil: () => undefined,
      } as never,
      s.env,
    );
    const key = `tenants/${TENANT}/courses/videos/${s.videoId}/source.mp4`;
    await s.env.FILES.put(key, SOURCES.mp4());
    const res = await gateway.fetch(new Request('http://transcode.internal/source'));
    expect(res.status).toBe(200);
    const stale = new TranscodeGateway(
      {
        props: { tenantId: TENANT, videoId: s.videoId, jobId: ulid() },
        waitUntil: () => undefined,
      } as never,
      s.env,
    );
    expect((await stale.fetch(new Request('http://transcode.internal/source'))).status).toBe(409);
  });
});
