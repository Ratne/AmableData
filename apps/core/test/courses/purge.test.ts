import type { CourseEntityKind } from '@amable/api-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { archiveTenant, purgeCourses, type ArchiveDeps } from '../../src/archive/scheduler';
import { FakeDos, FakeR2 } from '../backup/helpers';
import type { TestTenant } from '../crm/helpers';

const TENANT = 'tenant_acme';
const DAY = 86_400_000;

let r2: FakeR2;
let dos: FakeDos;
let t: TestTenant;
let clock: { now: number };
let deps: ArchiveDeps;

function fakeTenantsDb(ids: string[]): D1Database {
  return {
    prepare: () => ({ all: () => Promise.resolve({ results: ids.map((i) => ({ id: i })) }) }),
  } as unknown as D1Database;
}

beforeEach(() => {
  r2 = new FakeR2();
  dos = new FakeDos();
  t = dos.get(TENANT).crm;
  clock = { now: t.clock.now };
  deps = {
    bucket: r2.asBucket(),
    db: fakeTenantsDb([TENANT]),
    stub: (tenantId, db) => dos.archiveStub(tenantId, db, () => clock.now),
    now: () => clock.now,
  };
});

const TABLES = {
  event: 'course_events',
  course: 'courses',
  module: 'course_modules',
  lesson: 'course_lessons',
  file: 'course_lesson_files',
} as const;

/** Access rule (the tag of the test) and an Italian translation on an entity. */
function decorate(kind: CourseEntityKind, id: string, tagId: string): void {
  t.db.run(
    `INSERT INTO course_access_tags (entity_kind, entity_id, tag_id, mode, created_at) VALUES (?, ?, ?, 'include', 0)`,
    kind,
    id,
    tagId,
  );
  t.op('courses.translations.put', {
    entity_kind: kind,
    entity_id: id,
    locale: 'it',
    data: { title: `it ${id}` },
  });
}

async function addFile(lessonId: string, name: string): Promise<{ id: string; key: string }> {
  const id = t.ctx().newId();
  const key = `tenants/${TENANT}/courses/files/${id}.txt`;
  await r2.put(key, name);
  t.op('courses.files.create', {
    id,
    lesson_id: lessonId,
    r2_key: key,
    filename: name,
    content_type: 'text/plain; charset=utf-8',
    size: name.length,
    role: 'attachment',
    locale: null,
  });
  return { id, key };
}

/** Event → course → module → lesson → two files, each level with a rule and a translation. */
async function tree(title: string, tagId: string) {
  const event = t.op('courses.events.create', { title });
  const course = t.op('courses.create', { title, event_id: event.id });
  const module = t.op('courses.modules.create', { course_id: course.id, title });
  const lesson = t.op('courses.lessons.create', { module_id: module.id, title });
  for (const [kind, id] of [
    ['event', event.id],
    ['course', course.id],
    ['module', module.id],
    ['lesson', lesson.id],
  ] as const)
    decorate(kind, id, tagId);
  const a = await addFile(lesson.id, `${title} a`);
  const b = await addFile(lesson.id, `${title} b`);
  return { event, course, module, lesson, files: [a, b] };
}

const ids = (table: string) =>
  t.db.all<{ id: string }>(`SELECT id FROM ${table} ORDER BY id`).map((row) => row.id);
