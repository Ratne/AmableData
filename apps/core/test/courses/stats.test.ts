import { generateApiKey } from '@amable/auth';
import { ROLES, type Role } from '@amable/core';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { clockDuration, csvDate } from '../../src/courses/stats-api';
import type { CrmActor } from '../../src/crm/context';
import type { CrmResult } from '../../src/crm/ops';
import { encodeCursor } from '../../src/crm/util';
import { createTestTenant, USER_ACTOR, type TestTenant } from '../crm/helpers';
import { fakeMailDbNamespace } from '../email/helpers';
import {
  addMember,
  createHarness,
  login as loginMember,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import {
  CLIENT,
  enablePortal,
  failure,
  login,
  newToken,
  seedContact,
  seedCourse,
  sha,
} from './portal-helpers';

/**
 * Course statistics (spec §3): the students of a course (keyset on the
 * denormalized counters, ties broken by contact id, filter, total, deleted
 * contacts left out), the per-lesson report, the progress of one contact,
 * the contact tab count, and the REST routes with their permissions and the
 * CSV export.
 */

const VIDEO = '01JZ0000000000000000000VB1';

let t: TestTenant;
let course: ReturnType<typeof seedCourse>;
/** Lessons in admin order: module `Basics` (L1, L2, L4 draft), module `More` (L3). */
let L: { l1: string; l2: string; l3: string; l4: string };

function addVideo(id: string, lessonId: string, duration: number) {
  const now = t.clock.now;
  t.db.run(
    `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size, duration_s, hls_prefix, created_at, updated_at)
     VALUES (?, ?, NULL, 'ready', 'k', 'f.mp4', 1, ?, ?, ?, ?)`,
    id,
    lessonId,
    duration,
    `hls/${id}`,
    now,
    now,
  );
}

function lesson(moduleId: string, title: string, publish = true): string {
  const created = t.op('courses.lessons.create', { module_id: moduleId, title });
  if (publish) t.op('courses.lessons.publish', { id: created.id });
  return created.id;
}

function student(name: string): { id: string; hash: string } {
  const email = `${name.toLowerCase()}@example.test`;
  const contact = seedContact(t, { email, tagId: course.tagId, name });
  return { id: contact.id, hash: sha(login(t, email).session) };
}

const complete = (hash: string, lessonId: string, completed = true) =>
  t.op('portal.complete', { token_hash: hash, lesson_id: lessonId, completed });

const tick = (
  hash: string,
  body: { position_s: number; watched_delta_s: number; reason?: 'tick' | 'ended' },
) =>
  t.op('portal.progress', {
    token_hash: hash,
    accept_language: [],
    lesson_id: L.l1,
    video_id: VIDEO,
    duration_s: 100,
    reason: 'tick',
    ...body,
  });

beforeEach(() => {
  t = createTestTenant();
  course = seedCourse(t);
  enablePortal(t);
  const more = t.op('courses.modules.create', { course_id: course.course.id, title: 'More' });
  L = {
    l1: course.lesson.id,
    l2: lesson(course.module.id, 'Light'),
    l3: lesson(more.id, 'Editing'),
    l4: lesson(course.module.id, 'Draft', false),
  };
  addVideo(VIDEO, L.l1, 100);
});

describe('students of a course', () => {
  type Sort = 'last_activity' | 'progress' | 'watched';
  const people = [
    { name: 'Ada', done: 1, activity: 5_000, watched: 30 },
    { name: 'Bea', done: 2, activity: 5_000, watched: 30 },
    { name: 'Cleo', done: 2, activity: 7_000, watched: 0 },
    { name: 'Dora', done: 0, activity: 5_000, watched: 12.5 },
    { name: 'Eva', done: 3, activity: 9_000, watched: 30 },
    { name: 'Fede', done: 2, activity: 7_000, watched: 12.5 },
    { name: 'Gio', done: 1, activity: 1_000, watched: 0 },
  ];

  function enrollEveryone() {
    return people.map((person) => {
      const s = student(person.name);
      const lessons = [L.l1, L.l2, L.l3].slice(0, person.done);
      for (const id of lessons) complete(s.hash, id);
      // Nothing completed but enrolled: marked then undone.
      if (person.done === 0) {
        complete(s.hash, L.l1);
        complete(s.hash, L.l1, false);
      }
      // Ties on purpose: the list must break them by contact id.
      t.db.run(
        `UPDATE course_enrollments SET last_activity_at = ?, watched_s = ? WHERE contact_id = ?`,
        person.activity,
        person.watched,
        s.id,
      );
      return { ...person, id: s.id };
    });
  }

  function walk(sort: Sort, direction: 'asc' | 'desc', extra: { q?: string } = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = t.op('courses.students.list', {
        course_id: course.course.id,
        sort,
        direction,
        limit: 2,
        cursor,
        ...extra,
      });
      expect(page.total).toBeNull();
      ids.push(...page.data.map((row) => row.contact_id));
      cursor = page.next_cursor ?? undefined;
      pages += 1;
      // A cursor that does not move on would loop forever.
      if (pages > 20) throw new Error('the cursor does not advance');
    } while (cursor !== undefined);
    return { ids, pages };
  }

  it('pages every sort in both directions with ties broken by contact id', () => {
    const rows = enrollEveryone();
    const key: Record<Sort, (row: (typeof rows)[number]) => number> = {
      last_activity: (row) => row.activity,
      progress: (row) => row.done,
      watched: (row) => row.watched,
    };
    for (const sort of ['last_activity', 'progress', 'watched'] as const) {
      const asc = [...rows]
        .sort((a, b) => key[sort](a) - key[sort](b) || (a.id < b.id ? -1 : 1))
        .map((row) => row.id);
      expect(walk(sort, 'asc'), `${sort} asc`).toEqual({ ids: asc, pages: 4 });
      expect(walk(sort, 'desc'), `${sort} desc`).toEqual({ ids: [...asc].reverse(), pages: 4 });
    }
  });

  it('reports percent on the published lessons, the total, the filter, and leaves deleted contacts out', () => {
    const rows = enrollEveryone();
    const page = t.op('courses.students.list', {
      course_id: course.course.id,
      sort: 'progress',
      direction: 'desc',
      limit: 50,
      include_total: 'true',
    });
    expect(page.total).toBe(7);
    expect(page.published_lessons).toBe(3);
    expect(page.data.map((row) => [row.name, row.completed_lessons, row.percent])).toEqual(
      [...rows]
        .sort((a, b) => b.done - a.done || (a.id < b.id ? 1 : -1))
        .map((row) => [row.name, row.done, Math.floor((row.done * 100) / 3)]),
    );
    expect(page.data[0]).toMatchObject({
      name: 'Eva',
      email: 'eva@example.test',
      watched_s: 30,
      last_activity_at: new Date(9_000).toISOString(),
      completed_at: expect.any(String),
    });
    expect(page.data.find((row) => row.name === 'Bea')?.completed_at).toBeNull();

    const find = (q: string) =>
      t
        .op('courses.students.list', {
          course_id: course.course.id,
          sort: 'last_activity',
          direction: 'desc',
          limit: 50,
          q,
          include_total: 'true',
        })
        .data.map((row) => row.name);
    expect(find('CLE')).toEqual(['Cleo']);
    expect(find('bea@example')).toEqual(['Bea']);
    expect(find('example.test')).toHaveLength(7);
    // LIKE wildcards are plain characters.
    expect(find('%')).toEqual([]);
    expect(find('_')).toEqual([]);
    // Ada, Dora, Fede: a filtered walk pages with the filter too.
    expect(walk('watched', 'desc', { q: 'd' })).toMatchObject({ pages: 2 });
    expect(walk('watched', 'desc', { q: 'd' }).ids).toHaveLength(3);

    const eva = rows.find((row) => row.name === 'Eva');
    t.op('contacts.delete', { id: eva?.id ?? '' });
    const after = t.op('courses.students.list', {
      course_id: course.course.id,
      sort: 'progress',
      direction: 'desc',
      limit: 50,
      include_total: 'true',
    });
    expect(after.total).toBe(6);
    expect(after.data.map((row) => row.name)).not.toContain('Eva');
  });

  it('reads the export in contact order, which students watching meanwhile do not move', () => {
    const rows = enrollEveryone();
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = t.op('courses.students.list', {
        course_id: course.course.id,
        sort: 'contact',
        direction: 'asc',
        limit: 2,
        cursor,
      });
      ids.push(...page.data.map((row) => row.contact_id));
      cursor = page.next_cursor ?? undefined;
      // Between two pages every student watches: the activity order changes completely.
      t.db.run(
        `UPDATE course_enrollments SET last_activity_at = last_activity_at * -1 - ?, watched_s = watched_s + 1`,
        ids.length,
      );
    } while (cursor !== undefined && ids.length < 50);
    expect(ids).toEqual(rows.map((row) => row.id).sort());
  });

  it('refuses a bad cursor and an unknown course', () => {
    enrollEveryone();
    const base = {
      course_id: course.course.id,
      sort: 'watched',
      direction: 'desc',
      limit: 2,
    } as const;
    expect(failure(() => t.op('courses.students.list', { ...base, cursor: 'nope' }))).toMatchObject(
      {
        status: 400,
      },
    );
    const text = encodeCursor({ v: 'x', id: 'y' });
    expect(failure(() => t.op('courses.students.list', { ...base, cursor: text }))).toMatchObject({
      status: 400,
    });
    expect(
      failure(() =>
        t.op('courses.students.list', { ...base, course_id: '01JZ0000000000000000000000' }),
      ),
    ).toMatchObject({ status: 404 });
  });
});

