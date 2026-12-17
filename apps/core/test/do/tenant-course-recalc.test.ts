import { afterEach, expect, it, vi } from 'vitest';
import type { SqlValue } from '../../src/crm/db/sql';
import { TenantDb } from '../../src/do/tenant-db';
import { createNodeSqlDb, USER_ACTOR } from '../crm/helpers';
import { createHarness } from '../helpers/harness';

/**
 * The TenantDb alarm runs the batched rebuilds of course counters (L5): a
 * course deleted or restored arms it, each wake rebuilds a bounded number of
 * enrollments and wakes again at once until done; a backup restore queues
 * every course with its report aggregates.
 */

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: DurableObjectState,
      readonly env: unknown,
    ) {}
  },
}));

afterEach(() => vi.restoreAllMocks());

const STUDENTS = 6000;

async function fixture() {
  const h = await createHarness();
  const db = createNodeSqlDb();
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const values = new Map<string, unknown>();
  let time: number | null = null;
  const state = {
    storage: {
      sql: {
        exec: (sql: string, ...args: SqlValue[]) => {
          const rows = db.all(sql, ...args);
          return { toArray: () => rows };
        },
      },
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => values.set(key, value),
      },
      transactionSync: db.transaction,
      getAlarm: async () => time,
      setAlarm: async (at: number) => {
        time = at;
      },
      deleteAlarm: async () => {
        time = null;
      },
    },
    blockConcurrencyWhile: <T>(run: () => Promise<T>) => run(),
    waitUntil() {},
  };
  const tenant = new TenantDb(state as unknown as DurableObjectState, h.env);
  await tenant.getSchemaVersion();
  const op = async <T>(name: string, input: unknown): Promise<T> => {
    const result = await tenant.crm(name, USER_ACTOR, input);
    if (!result.ok) throw new Error(`${name}: ${result.error.message}`);
    return result.value as T;
  };
  const course = await op<{ id: string }>('courses.create', { title: 'Big' });
  const module = await op<{ id: string }>('courses.modules.create', {
    course_id: course.id,
    title: 'M',
  });
  const lesson = await op<{ id: string }>('courses.lessons.create', {
    module_id: module.id,
    title: 'L',
  });
  await op('courses.lessons.publish', { id: lesson.id });
  db.run(
    `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO crm_contacts (id, given_name, created_at, updated_at)
     SELECT printf('s%06d', i), 'Student', 0, 0 FROM n`,
    STUDENTS - 1,
  );
  // Every student completed the only lesson: counters 1, course completed.
  db.run(
    `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at, completed_lessons,
       watched_s, completed_at) SELECT id, ?, 0, 0, 1, 30, 1 FROM crm_contacts`,
    course.id,
  );
  db.run(
    `INSERT INTO course_progress (contact_id, lesson_id, course_id, watched_s, duration_s, max_position_s,
       completed_at, started_at, updated_at) SELECT id, ?, ?, 30, 60, 30, 1, 0, 0 FROM crm_contacts`,
    lesson.id,
    course.id,
  );
  const counters = () =>
    db.all<{ completed: number; lessons: number }>(
      `SELECT COUNT(completed_at) AS completed, SUM(completed_lessons) AS lessons FROM course_enrollments`,
    )[0];
  const cursor = () =>
    db.all<{ after: string; stats: number }>(`SELECT after, stats FROM course_recalc`);
  return {
    db,
    tenant,
    op,
    now,
    course,
    lesson,
    counters,
    cursor,
    alarmAt: () => time,
    clearAlarm: () => {
      time = null;
    },
  };
}

it('arms the alarm on a course delete and rebuilds 5000 enrollments per wake until done', async () => {
  const { tenant, op, now, course, counters, cursor, alarmAt, clearAlarm } = await fixture();
  expect(counters()).toEqual({ completed: STUDENTS, lessons: STUDENTS });
  clearAlarm();
  await op('courses.delete', { id: course.id });
  // The request only queued the rebuild and armed the alarm.
  expect(counters()).toEqual({ completed: STUDENTS, lessons: STUDENTS });
  expect(cursor()).toEqual([{ after: '', stats: 0 }]);
  expect(alarmAt()).toBe(now);

  await tenant.alarm();
  expect(cursor()).toEqual([{ after: 's004999', stats: 0 }]);
  expect(counters()).toEqual({ completed: 1000, lessons: 1000 });
  expect(alarmAt()).toBe(now);

  await tenant.alarm();
  expect(cursor()).toEqual([]);
  expect(counters()).toEqual({ completed: 0, lessons: 0 });
  // Nothing of the courses left to do: no immediate wake any more.
  expect(alarmAt() === null || (alarmAt() ?? 0) > now).toBe(true);

  await op('courses.restore', { id: course.id });
  expect(alarmAt()).toBe(now);
  await tenant.alarm();
  await tenant.alarm();
  expect(counters()).toEqual({ completed: STUDENTS, lessons: STUDENTS });
});

it('rebuilds counters and report aggregates of every course after a backup restore', async () => {
  const { db, tenant, op, now, course, lesson, cursor, alarmAt, clearAlarm } = await fixture();
  const report = () =>
    op<{ students: number; completed: number; lessons: Array<Record<string, unknown>> }>(
      'courses.report',
      { course_id: course.id },
    );
  const expected = {
    students: STUDENTS,
    completed: STUDENTS,
    lessons: [
      expect.objectContaining({
        id: lesson.id,
        started: STUDENTS,
        completed: STUDENTS,
        avg_watched_s: 30,
        avg_percent: 50,
      }),
    ],
  };
  // A restore queues every course with its aggregates, emptied and rebuilt from the rows.
  const restore = await tenant.backupBeginRestore();
  if (restore === null) throw new Error('test restore not started');
  await tenant.backupRestored(restore);
  await tenant.backupEndRestore(restore);
  expect(cursor()).toEqual([{ after: '', stats: 1 }]);
  expect(db.all(`SELECT * FROM course_lesson_stats`)).toEqual([]);
  expect(alarmAt()).toBe(now);
  clearAlarm();
  await tenant.alarm();
  expect(cursor()).toEqual([{ after: 's004999', stats: 1 }]);
  await tenant.alarm();
  expect(cursor()).toEqual([]);
  expect(await report()).toMatchObject(expected);
});
