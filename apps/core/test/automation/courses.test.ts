import { monotonicFactory } from 'ulid';
import { describe, expect, it } from 'vitest';
import { triggerMatches, type EngineEvent } from '../../src/automation/goals';
import { TRIGGER_EVENTS } from '../../src/automation/graph';
import {
  LESSON_AUDIENCE_PAGE,
  LESSON_AUDIENCE_PAGES_PER_RUN,
} from '../../src/automation/scheduler';
import { enablePortal, login, seedContact, seedCourse, sha } from '../courses/portal-helpers';
import {
  createEngineHarness,
  edge,
  goal,
  graph,
  seq,
  tagStep,
  type EngineHarness,
} from './helpers';

/**
 * Course triggers (spec §6): `course_started`, `lesson_completed` and
 * `course_completed` on the student events, and `lesson_published`, whose
 * outbox event has no contact and is fanned out by a `lesson_audience` job to
 * every contact who can see the lesson.
 */

type GoalTriggers = Parameters<typeof goal>[1];

/** An automation made of one entry goal (contacts enter and complete at once). */
const goalOnly = (triggers: GoalTriggers) => graph([goal('g', triggers)], []);

const enrolled = (h: EngineHarness, automationId: string): string[] =>
  h.db
    .all<{ contact_id: string }>(
      `SELECT contact_id FROM eng_enrollments WHERE automation_id = ? ORDER BY contact_id`,
      automationId,
    )
    .map((r) => r.contact_id);

const audienceJobs = (h: EngineHarness) =>
  h.db.all<{ ref: string; due_at: number }>(
    `SELECT ref, due_at FROM eng_jobs WHERE kind = 'lesson_audience' ORDER BY ref`,
  );

const audienceMeta = (h: EngineHarness) =>
  h.db.all<{ key: string }>(`SELECT key FROM engine_meta WHERE key LIKE 'lesson_audience:%'`);

/** Runs alarms until the fan-out jobs are done; returns how many runs it took. */
async function drainAudience(h: EngineHarness): Promise<number> {
  let runs = 0;
  for (let job = audienceJobs(h)[0]; job !== undefined; job = audienceJobs(h)[0]) {
    await h.advance(Math.max(job.due_at - h.clock.now, 0));
    runs += 1;
    if (runs > 1_000) throw new Error('the fan-out did not end');
  }
  return runs;
}

/** An open published course with one published lesson in one module. */
function openCourse(h: EngineHarness) {
  const course = h.tenant.op('courses.create', { title: 'Open' });
  const module = h.tenant.op('courses.modules.create', { course_id: course.id, title: 'M' });
  const first = h.tenant.op('courses.lessons.create', { module_id: module.id, title: 'L1' });
  h.tenant.op('courses.lessons.publish', { id: first.id });
  h.tenant.op('courses.publish', { id: course.id });
  return { courseId: course.id, moduleId: module.id };
}

function newLesson(h: EngineHarness, moduleId: string, title = 'New'): string {
  const lesson = h.tenant.op('courses.lessons.create', { module_id: moduleId, title });
  h.tenant.op('courses.lessons.publish', { id: lesson.id });
  return lesson.id;
}

/** Inserts contacts straight into the tenant tables (optionally with a tag); returns their ids. */
function bulkContacts(h: EngineHarness, count: number, tagId?: string): string[] {
  const nextId = monotonicFactory();
  const raw = h.tenant.db.raw;
  const now = h.clock.now;
  const contact = raw.prepare(
    `INSERT INTO crm_contacts (id, given_name, created_at, updated_at) VALUES (?, 'Bulk', ?, ?)`,
  );
  const tag = raw.prepare(
    `INSERT INTO crm_contact_tags (contact_id, tag_id, applied_at) VALUES (?, ?, ?)`,
  );
  const ids: string[] = [];
  raw.exec('BEGIN');
  for (let i = 0; i < count; i += 1) {
    const id = nextId(now);
    contact.run(id, now, now);
    if (tagId !== undefined) tag.run(id, tagId, now);
    ids.push(id);
  }
  raw.exec('COMMIT');
  return ids;
}

