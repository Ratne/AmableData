import { beforeEach, describe, expect, it } from 'vitest';
import { forgetCourseItems } from '../../src/courses/purge';
import { progressPercent, resumeAt } from '../../src/courses/progress';
import { createTestTenant, type TestTenant } from '../crm/helpers';
import { enablePortal, failure, login, seedContact, seedCourse, sha } from './portal-helpers';

/**
 * Student progress (spec §1.6, §6): player ticks with their anti-cheat limits,
 * automatic and manual completion, events sent once, the course completion on
 * the published lessons (DC-9), the denormalized counters through publish,
 * unpublish, delete and restore, `course.lesson_published`, the portal
 * answers, and the rows in merge, erasure, access export and purge.
 */

const VIDEO = '01JZ0000000000000000000VB1';

let t: TestTenant;
let course: ReturnType<typeof seedCourse>;
let contactId: string;
let hash: string;

function addVideo(id: string, lessonId: string, locale: string | null, duration: number | null) {
  const now = t.clock.now;
  t.db.run(
    `INSERT INTO course_videos (id, lesson_id, locale, status, source_key, source_filename, source_size, duration_s, hls_prefix, created_at, updated_at)
     VALUES (?, ?, ?, 'ready', 'k', 'f.mp4', 1, ?, ?, ?, ?)`,
    id,
    lessonId,
    locale,
    duration,
    `hls/${id}`,
    now,
    now,
  );
}

beforeEach(() => {
  t = createTestTenant();
  course = seedCourse(t);
  enablePortal(t);
  contactId = seedContact(t, { email: 'ada@example.test', tagId: course.tagId }).id;
  hash = sha(login(t, 'ada@example.test').session);
  addVideo(VIDEO, course.lesson.id, null, 100);
});

type Tick = {
  video_id?: string;
  position_s?: number;
  watched_delta_s?: number;
  duration_s?: number;
  reason?: 'tick' | 'pause' | 'ended' | 'hidden';
  lesson_id?: string;
};

const tick = (body: Tick = {}) =>
  t.op('portal.progress', {
    token_hash: hash,
    accept_language: [],
    lesson_id: course.lesson.id,
    video_id: VIDEO,
    position_s: 0,
    watched_delta_s: 0,
    duration_s: 100,
    reason: 'tick',
    ...body,
  });
const complete = (completed: boolean, lessonId = course.lesson.id) =>
  t.op('portal.complete', { token_hash: hash, lesson_id: lessonId, completed });
const later = (seconds: number) => {
  t.clock.now += seconds * 1000;
};
const row = (lessonId = course.lesson.id, contact = contactId) =>
  t.db.all<{
    last_position_s: number;
    max_position_s: number;
    watched_s: number;
    duration_s: number | null;
    video_id: string | null;
    completed_at: number | null;
    completed_by: string | null;
    completed_event_at: number | null;
  }>(`SELECT * FROM course_progress WHERE contact_id = ? AND lesson_id = ?`, contact, lessonId)[0];
const enrollment = (courseId = course.course.id, contact = contactId) =>
  t.db.all<{ completed_lessons: number; watched_s: number; completed_at: number | null }>(
    `SELECT completed_lessons, watched_s, completed_at FROM course_enrollments WHERE contact_id = ? AND course_id = ?`,
    contact,
    courseId,
  )[0];
const events = (type?: string) =>
  t.db
    .all<{ type: string; payload: string }>(
      `SELECT type, payload FROM crm_outbox WHERE type LIKE 'course.%' ORDER BY rowid`,
    )
    .filter((e) => type === undefined || e.type === type)
    .map((e) => ({ type: e.type, payload: JSON.parse(e.payload) as Record<string, unknown> }));
const lessonIn = (moduleId: string, title: string, publish = true) => {
  const lesson = t.op('courses.lessons.create', { module_id: moduleId, title });
  if (publish) t.op('courses.lessons.publish', { id: lesson.id });
  return lesson;
};

