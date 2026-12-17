import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import {
  EDGE_GATEWAY_PATH,
  EDGE_GATEWAY_RAW_PATH,
  EDGE_GATEWAY_SIGNATURE_HEADER,
} from '@amable/api-types';
import { signWebhook } from '@amable/auth/security';
import type { EmailSendRequest } from '@amable/core';
import type {
  PortalCatalog,
  PortalCourseDetail,
  PortalLessonDetail,
  PortalMe,
} from '@amable/portal';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { clearShortlinkCaches } from '../../../edge/src/shortlinks/redirect';
import { createBindingRateLimiter } from '../../src/auth/rate-limit';
import { handleEdgeGateway } from '../../src/public/gateway';
import type { Env } from '../../src/env';
import { fakeEmailQueue } from '../booking/helpers';
import { fakeEngine } from '../esign/helpers';
import { collectWaits, inspectableTenantDb } from '../forms/helpers';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';

// The edge entry exports its Durable Object class, which needs the Workers runtime.
vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

/**
 * Student portal end to end (spec §5, §4.7): the edge app in front of the
 * real gateway, TenantDb ops, D1 limiter, email queue and R2. Sign-in by
 * magic link, the session cookie, catalog, course and lesson answers
 * (translations, sanitized content, files, tracks, order, signed video), the
 * signed HLS route, files, logout, host resolution and domain removal.
 */

const SECRET = 'portal-gateway-secret';
const HOST = 'learn.acme.test';
const ORIGIN = `https://${HOST}`;
const JOB = '01JZ00000000000000000000J1';
const COVER = '01HXMEDIA00000000000000000.png';
const CSRF = { origin: ORIGIN, 'x-portal-csrf': '1', 'content-type': 'application/json' };

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const paragraph = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks === undefined ? {} : { marks }) }],
});

