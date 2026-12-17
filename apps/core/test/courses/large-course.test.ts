import { beforeEach, describe, expect, it } from 'vitest';
import { COURSE_PURGE_STUDENT_ROWS, forgetCourseItems } from '../../src/courses/purge';
import {
  hasCourseRecalc,
  queueAllCourseRecalcs,
  queueCourseRecalc,
  recomputeEnrollments,
  runCourseRecalc,
} from '../../src/courses/progress';
import { createTestTenant, type TestTenant } from '../crm/helpers';

/**
 * Large courses (M8, L5): the counters of the enrollments move by set-based
 * shifts on lesson changes and by batched rebuilds on course changes; the
 * report reads aggregates kept by triggers; the purge deletes student rows a
 * bounded number per call. Every result is compared with a full recompute
 * from the progress rows (the old synchronous code), on random data.
 */

let t: TestTenant;

beforeEach(() => {
  t = createTestTenant();
});

/** Deterministic PRNG (mulberry32): the same random data on every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNTED = `l.status = 'published' AND l.deleted_at IS NULL AND m.deleted_at IS NULL`;
const LIVE = `l.deleted_at IS NULL AND m.deleted_at IS NULL`;

interface Counters {
  completed_lessons: number;
  watched_s: number;
  complete: boolean;
}

/** The counters as the old code computed them: everything again from the progress rows. */
function fullCounters(): Map<string, Counters> {
  const rows = t.db.all<{
    contact_id: string;
    course_id: string;
    completed_lessons: number;
    watched_s: number;
    published: number;
  }>(
    `SELECT e.contact_id, e.course_id,
       (SELECT COUNT(*) FROM course_progress p JOIN course_lessons l ON l.id = p.lesson_id
          JOIN course_modules m ON m.id = l.module_id
        WHERE p.contact_id = e.contact_id AND p.course_id = e.course_id AND p.completed_at IS NOT NULL
          AND ${COUNTED}) AS completed_lessons,
       (SELECT COALESCE(SUM(p.watched_s), 0) FROM course_progress p JOIN course_lessons l ON l.id = p.lesson_id
          JOIN course_modules m ON m.id = l.module_id
        WHERE p.contact_id = e.contact_id AND p.course_id = e.course_id AND ${LIVE}) AS watched_s,
       (SELECT COUNT(*) FROM course_lessons l JOIN course_modules m ON m.id = l.module_id
        WHERE m.course_id = e.course_id AND ${COUNTED}) AS published
     FROM course_enrollments e`,
  );
  return new Map(
    rows.map((r) => [
      `${r.contact_id}/${r.course_id}`,
      {
        completed_lessons: r.completed_lessons,
        watched_s: r.watched_s,
        complete: r.published > 0 && r.completed_lessons >= r.published,
      },
    ]),
  );
}

function storedCounters(): Map<string, Counters> {
  return new Map(
    t.db
      .all<{
        contact_id: string;
        course_id: string;
        completed_lessons: number;
        watched_s: number;
        completed_at: number | null;
      }>(
        `SELECT contact_id, course_id, completed_lessons, watched_s, completed_at FROM course_enrollments`,
      )
      .map((r) => [
        `${r.contact_id}/${r.course_id}`,
        {
          completed_lessons: r.completed_lessons,
          watched_s: r.watched_s,
          complete: r.completed_at !== null,
        },
      ]),
  );
}

/**
 * Stored counters equal the full recompute. While a rebuild of a course
 * waits, only the contacts it already passed are exact (the others wait for
 * their batch), and they must be.
 */
function expectCounters(step: string): void {
  const full = fullCounters();
  const stored = storedCounters();
  expect([...stored.keys()].sort(), step).toEqual([...full.keys()].sort());
  const pending = new Map(
    t.db
      .all<{ course_id: string; after: string }>(`SELECT course_id, after FROM course_recalc`)
      .map((r) => [r.course_id, r.after]),
  );
  for (const [key, want] of full) {
    const [contact = '', course = ''] = key.split('/');
    const after = pending.get(course);
    if (after !== undefined && contact > after) continue;
    const got = stored.get(key);
    expect(got?.completed_lessons, `${step} ${key}`).toBe(want.completed_lessons);
    expect(got?.watched_s, `${step} ${key}`).toBeCloseTo(want.watched_s, 6);
    expect(got?.complete, `${step} ${key}`).toBe(want.complete);
  }
}

