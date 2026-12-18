import type { CourseLessonFileImport, CourseOutline, CourseVideoDetail } from '@amable/api-types';
import { ROLES, type Role } from '@amable/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportStart } from '../../src/courses/imports';
import type { Env } from '../../src/env';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';
import { fakeOrigin, sequence, type OriginFile } from './import-helpers';
import { videoTenants } from './video-helpers';

// The real Durable Object over a minimal stand-in of the runtime base.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
  WorkerEntrypoint: class {},
}));
const { CourseImporter } = await import('../../src/courses/importer');

const BASE = '/api/v2/t/acme';
const READERS: readonly Role[] = ['owner', 'admin', 'marketer', 'analyst', 'viewer'];
const WRITERS: readonly Role[] = ['owner', 'admin', 'marketer'];
const files = fakeR2();
const tenants = videoTenants();
const clients = {} as Record<Role, TestClient>;
let other: TestClient;
let h: Harness;
let tenantId: string;

/** `COURSE_IMPORTER` over real `CourseImporter` objects with in-memory storage and alarms. */
function fakeImporters(env: Env) {
  const objects = new Map<
    string,
    {
      importer: InstanceType<typeof CourseImporter>;
      storage: Map<string, unknown>;
      alarm: () => number | null;
    }
  >();
  const starts: string[] = [];
  const objectOf = (name: string) => {
    let entry = objects.get(name);
    if (entry === undefined) {
      const storage = new Map<string, unknown>();
      let alarm: number | null = null;
      const state = {
        storage: {
          get: async (key: string) => structuredClone(storage.get(key)),
          put: async (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
          delete: async (key: string) => storage.delete(key),
          deleteAll: async () => {
            storage.clear();
            alarm = null;
          },
          setAlarm: async (at: number) => void (alarm = at),
          deleteAlarm: async () => void (alarm = null),
        },
        waitUntil: () => undefined,
      };
      const importer = new CourseImporter(state as unknown as DurableObjectState, env);
      const start = importer.start.bind(importer);
      importer.start = async (input) => {
        starts.push(name);
        return start(input);
      };
      entry = { importer, storage, alarm: () => alarm };
      objects.set(name, entry);
    }
    return entry;
  };
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => objectOf(name).importer,
  } as unknown as NonNullable<Env['COURSE_IMPORTER']>;
  return {
    namespace,
    objects,
    starts,
    /** Runs the alarms of every import still running (time passes as needed). */
    async drain(max = 50) {
      for (let i = 0; i < max; i += 1) {
        const busy = [...objects.values()].filter(
          (o) => o.storage.has('job') && o.alarm() !== null,
        );
        if (busy.length === 0) return;
        for (const o of busy) await o.importer.alarm();
      }
      throw new Error('imports still running');
    },
  };
}

let importers: ReturnType<typeof fakeImporters>;
const origin: Record<string, OriginFile> = {};
const server = fakeOrigin(origin);

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = files;
  importers = fakeImporters(h.env);
  h.env.COURSE_IMPORTER = importers.namespace;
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