async function setup(
  options: { status?: 'verified' | 'pending' | 'failed'; enabled?: boolean; dev?: boolean } = {},
) {
  clearShortlinkCaches();
  const h = await createHarness();
  if (options.dev === true) h.env.ENVIRONMENT = 'dev';
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDGE_GATEWAY_SECRET = SECRET;
  const files = fakeR2();
  h.env.FILES = files;
  const emails = fakeEmailQueue();
  h.env.EMAIL_SEND = emails.queue;
  const engine = fakeEngine();
  h.env.ENGINE = engine.namespace;
  const acme = await seedTenant(h, 'acme');
  await h.env.DB.prepare(
    `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES
       ('dom_portal', ?1, ?2, 'portal', ?3, 0),
       ('dom_site', ?1, 'www.acme.test', 'app', 'verified', 0)`,
  )
    .bind(acme.id, HOST, options.status ?? 'verified')
    .run();
  const t = tenants.tenant(acme.id);
  const tid = acme.id;

  // Content: an event with one course for "Student", a course for another tag.
  t.op('pages.createMedia', {
    id: COVER.slice(0, 26),
    r2_key: `tenants/${tid}/media/${COVER}`,
    file: COVER,
    filename: 'cover.png',
    content_type: 'image/png',
    size: 4,
    sha256: 'deadbeef',
  });
  await files.put(`tenants/${tid}/media/${COVER}`, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  const student = t.op('tags.create', { name: 'Student' });
  const vip = t.op('tags.create', { name: 'VIP' });
  const event = t.op('courses.events.create', {
    title: 'Photo school',
    description: 'All about photos',
  });
  const course = t.op('courses.create', {
    title: 'Photography',
    description: 'Learn to shoot',
    event_id: event.id,
    image_file: COVER,
    locale: 'en',
    access: { include: [student.id], exclude: [] },
  });
  const basics = t.op('courses.modules.create', {
    course_id: course.id,
    title: 'Basics',
    lessons_desc: true,
  });
  const advanced = t.op('courses.modules.create', { course_id: course.id, title: 'Advanced' });
  const lesson = (module_id: string, title: string, extra: Record<string, unknown> = {}) =>
    t.op('courses.lessons.create', { module_id, title, ...extra });
  const camera = lesson(basics.id, 'Camera', {
    description: 'The body',
    content: doc(
      paragraph('Hello <b>', [{ type: 'bold' }]),
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Settings' }] },
      paragraph('docs', [
        { type: 'link', attrs: { href: 'https://example.test/x', target: '_blank' } },
      ]),
    ),
  });
  const light = lesson(basics.id, 'Light');
  const draft = lesson(basics.id, 'Draft');
  const composition = lesson(advanced.id, 'Composition');
  for (const l of [camera, light, composition]) t.op('courses.lessons.publish', { id: l.id });
  t.op('courses.publish', { id: course.id });
  const secret = t.op('courses.create', {
    title: 'Secret',
    access: { include: [vip.id], exclude: [] },
  });
  const secretModule = t.op('courses.modules.create', { course_id: secret.id, title: 'Hidden' });
  const secretLesson = lesson(secretModule.id, 'Hidden lesson');
  t.op('courses.lessons.publish', { id: secretLesson.id });
  t.op('courses.publish', { id: secret.id });

  // Italian texts for the event, the course and the first lesson.
  const put = (entity_kind: string, entity_id: string, data: Record<string, unknown>) =>
    t.op('courses.translations.put', { entity_kind, entity_id, locale: 'it', data });
  put('event', event.id, { title: 'Scuola di fotografia' });
  put('course', course.id, { title: 'Fotografia' });
  put('lesson', camera.id, { title: 'Fotocamera', content: doc(paragraph('Ciao')) });

  // Files: an attachment for everyone, one only in Spanish, Italian subtitles; a hidden one.
  const now = Date.now();
  const file = (
    id: string,
    lessonId: string,
    role: string,
    locale: string | null,
    filename: string,
    type: string,
  ) => {
    const key = `tenants/${tid}/courses/files/${id}.${filename.split('.').pop() ?? 'bin'}`;
    t.db.run(
      `INSERT INTO course_lesson_files (id, lesson_id, role, locale, r2_key, filename, content_type, size, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 5, 0, ?, ?)`,
      id,
      lessonId,
      role,
      locale,
      key,
      filename,
      type,
      now,
      now,
    );
    return files.put(key, 'bytes');
  };
  const PDF = '01JZ00000000000000000000F1';
  const ES = '01JZ00000000000000000000F2';
  const VTT = '01JZ00000000000000000000F3';
  const HIDDEN = '01JZ00000000000000000000F4';
  await file(PDF, camera.id, 'attachment', null, 'notes.pdf', 'application/pdf');
  await file(ES, camera.id, 'attachment', 'es', 'notas.pdf', 'application/pdf');
  await file(VTT, camera.id, 'subtitle', 'it', 'it.vtt', 'text/vtt; charset=utf-8');
  await file(HIDDEN, secretLesson.id, 'attachment', null, 'secret.pdf', 'application/pdf');

  // A processed video on the first lesson, one still processing on the last.
  const VIDEO = '01JZ00000000000000000000V1';
  const video = (id: string, lessonId: string, status: string, ready: boolean) =>
    t.db.run(
      `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size, duration_s, width, height,
         hls_prefix, poster_file, job_id, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, 'clip.mp4', 10, ?, 1280, 720, ?, ?, ?, ?, ?)`,
      id,
      lessonId,
      status,
      `tenants/${tid}/courses/videos/${id}/source.mp4`,
      ready ? 12.5 : null,
      ready ? `hls/${JOB}` : null,
      ready ? 'poster.jpg' : null,
      JOB,
      now,
      now,
    );
  video(VIDEO, camera.id, 'ready', true);
  video('01JZ00000000000000000000V2', composition.id, 'processing', false);
  const hls = `tenants/${tid}/courses/videos/${VIDEO}/hls/${JOB}`;
  await files.put(`${hls}/master.m3u8`, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720p.m3u8\n');
  await files.put(`${hls}/720p.m3u8`, '#EXTM3U\n#EXTINF:6.0,\n720p_00000.ts\n#EXT-X-ENDLIST\n');
  await files.put(`${hls}/720p_00000.ts`, 'segment-bytes');
  await files.put(`${hls}/poster.jpg`, 'jpeg');
  await files.put(`tenants/${tid}/courses/videos/${VIDEO}/source.mp4`, 'original');

  const ada = t.op('contacts.create', {
    given_name: 'Ada',
    emails: [{ email: 'ada@example.test' }],
    tag_ids: [student.id],
  });
  t.op('portal.settings.update', {
    enabled: options.enabled ?? true,
    title: 'Acme Learn',
    primary_color: '#0055AA',
    use_workspace_logo: true,
    password_login: true,
    completion_threshold: 0.9,
    turnstile: false,
  });

  const waits = collectWaits();
  const edgeEnv = {
    ...(options.dev === true ? { ENVIRONMENT: 'dev' } : {}),
    EDGE_GATEWAY_SECRET: SECRET,
    // The edge reads the HLS files; its public copies stay out of the shared bucket.
    FILES: {
      get: (key: string, o?: { range?: { offset: number; length: number } }) =>
        key.startsWith('tenants/') ? files.get(key, o) : Promise.resolve(null),
      head: (key: string) => files.head(key),
      put: () => Promise.resolve(null),
      list: () => Promise.resolve({ objects: [], truncated: false }),
      delete: () => Promise.resolve(),
    } as unknown as R2Bucket,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
    } as unknown as Fetcher,
  } as EdgeEnv;
  let cookie: string | null = null;
  const edge = async (path: string, init: RequestInit = {}, host = HOST) => {
    const headers = new Headers(init.headers);
    if (cookie !== null && !headers.has('cookie')) headers.set('cookie', `__Host-psid=${cookie}`);
    if (!headers.has('accept-language')) headers.set('accept-language', 'it-IT,it;q=0.9,en;q=0.5');
    const res = await edgeApp.request(
      `https://${host}${path}`,
      { ...init, headers },
      edgeEnv,
      waits.ctx,
    );
    const set = res.headers.get('set-cookie');
    if (set !== null) cookie = /^__Host-psid=([^;]*)/.exec(set)?.[1] || null;
    return res;
  };
  const getJson = async <T>(path: string): Promise<T> => {
    const res = await edge(path);
    expect(res.status, `${path}: ${await res.clone().text()}`).toBe(200);
    return (await res.json()) as T;
  };

  /** Magic link → consume: the session lands in the cookie. */
  const signIn = async (email = 'ada@example.test') => {
    const asked = await edge('/portal/api/auth/link', {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ email }),
    });
    expect(await asked.json()).toEqual({ ok: true });
    await waits.flush();
    const message = emails.messages.at(-1) as EmailSendRequest | undefined;
    const token = /accesso#token=([A-Za-z0-9_-]{43})/.exec(
      JSON.stringify(message?.content.body ?? {}),
    )?.[1];
    if (token === undefined) throw new Error('no link in the email');
    const consumed = await edge('/portal/api/auth/consume', {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ token }),
    });
    return { consumed, token, link: JSON.stringify(message?.content.body ?? {}) };
  };

  return {
    h,
    t,
    tid,
    files,
    emails,
    kicks: engine.kicks,
    waits,
    edge,
    getJson,
    signIn,
    setCookie: (value: string | null) => (cookie = value),
    cookie: () => cookie,
    ids: {
      event,
      course,
      basics,
      advanced,
      camera,
      light,
      draft,
      composition,
      secret,
      secretLesson,
      ada,
      PDF,
      ES,
      VTT,
      HIDDEN,
      VIDEO,
    },
  };
}

