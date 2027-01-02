import type { Video, VideoUpload, VideoUploadUrl } from '@amable/api-types';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/app';
import {
  runImport,
  newImportJob,
  type ImportJob,
  type ImportStart,
} from '../../src/courses/imports';
import { actorIo } from '../../src/courses/media-io';
import { dispatch } from '../../src/courses/transcode/dispatch';
import type { Env } from '../../src/env';
import { fakeOrigin, type OriginFile } from '../courses/import-helpers';
import { containerOf, fakeTranscoder, SOURCES, videoTenants } from '../courses/video-helpers';
import type { TestTenant } from '../crm/helpers';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeR2, installFixedLengthStream } from '../pages/helpers';
import { versionFolder } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
installFixedLengthStream();

const BASE = '/api/v2/t/acme';
const HOUR = 3_600_000;

const files = fakeR2();
const tenants = videoTenants();
let transcoder: ReturnType<typeof fakeTranscoder>;
/** Kind of each job started, in order. */
let kinds: unknown[];
let h: Harness;
let owner: TestClient;
let other: TestClient;
let tenantId: string;
let t: TestTenant;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = files;
  const acme = await seedTenant(h, 'acme');
  const beta = await seedTenant(h, 'beta');
  tenantId = acme.id;
  t = tenants.tenant(tenantId);
  const user = await seedUser(h, { email: 'owner@acme.test' });
  await addMember(h, user.id, acme.id, 'owner');
  owner = await login(h, user.email);
  const outsider = await seedUser(h, { email: 'owner@beta.test' });
  await addMember(h, outsider.id, beta.id, 'owner');
  other = await login(h, outsider.email);
});

beforeEach(async () => {
  transcoder = fakeTranscoder();
  kinds = [];
  const { namespace } = transcoder;
  h.env.VIDEO_TRANSCODER = {
    idFromName: (name: string) => name,
    get: (id: never) => {
      const stub = namespace.get(id);
      return {
        ...stub,
        startJob: (tenant: string, job: never, kind: unknown) => {
          kinds.push(kind);
          return stub.startJob(tenant, job);
        },
      };
    },
  } as unknown as NonNullable<Env['VIDEO_TRANSCODER']>;
  await h.env.DB.prepare(`DELETE FROM video_jobs`).run();
});

const create = async (name = 'Launch'): Promise<Video> => {
  const res = await owner.post(`${BASE}/videos`, { name });
  expect(res.status).toBe(201);
  return res.body as unknown as Video;
};
const get = async (id: string) =>
  (await owner.get(`${BASE}/videos/${id}`)).body as unknown as Video;
const delivery = (video: Video) => t.op('videos.delivery', { embed_id: video.embed_id });
const job = (versionId: string) =>
  h.env.DB.prepare(`SELECT * FROM video_jobs WHERE video_id = ?`)
    .bind(versionId)
    .first<Record<string, unknown>>();
const audits = async (action: string, target: string) =>
  (
    await h.env.DB.prepare(`SELECT details FROM audit_log WHERE action = ? AND target = ?`)
      .bind(action, target)
      .all<{ details: string | null }>()
  ).results.map((row) => JSON.parse(row.details ?? '{}') as Record<string, unknown>);