describe('progress ticks', () => {
  it('first tick enrolls the contact once; played seconds are capped by the time since the previous tick', () => {
    const first = tick({ position_s: 20, watched_delta_s: 50 });
    expect(first).toEqual({
      completed: false,
      last_position_s: 20,
      watched_s: 35,
      course_percent: 0,
      course_completed: false,
      events: true,
    });
    expect(row()).toMatchObject({ max_position_s: 20, duration_s: 100, video_id: VIDEO });
    expect(events()).toEqual([
      { type: 'course.started', payload: { contactId, courseId: course.course.id } },
    ]);
    // The contact timeline shows it.
    expect(
      t.db.all(
        `SELECT type FROM crm_activities WHERE contact_id = ? AND type = 'course.started'`,
        contactId,
      ),
    ).toHaveLength(1);

    // The test clock also moves 1 ms per read: caps carry a few milliseconds more.
    later(30);
    const second = tick({ position_s: 50, watched_delta_s: 100 });
    expect(second.events).toBe(false);
    expect(second.watched_s).toBeCloseTo(70, 1);
    later(600);
    expect(tick({ position_s: 60, watched_delta_s: 100 }).watched_s).toBeCloseTo(130, 1);
    later(1);
    expect(tick({ position_s: 61, watched_delta_s: 30 }).watched_s).toBeCloseTo(136, 1);
    // Going back is the resume point; the furthest position stays.
    later(30);
    const back = tick({ position_s: 10, watched_delta_s: 10 });
    expect(back.last_position_s).toBe(10);
    expect(back.watched_s).toBeCloseTo(146, 1);
    expect(row()?.max_position_s).toBe(61);
    expect(events('course.started')).toHaveLength(1);
    expect(enrollment()?.completed_lessons).toBe(0);
    expect(enrollment()?.watched_s).toBeCloseTo(146, 1);
  });

  it('a burst of calls gets the slack once, not once per call', () => {
    tick({ watched_delta_s: 30 });
    for (let i = 0; i < 100; i += 1) {
      t.clock.now += 10;
      tick({ watched_delta_s: 30 });
    }
    // About 1 s passed: the first tick, the 5 s slack and that second.
    expect(row()?.watched_s).toBeGreaterThan(35);
    expect(row()?.watched_s).toBeLessThan(37);
    // Real time keeps counting in full after the burst.
    const before = row()?.watched_s ?? 0;
    later(30);
    expect(tick({ watched_delta_s: 30 }).watched_s).toBeCloseTo(before + 30, 1);
  });

  it('a new video (another language slot, a replacement) starts from its own positions', () => {
    const lessonProgress = () =>
      t.op('portal.lesson', {
        token_hash: hash,
        accept_language: [],
        url_base: '',
        lesson_id: course.lesson.id,
      }).progress;
    // 60 s of the 100 s base video: not completed.
    tick({ position_s: 60, watched_delta_s: 30 });
    const ES = '01JZ0000000000000000000ES1';
    addVideo(ES, course.lesson.id, 'es', 40);
    t.op('portal.me.locale', { token_hash: hash, locale: 'es' });
    // The Spanish video does not resume at the position of the base one.
    expect(lessonProgress()).toMatchObject({ last_position_s: 60, resume_s: null });
    later(30);
    expect(tick({ video_id: ES, position_s: 3, watched_delta_s: 3, duration_s: 40 })).toMatchObject(
      { completed: false, course_completed: false },
    );
    expect(row()).toMatchObject({ video_id: ES, max_position_s: 3, duration_s: 40 });
    later(30);
    tick({ video_id: ES, position_s: 20, watched_delta_s: 17, duration_s: 40 });
    expect(lessonProgress().resume_s).toBe(20);

    // Replaced by a 10 s cut: 20 s of the old video are not 100% of the new one.
    const CUT = '01JZ0000000000000000000ES2';
    t.db.run(`UPDATE course_videos SET deleted_at = ? WHERE id = ?`, t.clock.now, ES);
    addVideo(CUT, course.lesson.id, 'es', 10);
    expect(lessonProgress().resume_s).toBeNull();
    later(30);
    expect(
      tick({ video_id: CUT, position_s: 0.5, watched_delta_s: 0.5, duration_s: 10 }).completed,
    ).toBe(false);
    expect(row()).toMatchObject({
      video_id: CUT,
      max_position_s: 0.5,
      duration_s: 10,
      completed_at: null,
    });
    expect(events('course.lesson_completed')).toEqual([]);
    expect(events('course.completed')).toEqual([]);
    // The time watched on every video still adds up.
    expect(row()?.watched_s).toBeCloseTo(50.5, 1);
  });

  it('clamps the position to the length of the server video, the client one only when unknown', () => {
    tick({ position_s: 40, duration_s: 30 });
    expect(row()).toMatchObject({ last_position_s: 40, duration_s: 100 });
    t.db.run(`UPDATE course_videos SET duration_s = NULL WHERE id = ?`, VIDEO);
    later(30);
    tick({ position_s: 40, duration_s: 30 });
    expect(row()).toMatchObject({ last_position_s: 30, duration_s: 30 });
  });

  it('accepts only the ready video this student gets for the lesson', () => {
    const refused = (video_id: string) => failure(() => tick({ video_id }));
    expect(refused('01JZ0000000000000000000XX1')).toMatchObject({
      status: 422,
      code: 'validation_failed',
    });
    // A Spanish slot for a Spanish student: the base video is no longer the one played.
    addVideo('01JZ0000000000000000000ES1', course.lesson.id, 'es', 90);
    expect(tick().events).toBe(true);
    t.op('portal.me.locale', { token_hash: hash, locale: 'es' });
    expect(refused(VIDEO)).toMatchObject({ status: 422 });
    expect(tick({ video_id: '01JZ0000000000000000000ES1' }).completed).toBe(false);
    // A video replaced (trashed) or still processing is not current either.
    t.db.run(`UPDATE course_videos SET deleted_at = 1 WHERE id = '01JZ0000000000000000000ES1'`);
    expect(refused('01JZ0000000000000000000ES1')).toMatchObject({ status: 422 });
    t.db.run(`UPDATE course_videos SET status = 'processing' WHERE id = ?`, VIDEO);
    expect(refused(VIDEO)).toMatchObject({ status: 422 });
  });

  it('refuses lessons the student does not see (403), unknown ones (404) and no session (401)', () => {
    const draft = lessonIn(course.module.id, 'Draft', false);
    expect(failure(() => tick({ lesson_id: draft.id }))).toMatchObject({
      status: 403,
      message: 'no_access',
    });
    expect(failure(() => complete(true, draft.id))).toMatchObject({ status: 403 });
    expect(failure(() => tick({ lesson_id: '01JZ0000000000000000000NO1' }))).toMatchObject({
      status: 404,
    });
    t.db.run(`DELETE FROM crm_contact_tags WHERE contact_id = ?`, contactId);
    expect(failure(() => tick())).toMatchObject({ status: 403 });
    expect(failure(() => complete(true))).toMatchObject({ status: 403 });
    t.op('portal.session.logout', { token_hash: hash });
    expect(failure(() => tick())).toMatchObject({ status: 401 });
    expect(t.db.all(`SELECT 1 FROM course_progress`)).toHaveLength(0);
    expect(events()).toEqual([]);
  });
});