describe('course report', () => {
  it('counts started and completed per lesson in admin order, with average time and video reached', () => {
    const a = student('Ada');
    const b = student('Bea');
    const c = student('Cleo');
    const gone = student('Dora');
    tick(a.hash, { position_s: 50, watched_delta_s: 30 });
    tick(b.hash, { position_s: 100, watched_delta_s: 20, reason: 'ended' });
    tick(gone.hash, { position_s: 90, watched_delta_s: 10 });
    complete(c.hash, L.l2);
    const trashed = lesson(course.module.id, 'Gone');
    complete(c.hash, trashed);
    t.op('courses.lessons.delete', { id: trashed });
    t.op('contacts.delete', { id: gone.id });

    const report = t.op('courses.report', { course_id: course.course.id });
    expect(report).toEqual({
      course_id: course.course.id,
      published_lessons: 3,
      students: 3,
      completed: 0,
      lessons: [
        {
          id: L.l1,
          module_id: course.module.id,
          module_title: 'Basics',
          title: 'Camera',
          status: 'published',
          started: 2,
          completed: 1,
          avg_watched_s: 25,
          avg_percent: 75,
        },
        expect.objectContaining({
          id: L.l2,
          started: 1,
          completed: 1,
          // Marked by hand only: no video progress, no averages.
          avg_watched_s: null,
          avg_percent: null,
        }),
        expect.objectContaining({
          id: L.l4,
          status: 'draft',
          started: 0,
          completed: 0,
          avg_watched_s: null,
          avg_percent: null,
        }),
        expect.objectContaining({ id: L.l3, module_title: 'More', started: 0, completed: 0 }),
      ],
    });

    for (const id of [L.l1, L.l3]) complete(c.hash, id);
    expect(t.op('courses.report', { course_id: course.course.id })).toMatchObject({
      students: 3,
      completed: 1,
    });
    // Video reached (0.5 + 1 + 0.29) / 3 = 59.67%, rounded down like every course percentage;
    // Cleo marked it by hand (no video progress): started and completed, in no average.
    tick(student('Eva').hash, { position_s: 29, watched_delta_s: 29 });
    const first = t.op('courses.report', { course_id: course.course.id }).lessons[0];
    expect(first).toMatchObject({ started: 4, completed: 2, avg_percent: 59 });
    expect(first?.avg_watched_s).toBeCloseTo((30 + 20 + 29) / 3, 6);
    expect(
      failure(() => t.op('courses.report', { course_id: '01JZ0000000000000000000000' })),
    ).toMatchObject({ status: 404 });
  });
});