async function sendPart(
  videoId: string,
  uploadId: string,
  bytes: Uint8Array,
  client = owner,
  slug = 'acme',
) {
  const response = await app.request(
    `${ORIGIN}/api/v2/t/${slug}/videos/${videoId}/uploads/parts/1?upload_id=${uploadId}`,
    {
      method: 'PUT',
      headers: {
        cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        origin: ORIGIN,
        'x-amable-csrf': '1',
      },
      body: bytes as BodyInit,
    },
    h.env,
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const start = async (videoId: string, filename = 'launch.mp4', size = 512) => {
  const res = await owner.post(`${BASE}/videos/${videoId}/uploads`, { filename, size });
  expect(res.status).toBe(201);
  return res.body as unknown as VideoUpload;
};

/** The file of a video sent whole; the version waits for its processing. */
async function upload(videoId: string, bytes: Uint8Array = SOURCES.mp4(), filename = 'launch.mp4') {
  const started = await start(videoId, filename, bytes.byteLength);
  const part = await sendPart(videoId, started.upload_id, bytes);
  expect(part.status).toBe(200);
  const done = await owner.post(`${BASE}/videos/${videoId}/uploads/complete`, {
    upload_id: started.upload_id,
    parts: [part.body],
  });
  return { id: started.source_id, uploadId: started.upload_id, part: part.body, done };
}

/** The container of the last job of a version. */
async function container(versionId: string) {
  await dispatch(h.env);
  const started = transcoder.started.filter((s) => s.body.videoId === versionId).at(-1);
  if (started === undefined) throw new Error(`no job started for ${versionId}`);
  const { jobId } = started.body;
  return {
    jobId,
    ...containerOf(h.env, { tenantId: started.tenantId, videoId: versionId, jobId, kind: 'video' }),
  };
}

/** Uploaded and processed: the version online. */
async function online(videoId: string) {
  const { id } = await upload(videoId);
  const machine = await container(id);
  expect((await machine.transcode()).status).toBe(200);
  await machine.settle();
  return { id, jobId: machine.jobId };
}

describe('first file of a video', () => {
  it('uploaded in parts, processed by the shared engine, then online', async () => {
    const video = await create();
    const bytes = SOURCES.mp4();
    const started = await start(video.id, 'My launch.MP4', bytes.byteLength);
    expect(await get(video.id)).toMatchObject({
      status: 'processing',
      source: null,
      pending: { id: started.source_id, status: 'uploading', source_filename: 'My launch.MP4' },
    });
    const part = await sendPart(video.id, started.upload_id, bytes);
    const complete = () =>
      owner.post(`${BASE}/videos/${video.id}/uploads/complete`, {
        upload_id: started.upload_id,
        parts: [part.body],
      });
    const done = await complete();
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      transcoder_available: true,
      pending: { status: 'queued', source_container: 'mp4', source_size: bytes.byteLength },
    });
    // The answer was lost: asked again it changes nothing.
    expect((await complete()).body).toMatchObject({
      pending: { id: started.source_id, status: 'queued' },
    });
    expect(await job(started.source_id)).toMatchObject({
      kind: 'video',
      tenant_id: tenantId,
      status: 'queued',
    });
    const folder = versionFolder(tenantId, started.source_id);
    expect([...files.objects.keys()].filter((key) => key.startsWith(folder))).toEqual([
      `${folder}source.mp4`,
    ]);

    const machine = await container(started.source_id);
    expect(kinds).toEqual(['video']);
    expect((await get(video.id)).pending).toMatchObject({ status: 'processing', progress: 0 });
    expect((await machine.post('/heartbeat', { progress: 0.4, duration_s: 10 })).status).toBe(200);
    expect((await get(video.id)).pending).toMatchObject({ progress: 0.4 });
    expect((await machine.transcode()).status).toBe(200);
    await machine.settle();

    const ready = await get(video.id);
    expect(ready).toMatchObject({
      embed_id: video.embed_id,
      status: 'ready',
      duration_s: 10,
      source_id: started.source_id,
      poster_file: 'poster.jpg',
      pending: null,
      source: { id: started.source_id, status: 'ready', width: 1280, height: 720 },
    });
    // Where the files are is nobody's business.
    expect(JSON.stringify(ready)).not.toMatch(/source_key|hls_prefix|job_id|tenants\//);
    expect(delivery(video)).toMatchObject({
      source: { id: started.source_id, jobId: machine.jobId, durationS: 10, poster: true },
    });
    expect(files.objects.has(`${folder}hls/${machine.jobId}/master.m3u8`)).toBe(true);
    expect(await job(started.source_id)).toBeNull();
    expect(await audits('videos.version_upload_started', started.source_id)).toEqual([
      expect.objectContaining({ video_id: video.id, replaced_id: null }),
    ]);
    expect(await audits('videos.version_uploaded', started.source_id)).toEqual([
      expect.objectContaining({ video_id: video.id, container: 'mp4' }),
    ]);
    expect(await audits('videos.version_ready', started.source_id)).toHaveLength(1);
  });

  it('refuses what is not a video, by its content, and removes it', async () => {
    const video = await create();
    const { id, done } = await upload(video.id, SOURCES.text(), 'looks-like.mp4');
    expect(done.status).toBe(415);
    expect(await get(video.id)).toMatchObject({ status: 'empty', pending: null, source: null });
    expect([...files.objects.keys()].some((key) => key.includes(id))).toBe(false);
    expect(await job(id)).toBeNull();
    const tooBig = { filename: 'a.mp4', size: 10 * 1024 ** 3 + 1 };
    expect((await owner.post(`${BASE}/videos/${video.id}/uploads`, tooBig)).status).toBe(413);
    expect((await owner.post(`${BASE}/videos/${video.id}/upload-url`, tooBig)).status).toBe(413);
  });

  it('signed links need no session and lead to this version only', async () => {
    const video = await create();
    const bytes = SOURCES.webm();
    const res = await owner.post(`${BASE}/videos/${video.id}/upload-url`, {
      filename: 'launch.webm',
      size: bytes.byteLength,
    });
    expect(res.status).toBe(201);
    const link = res.body as unknown as VideoUploadUrl;
    expect(link.parts).toBe(1);
    const send = async (method: string, url: string, body: BodyInit, length: number) => {
      const response = await app.request(
        url,
        { method, body, headers: { 'content-length': String(length) } },
        h.env,
      );
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const url = link.upload_url_template.replace('{part}', '1');
    const part = await send('PUT', url, bytes as BodyInit, bytes.byteLength);
    expect(part.status).toBe(200);
    const list = JSON.stringify({ parts: [part.body] });
    const done = await send('POST', link.complete_url, list, list.length);
    expect(done).toMatchObject({ status: 200, body: { id: link.source_id, status: 'queued' } });
    expect(done.body).not.toHaveProperty('source_key');
    expect((await get(video.id)).pending).toMatchObject({
      id: link.source_id,
      source_container: 'webm',
    });
    expect(await job(link.source_id)).toMatchObject({ kind: 'video' });
    // Used: it takes nothing more.
    expect((await send('PUT', url, bytes as BodyInit, bytes.byteLength)).status).toBe(409);
  });
});

describe('replacing the file', () => {
  it('keeps the version online until the new one is ready, then switches at once', async () => {
    const video = await create();
    const first = await online(video.id);
    const { id: next } = await upload(video.id);
    const during = await get(video.id);
    expect(during).toMatchObject({
      status: 'ready',
      embed_id: video.embed_id,
      source: { id: first.id },
      pending: { id: next, status: 'queued' },
    });
    expect(delivery(video)).toMatchObject({ source: { id: first.id }, previous: [] });
    const machine = await container(next);
    await machine.post('/heartbeat', { progress: 0.9 });
    expect(delivery(video)).toMatchObject({ source: { id: first.id }, previous: [] });

    expect((await machine.transcode()).status).toBe(200);
    const switchedAt = t.clock.now;
    expect(await get(video.id)).toMatchObject({
      status: 'ready',
      embed_id: video.embed_id,
      source: { id: next },
      pending: null,
    });
    const facts = delivery(video);
    expect(facts).toMatchObject({
      embedId: video.embed_id,
      source: { id: next, jobId: machine.jobId },
      previous: [{ id: first.id, jobId: first.jobId }],
    });
    // Who is watching the old one has 48 hours to finish.
    const until = facts.previous[0]!.until;
    expect(Math.abs(until - (switchedAt + 48 * HOUR))).toBeLessThan(1000);
    const old = `${versionFolder(tenantId, first.id)}hls/${first.jobId}/master.m3u8`;
    expect(files.objects.has(old)).toBe(true);
    const now = t.clock.now;
    t.clock.now = until - 10;
    expect(delivery(video).previous.map((version) => version.id)).toEqual([first.id]);
    t.clock.now = until + 10;
    expect(delivery(video).previous).toEqual([]);
    t.clock.now = now;
    expect(await audits('videos.version_ready', next)).toEqual([
      expect.objectContaining({ replaced_id: first.id }),
    ]);
  });

  it('a processing that fails leaves the version online, and can be tried again', async () => {
    const video = await create();
    const first = await online(video.id);
    const { id: next } = await upload(video.id);
    const machine = await container(next);
    expect((await machine.post('/fail', { error: 'broken file', retriable: false })).status).toBe(
      200,
    );
    expect(await get(video.id)).toMatchObject({
      status: 'ready',
      source: { id: first.id },
      pending: { id: next, status: 'failed', error: 'broken file', attempts: 1 },
    });
    expect(delivery(video)).toMatchObject({ source: { id: first.id }, previous: [] });
    expect(await job(next)).toBeNull();

    const retried = await owner.post(`${BASE}/videos/${video.id}/retry`);
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({
      pending: { id: next, status: 'queued', error: null, attempts: 0 },
    });
    expect(await job(next)).toMatchObject({ kind: 'video', attempts: 0 });
    // It is waiting already.
    expect((await owner.post(`${BASE}/videos/${video.id}/retry`)).status).toBe(409);
    const again = await container(next);
    expect(again.jobId).not.toBe(machine.jobId);
    // The old machine wakes up late: its files and its end are refused.
    expect((await machine.put('720p_00000.ts', new Uint8Array(4))).status).toBe(409);
    expect((await again.transcode()).status).toBe(200);
    expect(delivery(video)).toMatchObject({ source: { id: next }, previous: [{ id: first.id }] });
  });

  it('a first file that fails makes the video failed until the retry', async () => {
    const video = await create();
    const { id } = await upload(video.id);
    await (await container(id)).post('/fail', { error: 'broken file', retriable: false });
    expect(await get(video.id)).toMatchObject({ status: 'failed', source: null });
    expect(
      t.op('videos.list', { page: 1, per_page: 5, status: 'failed' }).data.map((v) => v.id),
    ).toContain(video.id);
    expect((await owner.post(`${BASE}/videos/${video.id}/retry`)).body).toMatchObject({
      status: 'processing',
    });
  });

  it('dropping the pending version stops its processing, never the one online', async () => {
    const video = await create();
    const first = await online(video.id);
    const { id: next } = await upload(video.id);
    const machine = await container(next);
    const dropped = await owner.delete(`${BASE}/videos/${video.id}/uploads`);
    expect(dropped.status).toBe(200);
    expect(dropped.body).toMatchObject({
      status: 'ready',
      source: { id: first.id },
      pending: null,
    });
    expect(transcoder.cancelled).toEqual([machine.jobId]);
    expect(await job(next)).toBeNull();
    // The machine was faster than the stop: too late all the same.
    expect(
      (
        await machine.post('/complete', {
          duration_s: 1,
          width: 2,
          height: 2,
          renditions: [{ name: '720p', width: 2, height: 2, bandwidth: 1, playlist: '720p.m3u8' }],
        })
      ).status,
    ).toBe(409);
    expect(delivery(video)).toMatchObject({ source: { id: first.id }, previous: [] });
    expect((await owner.delete(`${BASE}/videos/${video.id}/uploads`)).status).toBe(404);
    expect(await audits('videos.version_dropped', next)).toEqual([
      { video_id: video.id, status: 'processing' },
    ]);
  });

  it('a newer upload takes the place of the pending one, whose parts are refused', async () => {
    const video = await create();
    const first = await online(video.id);
    const { id: second } = await upload(video.id);
    const machine = await container(second);
    const older = await start(video.id);
    expect(transcoder.cancelled).toEqual([machine.jobId]);
    const newer = await start(video.id);
    expect((await get(video.id)).pending).toMatchObject({
      id: newer.source_id,
      status: 'uploading',
    });
    // A tab left open goes on with the older upload.
    const bytes = SOURCES.mp4();
    expect((await sendPart(video.id, older.upload_id, bytes)).status).toBe(409);
    const stale = await owner.post(`${BASE}/videos/${video.id}/uploads/complete`, {
      upload_id: older.upload_id,
      parts: [{ part: 1, etag: 'x' }],
    });
    expect(stale.status).toBe(409);
    expect((await get(video.id)).pending).toMatchObject({
      id: newer.source_id,
      status: 'uploading',
    });
    expect((await sendPart(video.id, newer.upload_id, bytes)).status).toBe(200);
    expect(delivery(video).source?.id).toBe(first.id);
  });

  it('a video in the trash stops its processing and can take it up again once restored', async () => {
    const video = await create();
    const first = await online(video.id);
    const { id: next } = await upload(video.id);
    const machine = await container(next);
    expect((await owner.delete(`${BASE}/videos/${video.id}`)).status).toBe(200);
    expect(transcoder.cancelled).toEqual([machine.jobId]);
    expect((await machine.put('720p_00000.ts', new Uint8Array(4))).status).toBe(409);
    for (const path of ['uploads', 'upload-url']) {
      const res = await owner.post(`${BASE}/videos/${video.id}/${path}`, {
        filename: 'a.mp4',
        size: 1,
      });
      expect(res.status, path).toBe(404);
    }
    const back = await owner.post(`${BASE}/videos/${video.id}/restore`);
    expect(back.body).toMatchObject({
      status: 'ready',
      source: { id: first.id },
      pending: { id: next, status: 'failed' },
    });
    expect((await owner.post(`${BASE}/videos/${video.id}/retry`)).body).toMatchObject({
      pending: { id: next, status: 'queued' },
    });
  });
});

describe('import from a URL', () => {
  let starts: ImportStart[];
  const importers = (fail = false) => {
    starts = [];
    h.env.COURSE_IMPORTER = {
      idFromName: (name: string) => name,
      get: () => ({
        start: (input: ImportStart) => {
          if (fail) return Promise.reject(new Error('no object'));
          starts.push(structuredClone(input));
          return Promise.resolve();
        },
      }),
    } as unknown as NonNullable<Env['COURSE_IMPORTER']>;
  };
  const importFrom = (videoId: string, url: string) =>
    owner.post(`${BASE}/videos/${videoId}/import`, { url });

  /** The importer runs until its end. */
  async function run(input: ImportStart, origin: Record<string, OriginFile>) {
    const server = fakeOrigin(origin);
    let stored: ImportJob = newImportJob(input, 0);
    let clock = 0;
    for (let i = 0; i < 20; i += 1) {
      const outcome = await runImport(
        {
          io: actorIo(h.env, input.tenantId, input.actor, null),
          fetch: server.fetch,
          allowLoopback: false,
          now: () => (clock += 1),
          save: (next) => {
            stored = structuredClone(next);
            return Promise.resolve();
          },
          partBytes: 200,
        },
        structuredClone(stored),
      );
      if (outcome.kind !== 'continue' && outcome.kind !== 'retry')
        return { outcome, asked: server.log };
    }
    throw new Error('the import never ends');
  }

  beforeEach(() => importers());

  it.each([
    'http://127.0.0.1/v.mp4',
    'http://10.0.0.5/v.mp4',
    'http://192.168.1.20/v.mp4',
    'http://172.16.0.1/v.mp4',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/v.mp4',
    'http://[fd00::1]/v.mp4',
    'http://2130706433/v.mp4',
    'http://localhost/v.mp4',
    'http://metadata.google.internal/v.mp4',
    'https://media.example.com:8443/v.mp4',
    'https://user:pass@media.example.com/v.mp4',
    'ftp://media.example.com/v.mp4',
    'file:///etc/passwd',
  ])('refuses %s before touching the video', async (url) => {
    const video = await create();
    const res = await importFrom(video.id, url);
    expect(res.status).toBe(422);
    expect(starts).toEqual([]);
    expect(await get(video.id)).toMatchObject({ status: 'empty', pending: null });
  });

  it('downloads the file, then it is processed like an upload', async () => {
    const video = await create();
    const first = await online(video.id);
    const url = 'https://media.example.com/files/new-launch.mp4';
    const res = await importFrom(video.id, url);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      status: 'ready',
      source: { id: first.id },
      pending: { status: 'importing', source_filename: 'new-launch.mp4' },
    });
    const { id } = (res.body as unknown as Video).pending!;
    expect(starts).toMatchObject([
      {
        tenantId,
        kind: 'video',
        domain: 'video',
        id,
        lessonId: video.id,
        url,
        key: `${versionFolder(tenantId, id)}source.mp4`,
      },
    ]);
    const { outcome } = await run(starts[0]!, { [url]: { bytes: SOURCES.mp4() } });
    expect(outcome.kind).toBe('done');
    expect((await get(video.id)).pending).toMatchObject({
      id,
      status: 'queued',
      source_size: SOURCES.mp4().byteLength,
    });
    expect(files.objects.get(`${versionFolder(tenantId, id)}source.mp4`)).toEqual(SOURCES.mp4());
    expect(await job(id)).toMatchObject({ kind: 'video' });
    expect(await audits('videos.version_imported', id)).toEqual([
      expect.objectContaining({ video_id: video.id, source_host: 'media.example.com' }),
    ]);
    // The address may hold a secret: only its host is written down.
    expect(await audits('videos.version_import_started', id)).toEqual([
      expect.objectContaining({ source_host: 'media.example.com', replaced_id: null }),
    ]);
  });

  it('a redirect to a private address stops it, and the reason stays on the version', async () => {
    const video = await create();
    const url = 'https://media.example.com/v.mp4';
    await importFrom(video.id, url);
    const { outcome, asked } = await run(starts[0]!, {
      [url]: { redirect: 'http://169.254.169.254/latest/meta-data/' },
    });
    expect(outcome.kind).toBe('failed');
    expect(asked.map((request) => request.url)).toEqual([url]);
    const after = await get(video.id);
    expect(after).toMatchObject({ status: 'failed', pending: { status: 'failed' } });
    expect(after.pending?.error).toMatch(/^Import failed: blocked URL/);
    // Nothing was received: only another file helps.
    expect((await owner.post(`${BASE}/videos/${video.id}/retry`)).status).toBe(409);
    await importFrom(video.id, url);
    expect((await get(video.id)).pending).toMatchObject({ status: 'importing', error: null });
  });

  it('what is not a video is refused with the reason, the version online stays', async () => {
    const video = await create();
    const first = await online(video.id);
    const url = 'https://media.example.com/page.mp4';
    await importFrom(video.id, url);
    await run(starts[0]!, { [url]: { bytes: SOURCES.text() } });
    const after = await get(video.id);
    expect(after).toMatchObject({
      status: 'ready',
      source: { id: first.id },
      pending: { status: 'failed' },
    });
    expect(after.pending?.error).toMatch(/^Import refused/);
    expect(files.objects.has(`${versionFolder(tenantId, after.pending!.id)}source.mp4`)).toBe(
      false,
    );
  });

  it('stops when the version is dropped or the video goes to the trash', async () => {
    const video = await create();
    const url = 'https://media.example.com/v.mp4';
    await importFrom(video.id, url);
    expect((await owner.delete(`${BASE}/videos/${video.id}/uploads`)).status).toBe(200);
    expect((await run(starts[0]!, { [url]: { bytes: SOURCES.mp4() } })).outcome.kind).toBe(
      'stopped',
    );
    expect(await get(video.id)).toMatchObject({ status: 'empty', pending: null });
    await importFrom(video.id, url);
    await owner.delete(`${BASE}/videos/${video.id}`);
    expect((await run(starts[1]!, { [url]: { bytes: SOURCES.mp4() } })).outcome.kind).toBe(
      'stopped',
    );
    expect([...files.objects.keys()].some((key) => key.includes(starts[1]!.id))).toBe(false);
  });

  it('a download that cannot start leaves the reason; without importer a 503', async () => {
    const video = await create();
    importers(true);
    expect((await importFrom(video.id, 'https://media.example.com/v.mp4')).status).toBe(500);
    expect((await get(video.id)).pending).toMatchObject({
      status: 'failed',
      error: 'Import failed: the download could not start.',
    });
    delete h.env.COURSE_IMPORTER;
    const empty = await create();
    expect((await importFrom(empty.id, 'https://media.example.com/v.mp4')).status).toBe(503);
    expect((await get(empty.id)).pending).toBeNull();
  });
});

