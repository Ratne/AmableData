import {
  COURSE_TRACK_MAX_BYTES,
  MEDIA_PART_BYTES,
  type CourseFileUpload,
  type CourseLessonFile,
} from '@amable/api-types';
import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/app';
import { isWebVtt } from '../../src/courses/files-api';
import { fakeTenantDbNamespace } from '../crm/helpers';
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

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const BASE = '/api/v2/t/acme';
const DAY = 86_400_000;
const READERS: readonly Role[] = ['owner', 'admin', 'marketer', 'analyst', 'viewer'];
const WRITERS: readonly Role[] = ['owner', 'admin', 'marketer'];
const files = fakeR2();
const clients = {} as Record<Role, TestClient>;
let other: TestClient;
let h: Harness;
let tenantId: string;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace(() => h.clock.now);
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

const text = (value: string) => new TextEncoder().encode(value);
const vtt = (cue = 'Hello') => text(`WEBVTT\n\n00:00.000 --> 00:01.000\n${cue}\n`);
const cookies = (client: TestClient) => [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
const id = (res: { body: Record<string, unknown> }) => String(res.body['id']);

async function lesson(title = 'Lesson'): Promise<string> {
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
  return id(created);
}

function sendPart(
  client: TestClient,
  lessonId: string,
  upload: CourseFileUpload,
  part: number,
  bytes: Uint8Array,
  slug = 'acme',
) {
  const url = `${ORIGIN}/api/v2/t/${slug}/courseLessons/${lessonId}/files/uploads/${upload.upload}/parts/${String(part)}?upload_id=${upload.upload_id}`;
  return app.request(
    url,
    {
      method: 'PUT',
      headers: { cookie: cookies(client), origin: ORIGIN, 'x-amable-csrf': '1' },
      body: bytes as BodyInit,
    },
    h.env,
  );
}

async function start(lessonId: string, filename: string, size = 1, client = clients.owner) {
  return client.post(`${BASE}/courseLessons/${lessonId}/files/uploads`, { filename, size });
}

async function upload(
  lessonId: string,
  filename: string,
  chunks: Uint8Array[],
  extra: { role?: string; locale?: string | null } = {},
  client = clients.owner,
) {
  const size = chunks.reduce((n, chunk) => n + chunk.byteLength, 0);
  const started = (await start(lessonId, filename, size, client))
    .body as unknown as CourseFileUpload;
  const parts: unknown[] = [];
  for (const [i, chunk] of chunks.entries()) {
    const res = await sendPart(client, lessonId, started, i + 1, chunk);
    expect(res.status).toBe(200);
    parts.push(await res.json());
  }
  const body = { upload_id: started.upload_id, filename, parts, role: 'attachment', ...extra };
  const done = await client.post(
    `${BASE}/courseLessons/${lessonId}/files/uploads/${started.upload}/complete`,
    body,
  );
  return {
    started,
    body,
    status: done.status,
    error: done.body,
    file: done.body as unknown as CourseLessonFile,
  };
}

const keyOf = (upload: CourseFileUpload) => `tenants/${tenantId}/courses/files/${upload.upload}`;

async function list(lessonId: string, query = ''): Promise<CourseLessonFile[]> {
  const res = await clients.viewer.get(`${BASE}/courseLessons/${lessonId}/files${query}`);
  expect(res.status).toBe(200);
  return res.body['data'] as CourseLessonFile[];
}

async function audits(action: string, target: string): Promise<Array<Record<string, unknown>>> {
  const rows = await h.env.DB.prepare(
    'SELECT details FROM audit_log WHERE action = ? AND target = ?',
  )
    .bind(action, target)
    .all<{ details: string | null }>();
  return rows.results.map((row) => JSON.parse(row.details ?? '{}') as Record<string, unknown>);
}

describe('isWebVtt', () => {
  it.each([
    ['WEBVTT', true],
    ['WEBVTT\n\n00:00.000 --> 00:01.000\nHi', true],
    ['WEBVTT - Italian\r\n', true],
    ['﻿WEBVTT\n', true],
    ['WEBVTTX\n', false],
    ['webvtt\n', false],
    [' WEBVTT\n', false],
    ['1\n00:00:00,000 --> 00:00:01,000\nSRT', false],
    ['', false],
  ])('%j is WebVTT: %s', (value, expected) => {
    expect(isWebVtt(text(value))).toBe(expected);
  });

  it('refuses bytes that are not UTF-8', () => {
    expect(isWebVtt(new Uint8Array([...text('WEBVTT\n'), 0xff, 0xfe]))).toBe(false);
  });
});

describe('lesson files REST v2', () => {
  it('uploads an attachment in parts to a private key, lists, serves and retries it', async () => {
    const lessonId = await lesson('Upload');
    const first = new Uint8Array(MEDIA_PART_BYTES);
    first.set(text('%PDF-1.7'));
    const { started, body, status, file } = await upload(lessonId, 'Dispensa è pronta.pdf', [
      first,
      text('end'),
    ]);
    expect(status).toBe(201);
    expect(started.part_size).toBe(MEDIA_PART_BYTES);
    expect(file).toMatchObject({
      lesson_id: lessonId,
      role: 'attachment',
      locale: null,
      filename: 'Dispensa è pronta.pdf',
      content_type: 'application/pdf',
      size: MEDIA_PART_BYTES + 3,
      position: 0,
      deleted_at: null,
    });
    expect(file).not.toHaveProperty('r2_key');
    expect(file.id).toBe(started.upload.slice(0, 26));
    expect(files.objects.has(keyOf(started))).toBe(true);
    expect(keyOf(started)).not.toContain('/media/');

    expect((await list(lessonId)).map((f) => f.id)).toEqual([file.id]);
    const outline = await clients.viewer.get(`${BASE}/courses/${await courseOf(lessonId)}/outline`);
    expect(outline.body).toMatchObject({ modules: [{ lessons: [{ file_count: 1 }] }] });

    const content = await clients.viewer.get(`${BASE}/courseLessonFiles/${file.id}/content`);
    expect(content.status).toBe(200);
    expect(content.headers.get('content-type')).toBe('application/pdf');
    expect(content.headers.get('content-length')).toBe(String(MEDIA_PART_BYTES + 3));
    expect(content.headers.get('x-content-type-options')).toBe('nosniff');

    // The answer to the completion was lost: the retry returns the same file.
    const again = await clients.owner.post(
      `${BASE}/courseLessons/${lessonId}/files/uploads/${started.upload}/complete`,
      body,
    );
    expect(again).toMatchObject({ status: 201, body: { id: file.id } });
    expect(await list(lessonId)).toHaveLength(1);
    expect(await audits('courses.file_uploaded', file.id)).toEqual([
      {
        lesson_id: lessonId,
        filename: 'Dispensa è pronta.pdf',
        size: MEDIA_PART_BYTES + 3,
        role: 'attachment',
        locale: null,
        replaced_id: null,
      },
    ]);
  });

  it('gives courses:read the reads and courses:write the writes', async () => {
    const lessonId = await lesson('Roles');
    const { file } = await upload(lessonId, 'notes.txt', [text('notes')]);
    const byRole = async (fn: (client: TestClient) => Promise<{ status: number }>) => {
      const out = {} as Record<Role, number>;
      for (const role of ROLES) out[role] = (await fn(clients[role])).status;
      return out;
    };
    const expectRoles = (got: Record<Role, number>, allowed: readonly Role[], ok: number) =>
      expect(got).toEqual(
        Object.fromEntries(ROLES.map((role) => [role, allowed.includes(role) ? ok : 403])),
      );
    expectRoles(
      await byRole((c) => c.get(`${BASE}/courseLessons/${lessonId}/files`)),
      READERS,
      200,
    );
    expectRoles(
      await byRole((c) => c.get(`${BASE}/courseLessonFiles/${file.id}/content`)),
      READERS,
      200,
    );
    expectRoles(await byRole((c) => start(lessonId, 'a.zip', 1, c)), WRITERS, 201);
    expectRoles(
      await byRole((c) => c.patch(`${BASE}/courseLessonFiles/${file.id}`, { position: 3 })),
      WRITERS,
      200,
    );
    const started = (await start(lessonId, 'a.zip')).body as unknown as CourseFileUpload;
    expect((await sendPart(clients.viewer, lessonId, started, 1, text('x'))).status).toBe(403);
    // Another workspace cannot reach the upload: the key comes from the tenant of the request.
    expect((await sendPart(other, lessonId, started, 1, text('x'), 'beta')).status).toBe(409);
    expect((await clients.viewer.delete(`${BASE}/courseLessonFiles/${file.id}`)).status).toBe(403);
  });

  it.each([
    ['page.html', '<script>alert(1)</script>'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['fake.pdf', '<script>alert(1)</script>'],
    ['app.js', 'alert(1)'],
  ])('only ever downloads %s, sandboxed', async (name, content) => {
    const lessonId = await lesson(name);
    const { file } = await upload(lessonId, name, [text(content)]);
    expect(file.content_type).toBe('application/octet-stream');
    const res = await clients.owner.get(`${BASE}/courseLessonFiles/${file.id}/content`);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; /);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // The API security headers replace the sandbox CSP of fileHeaders with an even stricter one.
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('downloads in ranges that resume, with the length, the ETag and the file name on every part', async () => {
    const lessonId = await lesson('Large');
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
    const { file } = await upload(lessonId, 'résumé finale.bin', [bytes]);
    const url = `${BASE}/courseLessonFiles/${file.id}/content`;
    const get = (headers: Record<string, string>) => clients.viewer.get(url, headers);
    const whole = await get({});
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-length')).toBe('1000');
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    const etag = whole.headers.get('etag') ?? '';
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    const disposition = `attachment; filename="r_sum_ finale.bin"; filename*=UTF-8''r%C3%A9sum%C3%A9%20finale.bin`;
    expect(whole.headers.get('content-disposition')).toBe(disposition);

    files.gets.length = 0;
    for (const [range, from, to] of [
      ['bytes=0-0', 0, 0],
      ['bytes=990-', 990, 999],
      ['bytes=-10', 990, 999],
      ['bytes=100-199', 100, 199],
    ] as const) {
      const part = await get({ range });
      expect(part.status, range).toBe(206);
      expect(part.headers.get('content-range'), range).toBe(`bytes ${from}-${to}/1000`);
      expect(part.headers.get('content-length'), range).toBe(String(to - from + 1));
      expect(part.headers.get('content-disposition'), range).toBe(disposition);
      expect(part.headers.get('etag'), range).toBe(etag);
    }
    // Only the bytes asked for are read from the storage.
    expect(files.gets).toEqual([
      { offset: 0, length: 1 },
      { offset: 990, length: 10 },
      { offset: 990, length: 10 },
      { offset: 100, length: 100 },
    ]);
    const past = await get({ range: 'bytes=1000-' });
    expect([past.status, past.headers.get('content-range')]).toEqual([416, 'bytes */1000']);
    expect((await get({ range: 'bytes=0-1,5-6' })).headers.get('content-length')).toBe('1000');
    expect((await get({ range: 'bytes=500-', 'if-range': etag })).status).toBe(206);
    const changed = await get({ range: 'bytes=500-', 'if-range': '"another-version"' });
    expect([changed.status, changed.headers.get('content-length')]).toEqual([200, '1000']);
  });

  it('accepts only WebVTT tracks up to 2 MB and removes refused uploads from storage', async () => {
    const lessonId = await lesson('Tracks');
    const srt = await upload(lessonId, 'sub.srt', [text('1\n00:00:00,000 --> 00:00:01,000\nHi')], {
      role: 'subtitle',
    });
    expect(srt.status).toBe(422);
    expect(srt.error).toMatchObject({ error: 'validation_failed', details: [{ path: 'role' }] });
    expect(files.objects.has(keyOf(srt.started))).toBe(false);

    const big = new Uint8Array(COURSE_TRACK_MAX_BYTES + 1);
    big.set(text('WEBVTT\n'));
    const large = await upload(lessonId, 'big.vtt', [big], { role: 'chapter' });
    expect(large.status).toBe(413);
    expect(files.objects.has(keyOf(large.started))).toBe(false);

    const ok = await upload(lessonId, 'it.vtt', [vtt()], { role: 'subtitle', locale: 'it' });
    expect(ok.status).toBe(201);
    expect(ok.file).toMatchObject({
      role: 'subtitle',
      locale: 'it',
      content_type: 'text/vtt; charset=utf-8',
    });
    const res = await clients.owner.get(`${BASE}/courseLessonFiles/${ok.file.id}/content`);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; /);
    // The API security headers replace the sandbox CSP of fileHeaders with an even stricter one.
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await list(lessonId)).toHaveLength(1);
  });

  it('replaces the track of the same lesson, role and locale, keeping the old one in the trash', async () => {
    const lessonId = await lesson('Replace');
    const first = await upload(lessonId, 'it-1.vtt', [vtt('uno')], {
      role: 'subtitle',
      locale: 'it',
    });
    const base = await upload(lessonId, 'base.vtt', [vtt()], { role: 'subtitle' });
    const chapters = await upload(lessonId, 'chap.vtt', [vtt()], { role: 'chapter', locale: 'it' });
    h.clock.advance(1000);
    const second = await upload(lessonId, 'it-2.vtt', [vtt('due')], {
      role: 'subtitle',
      locale: 'it',
    });
    expect([first.status, base.status, chapters.status, second.status]).toEqual([
      201, 201, 201, 201,
    ]);
    expect((await list(lessonId)).map((f) => f.filename).sort()).toEqual([
      'base.vtt',
      'chap.vtt',
      'it-2.vtt',
    ]);
    const trashed = (await list(lessonId, '?include_deleted=true')).find(
      (f) => f.id === first.file.id,
    );
    expect(trashed?.deleted_at).not.toBeNull();
    expect(files.objects.has(keyOf(first.started))).toBe(true);
    expect(await audits('courses.file_uploaded', second.file.id)).toMatchObject([
      { replaced_id: first.file.id },
    ]);

    // Restoring the replaced track: its slot is taken.
    const restore = await clients.owner.post(`${BASE}/courseLessonFiles/${first.file.id}/restore`);
    expect(restore).toMatchObject({
      status: 409,
      body: { error: 'conflict', details: [{ message: 'track_exists' }] },
    });
    // A PATCH never replaces: moving the base track onto the Italian slot is a 409 too.
    const move = await clients.owner.patch(`${BASE}/courseLessonFiles/${base.file.id}`, {
      locale: 'it',
    });
    expect(move).toMatchObject({ status: 409, body: { details: [{ message: 'track_exists' }] } });
  });

  it('checks the bytes again when a PATCH moves a file between attachment and track', async () => {
    const lessonId = await lesson('Patch');
    const pdf = await upload(lessonId, 'doc.pdf', [text('%PDF-1.4 x')]);
    const asVtt = await upload(lessonId, 'track.vtt', [vtt()]);
    expect(asVtt.file.content_type).toBe('application/octet-stream');

    const refused = await clients.owner.patch(`${BASE}/courseLessonFiles/${pdf.file.id}`, {
      role: 'subtitle',
    });
    expect(refused).toMatchObject({ status: 422, body: { details: [{ path: 'role' }] } });

    const track = await clients.owner.patch(`${BASE}/courseLessonFiles/${asVtt.file.id}`, {
      role: 'subtitle',
      locale: 'es',
      filename: '../sottotitoli.vtt',
      position: 7,
    });
    expect(track).toMatchObject({
      status: 200,
      body: {
        role: 'subtitle',
        locale: 'es',
        filename: 'sottotitoli.vtt',
        position: 7,
        content_type: 'text/vtt; charset=utf-8',
      },
    });
    const back = await clients.owner.patch(`${BASE}/courseLessonFiles/${asVtt.file.id}`, {
      role: 'attachment',
    });
    expect(back.body).toMatchObject({
      role: 'attachment',
      content_type: 'application/octet-stream',
    });
    const chapter = await clients.owner.patch(`${BASE}/courseLessonFiles/${asVtt.file.id}`, {
      role: 'chapter',
    });
    expect(chapter.body).toMatchObject({
      role: 'chapter',
      content_type: 'text/vtt; charset=utf-8',
    });
    // Between two track roles the bytes are already known to be WebVTT.
    const subtitle = await clients.owner.patch(`${BASE}/courseLessonFiles/${asVtt.file.id}`, {
      role: 'subtitle',
    });
    expect(subtitle.body).toMatchObject({
      role: 'subtitle',
      content_type: 'text/vtt; charset=utf-8',
    });
    expect(
      (await clients.owner.patch(`${BASE}/courseLessonFiles/${asVtt.file.id}`, { role: 'video' }))
        .status,
    ).toBe(422);
    expect((await audits('courses.file_updated', asVtt.file.id)).length).toBe(4);
  });

  it('refuses oversized parts, empty parts and malformed names; cancels uploads', async () => {
    const lessonId = await lesson('Limits');
    expect((await start(lessonId, 'a.zip', 500 * 1024 * 1024 + 1)).status).toBe(422);
    const started = (await start(lessonId, 'a.zip', 10)).body as unknown as CourseFileUpload;
    expect(
      (await sendPart(clients.owner, lessonId, started, 1, new Uint8Array(MEDIA_PART_BYTES + 1)))
        .status,
    ).toBe(413);
    expect((await sendPart(clients.owner, lessonId, started, 1, new Uint8Array())).status).toBe(
      400,
    );
    expect((await sendPart(clients.owner, lessonId, started, 51, text('x'))).status).toBe(422);
    expect(
      (
        await sendPart(
          clients.owner,
          lessonId,
          { ...started, upload: '..%2F..%2Fsecret.zip' },
          1,
          text('x'),
        )
      ).status,
    ).toBe(422);

    const part = await (await sendPart(clients.owner, lessonId, started, 1, text('x'))).json();
    const cancel = await clients.owner.delete(
      `${BASE}/courseLessons/${lessonId}/files/uploads/${started.upload}?upload_id=${started.upload_id}`,
    );
    expect(cancel).toMatchObject({ status: 200, body: { id: started.upload, deleted: true } });
    const done = await clients.owner.post(
      `${BASE}/courseLessons/${lessonId}/files/uploads/${started.upload}/complete`,
      { upload_id: started.upload_id, filename: 'a.zip', parts: [part], role: 'attachment' },
    );
    expect(done.status).toBe(409);
    expect(await list(lessonId)).toEqual([]);
  });

  it('trashes and restores files with their lesson, within 30 days', async () => {
    const lessonId = await lesson('Trash');
    const { file } = await upload(lessonId, 'a.txt', [text('a')]);
    const { file: kept } = await upload(lessonId, 'b.txt', [text('b')]);
    expect((await clients.owner.delete(`${BASE}/courseLessonFiles/${file.id}`)).status).toBe(200);
    expect((await clients.owner.delete(`${BASE}/courseLessonFiles/${file.id}`)).status).toBe(404);
    expect((await audits('courses.file_deleted', file.id)).length).toBe(1);
    expect((await list(lessonId)).map((f) => f.id)).toEqual([kept.id]);
    const restored = await clients.owner.post(`${BASE}/courseLessonFiles/${file.id}/restore`);
    expect(restored).toMatchObject({ status: 200, body: { deleted_at: null, position: 2 } });
    expect((await audits('courses.file_restored', file.id)).length).toBe(1);

    // Deleting the lesson takes its files along; a file cannot come back alone.
    h.clock.advance(1000);
    expect((await clients.owner.delete(`${BASE}/courseLessons/${lessonId}`)).status).toBe(200);
    expect(await list(lessonId)).toEqual([]);
    expect(await clients.owner.post(`${BASE}/courseLessonFiles/${file.id}/restore`)).toMatchObject({
      status: 409,
      body: { details: [{ message: 'parent_deleted' }] },
    });
    expect((await start(lessonId, 'late.txt')).status).toBe(404);
    expect(
      (await clients.owner.patch(`${BASE}/courseLessonFiles/${kept.id}`, { position: 1 })).status,
    ).toBe(404);
    // The admin can still download from the trash.
    expect((await clients.owner.get(`${BASE}/courseLessonFiles/${kept.id}/content`)).status).toBe(
      200,
    );

    expect((await clients.owner.post(`${BASE}/courseLessons/${lessonId}/restore`)).status).toBe(
      200,
    );
    expect((await list(lessonId)).map((f) => f.id).sort()).toEqual([file.id, kept.id].sort());

    // Past the 30 days the trash belongs to the purge: nothing comes back.
    const { file: old } = await upload(lessonId, 'old.txt', [text('o')]);
    await clients.owner.delete(`${BASE}/courseLessonFiles/${old.id}`);
    h.clock.advance(31 * DAY);
    let owner = await login(h, 'owner@acme.test');
    expect((await owner.post(`${BASE}/courseLessonFiles/${old.id}/restore`)).status).toBe(404);
    await owner.delete(`${BASE}/courseLessons/${lessonId}`);
    h.clock.advance(31 * DAY);
    owner = await login(h, 'owner@acme.test');
    expect((await owner.post(`${BASE}/courseLessons/${lessonId}/restore`)).status).toBe(404);
  });

  it('answers 404 for unknown lessons and files', async () => {
    const owner = await login(h, 'owner@acme.test');
    expect((await owner.get(`${BASE}/courseLessons/ghost/files`)).status).toBe(404);
    expect((await start('ghost', 'a.txt', 1, owner)).status).toBe(404);
    expect((await owner.get(`${BASE}/courseLessonFiles/ghost/content`)).status).toBe(404);
    expect((await owner.patch(`${BASE}/courseLessonFiles/ghost`, { position: 1 })).status).toBe(
      404,
    );
  });
});

async function courseOf(lessonId: string): Promise<string> {
  const res = await clients.viewer.get(`${BASE}/courseLessons/${lessonId}`);
  return String(res.body['course_id']);
}