describe('course trigger matching', () => {
  const event = (type: string, payload: Record<string, unknown>): EngineEvent => ({
    id: 'e',
    type,
    occurredAt: '2026-12-16T10:00:00.000Z',
    payload: { contactId: 'c1', ...payload },
  });

  it('listen to the course events and filter by course and lesson', () => {
    expect(TRIGGER_EVENTS.course_started).toEqual(['course.started']);
    expect(TRIGGER_EVENTS.lesson_completed).toEqual(['course.lesson_completed']);
    expect(TRIGGER_EVENTS.course_completed).toEqual(['course.completed']);
    expect(TRIGGER_EVENTS.lesson_published).toEqual(['course.lesson_published']);
    const started = event('course.started', { courseId: 'k1' });
    expect(triggerMatches({ type: 'course_started' }, started)).toBe(true);
    expect(triggerMatches({ type: 'course_started', course_ids: [] }, started)).toBe(true);
    expect(triggerMatches({ type: 'course_started', course_ids: ['k1'] }, started)).toBe(true);
    expect(triggerMatches({ type: 'course_started', course_ids: ['k2'] }, started)).toBe(false);
    const done = event('course.completed', { courseId: 'k1' });
    expect(triggerMatches({ type: 'course_completed', course_ids: ['k1', 'k2'] }, done)).toBe(true);
    expect(triggerMatches({ type: 'course_completed', course_ids: ['k2'] }, done)).toBe(false);
    const published = event('course.lesson_published', { courseId: 'k1', lessonId: 'l1' });
    expect(triggerMatches({ type: 'lesson_published', course_ids: ['k1'] }, published)).toBe(true);
    expect(triggerMatches({ type: 'lesson_published', course_ids: ['k2'] }, published)).toBe(false);
    const lesson = event('course.lesson_completed', { courseId: 'k1', lessonId: 'l1' });
    const match = (course_ids?: string[], lesson_ids?: string[]) =>
      triggerMatches(
        {
          type: 'lesson_completed',
          ...(course_ids === undefined ? {} : { course_ids }),
          ...(lesson_ids === undefined ? {} : { lesson_ids }),
        },
        lesson,
      );
    expect(match()).toBe(true);
    expect(match(['k1'])).toBe(true);
    expect(match(undefined, ['l1'])).toBe(true);
    expect(match(['k1'], ['l1', 'l2'])).toBe(true);
    expect(match(['k2'], ['l1'])).toBe(false);
    expect(match(['k1'], ['l2'])).toBe(false);
    expect(triggerMatches({ type: 'course_started', course_ids: ['k1'] }, event('x', {}))).toBe(
      false,
    );
  });
});

describe('student course triggers', () => {
  it('enroll on course started, lesson completed and course completed, filtered by course and lesson', async () => {
    const h = createEngineHarness();
    const t = h.tenant;
    const seeded = seedCourse(t);
    enablePortal(t);
    const second = t.op('courses.lessons.create', { module_id: seeded.module.id, title: 'Light' });
    t.op('courses.lessons.publish', { id: second.id });
    const contactId = seedContact(t, { email: 'ada@example.test', tagId: seeded.tagId }).id;
    const tokenHash = sha(login(t, 'ada@example.test').session);
    const courseId = seeded.course.id;
    const ids = {
      started: await h.publish(goalOnly([{ type: 'course_started', course_ids: [courseId] }])),
      startedOther: await h.publish(goalOnly([{ type: 'course_started', course_ids: ['other'] }])),
      firstLesson: await h.publish(
        goalOnly([{ type: 'lesson_completed', lesson_ids: [seeded.lesson.id] }]),
      ),
      secondLesson: await h.publish(
        goalOnly([{ type: 'lesson_completed', course_ids: [courseId], lesson_ids: [second.id] }]),
      ),
      anyLessonElsewhere: await h.publish(
        goalOnly([{ type: 'lesson_completed', course_ids: ['other'] }]),
      ),
      completed: await h.publish(goalOnly([{ type: 'course_completed' }])),
      completedOther: await h.publish(
        goalOnly([{ type: 'course_completed', course_ids: ['other'] }]),
      ),
    };
    const state = () =>
      Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, enrolled(h, id)]));
    const complete = (lessonId: string) =>
      t.op('portal.complete', { token_hash: tokenHash, lesson_id: lessonId, completed: true });

    complete(seeded.lesson.id);
    await h.flush();
    expect(state()).toEqual({
      started: [contactId],
      startedOther: [],
      firstLesson: [contactId],
      secondLesson: [],
      anyLessonElsewhere: [],
      completed: [],
      completedOther: [],
    });

    complete(second.id);
    await h.flush();
    expect(state()).toEqual({
      started: [contactId],
      startedOther: [],
      firstLesson: [contactId],
      secondLesson: [contactId],
      anyLessonElsewhere: [],
      completed: [contactId],
      completedOther: [],
    });
    // Nobody listens to `lesson_published` here: the publication of the second lesson queued nothing.
    expect(audienceJobs(h)).toEqual([]);
  });
});