describe('completion', () => {
  it('completes at the threshold, sends each event once, and an undo is not redone by the threshold', () => {
    tick({ position_s: 80 });
    expect(row()?.completed_at).toBeNull();
    later(30);
    expect(tick({ position_s: 90 })).toMatchObject({
      completed: true,
      course_percent: 100,
      course_completed: true,
      events: true,
    });
    expect(row()).toMatchObject({ completed_by: 'auto' });
    expect(events('course.lesson_completed')).toEqual([
      {
        type: 'course.lesson_completed',
        payload: {
          contactId,
          courseId: course.course.id,
          moduleId: course.module.id,
          lessonId: course.lesson.id,
          mode: 'auto',
        },
      },
    ]);
    expect(events('course.completed')).toEqual([
      { type: 'course.completed', payload: { contactId, courseId: course.course.id } },
    ]);
    // The timeline names the course with the lesson.
    expect(
      t.db
        .all<{ data: string }>(
          `SELECT data FROM crm_activities WHERE type = 'course.lesson_completed'`,
        )
        .map((a) => (JSON.parse(a.data) as { title: string }).title),
    ).toEqual(['Photography · Camera']);

    // Undo: only the state changes.
    expect(complete(false)).toMatchObject({
      completed: false,
      course_percent: 0,
      course_completed: false,
      events: false,
    });
    expect(enrollment()).toMatchObject({ completed_lessons: 0, completed_at: null });
    later(30);
    expect(tick({ position_s: 95 }).completed).toBe(false);
    // Reaching the end (or the button) completes it again, without new events.
    later(30);
    expect(tick({ position_s: 99, reason: 'ended' })).toMatchObject({
      completed: true,
      course_completed: true,
      events: false,
    });
    complete(false);
    expect(complete(true)).toMatchObject({ completed: true, events: false });
    expect(row()).toMatchObject({ completed_by: 'manual' });
    expect(events('course.lesson_completed')).toHaveLength(1);
    expect(events('course.completed')).toHaveLength(1);
  });

  it('a course completed by an admin change sends course.completed at the next student call, once', () => {
    const second = lessonIn(course.module.id, 'Second');
    complete(true);
    // Withdrawing the only lesson left completes the course without an event (no automation burst).
    t.op('courses.lessons.unpublish', { id: second.id });
    expect(enrollment()?.completed_at).not.toBeNull();
    expect(events('course.completed')).toEqual([]);
    expect(complete(true)).toMatchObject({ course_completed: true, events: true });
    expect(events('course.completed')).toEqual([
      { type: 'course.completed', payload: { contactId, courseId: course.course.id } },
    ]);
    later(30);
    expect(tick({ position_s: 5 }).events).toBe(false);
    expect(events('course.completed')).toHaveLength(1);
  });

  it('follows the portal threshold', () => {
    enablePortal(t, { completion_threshold: 0.5 });
    expect(tick({ position_s: 49 }).completed).toBe(false);
    later(30);
    expect(tick({ position_s: 50 }).completed).toBe(true);
  });

  it('marking a lesson without video starts the course; undoing an untouched lesson writes nothing', () => {
    const text = lessonIn(course.module.id, 'Reading');
    expect(complete(false, text.id)).toMatchObject({ completed: false, events: false });
    expect(t.db.all(`SELECT 1 FROM course_progress`)).toHaveLength(0);
    expect(t.db.all(`SELECT 1 FROM course_enrollments`)).toHaveLength(0);
    expect(complete(true, text.id)).toMatchObject({
      completed: true,
      course_percent: 50,
      course_completed: false,
      events: true,
    });
    expect(events().map((e) => [e.type, e.payload['mode'] ?? null])).toEqual([
      ['course.lesson_published', null],
      ['course.started', null],
      ['course.lesson_completed', 'manual'],
    ]);
    // The video lesson can still be marked by hand too.
    expect(complete(true)).toMatchObject({ course_percent: 100, course_completed: true });
    expect(events('course.completed')).toHaveLength(1);
  });

  it('a course is completed when every published lesson is (DC-9), once per enrollment', () => {
    const second = lessonIn(course.module.id, 'Second');
    const draft = lessonIn(course.module.id, 'Draft', false);
    complete(true);
    expect(complete(true, second.id)).toMatchObject({
      course_percent: 100,
      course_completed: true,
    });
    expect(enrollment()?.completed_lessons).toBe(2);
    // A new lesson reopens the course: not completed any more, and no second event when done again.
    t.op('courses.lessons.publish', { id: draft.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 2, completed_at: null });
    expect(complete(false, second.id)).toMatchObject({ course_percent: 33 });
    complete(true, second.id);
    expect(complete(true, draft.id)).toMatchObject({ course_completed: true, events: true });
    expect(events('course.completed')).toHaveLength(1);
    expect(events('course.lesson_completed')).toHaveLength(3);
  });
});