describe('portal sign-in through the edge', () => {
  it('magic link to the stored portal hostname, cookie from the internal header, token never in JSON', async () => {
    const w = await setup();
    const { consumed, link, token } = await w.signIn();
    expect(link).toContain(`https://${HOST}/accesso#token=${token}`);
    expect(consumed.status).toBe(200);
    const cookie = consumed.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(
      /^__Host-psid=[A-Za-z0-9_-]{43}; Max-Age=\d+; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
    );
    const body = await consumed.text();
    expect(JSON.parse(body)).toEqual({ ok: true, bound: true });
    expect(body).not.toContain(w.cookie() ?? 'x');
    expect(consumed.headers.get('x-amable-portal-session')).toBeNull();
    // Only the hash is stored.
    const stored = w.t.db.all<{ token_hash: string }>(`SELECT token_hash FROM portal_sessions`);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0]?.token_hash).not.toBe(w.cookie());

    const me = await w.getJson<PortalMe>('/portal/api/me');
    expect(me).toMatchObject({
      email: 'ada@example.test',
      first_name: 'Ada',
      locale: 'it',
      has_password: false,
      current_password_required: false,
    });
    // The language follows the browser until the student picks one.
    const english = await w.edge('/portal/api/me', { headers: { 'accept-language': 'en-GB' } });
    expect(((await english.json()) as PortalMe).locale).toBe('en');
  });

  it('refuses changes without the CSRF header and ends the session on logout', async () => {
    const w = await setup();
    await w.signIn();
    const session = w.cookie();
    const noHeader = await w.edge('/portal/api/auth/logout', {
      method: 'POST',
      headers: { origin: ORIGIN },
    });
    expect(noHeader.status).toBe(403);
    const out = await w.edge('/portal/api/auth/logout', { method: 'POST', headers: CSRF });
    expect(out.status).toBe(200);
    expect(w.cookie()).toBeNull();
    w.setCookie(session);
    const after = await w.edge('/portal/api/me');
    expect(after.status).toBe(401);
    expect(after.headers.get('set-cookie')).toContain('Max-Age=0');
  });
});

