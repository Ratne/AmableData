import {
  COURSE_FILE_INLINE_MAX_BYTES,
  COURSE_TRACK_MAX_BYTES,
  MEDIA_PART_BYTES,
  type CourseFileUploadUrl,
  type CourseVideoUploadUrl,
} from '@amable/api-types';
import { fromBase64Url, toBase64Url } from '@amable/auth';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/app';
import { catalog } from '../../src/mcp/catalog';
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
import { sequence } from './import-helpers';
import { SOURCES, videoTenants } from './video-helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const BASE = '/api/v2/t/acme';
const files = fakeR2();
const tenants = videoTenants();
let owner: TestClient;
let betaOwner: TestClient;
let h: Harness;
let acmeId: string;
let betaId: string;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = files;
  const acme = await seedTenant(h, 'acme');
  acmeId = acme.id;
  const user = await seedUser(h, { email: 'owner@acme.test' });
  await addMember(h, user.id, acme.id, 'owner');
  owner = await login(h, user.email);
  const beta = await seedTenant(h, 'beta');
  betaId = beta.id;
  const outsider = await seedUser(h, { email: 'owner@beta.test' });
  await addMember(h, outsider.id, beta.id, 'owner');
  betaOwner = await login(h, outsider.email);
});

const enc = (text: string) => new TextEncoder().encode(text);
const id = (res: { body: Record<string, unknown> }) => String(res.body['id']);

async function lesson(client = owner, slug = 'acme'): Promise<string> {
  const base = `/api/v2/t/${slug}`;
  const course = await client.post(`${base}/courses`, { title: 'Course' });
  const module = await client.post(`${base}/courseModules`, { course_id: id(course), title: 'M' });
  const created = await client.post(`${base}/courseLessons`, { module_id: id(module), title: 'L' });
  expect(created.status).toBe(201);
  return id(created);
}