beforeEach(() => {
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const enc = (text: string) => new TextEncoder().encode(text);
const mp4 = () => {
  const head = new Uint8Array([0, 0, 0, 0x18, ...enc('ftypisom')]);
  const out = new Uint8Array(head.byteLength + 300);
  out.set(head);
  out.set(sequence(300), head.byteLength);
  return out;
};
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

async function auditRows(target: string) {
  const { results } = await h.env.DB.prepare(
    'SELECT action, actor_user_id, details FROM audit_log WHERE target = ? ORDER BY created_at, id',
  )
    .bind(target)
    .all<{ action: string; actor_user_id: string | null; details: string | null }>();
  return results;
}

describe('lesson video import from a URL', () => {
  it('answers at once, downloads in the background, then queues the video like an upload', async () => {
    const url = 'https://media.example.com/corsi/Lezione%201.mp4?X-Amz-Signature=SECRET42';
    origin[url] = { bytes: mp4(), ranges: true, etag: '"a"' };
    const { lessonId, courseId } = await lesson('Import');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, {
      url,
      locale: 'en',
    });
    expect(res.status).toBe(202);
    const started = res.body as unknown as CourseVideoDetail;
    expect(started).toMatchObject({
      lesson_id: lessonId,
      locale: 'en',
      status: 'importing',
      source_filename: 'Lezione 1.mp4',
      source_size: 0,
      progress: null,
      deleted_at: null,
    });
    expect(started).not.toHaveProperty('source_key');
    const outline = await clients.owner.get(`${BASE}/courses/${courseId}/outline`);
    const summary = (outline.body as unknown as CourseOutline).modules[0]?.lessons[0]?.videos;
    expect(summary).toEqual([expect.objectContaining({ id: started.id, status: 'importing' })]);

    await importers.drain();
    const done = await clients.owner.get(`${BASE}/courseVideos/${started.id}`);
    expect(done.body).toMatchObject({
      status: 'queued',
      source_container: 'mp4',
      source_size: mp4().byteLength,
      error: null,
    });
    const queued = await h.env.DB.prepare(
      'SELECT status, tenant_id FROM video_jobs WHERE video_id = ?',
    )
      .bind(started.id)
      .first<{ status: string; tenant_id: string }>();
    expect(queued).toEqual({ status: 'queued', tenant_id: tenantId });
    const rows = await auditRows(started.id);
    expect(rows.map((r) => r.action)).toEqual([
      'courses.video_import_started',
      'courses.video_imported',
    ]);
    // The user who asked, the host only: the signed query string never reaches the audit.
    const owner = await h.env.DB.prepare('SELECT id FROM users WHERE email = ?')
      .bind('owner@acme.test')
      .first<{ id: string }>();
    expect(rows.every((r) => r.actor_user_id === owner?.id)).toBe(true);
    for (const row of rows) {
      expect(row.details).not.toContain('SECRET42');
      expect(row.details).not.toContain('/corsi/');
      expect(JSON.parse(row.details ?? '{}')).toMatchObject({ source_host: 'media.example.com' });
    }
  });

  it('takes the slot like an upload: the pending video of the same language goes to the trash', async () => {
    const url = 'https://media.example.com/slot.mp4';
    origin[url] = { bytes: mp4() };
    const { lessonId } = await lesson('Slot');
    const upload = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/uploads`, {
      filename: 'browser.mp4',
      size: 100,
    });
    const pendingId = String(upload.body['video_id']);
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, {
      url,
      filename: 'from-link.mov',
    });
    expect(res.status).toBe(202);
    expect(res.body['source_filename']).toBe('from-link.mov');
    expect(
      (await clients.owner.get(`${BASE}/courseVideos/${pendingId}`)).body['deleted_at'],
    ).not.toBeNull();
    const started = (await auditRows(id(res))).find(
      (r) => r.action === 'courses.video_import_started',
    );
    expect(JSON.parse(started?.details ?? '{}')).toMatchObject({ replaced_id: pendingId });
    await importers.drain();
    expect((await clients.owner.get(`${BASE}/courseVideos/${id(res)}`)).body['status']).toBe(
      'queued',
    );
  });

  it('names the video and the file generically when the URL path does not end with a file name', async () => {
    const token = 'q8ZbT3xY9kLmN2pR4sV6wA';
    const videoUrl = `https://dl.example.com/download/${token}`;
    const fileUrl = `https://dl.example.com/get/${token}`;
    origin[videoUrl] = { bytes: mp4() };
    origin[fileUrl] = { bytes: enc('%PDF-1.7 handout') };
    const { lessonId } = await lesson('Token path');
    const video = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, {
      url: videoUrl,
    });
    expect(video.body['source_filename']).toBe('video.mp4');
    const file = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
      url: fileUrl,
    });
    expect(file.body['filename']).toBe('file.bin');
    await importers.drain();
    const done = await clients.owner.get(`${BASE}/courseLessonFileImports/${id(file)}`);
    expect(done.body).toMatchObject({
      status: 'done',
      filename: 'file.bin',
      file: { filename: 'file.bin' },
    });
    expect(JSON.stringify(done.body)).not.toContain(token);
    const rows = [...(await auditRows(id(video))), ...(await auditRows(id(file)))];
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) expect(row.details).not.toContain(token);
  });

  it('shows a failed import on the video: in the trash, failed, with the reason', async () => {
    const url = 'https://media.example.com/missing.mp4';
    const { lessonId } = await lesson('Missing');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, { url });
    await importers.drain();
    const video = await clients.owner.get(`${BASE}/courseVideos/${id(res)}`);
    expect(video.body).toMatchObject({
      status: 'failed',
      error: 'Import failed: the server answered 404.',
    });
    expect(video.body['deleted_at']).not.toBeNull();
  });

  it.each([
    ['http://10.1.2.3/v.mp4', 'blocked URL: private address'],
    ['http://169.254.169.254/latest/meta-data/', 'blocked URL: private address'],
    ['http://127.0.0.1:8906/v.mp4', 'blocked URL: port 8906 not allowed'],
    ['http://localhost/v.mp4', 'blocked URL: internal hostname'],
  ])('refuses %s before creating anything', async (url, message) => {
    const { lessonId } = await lesson(`Blocked ${url}`);
    const before = importers.starts.length;
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, { url });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'invalid_url', message });
    expect(importers.starts.length).toBe(before);
    const lessonRes = await clients.owner.get(`${BASE}/courseLessons/${lessonId}`);
    expect(lessonRes.body['videos']).toEqual([]);
  });

  it('refuses other schemes', async () => {
    const { lessonId } = await lesson('Schemes');
    for (const url of [
      'ftp://media.example.com/v.mp4',
      'file:///etc/passwd',
      'gopher://x.example.com/',
    ]) {
      const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, {
        url,
      });
      expect(res.status).toBe(422);
    }
  });

  it('keeps loopback closed outside ENVIRONMENT=dev even with the dev variable', async () => {
    h.env.COURSE_IMPORTS_ALLOW_LOOPBACK = 'true';
    try {
      const { lessonId } = await lesson('Loopback');
      const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, {
        url: 'http://127.0.0.1:8906/v.mp4',
      });
      expect(res.status).toBe(422);
    } finally {
      delete h.env.COURSE_IMPORTS_ALLOW_LOOPBACK;
    }
  });

  it('answers 503 without importers, before creating the video', async () => {
    const { lessonId } = await lesson('No importer');
    delete h.env.COURSE_IMPORTER;
    try {
      const video = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/video/import`, {
        url: 'https://media.example.com/v.mp4',
      });
      expect(video.status).toBe(503);
      expect(video.body['error']).toBe('import_unavailable');
      const file = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
        url: 'https://media.example.com/a.pdf',
      });
      expect(file.status).toBe(503);
      expect((await clients.owner.get(`${BASE}/courseLessons/${lessonId}`)).body['videos']).toEqual(
        [],
      );
    } finally {
      h.env.COURSE_IMPORTER = importers.namespace;
    }
  });

  it('replays a retried request with the same Idempotency-Key: one video, one import', async () => {
    const url = 'https://media.example.com/retry.mp4';
    origin[url] = { bytes: mp4() };
    const { lessonId } = await lesson('Idempotent');
    const before = importers.starts.length;
    const first = await clients.owner.post(
      `${BASE}/courseLessons/${lessonId}/video/import`,
      { url },
      { 'idempotency-key': 'import-retry-1' },
    );
    const again = await clients.owner.post(
      `${BASE}/courseLessons/${lessonId}/video/import`,
      { url },
      { 'idempotency-key': 'import-retry-1' },
    );
    expect(first.status).toBe(202);
    expect(again.status).toBe(202);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(id(again)).toBe(id(first));
    expect(importers.starts.length).toBe(before + 1);
    // The importer itself ignores a second start of the same import.
    const name = importers.starts.at(-1) ?? '';
    const object = importers.objects.get(name);
    const job = object?.storage.get('job') as ImportStart;
    await object?.importer.start({ ...job, url: 'https://other.example.com/x.mp4' });
    expect((object?.storage.get('job') as { url: string }).url).toBe(url);
    await importers.drain();
  });
});

describe('lesson file import from a URL', () => {
  it('imports in the background and reports where it stands', async () => {
    const url = 'https://docs.example.com/handouts/slides.pdf?sig=SECRET77';
    const pdf = enc('%PDF-1.7\n'.padEnd(200, 'x'));
    origin[url] = { bytes: pdf };
    const { lessonId } = await lesson('Files');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
      url,
      locale: 'it',
    });
    expect(res.status).toBe(202);
    const started = res.body as unknown as CourseLessonFileImport;
    expect(started).toMatchObject({
      lesson_id: lessonId,
      status: 'importing',
      source_host: 'docs.example.com',
      filename: 'slides.pdf',
      role: 'attachment',
      locale: 'it',
      received_bytes: 0,
      total_bytes: null,
      error: null,
      file: null,
    });
    expect(JSON.stringify(started)).not.toContain('SECRET77');
    const pending = await clients.viewer.get(`${BASE}/courseLessonFileImports/${started.id}`);
    expect(pending.status).toBe(200);
    expect(pending.body['status']).toBe('importing');

    await importers.drain();
    const done = await clients.viewer.get(`${BASE}/courseLessonFileImports/${started.id}`);
    expect(done.body).toMatchObject({
      status: 'done',
      received_bytes: pdf.byteLength,
      total_bytes: pdf.byteLength,
      error: null,
      file: {
        id: started.id,
        content_type: 'application/pdf',
        filename: 'slides.pdf',
        locale: 'it',
      },
    });
    const listed = await clients.owner.get(`${BASE}/courseLessons/${lessonId}/files`);
    expect((listed.body['data'] as Array<{ id: string }>).map((f) => f.id)).toEqual([started.id]);
    const rows = await auditRows(started.id);
    expect(rows.map((r) => r.action)).toEqual([
      'courses.file_import_started',
      'courses.file_imported',
    ]);
    expect(rows.some((r) => (r.details ?? '').includes('SECRET77'))).toBe(false);
  });

  it('reports a failed import with its reason, and the files of a track slot stay as they were', async () => {
    const url = 'https://docs.example.com/subs.vtt';
    origin[url] = { bytes: enc('not a webvtt file') };
    const { lessonId } = await lesson('Bad track');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
      url,
      role: 'subtitle',
    });
    await importers.drain();
    const status = await clients.owner.get(`${BASE}/courseLessonFileImports/${id(res)}`);
    expect(status.body).toMatchObject({
      status: 'failed',
      error: 'chapter and subtitle tracks must be WebVTT files (starting with WEBVTT)',
      file: null,
    });
    const listed = await clients.owner.get(`${BASE}/courseLessons/${lessonId}/files`);
    expect(listed.body['data']).toEqual([]);
    expect((await auditRows(id(res))).map((r) => r.action)).toEqual([
      'courses.file_import_started',
      'courses.file_import_failed',
    ]);
  });

  it('stops a subtitle or chapter track at 2 MB, before downloading more', async () => {
    const url = 'https://docs.example.com/huge.vtt';
    origin[url] = { bytes: enc('WEBVTT\n'), length: 3 * 1024 * 1024 };
    const { lessonId } = await lesson('Huge track');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
      url,
      role: 'chapter',
    });
    expect(res.status).toBe(202);
    await importers.drain();
    const status = await clients.owner.get(`${BASE}/courseLessonFileImports/${id(res)}`);
    expect(status.body).toMatchObject({
      status: 'failed',
      error: 'the file is larger than 2 MB',
      received_bytes: 0,
    });
  });

  it('keeps imports of a workspace out of reach of the others', async () => {
    const url = 'https://docs.example.com/private.pdf';
    origin[url] = { bytes: enc('%PDF-1.4 private') };
    const { lessonId } = await lesson('Isolation');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, { url });
    const mine = await clients.owner.get(`${BASE}/courseLessonFileImports/${id(res)}`);
    expect(mine.status).toBe(200);
    expect((await other.get(`/api/v2/t/beta/courseLessonFileImports/${id(res)}`)).status).toBe(404);
    // Not a member of acme: the workspace itself is not found.
    expect((await other.get(`${BASE}/courseLessonFileImports/${id(res)}`)).status).toBe(404);
    expect(
      (await clients.owner.get(`${BASE}/courseLessonFileImports/01ARZ3NDEKTSV4RRFFQ69G5FAV`))
        .status,
    ).toBe(404);
    await importers.drain();
  });

  it('forgets the outcome a week after the end', async () => {
    const url = 'https://docs.example.com/old.pdf';
    origin[url] = { bytes: enc('%PDF-1.4 old') };
    const { lessonId } = await lesson('Old');
    const res = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, { url });
    await importers.drain();
    const object = [...importers.objects.entries()].find(([name]) => name.endsWith(id(res)))?.[1];
    expect(object?.storage.has('outcome')).toBe(true);
    expect((object?.alarm() ?? 0) - Date.now()).toBeGreaterThan(6 * 24 * 3600 * 1000);
    await object?.importer.alarm();
    expect(object?.storage.size).toBe(0);
    expect((await clients.owner.get(`${BASE}/courseLessonFileImports/${id(res)}`)).status).toBe(
      404,
    );
  });
});

describe('permissions of the agent ingestion routes', () => {
  it('lets the six roles do what their courses permissions allow', async () => {
    const url = 'https://media.example.com/roles.mp4';
    origin[url] = { bytes: mp4() };
    origin['https://docs.example.com/roles.pdf'] = { bytes: enc('%PDF-1.4 roles') };
    const { lessonId } = await lesson('Roles');
    const anImport = await clients.owner.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
      url: 'https://docs.example.com/roles.pdf',
    });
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
      await byRole((c) => c.post(`${BASE}/courseLessons/${lessonId}/video/import`, { url })),
      WRITERS,
      202,
    );
    expectRoles(
      await byRole((c) =>
        c.post(`${BASE}/courseLessons/${lessonId}/files/import`, {
          url: 'https://docs.example.com/roles.pdf',
        }),
      ),
      WRITERS,
      202,
    );
    expectRoles(
      await byRole((c) => c.get(`${BASE}/courseLessonFileImports/${id(anImport)}`)),
      READERS,
      200,
    );
    expectRoles(
      await byRole((c) =>
        c.post(`${BASE}/courseLessons/${lessonId}/video/upload-url`, {
          filename: 'v.mp4',
          size: 10,
        }),
      ),
      WRITERS,
      201,
    );
    expectRoles(
      await byRole((c) =>
        c.post(`${BASE}/courseLessons/${lessonId}/files/upload-url`, {
          filename: 'a.pdf',
          size: 10,
        }),
      ),
      WRITERS,
      201,
    );
    expectRoles(
      await byRole((c) =>
        c.request(
          'POST',
          `${BASE}/courseLessons/${lessonId}/files/inline?filename=note.txt`,
          undefined,
          { 'content-type': 'application/octet-stream' },
        ),
      ),
      WRITERS,
      // No body: past the permission check the route refuses the empty file.
      400,
    );
    await importers.drain();
  });
});