describe('lesson_published fan-out', () => {
  it('hands a lesson to 25,000 contacts exactly once, over several alarms, to every matching automation', async () => {
    const h = createEngineHarness();
    const { courseId, moduleId } = openCourse(h);
    const everyone = bulkContacts(h, 25_000);
    const once = await h.publish(goalOnly([{ type: 'lesson_published', course_ids: [courseId] }]));
    const many = await h.publish(goalOnly([{ type: 'lesson_published' }]), { reentry: 'multiple' });
    const elsewhere = await h.publish(
      goalOnly([{ type: 'lesson_published', course_ids: ['other-course'] }]),
    );
    const lessonId = newLesson(h, moduleId);
    // The third page of the second run fails: the retry resumes from the saved cursor.
    const perRun = LESSON_AUDIENCE_PAGE * LESSON_AUDIENCE_PAGES_PER_RUN;
    let pages = 0;
    h.onCrmCall((op) => {
      if (op === 'courses.lessonAudience' && ++pages === LESSON_AUDIENCE_PAGES_PER_RUN + 3) {
        h.failCrm(op, 1);
      }
    });

    await h.flush();
    expect(enrolled(h, once)).toHaveLength(perRun);
    expect(enrolled(h, many)).toHaveLength(perRun);
    expect(audienceJobs(h)).toHaveLength(1);
    const runs = await drainAudience(h);
    // 50 full pages, the empty one that ends the walk and the failed one: nothing read twice.
    expect(pages).toBe(25_000 / LESSON_AUDIENCE_PAGE + 2);
    expect(runs).toBeGreaterThanOrEqual(Math.ceil(25_000 / perRun));

    const sorted = [...everyone].sort();
    expect(enrolled(h, once)).toEqual(sorted);
    expect(enrolled(h, many)).toEqual(sorted);
    expect(enrolled(h, elsewhere)).toEqual([]);
    const fired = h.db.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM eng_processed_events WHERE event_id LIKE ?`,
      `lesson_published:${lessonId}:%`,
    );
    expect(fired).toEqual([{ n: 25_000 }]);
    expect(audienceJobs(h)).toEqual([]);
    expect(audienceMeta(h)).toEqual([]);
  }, 120_000);

  it('reaches only the contacts who can see a restricted lesson, a new round on each publication', async () => {
    const h = createEngineHarness();
    const t = h.tenant;
    const student = t.op('tags.create', { name: 'Student' }).id;
    const course = t.op('courses.create', {
      title: 'Paid',
      access: { include: [student], exclude: [] },
    });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const first = t.op('courses.lessons.create', { module_id: module.id, title: 'L1' });
    t.op('courses.lessons.publish', { id: first.id });
    t.op('courses.publish', { id: course.id });
    bulkContacts(h, 1_200);
    const tagged = bulkContacts(h, 30, student).sort();
    const once = await h.publish(goalOnly([{ type: 'lesson_published', course_ids: [course.id] }]));
    const many = await h.publish(goalOnly([{ type: 'lesson_published' }]), { reentry: 'multiple' });

    const lessonId = newLesson(h, module.id);
    await h.flush();
    await drainAudience(h);
    expect(enrolled(h, once)).toEqual(tagged);
    expect(enrolled(h, many)).toEqual(tagged);

    // Withdrawn and published again: a new round, which only re-entry "multiple" lets in.
    t.op('courses.lessons.unpublish', { id: lessonId });
    h.clock.now += 1_000;
    t.op('courses.lessons.publish', { id: lessonId });
    await h.flush();
    await drainAudience(h);
    expect(enrolled(h, once)).toEqual(tagged);
    expect(enrolled(h, many)).toEqual([...tagged, ...tagged].sort());
    const rounds = h.db.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM eng_processed_events WHERE event_id LIKE ?`,
      `lesson_published:${lessonId}:%`,
    );
    expect(rounds).toEqual([{ n: 60 }]);
  });

  it('a withdrawn publication stops its round even when the lesson is published again before the round goes on', async () => {
    const h = createEngineHarness();
    const { moduleId } = openCourse(h);
    bulkContacts(h, 3_000);
    const many = await h.publish(goalOnly([{ type: 'lesson_published' }]), { reentry: 'multiple' });
    const perContact = () =>
      h.db.all<{ n: number; contacts: number }>(
        `SELECT n, COUNT(*) AS contacts FROM (
           SELECT COUNT(*) AS n FROM eng_enrollments WHERE automation_id = ? GROUP BY contact_id)
         GROUP BY n ORDER BY n`,
        many,
      );
    const roundOf = (publishedAt: string) =>
      h.db.all<{ n: number }>(
        `SELECT COUNT(*) AS n FROM eng_processed_events WHERE event_id LIKE ?`,
        `lesson_published:%:${publishedAt}:%`,
      )[0]?.n;
    const lessonId = newLesson(h, moduleId);
    await h.flush();
    const perRun = LESSON_AUDIENCE_PAGE * LESSON_AUDIENCE_PAGES_PER_RUN;
    const [first] = audienceJobs(h);
    const firstAt = first!.ref.slice(lessonId.length + 1);
    expect(roundOf(firstAt)).toBe(perRun);

    // Withdrawn and published again before the first round's next page.
    h.tenant.op('courses.lessons.unpublish', { id: lessonId });
    h.clock.now += 1_000;
    h.tenant.op('courses.lessons.publish', { id: lessonId });
    await h.flush();
    await drainAudience(h);
    // The first round ended where the withdrawal found it; the new one reached everyone once.
    expect(roundOf(firstAt)).toBe(perRun);
    expect(perContact()).toEqual([
      { n: 1, contacts: 3_000 - perRun },
      { n: 2, contacts: perRun },
    ]);
    expect(audienceJobs(h)).toEqual([]);
    expect(audienceMeta(h)).toEqual([]);
  });

  it('a round held for approval does not run for a publication withdrawn in the meantime', async () => {
    const h = createEngineHarness();
    const { moduleId } = openCourse(h);
    const everyone = bulkContacts(h, 50).sort();
    const many = await h.publish(goalOnly([{ type: 'lesson_published' }]), { reentry: 'multiple' });
    h.holdOutbound();
    const lessonId = newLesson(h, moduleId);
    await h.flush();
    h.clock.now += 300_000;
    h.tenant.op('courses.lessons.unpublish', { id: lessonId });
    h.clock.now += 300_000;
    h.tenant.op('courses.lessons.publish', { id: lessonId });
    await h.flush();
    expect(audienceJobs(h)).toHaveLength(2);
    expect(enrolled(h, many)).toEqual([]);
    h.approveOutbound();
    await drainAudience(h);
    // Only the live publication reaches the contacts: one enrollment each.
    expect(enrolled(h, many)).toEqual(everyone);
    expect(audienceJobs(h)).toEqual([]);
    expect(audienceMeta(h)).toEqual([]);
  });

  it('waits during an outbound hold and stops when no automation listens anymore', async () => {
    const h = createEngineHarness();
    const { courseId, moduleId } = openCourse(h);
    bulkContacts(h, 5_000);
    const automation = await h.publish(
      graph(
        [
          goal('g', [{ type: 'lesson_published', course_ids: [courseId] }]),
          seq('s', [tagStep('t', h.tag('New'))]),
        ],
        [edge('g', 's')],
      ),
    );
    newLesson(h, moduleId);
    h.holdOutbound();
    await h.flush();
    expect(enrolled(h, automation)).toEqual([]);
    const [held] = audienceJobs(h);
    expect(held!.due_at).toBeGreaterThan(h.clock.now);
    h.approveOutbound();
    await h.advance(held!.due_at - h.clock.now);
    const perRun = LESSON_AUDIENCE_PAGE * LESSON_AUDIENCE_PAGES_PER_RUN;
    expect(enrolled(h, automation)).toHaveLength(perRun);

    await h.op('automations.unpublish', { id: automation });
    let pages = 0;
    h.onCrmCall((op) => {
      if (op === 'courses.lessonAudience') pages += 1;
    });
    await drainAudience(h);
    expect(pages).toBe(0);
    expect(enrolled(h, automation)).toHaveLength(perRun);
    expect(audienceMeta(h)).toEqual([]);
  });

  it('queues nothing for an event written without outbound permission or with no listener', async () => {
    const h = createEngineHarness();
    const at = '2026-12-16T10:00:00.000Z';
    const event = (id: string, courseId: string): EngineEvent => ({
      id,
      type: 'course.lesson_published',
      occurredAt: at,
      payload: { courseId, moduleId: 'm1', lessonId: 'l1', publishedAt: at },
    });
    await h.publish(goalOnly([{ type: 'lesson_published', course_ids: ['k1'] }]));
    h.db.transaction(() => h.engine.handleEvent(event('e1', 'k1'), true));
    h.db.transaction(() => h.engine.handleEvent(event('e2', 'k2')));
    expect(audienceJobs(h)).toEqual([]);
    h.db.transaction(() => h.engine.handleEvent(event('e3', 'k1')));
    expect(audienceJobs(h).map((j) => j.ref)).toEqual([`l1:${at}`]);
  });
});