describe('counters', () => {
  it('follow publish, unpublish, delete and restore of lessons, modules and courses', () => {
    const other = t.op('courses.modules.create', { course_id: course.course.id, title: 'More' });
    const second = lessonIn(other.id, 'Second');
    tick({ watched_delta_s: 30 });
    complete(true);
    complete(true, second.id);
    t.db.run(`UPDATE course_progress SET watched_s = 20 WHERE lesson_id = ?`, second.id);
    later(30);
    tick({ watched_delta_s: 0 });
    expect(enrollment()).toMatchObject({ completed_lessons: 2, watched_s: 50 });
    const completedAt = enrollment()?.completed_at;
    expect(completedAt).not.toBeNull();

    t.op('courses.lessons.unpublish', { id: second.id });
    // A draft lesson does not count for the percentage, its time still does.
    expect(enrollment()).toMatchObject({ completed_lessons: 1, watched_s: 50 });
    expect(enrollment()?.completed_at).toBe(completedAt);
    t.op('courses.lessons.delete', { id: second.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 1, watched_s: 30 });
    t.op('courses.lessons.restore', { id: second.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 1, watched_s: 50 });
    t.op('courses.lessons.publish', { id: second.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 2, watched_s: 50 });
    t.op('courses.modules.delete', { id: other.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 1, watched_s: 30 });
    t.op('courses.modules.restore', { id: other.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 2, watched_s: 50 });
    // A course (every enrollment) is rebuilt in batches by the TenantDb alarm, not in the request (L5).
    const recalc = () => t.op('courses.recalc.run', { limit: 5000 });
    t.op('courses.delete', { id: course.course.id });
    expect(enrollment()).toMatchObject({ completed_lessons: 2, watched_s: 50 });
    expect(recalc()).toEqual({ more: false });
    expect(enrollment()).toMatchObject({ completed_lessons: 0, watched_s: 0, completed_at: null });
    t.op('courses.restore', { id: course.course.id });
    expect(recalc()).toEqual({ more: false });
    expect(enrollment()).toMatchObject({ completed_lessons: 2, watched_s: 50 });
    expect(enrollment()?.completed_at).not.toBeNull();
  });

  it('percentages round down and resume only between 10 s and 95%', () => {
    expect(progressPercent(0, 0)).toBe(0);
    expect(progressPercent(2, 3)).toBe(66);
    expect(progressPercent(199, 200)).toBe(99);
    expect(progressPercent(4, 3)).toBe(100);
    expect(resumeAt(10, 100)).toBeNull();
    expect(resumeAt(10.5, 100)).toBe(10.5);
    expect(resumeAt(94.9, 100)).toBe(94.9);
    expect(resumeAt(95, 100)).toBeNull();
    expect(resumeAt(500, null)).toBe(500);
  });
});

