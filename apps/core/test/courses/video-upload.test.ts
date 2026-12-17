import {
  COURSE_VIDEO_MAX_BYTES,
  MEDIA_PART_BYTES,
  type Course,
  type CourseOutline,
  type CourseVideoDetail,
  type CourseVideoUpload,
} from '@amable/api-types';
import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/app';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import { detectVideoContainer, rewritePlaylist } from '../../src/courses/hls';
import { VIDEO_STOPPED_ERROR } from '../../src/courses/videos';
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
import { fakeR2 } from '../pages/helpers';
import { fakeTranscoder, SOURCES, videoTenants } from './video-helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const BASE = '/api/v2/t/acme';
const READERS: readonly Role[] = ['owner', 'admin', 'marketer', 'analyst', 'viewer'];
const WRITERS: readonly Role[] = ['owner', 'admin', 'marketer'];
const files = fakeR2();
const tenants = videoTenants();
const clients = {} as Record<Role, TestClient>;
let other: TestClient;
let h: Harness;
let tenantId: string;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = files;
  const acme = await seedTenant(h, 'acme');
  tenantId = acme.id;
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test` });
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
  const beta = await seedTenant(h, 'beta');
  const outsider = await seedUser(h, { email: 'owner@beta.test' });
  await addMember(h, outsider.id, beta.id, 'owner');
  other = await login(h, outsider.email);
});

const tenant = () => tenants.tenant(tenantId);
const cookies = (client: TestClient) => [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
const id = (res: { body: Record<string, unknown> }) => String(res.body['id']);

async function lesson(title = 'Lesson'): Promise<{ lessonId: string; courseId: string }> {
  const course = await clients.owner.post(`${BASE}/courses`, { title: `Course of ${title}` });
  const module = await clients.owner.post(`${BASE}/courseModules`, {
    course_id: id(course),
    title: 'M',
  });
  const created = await clients.owner.post(`${BASE}/courseLessons`, {
    module_id: id(module),
    title,
  });
  expect(created.status).toBe(201);
  return { lessonId: id(created), courseId: id(course) };
}

function sendPart(
  videoId: string,
  uploadId: string,
  part: number,
  bytes: Uint8Array,
  client = clients.owner,
) {
  return app.request(
    `${ORIGIN}${BASE}/courseVideos/${videoId}/uploads/parts/${String(part)}?upload_id=${uploadId}`,
    {
      method: 'PUT',
      headers: { cookie: cookies(client), origin: ORIGIN, 'x-amable-csrf': '1' },
      body: bytes as BodyInit,
    },
    h.env,
  );
}

const start = (lessonId: string, body: Record<string, unknown>, client = clients.owner) =>
  client.post(`${BASE}/courseLessons/${lessonId}/video/uploads`, body);

/** Start, parts, complete; returns the started upload and the completion answer. */
async function upload(
  lessonId: string,
  chunks: Uint8Array[],
  extra: { filename?: string; locale?: string | null } = {},
) {
  const size = chunks.reduce((n, c) => n + c.byteLength, 0);
  const res = await start(lessonId, {
    filename: extra.filename ?? 'lezione.mp4',
    size,
    locale: extra.locale,
  });
  expect(res.status).toBe(201);
  const started = res.body as unknown as CourseVideoUpload;
  const parts: unknown[] = [];
  for (const [i, chunk] of chunks.entries()) {
    const sent = await sendPart(started.video_id, started.upload_id, i + 1, chunk);
    expect(sent.status).toBe(200);
    parts.push(await sent.json());
  }
  const done = await clients.owner.post(
    `${BASE}/courseVideos/${started.video_id}/uploads/complete`,
    {
      upload_id: started.upload_id,
      parts,
    },
  );
  return { started, done, video: done.body as unknown as CourseVideoDetail };
}

const row = (videoId: string) =>
  tenant().db.all<Record<string, unknown>>(`SELECT * FROM course_videos WHERE id = ?`, videoId)[0];
const job = (videoId: string) =>
  h.env.DB.prepare(`SELECT * FROM video_jobs WHERE video_id = ?`)
    .bind(videoId)
    .first<Record<string, unknown>>();

/** What the processing does to a video: started on a job, then ready (or failed). */
function process(videoId: string, outcome: 'ready' | 'failed', jobId = `01JOB${videoId.slice(5)}`) {
  tenant().op('courses.videos.start', { id: videoId, job_id: jobId }, SYSTEM_ACTOR);
  if (outcome === 'ready') {
    tenant().op(
      'courses.videos.complete',
      {
        id: videoId,
        job_id: jobId,
        duration_s: 12,
        width: 1280,
        height: 720,
        renditions: [
          { name: '720p', width: 1280, height: 720, bandwidth: 3_000_000, playlist: '720p.m3u8' },
        ],
        poster_file: 'poster.jpg',
      },
      SYSTEM_ACTOR,
    );
  } else {
    tenant().op(
      'courses.videos.fail',
      { id: videoId, job_id: jobId, error: 'ffmpeg exited', final: true, counted: true },
      SYSTEM_ACTOR,
    );
  }
  return jobId;
}

async function audits(action: string, target: string) {
  const rows = await h.env.DB.prepare(
    'SELECT details FROM audit_log WHERE action = ? AND target = ?',
  )
    .bind(action, target)
    .all<{ details: string | null }>();
  return rows.results.map((r) => JSON.parse(r.details ?? '{}') as Record<string, unknown>);
}

describe('detectVideoContainer', () => {
  it.each([
    ['mp4', 'mp4'],
    ['mov', 'mov'],
    ['movLegacy', 'mov'],
    ['webm', 'webm'],
    ['mkv', 'mkv'],
    ['avif', null],
    ['text', null],
  ] as const)('%s → %s', (source, expected) => {
    expect(detectVideoContainer(SOURCES[source]())).toBe(expected);
  });

  it('refuses EBML without a known DocType and files too short to tell', () => {
    expect(detectVideoContainer(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]))).toBeNull();
    expect(detectVideoContainer(new Uint8Array([0, 0, 0, 8]))).toBeNull();
  });
});

describe('rewritePlaylist', () => {
  const route = (file: string) => `/r/${file}`;

  it('rewrites media lines and URI attributes, keeps tags and blank lines', () => {
    expect(
      rewritePlaylist(
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720p.m3u8\n\n#EXT-X-I-FRAME-STREAM-INF:URI="480p.m3u8"\n#EXTINF:6,\n720p_00001.ts',
        route,
      ),
    ).toBe(
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/r/720p.m3u8\n\n#EXT-X-I-FRAME-STREAM-INF:URI="/r/480p.m3u8"\n#EXTINF:6,\n/r/720p_00001.ts',
    );
  });

  it.each([
    'https://example.com/720p_00001.ts',
    '../source.mp4',
    '/720p.m3u8',
    'source.mp4',
    '720p_1.ts',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://example.com/k"',
    '#EXT-X-MAP:URI="init.mp4"',
  ])('refuses %s', (line) => {
    expect(rewritePlaylist(`#EXTM3U\n${line}\n`, route)).toBeNull();
  });
});