/** A plain HTTP call to a signed link: no cookie, no Origin, no CSRF header, no API key. */
async function call(
  method: string,
  url: string,
  body?: Uint8Array | string,
  headers: Record<string, string> = {},
) {
  const res = await app.request(
    url,
    {
      method,
      headers: {
        ...(body === undefined
          ? {}
          : {
              'content-length': String(
                typeof body === 'string' ? enc(body).byteLength : body.byteLength,
              ),
            }),
        ...headers,
      },
      body: body as BodyInit | undefined,
    },
    h.env,
  );
  const text = await res.text();
  return {
    status: res.status,
    body: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

const partUrl = (link: { upload_url_template: string }, part: number) =>
  link.upload_url_template.replace('{part}', String(part));

/** Sends every part of `bytes` and completes. */
async function send(link: CourseVideoUploadUrl | CourseFileUploadUrl, bytes: Uint8Array) {
  const parts: unknown[] = [];
  for (let part = 1; part <= link.parts; part += 1) {
    const chunk = bytes.subarray((part - 1) * link.part_size, part * link.part_size);
    const sent = await call('PUT', partUrl(link, part), chunk);
    expect(sent.status).toBe(200);
    parts.push(sent.body);
  }
  return call('POST', link.complete_url, JSON.stringify({ parts }), {
    'content-type': 'application/json',
  });
}

/** The token of a link, and a way to rebuild one with other claims and the same signature. */
function tokenOf(link: { complete_url: string }): string {
  return /\/course-uploads\/([^/]+)\/complete$/.exec(link.complete_url)?.[1] ?? '';
}
function forged(token: string, change: (claims: Record<string, unknown>) => void): string {
  const [payload = '', signature = ''] = token.split('.');
  const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as Record<
    string,
    unknown
  >;
  change(claims);
  return `${toBase64Url(enc(JSON.stringify(claims)))}.${signature}`;
}

async function videoLink(size: number, lessonId?: string, filename = 'lezione.mp4') {
  const res = await owner.post(
    `${BASE}/courseLessons/${lessonId ?? (await lesson())}/video/upload-url`,
    {
      filename,
      size,
    },
  );
  expect(res.status).toBe(201);
  return res.body as unknown as CourseVideoUploadUrl;
}

describe('signed upload links: lesson videos', () => {
  it('uploads a video in parts with plain HTTP and queues it like a browser upload', async () => {
    const bytes = new Uint8Array(MEDIA_PART_BYTES + 100);
    bytes.set(SOURCES.mp4());
    const lessonId = await lesson();
    const link = await videoLink(bytes.byteLength, lessonId);
    expect(link).toMatchObject({ part_size: MEDIA_PART_BYTES, parts: 2, replaced_id: null });
    expect(link.upload_url_template).toMatch(
      new RegExp(`^${ORIGIN}/api/course-uploads/[\\w-]+\\.[\\w-]+/parts/\\{part\\}$`),
    );
    expect(link.abort_url).toBe(link.complete_url.replace(/\/complete$/, ''));
    const expires = Date.parse(link.expires_at) - Date.now();
    expect(expires).toBeGreaterThan(23.9 * 3600_000);
    expect(expires).toBeLessThanOrEqual(24 * 3600_000);
    expect(link.curl).toContain(`--data-binary @-`);
    // The example reads the file the agent named (it runs as is from that folder).
    expect(link.curl.split('\n')[0]).toBe(`F='./lezione.mp4'`);
    expect(link.curl).toContain(`${link.complete_url}'`);
    expect(link.curl).toContain(partUrl(link, 0).replace(/0$/, '$i'));
    expect(link.curl).not.toMatch(/amb_|authorization|cookie/i);

    const done = await send(link, bytes);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      id: link.video_id,
      status: 'queued',
      source_container: 'mp4',
      source_size: bytes.byteLength,
    });
    const queued = await h.env.DB.prepare('SELECT tenant_id FROM video_jobs WHERE video_id = ?')
      .bind(link.video_id)
      .first<{ tenant_id: string }>();
    expect(queued?.tenant_id).toBe(acmeId);
    // Audit: the link issue and the upload, by the user who asked; never the token.
    const { results } = await h.env.DB.prepare(
      'SELECT action, actor_user_id, actor_type, details FROM audit_log WHERE target = ? ORDER BY created_at, id',
    )
      .bind(link.video_id)
      .all<{ action: string; actor_user_id: string; actor_type: string; details: string }>();
    expect(results.map((r) => r.action)).toEqual([
      'courses.video_upload_link_issued',
      'courses.video_uploaded',
    ]);
    expect(new Set(results.map((r) => r.actor_user_id)).size).toBe(1);
    expect(JSON.parse(results[1]?.details ?? '{}')).toMatchObject({
      via: 'upload_link',
      container: 'mp4',
    });
    const everything = await h.env.DB.prepare('SELECT details FROM audit_log').all<{
      details: string;
    }>();
    const token = tokenOf(link);
    expect(
      everything.results.some((r) => (r.details ?? '').includes(token.split('.')[1] ?? '?')),
    ).toBe(false);
    expect(
      everything.results.some((r) => (r.details ?? '').includes(token.split('.')[0] ?? '?')),
    ).toBe(false);
  });

  it('refuses what is not a video, like a browser upload, and removes it', async () => {
    const text = SOURCES.text();
    const link = await videoLink(text.byteLength);
    const done = await send(link, text);
    expect(done.status).toBe(415);
    expect(done.body['error']).toBe('unsupported_media_type');
    const video = await owner.get(`${BASE}/courseVideos/${link.video_id}`);
    expect(video.body['deleted_at']).not.toBeNull();
  });

  it('requires Content-Length and the exact size of each part', async () => {
    const link = await videoLink(MEDIA_PART_BYTES + 10);
    const first = new Uint8Array(MEDIA_PART_BYTES);
    // No Content-Length (chunked): refused before reading anything.
    const chunked = await app.request(
      partUrl(link, 1),
      { method: 'PUT', body: first as BodyInit },
      h.env,
    );
    expect(chunked.status).toBe(411);
    expect((await call('PUT', partUrl(link, 1), first.subarray(1))).body).toEqual({
      error: 'wrong_part_size',
      message: `part 1 must have exactly ${String(MEDIA_PART_BYTES)} bytes`,
    });
    expect((await call('PUT', partUrl(link, 2), new Uint8Array(11))).status).toBe(413);
    expect((await call('PUT', partUrl(link, 2), new Uint8Array(9))).status).toBe(400);
    expect((await call('PUT', partUrl(link, 3), new Uint8Array(10))).status).toBe(422);
    expect((await call('PUT', partUrl(link, 0), new Uint8Array(10))).status).toBe(422);
    // A Content-Length that lies about the body is refused too.
    expect(
      (await call('PUT', partUrl(link, 2), new Uint8Array(9), { 'content-length': '10' })).status,
    ).toBe(400);
    expect((await call('PUT', partUrl(link, 2), new Uint8Array(10))).status).toBe(200);
  });

  it('authorizes only its own upload: tampered, other video, other tenant, other key, expired', async () => {
    const a = await videoLink(20);
    const b = await videoLink(20);
    const token = tokenOf(a);
    const at = (t: string) => `${ORIGIN}/api/course-uploads/${t}/parts/1`;
    const bytes = new Uint8Array(20);
    // The claims of another video, another tenant or another size with the signature of A.
    for (const change of [
      (c: Record<string, unknown>) => (c['i'] = b.video_id),
      (c: Record<string, unknown>) => (c['t'] = betaId),
      (c: Record<string, unknown>) => (c['s'] = 30),
      (c: Record<string, unknown>) => (c['e'] = Date.now() + 365 * 86_400_000),
    ]) {
      const res = await call('PUT', at(forged(token, change)), bytes);
      expect(res).toEqual({
        status: 401,
        body: { error: 'upload_link_invalid', message: 'this upload link is not valid' },
      });
    }
    expect((await call('PUT', at(`${token}x`), bytes)).status).toBe(401);
    expect((await call('PUT', at('garbage'), bytes)).status).toBe(401);
    expect((await call('PUT', at(`${token}.extra`), bytes)).status).toBe(401);
    // Signed with another installation key.
    h.env.AUTH_ENCRYPTION_KEY = 'another-installation-key';
    const foreign = await videoLink(20);
    delete h.env.AUTH_ENCRYPTION_KEY;
    expect((await call('PUT', partUrl(foreign, 1), bytes)).status).toBe(401);
    // Expired after 24 hours.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 24 * 3600_000 + 1000);
      expect(await call('PUT', partUrl(a, 1), bytes)).toEqual({
        status: 401,
        body: {
          error: 'upload_link_expired',
          message: 'this upload link expired: ask for a new one',
        },
      });
      expect((await call('DELETE', a.abort_url)).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
    // Untouched, A still works and B was never touched.
    expect((await call('PUT', partUrl(a, 1), bytes)).status).toBe(200);
    expect((await owner.get(`${BASE}/courseVideos/${b.video_id}`)).body['status']).toBe(
      'uploading',
    );
  });

  it('reaches only the workspace it was issued in', async () => {
    const lessonId = await lesson(betaOwner, 'beta');
    const res = await betaOwner.post(`/api/v2/t/beta/courseLessons/${lessonId}/video/upload-url`, {
      filename: 'b.mp4',
      size: SOURCES.mp4().byteLength,
    });
    const link = res.body as unknown as CourseVideoUploadUrl;
    expect((await send(link, SOURCES.mp4())).status).toBe(200);
    expect(tenants.tenant(betaId).op('courses.videos.get', { id: link.video_id }).status).toBe(
      'queued',
    );
    expect(() => tenants.tenant(acmeId).op('courses.videos.get', { id: link.video_id })).toThrow(
      'not_found',
    );
  });

  it('cannot be reused once completed or cancelled', async () => {
    const link = await videoLink(SOURCES.mp4().byteLength);
    const done = await send(link, SOURCES.mp4());
    expect(done.status).toBe(200);
    expect((await call('PUT', partUrl(link, 1), SOURCES.mp4())).status).toBe(409);
    // Whatever the part looks like.
    expect((await call('PUT', partUrl(link, 1), enc('x'))).status).toBe(409);
    expect((await call('DELETE', link.abort_url)).status).toBe(409);
    // Completing again (a lost answer) returns the video as it is, nothing new.
    const again = await call(
      'POST',
      link.complete_url,
      JSON.stringify({ parts: [{ part: 1, etag: 'x' }] }),
      {
        'content-type': 'application/json',
      },
    );
    expect(again.status).toBe(200);
    expect(again.body['status']).toBe('queued');

    const cancelled = await videoLink(10);
    expect(await call('DELETE', cancelled.abort_url)).toEqual({
      status: 200,
      body: { id: cancelled.video_id, deleted: true },
    });
    expect((await call('PUT', partUrl(cancelled, 1), new Uint8Array(10))).status).toBe(404);
    const audit = await h.env.DB.prepare(
      'SELECT details FROM audit_log WHERE action = ? AND target = ?',
    )
      .bind('courses.video_upload_cancelled', cancelled.video_id)
      .first<{ details: string }>();
    expect(JSON.parse(audit?.details ?? '{}')).toEqual({ via: 'upload_link' });
  });

  it('quotes the file name of the shell example', async () => {
    const link = await videoLink(10, undefined, "l'ultima lezione.mp4");
    expect(link.curl.split('\n')[0]).toBe(`F='./l'\\''ultima lezione.mp4'`);
  });

  it('refuses a link for a video above 10 GiB', async () => {
    const res = await owner.post(`${BASE}/courseLessons/${await lesson()}/video/upload-url`, {
      filename: 'huge.mp4',
      size: 10 * 1024 ** 3 + 1,
    });
    expect(res.status).toBe(413);
  });

  it('refuses a malformed completion', async () => {
    const link = await videoLink(10);
    const res = await call('POST', link.complete_url, '{"parts": []}', {
      'content-type': 'application/json',
    });
    expect(res.status).toBe(422);
  });

  it('refuses to complete without every part, and the upload stays open', async () => {
    const bytes = new Uint8Array(MEDIA_PART_BYTES + 100);
    bytes.set(SOURCES.mp4());
    const link = await videoLink(bytes.byteLength);
    const first = await call('PUT', partUrl(link, 1), bytes.subarray(0, MEDIA_PART_BYTES));
    expect(first.status).toBe(200);
    const complete = (parts: unknown[]) =>
      call('POST', link.complete_url, JSON.stringify({ parts }), {
        'content-type': 'application/json',
      });
    // A part that failed in the middle (or was never sent): nothing truncated reaches the lesson.
    expect(await complete([first.body])).toEqual({
      status: 422,
      body: { error: 'incomplete_upload', message: 'send every part from 1 to 2, then complete' },
    });
    expect((await complete([first.body, first.body])).status).toBe(422);
    expect((await complete([first.body, { part: 3, etag: 'x' }])).status).toBe(422);
    expect((await owner.get(`${BASE}/courseVideos/${link.video_id}`)).body['status']).toBe(
      'uploading',
    );
    // The same link takes the missing part, then completes.
    const second = await call('PUT', partUrl(link, 2), bytes.subarray(MEDIA_PART_BYTES));
    expect(second.status).toBe(200);
    const done = await complete([first.body, second.body]);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'queued', source_size: bytes.byteLength });
  });

  it('the curl script completes only when every part was sent', async () => {
    const link = await videoLink(MEDIA_PART_BYTES * 2 + 5);
    expect(link.parts).toBe(3);
    const dir = mkdtempSync(join(tmpdir(), 'upload-link-'));
    // `dd` and `curl` stubbed: each call is logged, the part named by FAIL answers an HTTP error.
    const stubs = [
      'dd() { printf x; }',
      'curl() {',
      '  local url="${*: -1}"',
      `  printf '%s\\n' "$*" >> calls.log`,
      '  case "$url" in',
      '    */parts/"$FAIL") cat > /dev/null; return 22 ;;',
      `    */parts/*) cat > /dev/null; printf '{"part":%s,"etag":"e%s"}' "\${url##*/}" "\${url##*/}" ;;`,
      '    */complete) ;;',
      '  esac',
      '}',
    ].join('\n');
    const run = (fail: string) => {
      rmSync(join(dir, 'calls.log'), { force: true });
      const out = spawnSync('bash', ['-c', `${stubs}\n${link.curl}`], {
        cwd: dir,
        env: { PATH: process.env['PATH'], FAIL: fail },
        encoding: 'utf8',
      });
      const calls = readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n');
      return { stdout: out.stdout, calls };
    };
    try {
      const failed = run('2');
      expect(failed.stdout).toContain('part 2 failed');
      expect(failed.calls.some((line) => line.includes('/complete'))).toBe(false);
      const ok = run('none');
      expect(ok.calls.filter((line) => line.includes('/parts/'))).toHaveLength(3);
      const completed = ok.calls.filter((line) => line.includes('/complete'));
      expect(completed).toHaveLength(1);
      expect(completed[0]).toContain(
        '{"parts":[{"part":1,"etag":"e1"},{"part":2,"etag":"e2"},{"part":3,"etag":"e3"}]}',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('signed upload links: lesson files', () => {
  async function fileLink(body: Record<string, unknown>, lessonId?: string) {
    const res = await owner.post(
      `${BASE}/courseLessons/${lessonId ?? (await lesson())}/files/upload-url`,
      body,
    );
    expect(res.status).toBe(201);
    return res.body as unknown as CourseFileUploadUrl;
  }

  it('uploads a file with the name, role and language of the link', async () => {
    const vtt = enc('WEBVTT\n\n00:00.000 --> 00:01.000\nCiao\n');
    const lessonId = await lesson();
    const link = await fileLink(
      { filename: 'it.vtt', size: vtt.byteLength, role: 'subtitle', locale: 'it' },
      lessonId,
    );
    expect(link.parts).toBe(1);
    const done = await send(link, vtt);
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({
      id: link.file_id,
      lesson_id: lessonId,
      filename: 'it.vtt',
      role: 'subtitle',
      locale: 'it',
      content_type: 'text/vtt; charset=utf-8',
      size: vtt.byteLength,
    });
    const audit = await h.env.DB.prepare(
      'SELECT action, details FROM audit_log WHERE target = ? ORDER BY created_at, id',
    )
      .bind(link.file_id)
      .all<{ action: string; details: string }>();
    expect(audit.results.map((r) => r.action)).toEqual([
      'courses.file_upload_link_issued',
      'courses.file_uploaded',
    ]);
    expect(JSON.parse(audit.results[1]?.details ?? '{}')).toMatchObject({
      via: 'upload_link',
      role: 'subtitle',
    });
    // Completed: no new parts, whatever they look like.
    expect((await call('PUT', partUrl(link, 1), vtt)).status).toBe(409);
    expect((await call('PUT', partUrl(link, 1), enc('x'))).status).toBe(409);
    expect((await call('DELETE', link.abort_url)).status).toBe(409);
  });

  it('checks a track like any upload: not WebVTT is refused and removed', async () => {
    const bytes = enc('1\n00:00:00,000 --> 00:00:01,000\nSRT');
    const link = await fileLink({ filename: 'x.vtt', size: bytes.byteLength, role: 'chapter' });
    const done = await send(link, bytes);
    expect(done.status).toBe(422);
    expect([...files.objects.keys()].some((key) => key.includes(link.file_id))).toBe(false);
  });

  it('refuses to complete a file without every part: nothing truncated reaches the lesson', async () => {
    const bytes = new Uint8Array(MEDIA_PART_BYTES + 10);
    bytes.set(enc('%PDF-1.7 handout'));
    const lessonId = await lesson();
    const link = await fileLink({ filename: 'big.pdf', size: bytes.byteLength }, lessonId);
    const first = await call('PUT', partUrl(link, 1), bytes.subarray(0, MEDIA_PART_BYTES));
    const res = await call('POST', link.complete_url, JSON.stringify({ parts: [first.body] }), {
      'content-type': 'application/json',
    });
    expect(res.status).toBe(422);
    expect(res.body['error']).toBe('incomplete_upload');
    expect((await owner.get(`${BASE}/courseLessons/${lessonId}/files`)).body['data']).toEqual([]);
    expect((await call('PUT', partUrl(link, 2), bytes.subarray(MEDIA_PART_BYTES))).status).toBe(
      200,
    );
  });

  it('refuses a link for a subtitle or chapter track above 2 MB', async () => {
    const lessonId = await lesson();
    const track = await owner.post(`${BASE}/courseLessons/${lessonId}/files/upload-url`, {
      filename: 's.vtt',
      size: COURSE_TRACK_MAX_BYTES + 1,
      role: 'subtitle',
    });
    expect(track.status).toBe(413);
    expect(track.body).toEqual({
      error: 'payload_too_large',
      message: 'chapter and subtitle tracks are at most 2 MB',
    });
    await fileLink({ filename: 's.vtt', size: COURSE_TRACK_MAX_BYTES, role: 'subtitle' }, lessonId);
    await fileLink({ filename: 'a.zip', size: COURSE_TRACK_MAX_BYTES + 1 }, lessonId);
  });

  it('cancels an upload', async () => {
    const link = await fileLink({ filename: 'a.zip', size: 10 });
    expect((await call('PUT', partUrl(link, 1), new Uint8Array(10))).status).toBe(200);
    expect((await call('DELETE', link.abort_url)).status).toBe(200);
    expect((await call('PUT', partUrl(link, 1), new Uint8Array(10))).status).toBe(409);
  });
});

describe('small lesson files in one request', () => {
  const inline = (
    lessonId: string,
    query: string,
    body: Uint8Array | undefined,
    headers: Record<string, string> = {},
  ) =>
    app.request(
      `${ORIGIN}${BASE}/courseLessons/${lessonId}/files/inline?${query}`,
      {
        method: 'POST',
        headers: {
          cookie: [...owner.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
          origin: ORIGIN,
          'x-amable-csrf': '1',
          'content-type': 'application/octet-stream',
          ...headers,
        },
        body: body as BodyInit | undefined,
      },
      h.env,
    );

  it('adds the file with the type read from its bytes', async () => {
    const lessonId = await lesson();
    const pdf = enc('%PDF-1.7 small handout');
    const res = await inline(lessonId, 'filename=handout.pdf&locale=en', pdf);
    expect(res.status).toBe(201);
    const file = (await res.json()) as Record<string, unknown>;
    expect(file).toMatchObject({
      filename: 'handout.pdf',
      content_type: 'application/pdf',
      locale: 'en',
      role: 'attachment',
      size: pdf.byteLength,
    });
    const audit = await h.env.DB.prepare(
      'SELECT details FROM audit_log WHERE action = ? AND target = ?',
    )
      .bind('courses.file_uploaded', String(file['id']))
      .first<{ details: string }>();
    expect(JSON.parse(audit?.details ?? '{}')).toMatchObject({ via: 'inline' });
  });

  it('refuses more than 3 MiB, announced or sent', async () => {
    const lessonId = await lesson();
    const big = sequence(COURSE_FILE_INLINE_MAX_BYTES + 1);
    const announced = await inline(lessonId, 'filename=big.bin', big, {
      'content-length': String(big.byteLength),
    });
    expect(announced.status).toBe(413);
    const sent = await inline(lessonId, 'filename=big.bin', big);
    expect(sent.status).toBe(413);
    const exact = await inline(
      lessonId,
      'filename=max.bin',
      sequence(COURSE_FILE_INLINE_MAX_BYTES),
    );
    expect(exact.status).toBe(201);
    expect((await inline(lessonId, 'filename=empty.bin', new Uint8Array())).status).toBe(400);
  });

  it('checks tracks like any upload', async () => {
    const lessonId = await lesson();
    const bad = await inline(lessonId, 'filename=s.vtt&role=subtitle', enc('not vtt'));
    expect(bad.status).toBe(422);
    const good = await inline(lessonId, 'filename=s.vtt&role=subtitle', enc('WEBVTT\n'));
    expect(good.status).toBe(201);
    expect(((await good.json()) as Record<string, unknown>)['content_type']).toBe(
      'text/vtt; charset=utf-8',
    );
  });

  it('is a raw-body operation for MCP (body_base64)', () => {
    const op = catalog().byId.get('publishing.post_course_lessons_id_files_inline');
    expect(op?.transport).toBe('raw_body');
    expect(op?.bodyContentType).toBe('application/octet-stream');
  });
});