describe('course.lesson_published', () => {
  it('is sent when a lesson is published in an already published course, never at the launch', () => {
    const draftCourse = t.op('courses.create', { title: 'Later' });
    const module = t.op('courses.modules.create', { course_id: draftCourse.id, title: 'M' });
    lessonIn(module.id, 'Before launch');
    t.op('courses.publish', { id: draftCourse.id });
    expect(events('course.lesson_published')).toEqual([]);

    const fresh = lessonIn(module.id, 'After launch');
    const published = events('course.lesson_published');
    expect(published).toEqual([
      {
        type: 'course.lesson_published',
        payload: {
          courseId: draftCourse.id,
          moduleId: module.id,
          lessonId: fresh.id,
          publishedAt: expect.stringMatching(/^2026-10-15T12:00:\d\d\.\d{3}Z$/) as unknown,
        },
      },
    ]);
    // Already published: nothing. Withdrawn and published again: a new event with its new time.
    t.op('courses.lessons.publish', { id: fresh.id });
    expect(events('course.lesson_published')).toHaveLength(1);
    t.op('courses.lessons.unpublish', { id: fresh.id });
    later(5);
    t.op('courses.lessons.publish', { id: fresh.id });
    const again = events('course.lesson_published');
    expect(again).toHaveLength(2);
    expect(again[1]?.payload['publishedAt']).not.toBe(again[0]?.payload['publishedAt']);
    // With the course withdrawn, publishing a lesson is preparing the next launch.
    t.op('courses.unpublish', { id: draftCourse.id });
    lessonIn(module.id, 'While withdrawn');
    t.op('courses.publish', { id: draftCourse.id });
    expect(events('course.lesson_published')).toHaveLength(2);
    // No contact: nothing on any timeline.
    expect(t.db.all(`SELECT 1 FROM crm_activities WHERE type = 'course.lesson_published'`)).toEqual(
      [],
    );
  });
});