const sideRows = (id: string) =>
  t.db.all<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM course_access_tags WHERE entity_id = ?) + (SELECT COUNT(*) FROM course_translations WHERE entity_id = ?) AS n`,
    id,
    id,
  )[0]!.n;

describe('courses trash purge', () => {
  it('purges 30 days after the delete, leaves first, with foreign keys on', async () => {
    expect(t.db.all<{ foreign_keys: number }>('PRAGMA foreign_keys')[0]?.foreign_keys).toBe(1);
    const tag = t.op('tags.create', { name: 'Student' });
    const old = await tree('Old', tag.id);
    const live = await tree('Live', tag.id);
    const recent = await tree('Recent', tag.id);

    // A file of a live lesson deleted on its own, then the old event with everything below it.
    t.op('courses.files.delete', { id: live.files[0]!.id });
    t.op('courses.events.delete', { id: old.event.id });
    clock.now = t.clock.now + 31 * DAY;
    // Deleted one day ago in archive time: still restorable.
    t.clock.now = clock.now - DAY;
    t.op('courses.delete', { id: recent.course.id });

    // A storage failure keeps every row (and object) for the next pass.
    const broken = {
      ...deps,
      bucket: { ...deps.bucket, delete: () => Promise.reject(new Error('R2 down')) } as R2Bucket,
    };
    expect((await archiveTenant(broken, TENANT, clock.now + 60_000)).complete).toBe(true);
    expect(ids('course_lesson_files')).toHaveLength(6);
    expect(r2.objects.size).toBe(6);

    expect((await archiveTenant(deps, TENANT, clock.now + 60_000)).complete).toBe(true);
    for (const kind of ['event', 'course', 'module', 'lesson'] as const) {
      expect(ids(TABLES[kind]), kind).toEqual([live[kind].id, recent[kind].id].sort());
      expect(sideRows(old[kind].id), kind).toBe(0);
      expect(sideRows(live[kind].id), kind).toBe(2);
    }
    expect(ids('course_lesson_files')).toEqual(
      [live.files[1]!.id, ...recent.files.map((f) => f.id)].sort(),
    );
    expect([...r2.objects.keys()].sort()).toEqual(
      [live.files[1]!.key, ...recent.files.map((f) => f.key)].sort(),
    );
    // The recent trash still restores.
    expect(t.op('courses.restore', { id: recent.course.id }).deleted_at).toBeNull();
  });

  it('resumes on the next pass when the budget runs out between batches', async () => {
    const tag = t.op('tags.create', { name: 'Student' });
    const old = await tree('Old', tag.id);
    t.op('courses.events.delete', { id: old.event.id });
    clock.now = t.clock.now + 31 * DAY;

    let calls = 0;
    const afterTwoChecks = () => (calls += 1) > 2;
    expect(await purgeCourses(deps, TENANT, clock.now, afterTwoChecks)).toBe(false);
    // Files and lessons went in the first round; the rest waits.
    expect([ids('course_lesson_files'), ids('course_lessons')]).toEqual([[], [old.lesson.id]]);
    expect(r2.objects.size).toBe(0);

    expect(await purgeCourses(deps, TENANT, clock.now, () => false)).toBe(true);
    for (const table of Object.values(TABLES)) expect(ids(table), table).toEqual([]);
    expect(t.db.all('SELECT * FROM course_access_tags')).toEqual([]);
    expect(t.db.all('SELECT * FROM course_translations')).toEqual([]);
  });

  it('never purges a level something still references', async () => {
    const course = t.op('courses.create', { title: 'Kept' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    t.op('courses.lessons.create', { module_id: module.id, title: 'L' });
    // A broken state (live lesson under a module in the trash) must not break the foreign keys.
    t.db.run(`UPDATE course_modules SET deleted_at = 1 WHERE id = ?`, module.id);
    const archive = dos.archiveStub(TENANT, 'tenant_db', () => clock.now);
    expect(await archive.archive('courses.expired', { before: clock.now })).toEqual({
      ok: true,
      value: { kind: null, items: [] },
    });
    expect(
      await archive.archive('courses.forget', {
        kind: 'module',
        ids: [module.id],
        before: clock.now,
      }),
    ).toEqual({ ok: true, value: { deleted: 0, more: false } });
    expect(ids('course_modules')).toEqual([module.id]);
  });

  it('validates the archive op inputs', async () => {
    const archive = dos.archiveStub(TENANT, 'tenant_db', () => clock.now);
    expect(await archive.archive('courses.expired', {})).toMatchObject({
      ok: false,
      error: { code: 'bad_request' },
    });
    expect(
      await archive.archive('courses.forget', { kind: 'page', ids: [], before: 1 }),
    ).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  });
});