describe('lesson video uploads', () => {
  it('uploads in parts, detects the container and queues the processing', async () => {
    const { lessonId, courseId } = await lesson('Upload');
    const first = new Uint8Array(MEDIA_PART_BYTES);
    first.set(SOURCES.mp4());
    const { started, done, video } = await upload(lessonId, [first, new Uint8Array(10)], {
      filename: 'Lezione 1.MP4',
    });
    expect(done.status).toBe(200);
    expect(started).toMatchObject({ part_size: MEDIA_PART_BYTES, replaced_id: null });
    expect(video).toMatchObject({
      id: started.video_id,
      lesson_id: lessonId,
      locale: null,
      status: 'queued',
      source_filename: 'Lezione 1.MP4',
      source_size: MEDIA_PART_BYTES + 10,
      source_container: 'mp4',
      attempts: 0,
      renditions: [],
      transcoder_available: false,
    });
    expect(video).not.toHaveProperty('source_key');
    expect(row(started.video_id)).toMatchObject({
      source_key: `tenants/${tenantId}/courses/videos/${started.video_id}/source.mp4`,
    });
    expect(await job(started.video_id)).toMatchObject({
      tenant_id: tenantId,
      status: 'queued',
      attempts: 0,
    });
    expect(await audits('courses.video_uploaded', started.video_id)).toEqual([
      expect.objectContaining({
        lesson_id: lessonId,
        container: 'mp4',
        size: MEDIA_PART_BYTES + 10,
      }),
    ]);

    // Shown with the lesson and counted on the course.
    const outline = (await clients.viewer.get(`${BASE}/courses/${courseId}/outline`))
      .body as unknown as CourseOutline;
    expect(outline.modules[0]?.lessons[0]?.videos).toEqual([
      {
        id: started.video_id,
        locale: null,
        status: 'queued',
        progress: null,
        duration_s: null,
        replaces_id: null,
      },
    ]);
    const course = (await clients.viewer.get(`${BASE}/courses/${courseId}`))
      .body as unknown as Course;
    expect(course.video_counts).toEqual({ ready: 0, processing: 1, failed: 0 });

    // Admin preview of the original, with Range.
    const source = await clients.viewer.get(`${BASE}/courseVideos/${started.video_id}/source`, {
      range: 'bytes=4-11',
    });
    expect(source.status).toBe(206);
    expect(source.headers.get('content-range')).toBe(`bytes 4-11/${String(MEDIA_PART_BYTES + 10)}`);
    expect(source.headers.get('content-type')).toBe('video/mp4');
    expect(source.headers.get('x-content-type-options')).toBe('nosniff');

    // The answer was lost and the job too: the retry returns the video and queues it again.
    await h.env.DB.prepare(`DELETE FROM video_jobs WHERE video_id = ?`)
      .bind(started.video_id)
      .run();
    const again = await clients.owner.post(
      `${BASE}/courseVideos/${started.video_id}/uploads/complete`,
      {
        upload_id: started.upload_id,
        parts: [{ part: 1, etag: 'x' }],
      },
    );
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: started.video_id, status: 'queued' });
    expect(await job(started.video_id)).toMatchObject({ status: 'queued' });
  });

  it('refuses a video over 10 GiB at the start, without creating anything', async () => {
    const { lessonId } = await lesson('Too big');
    const before = files.objects.size;
    const res = await start(lessonId, { filename: 'big.mp4', size: COURSE_VIDEO_MAX_BYTES + 1 });
    expect(res.status).toBe(413);
    expect(tenant().db.all(`SELECT id FROM course_videos WHERE lesson_id = ?`, lessonId)).toEqual(
      [],
    );
    expect(files.objects.size).toBe(before);
    expect(
      (await start(lessonId, { filename: 'ok.mp4', size: COURSE_VIDEO_MAX_BYTES })).status,
    ).toBe(201);
  });

  it('refuses at completion what is not a video (415) or grew past 10 GiB (413), removing it', async () => {
    const { lessonId } = await lesson('Refused');
    const { started, done } = await upload(lessonId, [SOURCES.text()], { filename: 'fake.mp4' });
    expect(done.status).toBe(415);
    expect(done.body['error']).toBe('unsupported_media_type');
    expect(files.objects.has(String(row(started.video_id)?.['source_key']))).toBe(false);
    expect(row(started.video_id)?.['deleted_at']).not.toBeNull();
    expect(await job(started.video_id)).toBeNull();
    expect(await audits('courses.video_refused', started.video_id)).toEqual([
      { reason: 'unsupported_media_type' },
    ]);

    // The slot is free: the next upload replaces nothing.
    const res = await start(lessonId, { filename: 'big.mov', size: 100 });
    const next = res.body as unknown as CourseVideoUpload;
    expect(next.replaced_id).toBeNull();
    const spy = vi.spyOn(files, 'resumeMultipartUpload').mockReturnValueOnce({
      complete: () => Promise.resolve({ key: 'k', size: COURSE_VIDEO_MAX_BYTES + 1 }),
    } as unknown as R2MultipartUpload);
    const big = await clients.owner.post(`${BASE}/courseVideos/${next.video_id}/uploads/complete`, {
      upload_id: next.upload_id,
      parts: [{ part: 1, etag: 'e' }],
    });
    spy.mockRestore();
    expect(big.status).toBe(413);
    expect(row(next.video_id)?.['deleted_at']).not.toBeNull();
  });

  it('accepts WebM, Matroska and QuickTime', async () => {
    for (const [source, container] of [
      ['webm', 'webm'],
      ['mkv', 'mkv'],
      ['mov', 'mov'],
    ] as const) {
      const { lessonId } = await lesson(`Container ${source}`);
      const { video } = await upload(lessonId, [SOURCES[source]()], { filename: `v.${source}` });
      expect(video).toMatchObject({ status: 'queued', source_container: container });
    }
  });

  it('checks parts: open upload only, at most 10 MiB, never empty', async () => {
    const { lessonId } = await lesson('Parts');
    const started = (await start(lessonId, { filename: 'p.mp4', size: 10 }))
      .body as unknown as CourseVideoUpload;
    const big = await app.request(
      `${ORIGIN}${BASE}/courseVideos/${started.video_id}/uploads/parts/1?upload_id=${started.upload_id}`,
      {
        method: 'PUT',
        headers: {
          cookie: cookies(clients.owner),
          origin: ORIGIN,
          'x-amable-csrf': '1',
          'content-length': String(MEDIA_PART_BYTES + 1),
        },
        body: new Uint8Array(MEDIA_PART_BYTES + 1) as BodyInit,
      },
      h.env,
    );
    expect(big.status).toBe(413);
    expect((await sendPart(started.video_id, started.upload_id, 1, new Uint8Array())).status).toBe(
      400,
    );
    expect((await sendPart(started.video_id, 'nope', 1, SOURCES.mp4())).status).toBe(409);
    expect((await sendPart(started.video_id, started.upload_id, 1025, SOURCES.mp4())).status).toBe(
      422,
    );
    const part = await sendPart(started.video_id, started.upload_id, 1, SOURCES.mp4());
    const done = await clients.owner.post(
      `${BASE}/courseVideos/${started.video_id}/uploads/complete`,
      {
        upload_id: started.upload_id,
        parts: [await part.json()],
      },
    );
    expect(done.status).toBe(200);
    // Completed: no more parts.
    expect((await sendPart(started.video_id, started.upload_id, 2, SOURCES.mp4())).status).toBe(
      409,
    );
  });

  it('cancels an upload in progress: the video goes to the trash', async () => {
    const { lessonId } = await lesson('Cancel');
    const started = (await start(lessonId, { filename: 'c.mp4', size: 10 }))
      .body as unknown as CourseVideoUpload;
    const res = await clients.owner.delete(
      `${BASE}/courseVideos/${started.video_id}/uploads?upload_id=${started.upload_id}`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: started.video_id, deleted: true });
    expect(row(started.video_id)?.['deleted_at']).not.toBeNull();
    expect((await sendPart(started.video_id, started.upload_id, 1, SOURCES.mp4())).status).toBe(
      404,
    );
    expect(await audits('courses.video_upload_cancelled', started.video_id)).toHaveLength(1);
  });
});