describe('progress of a contact', () => {
  it('lists the started courses, latest first, with every lesson not in the trash', () => {
    const ada = student('Ada');
    expect(t.op('courses.contactProgress', { contact_id: ada.id })).toEqual({
      contact_id: ada.id,
      courses: [],
    });
    tick(ada.hash, { position_s: 50, watched_delta_s: 30 });
    complete(ada.hash, L.l2);
    complete(ada.hash, L.l3);
    complete(ada.hash, L.l3, false);

    const other = t.op('courses.create', {
      title: 'Lighting',
      access: { include: [course.tagId], exclude: [] },
    });
    const otherModule = t.op('courses.modules.create', { course_id: other.id, title: 'Intro' });
    const otherLesson = lesson(otherModule.id, 'Softbox');
    t.op('courses.publish', { id: other.id });
    complete(ada.hash, otherLesson);

    const trashed = t.op('courses.create', {
      title: 'Old',
      access: { include: [course.tagId], exclude: [] },
    });
    const trashedModule = t.op('courses.modules.create', { course_id: trashed.id, title: 'X' });
    const trashedLesson = lesson(trashedModule.id, 'Y');
    t.op('courses.publish', { id: trashed.id });
    complete(ada.hash, trashedLesson);
    t.op('courses.delete', { id: trashed.id });

    const progress = t.op('courses.contactProgress', { contact_id: ada.id });
    expect(progress.courses.map((c) => [c.title, c.percent, c.completed_lessons])).toEqual([
      ['Lighting', 100, 1],
      ['Photography', 33, 1],
    ]);
    expect(progress.courses[0]).toMatchObject({
      published_lessons: 1,
      completed_at: expect.any(String),
      lessons: [{ lesson_id: otherLesson, completed_by: 'manual' }],
    });
    const photo = progress.courses[1];
    expect(photo).toMatchObject({
      course_id: course.course.id,
      status: 'published',
      published_lessons: 3,
      completed_at: null,
      watched_s: 30,
    });
    expect(photo?.lessons).toEqual([
      {
        lesson_id: L.l1,
        module_title: 'Basics',
        title: 'Camera',
        status: 'published',
        started_at: expect.any(String),
        completed_at: null,
        completed_by: null,
        watched_s: 30,
        last_position_s: 50,
        video_percent: 50,
      },
      expect.objectContaining({
        lesson_id: L.l2,
        completed_at: expect.any(String),
        completed_by: 'manual',
        video_percent: null,
      }),
      {
        lesson_id: L.l4,
        module_title: 'Basics',
        title: 'Draft',
        status: 'draft',
        started_at: null,
        completed_at: null,
        completed_by: null,
        watched_s: 0,
        last_position_s: 0,
        video_percent: null,
      },
      // Undone by the student: started, not completed, and the internal marker never shows.
      expect.objectContaining({
        lesson_id: L.l3,
        module_title: 'More',
        started_at: expect.any(String),
        completed_at: null,
        completed_by: null,
      }),
    ]);

    // The contact tab counts the same courses (the one in the trash is left out).
    expect(t.op('contacts.counts', { id: ada.id }).courses).toBe(2);
    expect(
      failure(() => t.op('courses.contactProgress', { contact_id: '01JZ0000000000000000000000' })),
    ).toMatchObject({ status: 404 });
  });
});