describe('portal answers', () => {
  it('catalog and course carry the percentage, the course its lesson states, the lesson its progress', () => {
    const second = lessonIn(course.module.id, 'Second');
    const read = () => ({
      catalog: t.op('portal.catalog', {
        token_hash: hash,
        accept_language: [],
        tenant_slug: 'acme',
        url_base: '',
      }),
      course: t.op('portal.course', {
        token_hash: hash,
        accept_language: [],
        tenant_slug: 'acme',
        url_base: '',
        course_id: course.course.id,
      }),
      lesson: t.op('portal.lesson', {
        token_hash: hash,
        accept_language: [],
        url_base: '',
        lesson_id: course.lesson.id,
      }),
    });
    let now = read();
    expect(now.catalog.courses[0]).toMatchObject({ lessons: 2, percent: 0 });
    expect(now.course.percent).toBe(0);
    expect(now.course.modules[0]?.lessons.map((l) => [l.started, l.completed])).toEqual([
      [false, false],
      [false, false],
    ]);
    expect(now.lesson.progress).toEqual({
      last_position_s: 0,
      watched_s: 0,
      completed: false,
      resume_s: null,
    });

    tick({ position_s: 42, watched_delta_s: 30 });
    complete(true, second.id);
    now = read();
    expect(now.catalog.courses[0]?.percent).toBe(50);
    expect(now.course.percent).toBe(50);
    expect(now.course.modules[0]?.lessons.map((l) => [l.started, l.completed])).toEqual([
      [true, false],
      [true, true],
    ]);
    expect(now.lesson.progress).toEqual({
      last_position_s: 42,
      watched_s: 30,
      completed: false,
      resume_s: 42,
    });
    later(30);
    tick({ position_s: 96 });
    expect(read().lesson.progress).toMatchObject({ completed: true, resume_s: null });
    // Without a playable video there is nothing to resume.
    t.db.run(`UPDATE course_videos SET status = 'processing' WHERE id = ?`, VIDEO);
    expect(read().lesson.progress.resume_s).toBeNull();
  });
});