describe('files of a version (admin preview)', () => {
  const path = (slug: string, id: string, file: string) =>
    `/api/v2/t/${slug}/videoVersions/${id}/${file}`;

  it('playlists, segments and poster by their names only, never another file of the folder', async () => {
    const video = await create();
    const { id, jobId } = await online(video.id);
    const master = await owner.get(path('acme', id, 'hls/master.m3u8'));
    expect(master.status).toBe(200);
    // Every address inside goes through the same route.
    expect(String(master.body['text'])).toContain(`${path('acme', id, 'hls')}/720p.m3u8`);
    expect((await owner.get(path('acme', id, 'hls/720p_00000.ts'))).status).toBe(200);
    const poster = await owner.get(path('acme', id, 'hls/poster.jpg'));
    expect([poster.status, poster.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    // There, but never served.
    await files.put(`${versionFolder(tenantId, id)}hls/${jobId}/secret.txt`, 'x');
    for (const file of [
      'secret.txt',
      'source.mp4',
      '..%2F..%2Fsource.mp4',
      'master.m3u8.bak',
      '720p_0.ts',
      'POSTER.jpg',
    ]) {
      expect((await owner.get(path('acme', id, `hls/${file}`))).status, file).toBe(422);
    }
    expect((await owner.get(path('acme', id, 'hls/480p.m3u8'))).status).toBe(404);
  });

  it('the original supports Range; a version not processed has no playlist', async () => {
    const video = await create();
    const { id } = await upload(video.id);
    expect((await owner.get(path('acme', id, 'hls/master.m3u8'))).status).toBe(404);
    const ranged = await owner.get(path('acme', id, 'source'), { range: 'bytes=4-7' });
    expect([ranged.status, ranged.body['text'], ranged.headers.get('content-type')]).toEqual([
      206,
      'ftyp',
      'video/mp4',
    ]);
    const waiting = await start(video.id);
    expect((await owner.get(path('acme', waiting.source_id, 'source'))).status).toBe(404);
  });

  it('another workspace finds nothing, whatever the address', async () => {
    const video = await create();
    const { id } = await online(video.id);
    for (const file of ['hls/master.m3u8', 'hls/720p_00000.ts', 'hls/poster.jpg', 'source']) {
      // Its own address with our id, then our address.
      expect((await other.get(path('beta', id, file))).status, file).toBe(404);
      expect((await other.get(path('acme', id, file))).status, file).toBe(404);
      expect((await h.client().get(path('acme', id, file))).status, file).toBe(401);
    }
  });

  it('each workspace keeps its files in its own folder', async () => {
    const before = new Set(files.objects.keys());
    const made = await other.post('/api/v2/t/beta/videos', { name: 'Theirs' });
    const bytes = SOURCES.mp4();
    const base = `/api/v2/t/beta/videos/${String(made.body['id'])}/uploads`;
    const started = await other.post(base, { filename: 'a.mp4', size: bytes.byteLength });
    const { source_id, upload_id } = started.body as unknown as VideoUpload;
    const part = await sendPart(String(made.body['id']), upload_id, bytes, other, 'beta');
    expect(part.status).toBe(200);
    const done = await other.post(`${base}/complete`, { upload_id, parts: [part.body] });
    expect(done.status).toBe(200);
    expect([...files.objects.keys()].filter((key) => !before.has(key))).toEqual([
      `${versionFolder('t_beta', source_id)}source.mp4`,
    ]);
    expect(await job(source_id)).toMatchObject({ tenant_id: 't_beta', kind: 'video' });
  });
});