interface ReportRow {
  lesson_id: string;
  started: number;
  completed: number;
  avg_watched: number | null;
  avg_ratio: number | null;
}

/** The report as the old code computed it: a GROUP BY over every progress row of the course. */
function fullReport(courseId: string) {
  const lessons = new Map(
    t.db
      .all<ReportRow>(
        `SELECT p.lesson_id, COUNT(*) AS started,
           SUM(CASE WHEN p.completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
           AVG(CASE WHEN p.duration_s > 0 THEN p.watched_s END) AS avg_watched,
           AVG(CASE WHEN p.duration_s > 0 THEN MIN(1.0, p.max_position_s / p.duration_s) END) AS avg_ratio
         FROM course_progress p JOIN crm_contacts c ON c.id = p.contact_id
         WHERE p.course_id = ? AND c.deleted_at IS NULL GROUP BY p.lesson_id`,
        courseId,
      )
      .map((r) => [r.lesson_id, r]),
  );
  const totals = t.db.all<{ students: number; completed: number | null }>(
    `SELECT COUNT(*) AS students, SUM(CASE WHEN e.completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed
     FROM course_enrollments e JOIN crm_contacts c ON c.id = e.contact_id
     WHERE e.course_id = ? AND c.deleted_at IS NULL`,
    courseId,
  )[0];
  return { lessons, students: totals?.students ?? 0, completed: totals?.completed ?? 0 };
}

function expectReport(step: string, courseId: string): void {
  const report = t.op('courses.report', { course_id: courseId });
  const full = fullReport(courseId);
  expect([report.students, report.completed], step).toEqual([full.students, full.completed]);
  for (const lesson of report.lessons) {
    const want = full.lessons.get(lesson.id);
    expect([lesson.started, lesson.completed], `${step} ${lesson.id}`).toEqual([
      want?.started ?? 0,
      want?.completed ?? 0,
    ]);
    if (want?.avg_watched == null) expect(lesson.avg_watched_s, step).toBeNull();
    else expect(lesson.avg_watched_s, step).toBeCloseTo(want.avg_watched, 6);
    expect(lesson.avg_percent, `${step} ${lesson.id}`).toBe(
      want?.avg_ratio == null ? null : Math.floor(want.avg_ratio * 100 + 1e-9),
    );
  }
}

