import type { PortalProgressInput, PortalProgressState } from '@amable/portal';
import type { CrmContext } from '../../crm/context';
import { CrmError, invalid } from '../../crm/errors';
import { emit } from '../../crm/events';
import {
  progressPercent,
  progressRow,
  publishedLessonCount,
  recomputeEnrollments,
} from '../progress';
import { lessonAccess } from '../visibility';
import { studentLessonVideo } from './content';
import { requirePortalSession } from './identity';
import { getPortalSettings } from './settings';

/**
 * Student progress ops (spec §6), called by the portal gateway after its
 * rate limit: the session and the lesson's own chain are checked inside
 * (spec §2 rule 8), one transaction each, events in the same transaction.
 *
 * - Tick: `video_id` must be the ready video the lesson gives this student;
 *   the position is clamped to the video length (the server's, the client's
 *   only when unknown); the time played counts up to `min(60, seconds since
 *   the previous tick + 5)` (35 on the first tick of the lesson), the 5 s
 *   counted from where the credited time has reached. The furthest position is
 *   kept for the same video only.
 * - Completion: automatic once the furthest position reaches the portal
 *   threshold or the video ended, or by hand (and undone by hand: the state
 *   changes, the events stay sent). An undone lesson is not completed again
 *   by the threshold, only by reaching the end or by hand.
 * - Events: `course.started` on the first activity in the course,
 *   `course.lesson_completed` once per contact and lesson,
 *   `course.completed` once per enrollment.
 */

/** Seconds played a first tick may count (the player ticks every 30 s). */
const FIRST_TICK_MAX_S = 35;
/** Seconds played any tick may count. */
const TICK_MAX_S = 60;
/** Slack over the time since the previous tick (network, timers). */
const TICK_SLACK_S = 5;
/** `completed_by` of a lesson the student marked as not completed. */
const UNDONE = 'undone';

interface LessonFacts {
  id: string;
  module_id: string;
  course_id: string;
  course_locale: string;
  title: string;
  course_title: string;
}