describe('lesson video slots', () => {
  it('a new upload trashes the pending video of the same language, the ready one stays until replaced', async () => {
    const { lessonId } = await lesson('Slots');
    const transcoder = fakeTranscoder();
    h.env.VIDEO_TRANSCODER = transcoder.namespace;
    try {
      const ready = (await upload(lessonId, [SOURCES.mp4()])).video;
      process(ready.id, 'ready');
      await h.env.DB.prepare(`DELETE FROM video_jobs WHERE video_id = ?`).bind(ready.id).run();
      const pending = (await upload(lessonId, [SOURCES.mp4()])).video;
      // A job of the pending video is running in its container.
      await h.env.DB.prepare(
        `UPDATE video_jobs SET status = 'running', job_id = 'JOB-PENDING', lease_until = ? WHERE video_id = ?`,
      )
        .bind(Date.now() + 60_000, pending.id)
        .run();
      const spanish = (await upload(lessonId, [SOURCES.mp4()], { locale: 'es' })).video;

      const res = await start(lessonId, { filename: 'again.mp4', size: 10 });
      expect(res.status).toBe(201);
      const replacement = res.body as unknown as CourseVideoUpload;
      expect(replacement.replaced_id).toBe(pending.id);
      expect(row(pending.id)?.['deleted_at']).not.toBeNull();
      expect(await job(pending.id)).toBeNull();
      expect(transcoder.cancelled).toEqual(['JOB-PENDING']);
      expect(row(ready.id)).toMatchObject({ status: 'ready', deleted_at: null });
      expect(row(spanish.id)).toMatchObject({ status: 'queued', deleted_at: null });
      expect(await audits('courses.video_upload_started', replacement.video_id)).toEqual([
        expect.objectContaining({ replaced_id: pending.id, lesson_id: lessonId }),
      ]);

      // The replacement becomes ready: the old ready video goes to the trash in the same step.
      const parts = [
        await (
          await sendPart(replacement.video_id, replacement.upload_id, 1, SOURCES.mp4())
        ).json(),
      ];
      await clients.owner.post(`${BASE}/courseVideos/${replacement.video_id}/uploads/complete`, {
        upload_id: replacement.upload_id,
        parts,
      });
      process(replacement.video_id, 'ready');
      expect(row(replacement.video_id)).toMatchObject({ status: 'ready', deleted_at: null });
      expect(row(ready.id)?.['deleted_at']).not.toBeNull();
    } finally {
      delete h.env.VIDEO_TRANSCODER;
    }
  });

  it('retries failed videos only, with new attempts', async () => {
    const { lessonId } = await lesson('Retry');
    const { video } = await upload(lessonId, [SOURCES.mp4()]);
    expect((await clients.owner.post(`${BASE}/courseVideos/${video.id}/retry`)).status).toBe(409);
    await h.env.DB.prepare(`DELETE FROM video_jobs WHERE video_id = ?`).bind(video.id).run();
    process(video.id, 'failed');
    expect(row(video.id)).toMatchObject({ status: 'failed', attempts: 1, error: 'ffmpeg exited' });
    const res = await clients.owner.post(`${BASE}/courseVideos/${video.id}/retry`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'queued', attempts: 0, error: null });
    expect(await job(video.id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(await audits('courses.video_retried', video.id)).toHaveLength(1);
  });

  it('queues again a video left waiting or processing without a job (an earlier step failed half way)', async () => {
    const { lessonId } = await lesson('Orphan');
    const { video } = await upload(lessonId, [SOURCES.mp4()]);
    const retry = () => clients.owner.post(`${BASE}/courseVideos/${video.id}/retry`);
    const dropJob = () =>
      h.env.DB.prepare(`DELETE FROM video_jobs WHERE video_id = ?`).bind(video.id).run();
    await dropJob();
    const queued = await retry();
    expect(queued.status).toBe(200);
    expect(queued.body).toMatchObject({ status: 'queued' });
    expect(await job(video.id)).toMatchObject({ status: 'queued', attempts: 0 });
    // Processing on a job that left the queue.
    tenant().op('courses.videos.start', { id: video.id, job_id: 'JOB-LOST' }, SYSTEM_ACTOR);
    await dropJob();
    const processing = await retry();
    expect(processing.status).toBe(200);
    expect(processing.body).toMatchObject({ status: 'processing' });
    expect(await job(video.id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(await audits('courses.video_retried', video.id)).toEqual([
      { status: 'queued' },
      { status: 'processing' },
    ]);
    // A failure waiting to be recorded by the cron is not lost: still 409.
    await h.env.DB.prepare(
      `UPDATE video_jobs SET status = 'failing', job_id = 'JOB-LOST' WHERE video_id = ?`,
    )
      .bind(video.id)
      .run();
    expect((await retry()).status).toBe(409);
  });

  it('a slot freed by deleting or replacing a video being processed goes to the next one at once', async () => {
    // The scheduler sees the whole queue of the installation: start from an empty one.
    await h.env.DB.prepare(`DELETE FROM video_jobs`).run();
    const transcoder = fakeTranscoder();
    h.env.VIDEO_TRANSCODER = transcoder.namespace;
    h.env.VIDEO_TRANSCODE_CONCURRENCY = '1';
    const withWaitUntil = async (method: string, path: string, body?: unknown) => {
      const pending: Promise<unknown>[] = [];
      const ctx = {
        waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
        passThroughOnException: () => undefined,
        props: {},
      };
      const res = await app.request(
        `${ORIGIN}${path}`,
        {
          method,
          headers: {
            cookie: cookies(clients.owner),
            origin: ORIGIN,
            'x-amable-csrf': '1',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        h.env,
        ctx as never,
      );
      await Promise.all(pending);
      return res;
    };
    try {
      const [a, b, c] = [await lesson('Next A'), await lesson('Next B'), await lesson('Next C')];
      const first = (await upload(a.lessonId, [SOURCES.mp4()])).video;
      const second = (await upload(b.lessonId, [SOURCES.mp4()])).video;
      const third = (await upload(c.lessonId, [SOURCES.mp4()])).video;
      tenant().op('courses.videos.start', { id: first.id, job_id: 'JOB-FIRST' }, SYSTEM_ACTOR);
      await h.env.DB.prepare(
        `UPDATE video_jobs SET status = 'running', job_id = 'JOB-FIRST', lease_until = ? WHERE video_id = ?`,
      )
        .bind(Date.now() + 60_000, first.id)
        .run();
      expect((await withWaitUntil('DELETE', `${BASE}/courseVideos/${first.id}`)).status).toBe(200);
      expect(transcoder.started.map((s) => s.body.videoId)).toEqual([second.id]);
      // A new upload on the slot of the video being processed: the next one starts too.
      const replace = await withWaitUntil(
        'POST',
        `${BASE}/courseLessons/${b.lessonId}/video/uploads`,
        {
          filename: 'again.mp4',
          size: 10,
        },
      );
      expect(replace.status).toBe(201);
      expect(transcoder.started.map((s) => s.body.videoId)).toEqual([second.id, third.id]);
    } finally {
      delete h.env.VIDEO_TRANSCODER;
      delete h.env.VIDEO_TRANSCODE_CONCURRENCY;
    }
  });

  it('re-processes a ready video from the same source into a substitute', async () => {
    const { lessonId } = await lesson('Retranscode');
    const { video } = await upload(lessonId, [SOURCES.mp4()]);
    expect((await clients.owner.post(`${BASE}/courseVideos/${video.id}/retranscode`)).status).toBe(
      409,
    );
    await h.env.DB.prepare(`DELETE FROM video_jobs WHERE video_id = ?`).bind(video.id).run();
    process(video.id, 'ready');
    const res = await clients.owner.post(`${BASE}/courseVideos/${video.id}/retranscode`);
    expect(res.status).toBe(201);
    const substitute = res.body as unknown as CourseVideoDetail;
    expect(substitute).toMatchObject({
      status: 'queued',
      replaces_id: video.id,
      source_container: 'mp4',
      lesson_id: lessonId,
    });
    expect(row(substitute.id)?.['source_key']).toBe(row(video.id)?.['source_key']);
    expect(await job(substitute.id)).toMatchObject({ status: 'queued' });
    expect(row(video.id)).toMatchObject({ status: 'ready', deleted_at: null });
    // Again: the queued substitute is replaced by a new one.
    const second = await clients.owner.post(`${BASE}/courseVideos/${video.id}/retranscode`);
    expect(second.status).toBe(201);
    expect(row(substitute.id)?.['deleted_at']).not.toBeNull();
    expect(await job(substitute.id)).toBeNull();
  });

  it('deletes a video: its job leaves the queue, a running container is stopped', async () => {
    const { lessonId } = await lesson('Delete');
    const transcoder = fakeTranscoder();
    h.env.VIDEO_TRANSCODER = transcoder.namespace;
    try {
      const { video } = await upload(lessonId, [SOURCES.mp4()]);
      tenant().op('courses.videos.start', { id: video.id, job_id: 'JOB-RUNNING' }, SYSTEM_ACTOR);
      await h.env.DB.prepare(
        `UPDATE video_jobs SET status = 'running', job_id = 'JOB-RUNNING' WHERE video_id = ?`,
      )
        .bind(video.id)
        .run();
      const res = await clients.owner.delete(`${BASE}/courseVideos/${video.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: video.id, deleted: true });
      expect(await job(video.id)).toBeNull();
      expect(transcoder.cancelled).toEqual(['JOB-RUNNING']);
      expect(await audits('courses.video_deleted', video.id)).toEqual([{ status: 'processing' }]);
      expect((await clients.owner.delete(`${BASE}/courseVideos/${video.id}`)).status).toBe(404);
      // Still readable for the admin (trash), with its deletion time.
      const read = await clients.viewer.get(`${BASE}/courseVideos/${video.id}`);
      expect(read.body['deleted_at']).not.toBeNull();
    } finally {
      delete h.env.VIDEO_TRANSCODER;
    }
  });

  it('goes to the trash with its lesson; a video being processed comes back failed', async () => {
    const { lessonId, courseId } = await lesson('Cascade');
    const queued = (await upload(lessonId, [SOURCES.mp4()])).video;
    const ready = (await upload(lessonId, [SOURCES.mp4()], { locale: 'it' })).video;
    process(ready.id, 'ready');
    expect((await clients.owner.delete(`${BASE}/courseLessons/${lessonId}`)).status).toBe(200);
    const deletedAt = tenant().db.all<{ deleted_at: number }>(
      `SELECT deleted_at FROM course_lessons WHERE id = ?`,
      lessonId,
    )[0]?.deleted_at;
    expect(row(queued.id)).toMatchObject({
      deleted_at: deletedAt,
      status: 'failed',
      error: VIDEO_STOPPED_ERROR,
    });
    expect(row(ready.id)).toMatchObject({ deleted_at: deletedAt, status: 'ready' });
    const course = (await clients.viewer.get(`${BASE}/courses/${courseId}`))
      .body as unknown as Course;
    expect(course.video_counts).toEqual({ ready: 0, processing: 0, failed: 0 });
    // The scheduler drops the job of a video it can no longer process.
    expect(
      tenant().op('courses.videos.start', { id: queued.id, job_id: 'J' }, SYSTEM_ACTOR),
    ).toBeNull();

    expect((await clients.owner.post(`${BASE}/courseLessons/${lessonId}/restore`)).status).toBe(
      200,
    );
    expect(row(queued.id)).toMatchObject({ deleted_at: null, status: 'failed' });
    expect(row(ready.id)).toMatchObject({ deleted_at: null, status: 'ready' });
    expect((await clients.owner.post(`${BASE}/courseVideos/${queued.id}/retry`)).status).toBe(200);
  });
});

describe('lesson video permissions', () => {
  it('reads with courses:read, writes with courses:write, never across workspaces', async () => {
    const { lessonId } = await lesson('Permissions');
    const { video } = await upload(lessonId, [SOURCES.mp4()]);
    for (const role of ROLES) {
      const read = await clients[role].get(`${BASE}/courseVideos/${video.id}`);
      expect(read.status, role).toBe(READERS.includes(role) ? 200 : 403);
      const started = await start(
        lessonId,
        { filename: 'p.mp4', size: 5, locale: 'es' },
        clients[role],
      );
      expect(started.status, role).toBe(WRITERS.includes(role) ? 201 : 403);
      const removed = await clients[role].delete(`${BASE}/courseVideos/${video.id}`);
      if (!WRITERS.includes(role)) expect(removed.status, role).toBe(403);
      else if (role === 'owner') expect(removed.status).toBe(200);
    }
    // A non-member does not even learn that the workspace exists; its own workspace has no such video.
    expect((await other.get(`/api/v2/t/acme/courseVideos/${video.id}`)).status).toBe(404);
    expect((await other.get(`/api/v2/t/beta/courseVideos/${video.id}`)).status).toBe(404);
    expect(
      (await clients.owner.get(`${BASE}/courseVideos/01ARZ3NDEKTSV4RRFFQ69G5FAV`)).status,
    ).toBe(404);
    expect((await start('01ARZ3NDEKTSV4RRFFQ69G5FAV', { filename: 'x.mp4', size: 1 })).status).toBe(
      404,
    );
  });
});

describe('admin HLS preview', () => {
  async function readyVideo(title: string) {
    const { lessonId } = await lesson(title);
    const { video } = await upload(lessonId, [SOURCES.mp4()]);
    await h.env.DB.prepare(`DELETE FROM video_jobs WHERE video_id = ?`).bind(video.id).run();
    const jobId = process(video.id, 'ready', '01HZZZZZZZZZZZZZZZZZZZZZZZ');
    const prefix = `tenants/${tenantId}/courses/videos/${video.id}/hls/${jobId}/`;
    return { video, prefix };
  }

  it('serves the playlists through this route, segments with Range, never the source', async () => {
    const { video, prefix } = await readyVideo('Preview');
    const base = `${BASE}/courseVideos/${video.id}/hls`;
    await files.put(
      `${prefix}master.m3u8`,
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\n720p.m3u8\n',
    );
    await files.put(`${prefix}720p.m3u8`, '#EXTM3U\n#EXTINF:6.0,\n720p_00000.ts\n#EXT-X-ENDLIST\n');
    await files.put(`${prefix}720p_00000.ts`, new Uint8Array(100).fill(9));
    await files.put(`${prefix}poster.jpg`, new Uint8Array([0xff, 0xd8, 0xff]));

    const master = await clients.viewer.get(`${base}/master.m3u8`);
    expect(master.status).toBe(200);
    expect(master.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(master.headers.get('x-content-type-options')).toBe('nosniff');
    const read = async (file: string) =>
      (
        await app.request(
          `${ORIGIN}${base}/${file}`,
          { headers: { cookie: cookies(clients.viewer) } },
          h.env,
        )
      ).text();
    const text = await read('master.m3u8');
    expect(text).toBe(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\n${base}/720p.m3u8\n`);
    const media = await read('720p.m3u8');
    expect(media).toContain(`${base}/720p_00000.ts`);

    const segment = await clients.viewer.get(`${base}/720p_00000.ts`, { range: 'bytes=10-19' });
    expect(segment.status).toBe(206);
    expect(segment.headers.get('content-type')).toBe('video/mp2t');
    expect(segment.headers.get('content-range')).toBe('bytes 10-19/100');
    const poster = await clients.viewer.get(`${base}/poster.jpg`);
    expect(poster.headers.get('content-type')).toBe('image/jpeg');

    for (const file of ['source.mp4', '..%2Fsource.mp4', 'master.m3u8.bak', '720p_1.ts']) {
      expect((await clients.viewer.get(`${base}/${file}`)).status, file).toBe(422);
    }
    expect((await clients.viewer.get(`${base}/1080p.m3u8`)).status).toBe(404);
  });

  it('refuses a playlist pointing anywhere else (502)', async () => {
    const { video, prefix } = await readyVideo('Bad playlist');
    await files.put(`${prefix}master.m3u8`, '#EXTM3U\nhttps://example.com/720p.m3u8\n');
    const res = await clients.viewer.get(`${BASE}/courseVideos/${video.id}/hls/master.m3u8`);
    expect(res.status).toBe(502);
  });

  it('answers 404 before the video is processed', async () => {
    const { lessonId } = await lesson('Not ready');
    const { video } = await upload(lessonId, [SOURCES.mp4()]);
    expect(
      (await clients.viewer.get(`${BASE}/courseVideos/${video.id}/hls/master.m3u8`)).status,
    ).toBe(404);
  });
});