describe('portal contents', () => {
  it('catalog: visible events and courses only, translated, with covers and lesson counts', async () => {
    const w = await setup();
    await w.signIn();
    const catalog = await w.getJson<PortalCatalog>('/portal/api/catalog');
    expect(catalog).toEqual({
      locale: 'it',
      events: [
        {
          id: w.ids.event.id,
          title: 'Scuola di fotografia',
          description: 'All about photos',
          image: null,
          courses: [
            {
              id: w.ids.course.id,
              title: 'Fotografia',
              description: 'Learn to shoot',
              image: `/m/acme/${COVER}`,
              lessons: 3,
              percent: 0,
            },
          ],
        },
      ],
      courses: [],
    });
  });

  it('course: modules and lessons in the order shown (lessons_desc), durations, hidden ones are 404', async () => {
    const w = await setup();
    await w.signIn();
    const course = await w.getJson<PortalCourseDetail>(`/portal/api/courses/${w.ids.course.id}`);
    expect(course.title).toBe('Fotografia');
    expect(course.event).toEqual({ id: w.ids.event.id, title: 'Scuola di fotografia' });
    expect(course.modules.map((m) => [m.title, m.lessons.map((l) => l.title)])).toEqual([
      ['Basics', ['Light', 'Fotocamera']],
      ['Advanced', ['Composition']],
    ]);
    expect(course.modules[0]?.lessons[1]).toMatchObject({ duration_s: 12.5, video: true });
    expect(course.modules[1]?.lessons[0]).toMatchObject({ duration_s: null, video: false });
    expect((await w.edge(`/portal/api/courses/${w.ids.secret.id}`)).status).toBe(404);
    expect((await w.edge(`/portal/api/lessons/${w.ids.secretLesson.id}`)).status).toBe(404);
    expect((await w.edge(`/portal/api/lessons/${w.ids.draft.id}`)).status).toBe(404);
  });

  it('lesson: sanitized translated content, files for the language, tracks, neighbours and a signed video', async () => {
    const w = await setup();
    await w.signIn();
    const lesson = await w.getJson<PortalLessonDetail>(`/portal/api/lessons/${w.ids.camera.id}`);
    expect(lesson).toMatchObject({
      locale: 'it',
      title: 'Fotocamera',
      description: 'The body',
      content_html: '<p>Ciao</p>',
      course: { id: w.ids.course.id, title: 'Fotografia' },
      module: { id: w.ids.basics.id, title: 'Basics' },
      prev: { id: w.ids.light.id, title: 'Light' },
      next: { id: w.ids.composition.id, title: 'Composition' },
    });
    expect(lesson.attachments.map((a) => [a.filename, a.url])).toEqual([
      ['notes.pdf', `/portal/api/files/${w.ids.PDF}`],
    ]);
    expect(lesson.tracks).toEqual([
      { id: w.ids.VTT, kind: 'subtitles', locale: 'it', url: `/portal/api/files/${w.ids.VTT}` },
    ]);
    const video = lesson.video;
    if (video?.status !== 'ready') throw new Error('expected a ready video');
    expect(video).toMatchObject({ id: w.ids.VIDEO, duration_s: 12.5, width: 1280, height: 720 });
    expect(video.master).toMatch(
      new RegExp(`^/v/${w.ids.VIDEO}/master\\.m3u8\\?p=${JOB}&e=\\d+&s=[A-Za-z0-9_-]{43}$`),
    );
    expect(video.poster).toBe(video.master.replace('master.m3u8', 'poster.jpg'));
    expect(video.expires_at - Math.floor(Date.now() / 1000)).toBeGreaterThan(7000);

    // The base text in English, with the HTML of the stored document.
    const english = await w.edge(`/portal/api/lessons/${w.ids.camera.id}`, {
      headers: { 'accept-language': 'en' },
    });
    const base = (await english.json()) as PortalLessonDetail;
    expect(base.title).toBe('Camera');
    expect(base.content_html).toBe(
      '<p><strong>Hello &lt;b&gt;</strong></p><h2>Settings</h2><p><a href="https://example.test/x" target="_blank" rel="noopener noreferrer">docs</a></p>',
    );
    const processing = await w.getJson<PortalLessonDetail>(
      `/portal/api/lessons/${w.ids.composition.id}`,
    );
    expect(processing.video).toEqual({ status: 'processing' });
    expect(processing.next).toBeNull();
  });

  it('signed HLS: playlists and segments with this session only, never the original', async () => {
    const w = await setup();
    await w.signIn();
    const lesson = await w.getJson<PortalLessonDetail>(`/portal/api/lessons/${w.ids.camera.id}`);
    if (lesson.video?.status !== 'ready') throw new Error('expected a ready video');
    const master = lesson.video.master;
    const query = master.slice(master.indexOf('?') + 1);
    const playlist = await w.edge(master);
    expect(playlist.status).toBe(200);
    expect(await playlist.text()).toBe(
      `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720p.m3u8?${query}\n`,
    );
    const rendition = await w.edge(`/v/${w.ids.VIDEO}/720p.m3u8?${query}`);
    expect(await rendition.text()).toContain(`720p_00000.ts?${query}`);
    const segment = await w.edge(`/v/${w.ids.VIDEO}/720p_00000.ts?${query}`, {
      headers: { range: 'bytes=0-6' },
    });
    expect(segment.status).toBe(206);
    expect(await segment.text()).toBe('segment');
    expect((await w.edge(lesson.video.poster ?? '')).status).toBe(200);
    expect((await w.edge(`/v/${w.ids.VIDEO}/source.mp4?${query}`)).status).toBe(404);

    // Another browser (no cookie, or another session of the same student): refused.
    const session = w.cookie();
    w.setCookie(null);
    expect((await w.edge(master)).status).toBe(403);
    await w.signIn();
    expect(w.cookie()).not.toBe(session);
    expect((await w.edge(master)).status).toBe(403);
  });

  it('native HLS fallback (old iPhones): only when the app asks, URLs without the cookie for 1 hour', async () => {
    const w = await setup();
    await w.signIn();
    const path = `/portal/api/lessons/${w.ids.camera.id}`;
    const ready = (lesson: PortalLessonDetail) => {
      if (lesson.video?.status !== 'ready') throw new Error('expected a ready video');
      return lesson.video;
    };
    const plain = ready(await w.getJson<PortalLessonDetail>(path));
    expect(plain.master).not.toContain('n=1');
    for (const ask of ['?hls=other', '?hls=NATIVE', '?native=1']) {
      expect(ready(await w.getJson<PortalLessonDetail>(`${path}${ask}`)).master, ask).not.toContain(
        'n=1',
      );
    }
    const native = ready(await w.getJson<PortalLessonDetail>(`${path}?hls=native`));
    expect(native.master).toMatch(
      new RegExp(`^/v/${w.ids.VIDEO}/master\\.m3u8\\?p=${JOB}&e=\\d+&n=1&s=[A-Za-z0-9_-]{43}$`),
    );
    expect(native.poster).toBe(native.master.replace('master.m3u8', 'poster.jpg'));
    const ttl = native.expires_at - Math.floor(Date.now() / 1000);
    expect(ttl).toBeGreaterThan(3500);
    expect(ttl).toBeLessThanOrEqual(3600);

    // They play without the cookie; the cookie URLs still need it.
    const query = native.master.slice(native.master.indexOf('?') + 1);
    w.setCookie(null);
    expect((await w.edge(native.master)).status).toBe(200);
    const rendition = await w.edge(`/v/${w.ids.VIDEO}/720p.m3u8?${query}`);
    expect(await rendition.text()).toContain(`720p_00000.ts?${query}`);
    const segment = await w.edge(`/v/${w.ids.VIDEO}/720p_00000.ts?${query}`);
    expect(await segment.text()).toBe('segment-bytes');
    expect((await w.edge(`/v/${w.ids.VIDEO}/source.mp4?${query}`)).status).toBe(404);
    expect((await w.edge(plain.master)).status).toBe(403);
    // Without a session the lesson itself (and so new URLs) is refused.
    expect((await w.edge(`${path}?hls=native`)).status).toBe(401);
  });

  it('files: only of a visible lesson and live, with the download headers', async () => {
    const w = await setup();
    await w.signIn();
    const pdf = await w.edge(`/portal/api/files/${w.ids.PDF}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-disposition')).toContain('filename="notes.pdf"');
    expect(pdf.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pdf.headers.get('cache-control')).toBe('private, no-store');
    expect(await pdf.text()).toBe('bytes');
    // The Range of the browser reaches R2 through the core (resumed downloads, players).
    const part = await w.edge(`/portal/api/files/${w.ids.PDF}`, {
      headers: { range: 'bytes=1-3' },
    });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 1-3/5');
    expect(await part.text()).toBe('yte');
    // Resuming: the ETag reaches the browser, its If-Range reaches R2's answer through the core.
    const etag = pdf.headers.get('etag') ?? '';
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect([part.headers.get('etag'), part.headers.get('content-length')]).toEqual([etag, '3']);
    expect(part.headers.get('content-disposition')).toContain('filename="notes.pdf"');
    const resumed = await w.edge(`/portal/api/files/${w.ids.PDF}`, {
      headers: { range: 'bytes=2-', 'if-range': etag },
    });
    expect([resumed.status, await resumed.text()]).toEqual([206, 'tes']);
    const changed = await w.edge(`/portal/api/files/${w.ids.PDF}`, {
      headers: { range: 'bytes=2-', 'if-range': '"older"' },
    });
    expect([changed.status, await changed.text()]).toEqual([200, 'bytes']);
    const past = await w.edge(`/portal/api/files/${w.ids.PDF}`, {
      headers: { range: 'bytes=5-' },
    });
    expect([past.status, past.headers.get('content-range')]).toEqual([416, 'bytes */5']);
    const vtt = await w.edge(`/portal/api/files/${w.ids.VTT}`);
    expect(vtt.headers.get('content-security-policy')).toContain('sandbox');
    expect((await w.edge(`/portal/api/files/${w.ids.HIDDEN}`)).status).toBe(404);
    w.t.db.run(`UPDATE course_lesson_files SET deleted_at = 1 WHERE id = ?`, w.ids.PDF);
    expect((await w.edge(`/portal/api/files/${w.ids.PDF}`)).status).toBe(404);
    w.setCookie(null);
    expect((await w.edge(`/portal/api/files/${w.ids.VTT}`)).status).toBe(401);
  });

  it('a contact that lost access gets 403 on the catalog and 404 on what it saw', async () => {
    const w = await setup();
    await w.signIn();
    const tag = w.t.db.all<{ id: string }>(`SELECT id FROM crm_tags WHERE name = 'Student'`)[0];
    w.t.db.run(`DELETE FROM crm_contact_tags WHERE tag_id = ?`, tag?.id ?? '');
    expect((await w.edge('/portal/api/me')).status).toBe(403);
    expect((await w.edge('/portal/api/catalog')).status).toBe(403);
    expect((await w.edge(`/portal/api/lessons/${w.ids.camera.id}`)).status).toBe(404);
  });
});

describe('portal progress', () => {
  const post = (body: unknown) => ({
    method: 'POST',
    headers: CSRF,
    body: JSON.stringify(body),
  });

  it('ticks and completions need the CSRF header, answer the state and wake the engine', async () => {
    const w = await setup();
    await w.signIn();
    const url = `/portal/api/lessons/${w.ids.camera.id}/progress`;
    const tick = {
      video_id: w.ids.VIDEO,
      position_s: 11,
      watched_delta_s: 11,
      duration_s: 12.5,
      reason: 'pause',
    };
    const refused = [
      { origin: ORIGIN, 'content-type': 'application/json' },
      { ...CSRF, origin: 'https://elsewhere.test' },
    ];
    for (const headers of refused) {
      const res = await w.edge(url, { method: 'POST', headers, body: JSON.stringify(tick) });
      expect(res.status).toBe(403);
    }
    expect(w.t.db.all(`SELECT 1 FROM course_progress`)).toEqual([]);

    const res = await w.edge(url, post(tick));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({
      completed: false,
      last_position_s: 11,
      watched_s: 11,
      course_percent: 0,
      course_completed: false,
    });
    await w.waits.flush();
    expect(w.kicks).toEqual([w.tid]);
    const lesson = await w.getJson<PortalLessonDetail>(`/portal/api/lessons/${w.ids.camera.id}`);
    expect(lesson.progress).toEqual({
      last_position_s: 11,
      watched_s: 11,
      completed: false,
      resume_s: 11,
    });

    // Bodies are checked (422), only the video of the lesson counts, only POST exists.
    expect((await w.edge(url, post({ ...tick, reason: 'seek' }))).status).toBe(422);
    expect((await w.edge(url, post({ ...tick, extra: 1 }))).status).toBe(422);
    expect((await w.edge(url, post({ ...tick, video_id: JOB }))).status).toBe(422);
    expect((await w.edge(url)).status).toBe(404);

    const done = await w.edge(
      `/portal/api/lessons/${w.ids.light.id}/complete`,
      post({ completed: true }),
    );
    expect(await done.json()).toEqual({
      completed: true,
      last_position_s: 0,
      watched_s: 0,
      course_percent: 33,
      course_completed: false,
    });
    const catalog = await w.getJson<PortalCatalog>('/portal/api/catalog');
    expect(catalog.events[0]?.courses[0]?.percent).toBe(33);
    // A lesson the student does not see; no session.
    const hidden = await w.edge(
      `/portal/api/lessons/${w.ids.secretLesson.id}/complete`,
      post({ completed: true }),
    );
    expect(hidden.status).toBe(403);
    w.setCookie(null);
    expect((await w.edge(url, post(tick))).status).toBe(401);
  });

  it('allows 120 calls a minute per contact, then a neutral 429 that writes nothing', async () => {
    const w = await setup();
    await w.signIn();
    const url = `/portal/api/lessons/${w.ids.light.id}/complete`;
    for (let i = 0; i < 120; i += 1) {
      expect((await w.edge(url, post({ completed: false }))).status).toBe(200);
    }
    const limited = await w.edge(url, post({ completed: true }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      error: 'rate_limited',
      message: 'too many requests, try again later',
    });
    expect(w.t.db.all(`SELECT 1 FROM course_progress`)).toEqual([]);
  });
});

describe('portal read limit (L2)', () => {
  const READS = (w: Awaited<ReturnType<typeof setup>>) => [
    '/portal/api/me',
    '/portal/api/catalog',
    `/portal/api/courses/${w.ids.course.id}`,
    `/portal/api/lessons/${w.ids.camera.id}`,
    `/portal/api/files/${w.ids.PDF}`,
  ];

  it('allows 120 reads a minute per session over all the read ops, then a neutral 429 with retry-after', async () => {
    const w = await setup();
    await w.signIn();
    const reads = READS(w);
    for (let i = 0; i < 120; i += 1) {
      const path = reads[i % reads.length] ?? '';
      expect((await w.edge(path)).status, `${String(i)} ${path}`).toBe(200);
    }
    for (const path of reads) {
      const res = await w.edge(path);
      expect(res.status, path).toBe(429);
      const retry = Number(res.headers.get('retry-after'));
      expect(retry, path).toBeGreaterThanOrEqual(1);
      expect(retry, path).toBeLessThanOrEqual(60);
      expect(await res.json(), path).toEqual({
        error: 'rate_limited',
        message: 'too many requests, try again later',
      });
    }
    // Progress keeps its own limit; another session (same student) its own budget.
    const first = w.cookie();
    const complete = await w.edge(`/portal/api/lessons/${w.ids.light.id}/complete`, {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ completed: false }),
    });
    expect(complete.status).toBe(200);
    w.setCookie(null);
    await w.signIn();
    expect(w.cookie()).not.toBe(first);
    expect((await w.edge('/portal/api/me')).status).toBe(200);
    // A minute later the first session reads again.
    w.setCookie(first);
    expect((await w.edge('/portal/api/me')).status).toBe(429);
    w.h.clock.advance(60_000);
    expect((await w.edge('/portal/api/me')).status).toBe(200);
  });

  it('a request without a cookie is a 401 before the limit; a well-formed unknown token counts once', async () => {
    const w = await setup();
    w.setCookie(null);
    expect((await w.edge('/portal/api/me')).status).toBe(401);
    w.setCookie('x'.repeat(43));
    expect((await w.edge('/portal/api/catalog')).status).toBe(401);
    const rows = await w.h.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'portal_read:%'`,
    ).first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });

  it('uses the RL_PORTAL binding when there is one: a key per session, no D1 counter', async () => {
    const w = await setup();
    await w.signIn();
    const keys: string[] = [];
    let allow = true;
    const binding = {
      limit: ({ key }: { key: string }) => {
        keys.push(key);
        return Promise.resolve({ success: allow });
      },
    } as unknown as RateLimit;
    w.h.services.portalLimiter = createBindingRateLimiter(binding, w.h.services.limiter);
    expect((await w.edge('/portal/api/me')).status).toBe(200);
    expect((await w.edge(`/portal/api/lessons/${w.ids.camera.id}`)).status).toBe(200);
    const hash = createHash('sha256')
      .update(w.cookie() ?? '')
      .digest('hex');
    expect(keys).toEqual([`portal_read:${w.tid}:${hash}`, `portal_read:${w.tid}:${hash}`]);
    allow = false;
    const limited = await w.edge('/portal/api/catalog');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    const rows = await w.h.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'portal_read:%'`,
    ).first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });
});

describe('portal host and shell', () => {
  it('serves the page with the config of the core on the verified portal host', async () => {
    const w = await setup();
    const page = await w.edge('/accesso');
    expect(page.status).toBe(200);
    const html = await page.text();
    const config = JSON.parse(
      /id="amable-portal-config">(.*?)<\/script>/s.exec(html)?.[1] ?? '{}',
    ) as Record<string, unknown>;
    const base = { name: 'Acme Learn', welcome: null };
    expect(config).toEqual({
      name: 'Acme Learn',
      welcome: null,
      texts: { en: base, it: base, es: base },
      color: '#0055aa',
      logo: false,
      locale: 'it',
      locales: ['en', 'it', 'es'],
      password_login: true,
      turnstile_sitekey: null,
      base: '',
    });
    expect(html).toContain(':root{--portal-primary:#0055aa}');
    expect((await w.edge('/portal/assets/logo')).status).toBe(404);
    // The covers: the workspace's own public media, nothing of another slug.
    const cover = await w.edge(`/m/acme/${COVER}`);
    expect(cover.status).toBe(200);
    expect(cover.headers.get('content-type')).toBe('image/png');
    expect((await w.edge(`/m/other/${COVER}`)).status).toBe(404);
  });

  it('gives the title and welcome text in the page language, each falling back to the base', async () => {
    const w = await setup();
    const settings = w.t.op('portal.settings.get', {});
    w.t.op('portal.settings.update', {
      ...settings,
      welcome: 'Benvenuti',
      translations: { en: { title: 'Acme Academy', welcome: 'Welcome' }, es: { welcome: 'Hola' } },
    });
    const shell = async (language: string) => {
      const html = await (await w.edge('/', { headers: { 'accept-language': language } })).text();
      const config = JSON.parse(
        /id="amable-portal-config">(.*?)<\/script>/s.exec(html)?.[1] ?? '{}',
      ) as Record<string, unknown>;
      return { html, config };
    };
    const italian = await shell('it-IT');
    expect(italian.config).toMatchObject({
      locale: 'it',
      name: 'Acme Learn',
      welcome: 'Benvenuti',
      texts: {
        it: { name: 'Acme Learn', welcome: 'Benvenuti' },
        en: { name: 'Acme Academy', welcome: 'Welcome' },
        es: { name: 'Acme Learn', welcome: 'Hola' },
      },
    });
    expect(italian.html).toContain('<title>Acme Learn</title>');
    const english = await shell('en-GB,en;q=0.9');
    expect(english.config).toMatchObject({
      locale: 'en',
      name: 'Acme Academy',
      welcome: 'Welcome',
    });
    expect(english.html).toContain('<title>Acme Academy</title>');
    expect(english.html).toContain('<html lang="en">');
    expect((await shell('es')).config).toMatchObject({ name: 'Acme Learn', welcome: 'Hola' });
    // Without any title: the workspace name in every language.
    w.t.op('portal.settings.update', { ...settings, title: null, translations: {} });
    const none = await shell('en');
    expect(none.config['name']).toBe('Tenant acme');
    expect(
      Object.values(none.config['texts'] as object).map((x) => (x as { name: string }).name),
    ).toEqual(['Tenant acme', 'Tenant acme', 'Tenant acme']);
  });

  it('a portal verified once stays an isolated host when a later check fails', async () => {
    const failed = await setup({ status: 'failed' });
    // Never verified: not a portal host.
    expect((await failed.edge('/portal/assets/app.js')).status).toBe(404);
    // Verified before (`verified_at` survives a failed check): sessions may exist there, so the
    // edge keeps the host to the portal routes; the portal itself is unavailable until verified.
    await failed.h.env.DB.prepare(
      `UPDATE domains SET verified_at = 1 WHERE id = 'dom_portal'`,
    ).run();
    clearShortlinkCaches();
    expect((await failed.edge('/portal/assets/app.js')).status).toBe(200);
    const page = await failed.edge('/');
    expect(page.status).toBe(404);
    expect(await page.text()).not.toContain('amable-portal-config');
    expect((await failed.edge('/portal/api/me')).status).toBe(404);
  });

  it('a pending portal is not served at all; a disabled one stays isolated without the app', async () => {
    const pending = await setup({ status: 'pending' });
    // Not a portal host yet: adding a domain alone never takes a hostname over.
    expect((await pending.edge('/portal/assets/app.js')).status).toBe(404);
    expect(await (await pending.edge('/accesso')).text()).not.toContain('amable-portal');
    const asked = await pending.edge('/portal/api/auth/link', {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ email: 'ada@example.test' }),
    });
    expect(asked.status).toBe(404);

    const off = await setup({ enabled: false });
    const page = await off.edge('/');
    expect(page.status).toBe(404);
    expect(await page.text()).not.toContain('amable-portal-config');
    expect((await off.edge('/portal/assets/app.js')).status).toBe(200);
    expect((await off.edge('/f/acme/x')).status).toBe(404);
    const link = await off.edge('/portal/api/auth/link', {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ email: 'ada@example.test' }),
    });
    expect(link.status).toBe(200);
    for (const w of [pending, off]) {
      await w.waits.flush();
      expect(w.emails.messages).toHaveLength(0);
    }
  });

  it('portal ops answer only on a verified portal hostname; other ops never resolve it', async () => {
    const w = await setup();
    const call = async (
      op: string,
      tenant: object,
      raw: boolean,
      env: Env = w.h.env,
      input: Record<string, unknown> = { session: null },
    ) => {
      const body = JSON.stringify({
        nonce: `n-${String(Math.random()).slice(2)}-${String(Date.now())}`,
        op,
        tenant,
        client: {
          ip: null,
          userAgent: null,
          country: null,
          visitorId: null,
          referer: null,
          acceptLanguage: null,
        },
        input: raw ? input : {},
      });
      const res = await handleEdgeGateway(
        new Request(`https://core${raw ? EDGE_GATEWAY_RAW_PATH : EDGE_GATEWAY_PATH}`, {
          method: 'POST',
          headers: { [EDGE_GATEWAY_SIGNATURE_HEADER]: await signWebhook(SECRET, body) },
          body,
        }),
        env,
        w.waits.ctx,
      );
      return {
        status: res.status,
        body: (await res.json()) as { ok: boolean; error?: { code: string } },
      };
    };
    expect((await call('portal.config', { host: HOST }, false)).status).toBe(200);
    expect((await call('portal.me.get', { host: HOST }, true)).body.error?.code).toBe(
      'unauthorized',
    );
    for (const tenant of [{ host: 'www.acme.test' }, { slug: 'acme' }, { host: 'nobody.test' }]) {
      expect((await call('portal.config', tenant, false)).status, JSON.stringify(tenant)).toBe(404);
      expect((await call('portal.me.get', tenant, true)).status, JSON.stringify(tenant)).toBe(404);
    }
    // In dev the slug mirror is accepted.
    const dev = { ...w.h.env, ENVIRONMENT: 'dev' } as Env;
    expect((await call('portal.config', { slug: 'acme' }, false, dev)).status).toBe(200);
    // A base for the URLs is honoured only in dev (the mirror), never on a portal host.
    await w.signIn();
    const lesson = await call('portal.lesson', { host: HOST }, true, w.h.env, {
      session: w.cookie(),
      id: w.ids.camera.id,
      base: '/_portal/acme',
    });
    expect(JSON.stringify(lesson.body)).not.toContain('/_portal/');
    expect(JSON.stringify(lesson.body)).toContain(`"master":"/v/${w.ids.VIDEO}/master.m3u8?`);
    // The generic resolution never takes a portal hostname (forms, pages, bookings…).
    expect((await call('forms.config', { host: HOST }, false)).body.error?.code).toBe('not_found');
    expect((await call('shortlinks.host', { host: HOST }, false)).body).toMatchObject({
      ok: true,
      value: { kind: 'portal', domainId: 'dom_portal' },
    });
  });

  it('dev mirror: the URLs of the answers carry its base; elsewhere the core ignores a base', async () => {
    const w = await setup({ dev: true });
    const MIRROR = '127.0.0.1:8906';
    const mirror = {
      origin: `https://${MIRROR}`,
      'x-portal-csrf': '1',
      'content-type': 'application/json',
    };
    await w.edge(
      '/_portal/acme/portal/api/auth/link',
      { method: 'POST', headers: mirror, body: JSON.stringify({ email: 'ada@example.test' }) },
      MIRROR,
    );
    await w.waits.flush();
    const token = /accesso#token=([A-Za-z0-9_-]{43})/.exec(
      JSON.stringify(w.emails.messages.at(-1)?.content.body ?? {}),
    )?.[1];
    const consumed = await w.edge(
      '/_portal/acme/portal/api/auth/consume',
      { method: 'POST', headers: mirror, body: JSON.stringify({ token }) },
      MIRROR,
    );
    expect(consumed.status).toBe(200);
    const lesson = (await (
      await w.edge(`/_portal/acme/portal/api/lessons/${w.ids.camera.id}`, {}, MIRROR)
    ).json()) as PortalLessonDetail;
    expect(lesson.attachments[0]?.url).toBe(`/_portal/acme/portal/api/files/${w.ids.PDF}`);
    if (lesson.video?.status !== 'ready') throw new Error('expected a ready video');
    expect(lesson.video.master.startsWith(`/_portal/acme/v/${w.ids.VIDEO}/master.m3u8?`)).toBe(
      true,
    );
    expect((await w.edge(lesson.video.master, {}, MIRROR)).status).toBe(200);
    expect((await w.edge(lesson.attachments[0]?.url ?? '', {}, MIRROR)).status).toBe(200);
    const catalog = (await (
      await w.edge('/_portal/acme/portal/api/catalog', {}, MIRROR)
    ).json()) as PortalCatalog;
    expect(catalog.events[0]?.courses[0]?.image).toBe(`/_portal/acme/m/acme/${COVER}`);
  });

  it('removing the portal domain ends every session and pending link', async () => {
    const w = await setup();
    const user = await seedUser(w.h, { email: 'owner@acme.test' });
    await addMember(w.h, user.id, w.tid, 'owner');
    await w.signIn();
    await w.edge('/portal/api/auth/link', {
      method: 'POST',
      headers: CSRF,
      body: JSON.stringify({ email: 'ada@example.test' }),
    });
    await w.waits.flush();
    expect(w.t.db.all(`SELECT 1 FROM portal_tokens WHERE used_at IS NULL`)).toHaveLength(1);
    const owner = await login(w.h, user.email);
    await stepUp(w.h, owner);
    const removed = await owner.delete('/api/v2/t/acme/domains/dom_portal');
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(w.t.db.all(`SELECT 1 FROM portal_sessions WHERE revoked_at IS NULL`)).toHaveLength(0);
    expect(w.t.db.all(`SELECT 1 FROM portal_tokens WHERE used_at IS NULL`)).toHaveLength(0);
    expect(w.t.db.all(`SELECT 1 FROM portal_accounts`)).toHaveLength(1);
  });
});