describe('contact lifecycle', () => {
  it('merge moves the source rows, joins the rows of a lesson both have, then recomputes the target counters', () => {
    const second = lessonIn(course.module.id, 'Second');
    const source = seedContact(t, {
      email: 'old@example.test',
      tagId: course.tagId,
      name: 'Old',
    });
    // Target: first lesson half seen. Source: first lesson completed, second completed.
    tick({ position_s: 40, watched_delta_s: 20 });
    const startedAt = (contact: string) =>
      t.db.all<{ started_at: number }>(
        `SELECT started_at FROM course_progress WHERE contact_id = ? AND lesson_id = ?`,
        contact,
        course.lesson.id,
      )[0]?.started_at;
    const targetStartedAt = startedAt(contactId);
    hash = sha(login(t, 'old@example.test').session);
    later(30);
    tick({ position_s: 95, watched_delta_s: 30 });
    complete(true, second.id);
    expect(enrollment(course.course.id, source.id)).toMatchObject({ completed_lessons: 2 });
    expect(events('course.completed')).toHaveLength(1);

    t.op('contacts.merge', { targetId: contactId, sourceIds: [source.id] });
    // Both saw the first lesson: the source's completion and later position, the time of both.
    expect(row(course.lesson.id)).toMatchObject({
      last_position_s: 95,
      max_position_s: 95,
      watched_s: 50,
      completed_by: 'auto',
    });
    expect(startedAt(contactId)).toBe(targetStartedAt);
    expect(row(course.lesson.id)?.completed_event_at).not.toBeNull();
    expect(row(second.id)?.completed_at).not.toBeNull();
    expect(enrollment()).toMatchObject({ completed_lessons: 2, watched_s: 50 });
    expect(enrollment()?.completed_at).not.toBeNull();
    for (const table of ['course_progress', 'course_enrollments']) {
      expect(t.db.all(`SELECT 1 FROM ${table} WHERE contact_id = ?`, source.id)).toEqual([]);
    }
    // The events the source sent count for the target: no second completion of the same person.
    hash = sha(login(t, 'ada@example.test').session);
    complete(false);
    expect(complete(true)).toMatchObject({ course_completed: true, events: false });
    expect(events('course.lesson_completed')).toHaveLength(2);
    expect(events('course.completed')).toHaveLength(1);
  });

  it('merge keeps the video positions of the newest tick when the two rows saw different videos', () => {
    const source = seedContact(t, { email: 'old@example.test', tagId: course.tagId });
    hash = sha(login(t, 'old@example.test').session);
    tick({ position_s: 80, watched_delta_s: 30 });
    // The target ticks later on a replacement video.
    t.db.run(`UPDATE course_videos SET deleted_at = ? WHERE id = ?`, t.clock.now, VIDEO);
    const CUT = '01JZ0000000000000000000NW1';
    addVideo(CUT, course.lesson.id, null, 50);
    hash = sha(login(t, 'ada@example.test').session);
    later(30);
    tick({ video_id: CUT, position_s: 10, watched_delta_s: 10, duration_s: 50 });
    t.op('contacts.merge', { targetId: contactId, sourceIds: [source.id] });
    expect(row()).toMatchObject({
      video_id: CUT,
      last_position_s: 10,
      max_position_s: 10,
      duration_s: 50,
      watched_s: 40,
      completed_at: null,
    });
  });

  it('erasure deletes the progress, the access export lists it', () => {
    tick({ position_s: 30, watched_delta_s: 25 });
    const data = t.op('portal.contact.export', { contactId });
    expect(data.progress).toEqual({
      enrollments: [
        {
          course_id: course.course.id,
          course_title: 'Photography',
          started_at: expect.any(String) as unknown,
          completed_at: null,
          last_activity_at: expect.any(String) as unknown,
          completed_lessons: 0,
          watched_s: 25,
        },
      ],
      lessons: [
        {
          course_id: course.course.id,
          lesson_id: course.lesson.id,
          lesson_title: 'Camera',
          last_position_s: 30,
          max_position_s: 30,
          watched_s: 25,
          duration_s: 100,
          completed_at: null,
          completed_by: null,
          started_at: expect.any(String) as unknown,
          updated_at: expect.any(String) as unknown,
        },
      ],
    });
    t.op('contacts.erase', { contactId });
    for (const table of ['course_progress', 'course_enrollments']) {
      expect(t.db.all(`SELECT 1 FROM ${table}`)).toEqual([]);
    }
  });

  it('the trash purge takes the progress of a lesson and the enrollments of a course', () => {
    const second = lessonIn(course.module.id, 'Second');
    complete(true);
    complete(true, second.id);
    t.op('courses.lessons.delete', { id: second.id });
    const due = t.clock.now + 31 * 86_400_000;
    expect(forgetCourseItems(t.db, 'lesson', [second.id], due)).toEqual({
      deleted: 1,
      more: false,
    });
    expect(row(second.id)).toBeUndefined();
    expect(row(course.lesson.id)).toBeDefined();
    t.op('courses.delete', { id: course.course.id });
    const before = t.clock.now + 31 * 86_400_000;
    forgetCourseItems(t.db, 'video', [VIDEO], before);
    expect(forgetCourseItems(t.db, 'lesson', [course.lesson.id], before)).toEqual({
      deleted: 1,
      more: false,
    });
    forgetCourseItems(t.db, 'module', [course.module.id], before);
    expect(forgetCourseItems(t.db, 'course', [course.course.id], before)).toEqual({
      deleted: 1,
      more: false,
    });
    expect(t.db.all(`SELECT 1 FROM course_progress`)).toEqual([]);
    expect(t.db.all(`SELECT 1 FROM course_enrollments`)).toEqual([]);
  });
});