/** The lesson if this student sees it: 404 when it does not exist, 403 when it is not visible. */
function visibleLesson(ctx: CrmContext, contactId: string, lessonId: string): LessonFacts {
  if (!lessonAccess(ctx, { lesson_id: lessonId, contact_id: contactId }).visible) {
    throw new CrmError('forbidden', 'no_access');
  }
  const row = ctx.db.all<LessonFacts>(
    `SELECT l.id, l.module_id, m.course_id, c.locale AS course_locale, l.title, c.title AS course_title
     FROM course_lessons l JOIN course_modules m ON m.id = l.module_id JOIN courses c ON c.id = m.course_id
     WHERE l.id = ?`,
    lessonId,
  )[0];
  if (row === undefined) throw new CrmError('forbidden', 'no_access');
  return row;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function insertProgress(
  ctx: CrmContext,
  contactId: string,
  lesson: LessonFacts,
  now: number,
): void {
  ctx.db.run(
    `INSERT INTO course_progress (contact_id, lesson_id, course_id, started_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    contactId,
    lesson.id,
    lesson.course_id,
    now,
    now,
  );
}

/** First activity in the course: the enrollment and `course.started`. True when an event was sent. */
function enroll(ctx: CrmContext, contactId: string, lesson: LessonFacts, now: number): boolean {
  const created = ctx.db.all(
    `INSERT INTO course_enrollments (contact_id, course_id, started_at, last_activity_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (contact_id, course_id) DO NOTHING RETURNING contact_id`,
    contactId,
    lesson.course_id,
    now,
    now,
  );
  if (created.length === 0) return false;
  emit(
    ctx,
    'course.started',
    { contactId, courseId: lesson.course_id },
    { title: lesson.course_title },
  );
  return true;
}

/** Marks a lesson completed (it must have a progress row). True when `course.lesson_completed` was sent. */
function completeLesson(
  ctx: CrmContext,
  contactId: string,
  lesson: LessonFacts,
  mode: 'auto' | 'manual',
  now: number,
): boolean {
  const done = ctx.db.all<{ completed_event_at: number | null }>(
    `UPDATE course_progress SET completed_at = ?, completed_by = ?, updated_at = ?
     WHERE contact_id = ? AND lesson_id = ? AND completed_at IS NULL RETURNING completed_event_at`,
    now,
    mode,
    now,
    contactId,
    lesson.id,
  )[0];
  if (done === undefined || done.completed_event_at !== null) return false;
  ctx.db.run(
    `UPDATE course_progress SET completed_event_at = ? WHERE contact_id = ? AND lesson_id = ?`,
    now,
    contactId,
    lesson.id,
  );
  emit(
    ctx,
    'course.lesson_completed',
    {
      contactId,
      courseId: lesson.course_id,
      moduleId: lesson.module_id,
      lessonId: lesson.id,
      mode,
    },
    { title: `${lesson.course_title} · ${lesson.title}` },
  );
  return true;
}

/**
 * The enrollment after a change: activity time, counters, completion state;
 * `course.completed` the first time every published lesson is completed.
 */
function settleCourse(
  ctx: CrmContext,
  contactId: string,
  lesson: LessonFacts,
  now: number,
): { events: boolean; percent: number; completed: boolean } {
  ctx.db.run(
    `UPDATE course_enrollments SET last_activity_at = ? WHERE contact_id = ? AND course_id = ?`,
    now,
    contactId,
    lesson.course_id,
  );
  recomputeEnrollments(ctx.db, lesson.course_id, now, contactId);
  const row = ctx.db.all<{
    completed_at: number | null;
    completed_event_at: number | null;
    completed_lessons: number;
  }>(
    `SELECT completed_at, completed_event_at, completed_lessons FROM course_enrollments
     WHERE contact_id = ? AND course_id = ?`,
    contactId,
    lesson.course_id,
  )[0];
  if (row === undefined) return { events: false, percent: 0, completed: false };
  const percent = progressPercent(
    row.completed_lessons,
    publishedLessonCount(ctx.db, lesson.course_id),
  );
  if (row.completed_at === null || row.completed_event_at !== null) {
    return { events: false, percent, completed: row.completed_at !== null };
  }
  ctx.db.run(
    `UPDATE course_enrollments SET completed_event_at = ? WHERE contact_id = ? AND course_id = ?`,
    now,
    contactId,
    lesson.course_id,
  );
  emit(
    ctx,
    'course.completed',
    { contactId, courseId: lesson.course_id },
    { title: lesson.course_title },
  );
  return { events: true, percent, completed: true };
}

/** Answer of both ops; `events` tells the worker to wake the automation engine (never sent to the browser). */
export type PortalProgressResult = PortalProgressState & { events: boolean };

function result(
  ctx: CrmContext,
  contactId: string,
  lessonId: string,
  course: { events: boolean; percent: number; completed: boolean },
  events: boolean,
): PortalProgressResult {
  const row = progressRow(ctx.db, contactId, lessonId);
  return {
    completed: row !== null && row.completed_at !== null,
    last_position_s: row?.last_position_s ?? 0,
    watched_s: row?.watched_s ?? 0,
    course_percent: course.percent,
    course_completed: course.completed,
    events: events || course.events,
  };
}

/** `POST /portal/api/lessons/{id}/progress`: a tick of the player. */
export function portalProgress(
  ctx: CrmContext,
  input: PortalProgressInput & {
    token_hash: string;
    accept_language: readonly string[];
    lesson_id: string;
  },
): PortalProgressResult {
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  const contactId = session.contact_id;
  const lesson = visibleLesson(ctx, contactId, input.lesson_id);
  const video = studentLessonVideo(
    ctx,
    session,
    input.accept_language,
    lesson.id,
    lesson.course_locale,
  );
  if (video?.status !== 'ready' || video.id !== input.video_id) {
    throw invalid('video_id', 'not_current_video');
  }
  const duration =
    video.duration_s !== null && video.duration_s > 0 ? video.duration_s : input.duration_s;
  const now = ctx.now();
  const before = progressRow(ctx.db, contactId, lesson.id);
  const credited = before?.last_tick_at ?? null;
  const cap =
    credited === null
      ? FIRST_TICK_MAX_S
      : Math.min(TICK_MAX_S, Math.max(0, (now - credited) / 1000 + TICK_SLACK_S));
  const delta = clamp(input.watched_delta_s, 0, cap);
  // `last_tick_at` is where the credited time has reached: a tick that used the
  // slack moves it past now, so a burst of calls gets the slack once, not per call.
  const creditedUntil = credited === null ? now : Math.max(now, credited + delta * 1000);
  const position = clamp(input.position_s, 0, duration);
  // Positions belong to a video: another one (language slot, replacement) starts from its own.
  const sameVideo = before !== null && before.video_id === video.id;
  const furthest = sameVideo ? Math.max(before.max_position_s, position) : position;
  if (before === null) insertProgress(ctx, contactId, lesson, now);
  ctx.db.run(
    `UPDATE course_progress SET video_id = ?, last_position_s = ?, max_position_s = ?, watched_s = watched_s + ?,
       duration_s = ?, last_tick_at = ?, updated_at = ?
     WHERE contact_id = ? AND lesson_id = ?`,
    video.id,
    position,
    furthest,
    delta,
    duration,
    creditedUntil,
    now,
    contactId,
    lesson.id,
  );
  let events = enroll(ctx, contactId, lesson, now);
  if (before === null || before.completed_at === null) {
    const threshold = getPortalSettings(ctx).completion_threshold;
    const reached = furthest / duration >= threshold && before?.completed_by !== UNDONE;
    if (input.reason === 'ended' || reached) {
      events = completeLesson(ctx, contactId, lesson, 'auto', now) || events;
    }
  }
  return result(ctx, contactId, lesson.id, settleCourse(ctx, contactId, lesson, now), events);
}

/** `POST /portal/api/lessons/{id}/complete {completed}`: "mark as completed" and its undo. */
export function portalComplete(
  ctx: CrmContext,
  input: { token_hash: string; lesson_id: string; completed: boolean },
): PortalProgressResult {
  const session = requirePortalSession(ctx, input.token_hash, { access: false });
  const contactId = session.contact_id;
  const lesson = visibleLesson(ctx, contactId, input.lesson_id);
  const now = ctx.now();
  const before = progressRow(ctx.db, contactId, lesson.id);
  let events = false;
  if (input.completed) {
    if (before === null) insertProgress(ctx, contactId, lesson, now);
    events = enroll(ctx, contactId, lesson, now);
    events = completeLesson(ctx, contactId, lesson, 'manual', now) || events;
  } else if (before !== null && before.completed_at !== null) {
    ctx.db.run(
      `UPDATE course_progress SET completed_at = NULL, completed_by = ?, updated_at = ?
       WHERE contact_id = ? AND lesson_id = ?`,
      UNDONE,
      now,
      contactId,
      lesson.id,
    );
  }
  return result(ctx, contactId, lesson.id, settleCourse(ctx, contactId, lesson, now), events);
}