describe('CSV helpers', () => {
  it('writes dates as DD/MM/YYYY in the workspace time zone and durations as H:MM:SS', () => {
    const late = '2026-12-15T23:30:00.000Z';
    expect(csvDate('UTC')(late)).toBe('15/12/2026');
    expect(csvDate('Europe/Rome')(late)).toBe('16/12/2026');
    expect(csvDate('UTC')(null)).toBeNull();
    expect([0, 59.6, 61, 3600, 36_061].map(clockDuration)).toEqual([
      '0:00:00',
      '0:01:00',
      '0:01:01',
      '1:00:00',
      '10:01:01',
    ]);
  });
});

// ------------------------------------------------------------------- REST

describe('course statistics REST', () => {
  const BASE = '/api/v2/t/acme';
  const TENANT = 't_acme';
  let h: Harness;
  const clients = {} as Record<Role, TestClient>;
  let courseId: string;
  let lessonId: string;
  let studentId: string;
  let ownerId: string;
  let tenantId: string;

  async function op<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
    const stub = h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(TENANT)) as unknown as {
      crm(op: string, actor: CrmActor, input: unknown): Promise<CrmResult<unknown>>;
    };
    const result = await stub.crm(name, USER_ACTOR, input);
    if (!result.ok) throw new Error(`${name}: ${result.error.message}`);
    return result.value as T;
  }

  /** A contact that signs in and marks the lesson completed at `at` (the clock only moves on). */
  async function enrolled(name: string, email: string, tagId: string, at: number) {
    h.clock.now = at;
    const contact = await op<{ id: string }>('contacts.create', {
      given_name: name,
      emails: [{ email }],
      tag_ids: [tagId],
    });
    const link = newToken();
    await op('portal.link.issue', { email, token_hash: sha(link) });
    const session = newToken();
    await op('portal.link.consume', {
      token_hash: sha(link),
      session_token_hash: sha(session),
      client: CLIENT,
    });
    await op('portal.complete', { token_hash: sha(session), lesson_id: lessonId, completed: true });
    return contact.id;
  }

  const only = (allowed: readonly Role[]) =>
    Object.fromEntries(ROLES.map((role) => [role, allowed.includes(role) ? 200 : 403]));

  async function statuses(path: string) {
    const out = {} as Record<Role, number>;
    for (const role of ROLES) out[role] = (await clients[role].get(path)).status;
    return out;
  }

  beforeAll(async () => {
    h = await createHarness();
    // The workspace time zone of the CSV dates lives in the email settings.
    h.env.MAIL_DB = fakeMailDbNamespace().namespace;
    const acme = await seedTenant(h, 'acme');
    tenantId = acme.id;
    for (const role of ROLES) {
      const user = await seedUser(h, { email: `${role}@acme.test`, name: `The ${role}` });
      if (role === 'owner') ownerId = user.id;
      await addMember(h, user.id, acme.id, role);
      clients[role] = await loginMember(h, user.email);
    }
    await op('portal.settings.update', {
      enabled: true,
      use_workspace_logo: true,
      password_login: true,
      completion_threshold: 0.9,
      turnstile: false,
    });
    const tag = await op<{ id: string }>('tags.create', { name: 'Student' });
    courseId = (
      await op<{ id: string }>('courses.create', {
        title: 'C',
        access: { include: [tag.id], exclude: [] },
      })
    ).id;
    const module = await op<{ id: string }>('courses.modules.create', {
      course_id: courseId,
      title: 'M',
    });
    lessonId = (
      await op<{ id: string }>('courses.lessons.create', { module_id: module.id, title: 'L' })
    ).id;
    await op('courses.lessons.publish', { id: lessonId });
    await op('courses.publish', { id: courseId });
    expect(
      (await clients.owner.patch(`${BASE}/email/settings`, { timezone: 'Europe/Rome' })).status,
    ).toBe(200);
    await enrolled('Ada', 'ada@example.test', tag.id, Date.parse('2026-10-15T13:00:00Z'));
    // 22:30 UTC on 15/10 is already 16/10 in Rome.
    studentId = await enrolled(
      '=Rossi, "Mario"',
      'mario@example.test',
      tag.id,
      Date.parse('2026-10-15T22:30:00Z'),
    );
  });

  it('enforces the permissions of every route on the six roles', async () => {
    const readers = only(['owner', 'admin', 'marketer', 'analyst', 'viewer']);
    expect(await statuses(`${BASE}/courses/${courseId}/students`)).toEqual(readers);
    expect(await statuses(`${BASE}/courses/${courseId}/report`)).toEqual(readers);
    expect(await statuses(`${BASE}/contacts/${studentId}/courses`)).toEqual(readers);
    // Export: contacts:export (marketer) or reports:export (analyst); never the viewer.
    expect(await statuses(`${BASE}/courses/${courseId}/students/export`)).toEqual(
      only(['owner', 'admin', 'marketer', 'analyst']),
    );
  });

  it('pages students over REST with the total and validates the query', async () => {
    const page = await clients.viewer.get(
      `${BASE}/courses/${courseId}/students?limit=1&include_total=true&sort=last_activity`,
    );
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({
      total: 2,
      published_lessons: 1,
      data: [{ contact_id: studentId, percent: 100, completed_lessons: 1 }],
    });
    const next = await clients.viewer.get(
      `${BASE}/courses/${courseId}/students?limit=1&cursor=${String(page.body['next_cursor'])}`,
    );
    expect(next.body).toMatchObject({ total: null, next_cursor: null, data: [{ name: 'Ada' }] });
    expect(
      (await clients.viewer.get(`${BASE}/courses/${courseId}/students?sort=name`)).status,
    ).toBe(422);
    expect(
      (await clients.viewer.get(`${BASE}/courses/${courseId}/students?limit=201`)).status,
    ).toBe(422);
    const report = await clients.viewer.get(`${BASE}/courses/${courseId}/report`);
    expect(report.body).toMatchObject({
      students: 2,
      completed: 2,
      lessons: [{ started: 2, completed: 2 }],
    });
    const progress = await clients.viewer.get(`${BASE}/contacts/${studentId}/courses`);
    expect(progress.body).toMatchObject({ courses: [{ course_id: courseId, percent: 100 }] });
  });

  it('exports the whole filtered list as CSV with escaping and local dates, and audits it', async () => {
    const res = await clients.analyst.get(`${BASE}/courses/${courseId}/students/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(
      new RegExp(`attachment; filename="course-${courseId}-students-\\d{2}-\\d{2}-\\d{4}\\.csv"`),
    );
    // The BOM of csvStream is dropped by `Response.text()`.
    const lines = String(res.body['text']).split('\r\n');
    expect(lines[0]).toBe(
      'contact_id,name,email,progress_percent,completed_lessons,published_lessons,watched,watched_seconds,started_at,last_activity_at,completed_at',
    );
    // Contact order (Ada was created first), not the latest activity of the list's default sort.
    expect(lines.slice(1)).toEqual([
      expect.stringMatching(
        /^[0-9A-Z]{26},Ada,ada@example\.test,100,1,1,0:00:00,0,15\/10\/2026,15\/10\/2026,15\/10\/2026$/,
      ),
      // A formula start is neutralized, commas and quotes are quoted.
      `${studentId},"'=Rossi, ""Mario""",mario@example.test,100,1,1,0:00:00,0,16/10/2026,16/10/2026,16/10/2026`,
      '',
    ]);
    const filtered = await clients.marketer.get(
      `${BASE}/courses/${courseId}/students/export?q=mario`,
    );
    expect(String(filtered.body['text']).split('\r\n')).toHaveLength(3);

    const audits = await h.env.DB.prepare(
      `SELECT target, details FROM audit_log WHERE action = 'courses.students_exported' ORDER BY created_at, rowid`,
    ).all<{ target: string; details: string }>();
    expect(
      audits.results
        .slice(-2)
        .map((row) => ({ ...row, details: JSON.parse(row.details) as unknown })),
    ).toEqual([
      { target: courseId, details: { rows: 2, q: null } },
      { target: courseId, details: { rows: 1, q: 'mario' } },
    ]);
  });

  it('refuses the export to a key that may export but not read contacts', async () => {
    const keyWith = async (scopes: Parameters<typeof insertApiKey>[1]['scopes']) => {
      const { key, hash, prefix } = await generateApiKey('api');
      await insertApiKey(h.env.DB, {
        tenantId,
        createdBy: ownerId,
        name: 'Export fixture',
        hash,
        prefix,
        scopes,
        now: h.clock.now,
      });
      return { authorization: `Bearer ${key}` };
    };
    const path = `${BASE}/courses/${courseId}/students/export`;
    const blind = await h.client().get(path, await keyWith(['courses:read', 'reports:export']));
    expect(blind).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    const allowed = await h
      .client()
      .get(path, await keyWith(['courses:read', 'reports:export', 'contacts:read']));
    expect(allowed.status).toBe(200);
  });
});