/** Contacts inserted directly (fast), live. */
function addContacts(n: number, prefix = 'c'): string[] {
  const ids = Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(6, '0')}`);
  t.db.run(
    `INSERT INTO crm_contacts (id, given_name, created_at, updated_at)
     SELECT value, 'Student', 0, 0 FROM json_each(?)`,
    JSON.stringify(ids),
  );
  return ids;
}

function lessonIn(moduleId: string, title: string, publish = true): string {
  const lesson = t.op('courses.lessons.create', { module_id: moduleId, title });
  if (publish) t.op('courses.lessons.publish', { id: lesson.id });
  return lesson.id;
}

/** A progress row written like a tick or a completion (the counters of that contact follow). */
function writeProgress(
  contactId: string,
  courseId: string,
  lessonId: string,
  row: { watched: number; duration: number | null; max: number; completed: boolean },
): void {
  const now = t.clock.now;
  t.db.run(
    `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (contact_id, course_id) DO NOTHING`,
    contactId,
    courseId,
    now,
    now,
  );
  t.db.run(
    `INSERT INTO course_progress (contact_id, lesson_id, course_id, watched_s, duration_s, max_position_s,
       completed_at, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (contact_id, lesson_id) DO UPDATE SET watched_s = excluded.watched_s,
       duration_s = excluded.duration_s, max_position_s = excluded.max_position_s,
       completed_at = excluded.completed_at, updated_at = excluded.updated_at`,
    contactId,
    lessonId,
    courseId,
    row.watched,
    row.duration,
    row.max,
    row.completed ? now : null,
    now,
    now,
  );
  recomputeEnrollments(t.db, courseId, now, contactId);
}

const live = (table: string, id: string) =>
  t.db.all<{ deleted_at: number | null }>(`SELECT deleted_at FROM ${table} WHERE id = ?`, id)[0]
    ?.deleted_at === null;

describe('incremental counters and report aggregates', () => {
  it('match a full recompute through random progress, lesson, module, course and contact changes', () => {
    const random = prng(20261217);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const courses = [0, 1].map((c) => {
      const course = t.op('courses.create', { title: `Course ${String(c)}` });
      t.op('courses.publish', { id: course.id });
      const modules = [0, 1, 2].map((m) => {
        const module = t.op('courses.modules.create', {
          course_id: course.id,
          title: `M${String(m)}`,
        });
        const lessons = [0, 1, 2, 3].map((l) =>
          lessonIn(module.id, `L${String(m)}.${String(l)}`, random() < 0.8),
        );
        return { id: module.id, lessons };
      });
      return { id: course.id, modules, lessons: modules.flatMap((m) => m.lessons) };
    });
    let contacts = addContacts(60);
    const progress = () => {
      const course = pick(courses);
      const duration = random() < 0.2 ? null : pick([0, 60, 100, 333]);
      writeProgress(pick(contacts), course.id, pick(course.lessons), {
        watched: Math.floor(random() * 240) / 2,
        duration,
        max: Math.floor(random() * 400),
        completed: random() < 0.5,
      });
    };
    for (let i = 0; i < 400; i += 1) progress();
    expectCounters('seed');
    for (const course of courses) expectReport('seed', course.id);

    const steps: Array<[string, () => void]> = [
      ['progress', progress],
      [
        'lesson status',
        () => {
          const lesson = pick(pick(courses).lessons);
          if (!live('course_lessons', lesson)) return;
          const published =
            t.db.all<{ status: string }>(
              `SELECT status FROM course_lessons WHERE id = ?`,
              lesson,
            )[0]?.status === 'published';
          t.op(published ? 'courses.lessons.unpublish' : 'courses.lessons.publish', { id: lesson });
        },
      ],
      [
        'lesson trash',
        () => {
          const course = pick(courses);
          const module = pick(course.modules);
          const lesson = pick(module.lessons);
          if (!live('courses', course.id) || !live('course_modules', module.id)) return;
          if (live('course_lessons', lesson)) t.op('courses.lessons.delete', { id: lesson });
          else t.op('courses.lessons.restore', { id: lesson });
        },
      ],
      [
        'module trash',
        () => {
          const course = pick(courses);
          const module = pick(course.modules);
          if (!live('courses', course.id)) return;
          if (live('course_modules', module.id)) t.op('courses.modules.delete', { id: module.id });
          else t.op('courses.modules.restore', { id: module.id });
        },
      ],
      [
        'course trash',
        () => {
          const course = pick(courses);
          if (live('courses', course.id)) t.op('courses.delete', { id: course.id });
          else t.op('courses.restore', { id: course.id });
        },
      ],
      [
        'rebuild step',
        () => {
          // Small batches, so other changes land while a rebuild is half done.
          runCourseRecalc(t.db, 1 + Math.floor(random() * 30), t.clock.now);
        },
      ],
      [
        'backup restored',
        () => {
          queueAllCourseRecalcs(t.db, t.clock.now);
        },
      ],
      [
        'contact trash',
        () => {
          const id = pick(contacts);
          const row = t.db.all<{ deleted_at: number | null }>(
            `SELECT deleted_at FROM crm_contacts WHERE id = ?`,
            id,
          )[0];
          if (row?.deleted_at === null) t.op('contacts.delete', { id });
          else t.op('contacts.restore', { id });
        },
      ],
      [
        'merge',
        () => {
          const target = pick(contacts);
          const source = pick(contacts.filter((id) => id !== target));
          const alive = t.db.all(
            `SELECT 1 FROM crm_contacts WHERE id IN (?, ?) AND deleted_at IS NULL`,
            target,
            source,
          );
          if (alive.length < 2) return;
          t.op('contacts.merge', { targetId: target, sourceIds: [source] });
          contacts = contacts.filter((id) => id !== source);
        },
      ],
      [
        'erase',
        () => {
          const id = pick(contacts);
          t.op('contacts.erase', { contactId: id });
          contacts = contacts.filter((c) => c !== id);
        },
      ],
    ];
    const weights = [30, 8, 8, 5, 3, 12, 1, 4, 2, 1];
    const total = weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 600; i += 1) {
      let roll = random() * total;
      let index = 0;
      while (roll >= (weights[index] ?? 0)) roll -= weights[index++] ?? 0;
      const [name, step] = steps[index] ?? steps[0]!;
      t.clock.now += 1000;
      step();
      const label = `step ${String(i)} ${name}`;
      // Aggregates are exact once no rebuild of them waits.
      expectCounters(label);
      const rebuildingStats = t.db.all(`SELECT 1 FROM course_recalc WHERE stats = 1`).length > 0;
      if (!rebuildingStats) for (const course of courses) expectReport(label, course.id);
    }
    while (runCourseRecalc(t.db, 7, t.clock.now).more);
    expectCounters('end');
    for (const course of courses) expectReport('end', course.id);
  });

  it('touches only the enrollments of contacts with progress on the lesson, and those whose state changes', () => {
    const course = t.op('courses.create', { title: 'C' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const [a, b, c] = [
      lessonIn(module.id, 'A'),
      lessonIn(module.id, 'B'),
      lessonIn(module.id, 'C'),
    ];
    const contacts = addContacts(300);
    contacts.forEach((id, i) => {
      // Everyone completed A and B; the first 100 also C (they completed the course).
      for (const lesson of i < 100 ? [a, b, c] : [a, b]) {
        writeProgress(id, course.id, lesson, {
          watched: 10,
          duration: 100,
          max: 100,
          completed: true,
        });
      }
    });
    const changes = () => t.db.all<{ n: number }>(`SELECT total_changes() AS n`)[0]?.n ?? 0;
    const completedCount = () =>
      t.db.all<{ n: number }>(
        `SELECT COUNT(*) AS n FROM course_enrollments WHERE completed_at IS NOT NULL`,
      )[0]?.n;
    expect(completedCount()).toBe(100);

    // Unpublishing C: 100 counters move (C done), 200 enrollments become complete (only C was missing).
    let before = changes();
    t.op('courses.lessons.unpublish', { id: c });
    // lesson row + 100 shifted + 200 completed + 200 course totals (trigger) + outbox/audit rows of the op.
    const unpublish = changes() - before;
    expect(completedCount()).toBe(300);
    expect(unpublish).toBeGreaterThanOrEqual(1 + 100 + 200 + 200);
    expect(unpublish).toBeLessThan(1 + 100 + 200 + 200 + 10);
    expectCounters('unpublish');

    before = changes();
    t.op('courses.lessons.publish', { id: c });
    const publish = changes() - before;
    expect(completedCount()).toBe(100);
    expect(publish).toBeLessThan(1 + 100 + 200 + 200 + 10);
    expectCounters('publish');

    // A lesson nobody completed: publishing it touches no enrollment counter, only the 100 who completed.
    const d = lessonIn(module.id, 'D', false);
    before = changes();
    t.op('courses.lessons.publish', { id: d });
    expect(completedCount()).toBe(0);
    expect(changes() - before).toBeLessThan(1 + 100 + 100 + 10);
    expectCounters('publish nobody');
    expectReport('publish nobody', course.id);
  });
});

describe('rebuilds in batches', () => {
  it('rebuilds a deleted and restored course in bounded steps that resume from the cursor', () => {
    const course = t.op('courses.create', { title: 'C' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const lessons = [lessonIn(module.id, 'A'), lessonIn(module.id, 'B')];
    const contacts = addContacts(2500);
    contacts.forEach((id, i) => {
      writeProgress(id, course.id, lessons[i % 2]!, {
        watched: 5,
        duration: 50,
        max: 50,
        completed: true,
      });
    });
    expectCounters('seed');

    t.op('courses.delete', { id: course.id });
    // The request only queued the rebuild: the counters wait for the alarm.
    expect(t.db.all(`SELECT course_id, after, stats FROM course_recalc`)).toEqual([
      { course_id: course.id, after: '', stats: 0 },
    ]);
    const steps: Array<{ more: boolean; after: string | undefined }> = [];
    for (;;) {
      const step = runCourseRecalc(t.db, 1000, t.clock.now);
      steps.push({
        more: step.more,
        after: t.db.all<{ after: string }>(`SELECT after FROM course_recalc`)[0]?.after,
      });
      if (!step.more) break;
    }
    expect(steps).toEqual([
      { more: true, after: contacts[999] },
      { more: true, after: contacts[1999] },
      { more: false, after: undefined },
    ]);
    expectCounters('deleted');
    expect(storedCounters().get(`${contacts[0]!}/${course.id}`)).toEqual({
      completed_lessons: 0,
      watched_s: 0,
      complete: false,
    });

    t.op('courses.restore', { id: course.id });
    // A change in the middle of the rebuild: the rows already passed shift, the others are rebuilt.
    expect(runCourseRecalc(t.db, 1000, t.clock.now)).toEqual({ more: true });
    t.op('courses.lessons.unpublish', { id: lessons[0]! });
    while (runCourseRecalc(t.db, 1000, t.clock.now).more);
    expectCounters('restored');
    expectReport('restored', course.id);
  });

  it('rebuilds the report aggregates from nothing while students keep watching', () => {
    const course = t.op('courses.create', { title: 'C' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const lesson = lessonIn(module.id, 'A');
    const contacts = addContacts(50);
    for (const id of contacts) {
      writeProgress(id, course.id, lesson, { watched: 4, duration: 10, max: 5, completed: false });
    }
    queueCourseRecalc(t.db, [course.id], t.clock.now, true);
    expect(t.db.all(`SELECT * FROM course_lesson_stats`)).toEqual([]);
    expect(runCourseRecalc(t.db, 20, t.clock.now)).toEqual({ more: true });
    // The students total does not read half-rebuilt aggregates: it counts while the rebuild runs.
    const total = () =>
      t.op('courses.students.list', {
        course_id: course.id,
        sort: 'last_activity',
        direction: 'desc',
        limit: 1,
        include_total: 'true',
      }).total;
    expect(t.db.all(`SELECT students FROM course_stats`)).toEqual([{ students: 20 }]);
    expect(total()).toBe(50);
    // One contact already counted, one not yet: both change and both end up counted once.
    for (const id of [contacts[3]!, contacts[40]!]) {
      writeProgress(id, course.id, lesson, { watched: 9, duration: 10, max: 10, completed: true });
    }
    t.op('contacts.delete', { id: contacts[5]! });
    t.op('contacts.delete', { id: contacts[45]! });
    while (runCourseRecalc(t.db, 20, t.clock.now).more);
    expectReport('rebuilt', course.id);
    expect(total()).toBe(48);
    expect(t.op('courses.report', { course_id: course.id }).lessons[0]).toMatchObject({
      started: 48,
      completed: 2,
    });
  });
});

describe('purge in bounded calls', () => {
  it('deletes the progress of a large lesson and the enrollments of a large course over several calls', () => {
    const course = t.op('courses.create', { title: 'C' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const lesson = lessonIn(module.id, 'A');
    const contacts = addContacts(COURSE_PURGE_STUDENT_ROWS + 1200);
    t.db.run(
      `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at)
       SELECT id, ?, 0, 0 FROM crm_contacts`,
      course.id,
    );
    t.db.run(
      `INSERT INTO course_progress (contact_id, lesson_id, course_id, started_at, updated_at)
       SELECT id, ?, ?, 0, 0 FROM crm_contacts`,
      lesson,
      course.id,
    );
    t.op('courses.delete', { id: course.id });
    const before = t.clock.now + 31 * 86_400_000;
    const count = (table: string) =>
      t.db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n;

    expect(forgetCourseItems(t.db, 'lesson', [lesson], before)).toEqual({ deleted: 0, more: true });
    expect(count('course_progress')).toBe(1200);
    expect(forgetCourseItems(t.db, 'lesson', [lesson], before)).toEqual({
      deleted: 1,
      more: false,
    });
    expect([count('course_progress'), count('course_lessons')]).toEqual([0, 0]);
    expect(forgetCourseItems(t.db, 'module', [module.id], before)).toEqual({
      deleted: 1,
      more: false,
    });
    expect(forgetCourseItems(t.db, 'course', [course.id], before)).toEqual({
      deleted: 0,
      more: true,
    });
    expect(count('course_enrollments')).toBe(1200);
    expect(forgetCourseItems(t.db, 'course', [course.id], before)).toEqual({
      deleted: 1,
      more: false,
    });
    expect(contacts).toHaveLength(COURSE_PURGE_STUDENT_ROWS + 1200);
    for (const table of [
      'courses',
      'course_enrollments',
      'course_stats',
      'course_lesson_stats',
      'course_recalc',
    ]) {
      expect(count(table), table).toBe(0);
    }
  });
});

describe('60,000 students × 20 lessons', () => {
  it('publishes, unpublishes and reports within a budget of rows and time', () => {
    const course = t.op('courses.create', { title: 'Big' });
    const lessons: string[] = [];
    let module0 = '';
    for (let m = 0; m < 2; m += 1) {
      const module = t.op('courses.modules.create', {
        course_id: course.id,
        title: `M${String(m)}`,
      });
      if (m === 0) module0 = module.id;
      for (let l = 0; l < 10; l += 1)
        lessons.push(lessonIn(module.id, `L${String(m)}.${String(l)}`));
    }
    const students = 60_000;
    t.db.run(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO crm_contacts (id, given_name, created_at, updated_at)
       SELECT printf('s%06d', i), 'Student', 0, 0 FROM n`,
      students - 1,
    );
    t.db.run(
      `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at)
       SELECT id, ?, 0, 0 FROM crm_contacts`,
      course.id,
    );
    // Every student has a row on every lesson; about 2 in 3 rows are completed, every lesson by 1 in 4 students.
    t.db.run(
      `INSERT INTO course_progress (contact_id, lesson_id, course_id, watched_s, duration_s, max_position_s,
         completed_at, started_at, updated_at)
       SELECT c.id, l.value, ?, (CAST(substr(c.id, 2) AS INTEGER) * 7 + l.key * 13) % 300, 300,
         (CAST(substr(c.id, 2) AS INTEGER) * 11 + l.key * 5) % 300,
         CASE WHEN CAST(substr(c.id, 2) AS INTEGER) % 4 = 0 OR (CAST(substr(c.id, 2) AS INTEGER) + l.key) % 3 <> 0
           THEN 1 END, 0, 0
       FROM crm_contacts c, json_each(?) l`,
      course.id,
      JSON.stringify(lessons),
    );
    queueCourseRecalc(t.db, [course.id], 0);
    while (runCourseRecalc(t.db, 20_000, 0).more);
    expect(t.db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM course_progress`)[0]?.n).toBe(
      students * 20,
    );

    const changes = () => t.db.all<{ n: number }>(`SELECT total_changes() AS n`)[0]?.n ?? 0;
    const lesson = lessons[7]!;
    const completers =
      t.db.all<{ n: number }>(
        `SELECT COUNT(*) AS n FROM course_progress WHERE lesson_id = ? AND completed_at IS NOT NULL`,
        lesson,
      )[0]?.n ?? 0;
    const measure = (run: () => void) => {
      const rows = changes();
      const start = performance.now();
      run();
      return { rows: changes() - rows, ms: performance.now() - start };
    };

    const completedCourse = () =>
      t.db.all<{ n: number }>(
        `SELECT COUNT(*) AS n FROM course_enrollments WHERE completed_at IS NOT NULL`,
      )[0]?.n ?? 0;
    expect(completedCourse()).toBe(students / 4);

    // The old code rewrote every enrollment twice (120,000 rows) and read all 1.2 million progress rows.
    // Now: the enrollments of the students who completed the lesson (their count moves) and nothing else.
    const unpublish = measure(() => t.op('courses.lessons.unpublish', { id: lesson }));
    const publish = measure(() => t.op('courses.lessons.publish', { id: lesson }));
    for (const run of [unpublish, publish]) {
      expect(run.rows).toBe(completers + 1);
      expect(run.ms).toBeLessThan(3000);
    }
    expect(completedCourse()).toBe(students / 4);
    // A new lesson nobody has seen: only the 15,000 completions flip (and their course total), twice.
    const extra = t.op('courses.lessons.create', { module_id: module0, title: 'New' }).id;
    const added = measure(() => t.op('courses.lessons.publish', { id: extra }));
    expect(completedCourse()).toBe(0);
    const withdrawn = measure(() => t.op('courses.lessons.unpublish', { id: extra }));
    expect(completedCourse()).toBe(students / 4);
    for (const run of [added, withdrawn]) {
      expect(run.rows).toBe(1 + 2 * (students / 4));
      expect(run.ms).toBeLessThan(3000);
    }
    const report = measure(() => t.op('courses.report', { course_id: course.id }));
    expect(report.rows).toBe(0);
    expect(report.ms).toBeLessThan(100);
    expectReport('big', course.id);
    expect(storedCounters().get(`s000003/${course.id}`)).toEqual(
      fullCounters().get(`s000003/${course.id}`),
    );
  }, 120_000);
});
