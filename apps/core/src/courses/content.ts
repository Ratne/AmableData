import type {
  Course,
  CourseDetail,
  CourseEntityKind,
  CourseEvent,
  CourseEventDetail,
  CourseLesson,
  CourseLessonDetail,
  CourseModule,
  CourseModuleDetail,
  CourseOutline,
  CourseStatus,
  CourseTranslation,
  CreateCourseEventInput,
  CreateCourseInput,
  CreateCourseLessonInput,
  CreateCourseModuleInput,
  DuplicateCourseInput,
  ListCourseEventsQuery,
  ListCoursesQuery,
  PageWithTotal,
  PutCourseTranslationInput,
  UpdateCourseEventInput,
  UpdateCourseInput,
  UpdateCourseLessonInput,
  UpdateCourseModuleInput,
} from '@amable/api-types';
import { DEFAULT_LOCALE } from '@amable/i18n/locale';
import type { CrmContext } from '../crm/context';
import type { SqlValue } from '../crm/db/sql';
import { CrmError, invalid, notFound } from '../crm/errors';
import { emit } from '../crm/events';
import { decodeCursor, paginate } from '../crm/util';
import { trashCutoff } from '../pages/media';
import { getWorkspace } from '../workspace/settings';
import {
  accessOf,
  anyRow,
  assertEntityKind,
  assertLocale,
  copyRulesAndTranslations,
  ENTITY_TABLES,
  isEmptyContent,
  iso,
  liveParent,
  liveRow,
  matchModeOf,
  parseContent,
  rulesOf,
  sanitizeContent,
  translationOf,
  translationsOf,
  writeAccess,
  type CourseRow,
  type EventRow,
  type LessonRow,
  type ModuleRow,
} from './model';
import { queueCourseRecalc, shiftEnrollments } from './progress';
import { cascadeVideos, lessonVideos } from './videos';

/**
 * Courses content in the TenantDb (merged into `crmOps` via `coursesOps`):
 * CRUD of events, courses, modules and lessons, order, publish, trash with
 * cascade, duplicate, translations. One transaction per call.
 */

type Deleted = { id: string; deleted: true };

// ------------------------------------------------------------- serializers

function base(row: EventRow | CourseRow | ModuleRow | LessonRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    tag_match_mode: row.tag_match_mode,
    created_by: row.created_by,
    created_at: iso(row.created_at) ?? '',
    updated_at: iso(row.updated_at) ?? '',
    deleted_at: iso(row.deleted_at),
  };
}

type EventListRow = EventRow & { course_count: number };
type CourseListRow = CourseRow & {
  module_count: number;
  lesson_count: number;
  published_lesson_count: number;
  videos_ready: number;
  videos_processing: number;
  videos_failed: number;
};
type ModuleListRow = ModuleRow & { lesson_count: number };
type LessonListRow = LessonRow & { course_id: string; file_count: number };

function eventsOut(ctx: CrmContext, rows: readonly EventListRow[]): CourseEvent[] {
  const rules = rulesOf(
    ctx,
    'event',
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({
    ...base(row),
    access: accessOf(row.tag_match_mode, rules.get(row.id)),
    image_file: row.image_file,
    position: row.position,
    course_count: row.course_count,
  }));
}

function coursesOut(ctx: CrmContext, rows: readonly CourseListRow[]): Course[] {
  const rules = rulesOf(
    ctx,
    'course',
    rows.map((r) => r.id),
  );
  return rows.map((row) => {
    const locale = row.locale;
    assertLocale(locale);
    return {
      ...base(row),
      access: accessOf(row.tag_match_mode, rules.get(row.id)),
      event_id: row.event_id,
      image_file: row.image_file,
      locale,
      status: row.status,
      published_at: iso(row.published_at),
      position: row.position,
      module_count: row.module_count,
      lesson_count: row.lesson_count,
      published_lesson_count: row.published_lesson_count,
      video_counts: {
        ready: row.videos_ready,
        processing: row.videos_processing,
        failed: row.videos_failed,
      },
    };
  });
}

function modulesOut(ctx: CrmContext, rows: readonly ModuleListRow[]): CourseModule[] {
  const rules = rulesOf(
    ctx,
    'module',
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({
    ...base(row),
    access: accessOf(row.tag_match_mode, rules.get(row.id)),
    course_id: row.course_id,
    position: row.position,
    lessons_desc: row.lessons_desc === 1,
    lesson_count: row.lesson_count,
  }));
}

function lessonsOut(ctx: CrmContext, rows: readonly LessonListRow[]): CourseLesson[] {
  const rules = rulesOf(
    ctx,
    'lesson',
    rows.map((r) => r.id),
  );
  const videos = lessonVideos(
    ctx,
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({
    ...base(row),
    access: accessOf(row.tag_match_mode, rules.get(row.id)),
    module_id: row.module_id,
    course_id: row.course_id,
    status: row.status,
    published_at: iso(row.published_at),
    position: row.position,
    file_count: row.file_count,
    videos: videos.get(row.id) ?? [],
  }));
}

/** Live videos of the live lessons of course `c` matching `where`. */
const courseVideoCount = (where: string): string =>
  `(SELECT COUNT(*) FROM course_videos v JOIN course_lessons l ON l.id = v.lesson_id
    JOIN course_modules m ON m.id = l.module_id
    WHERE m.course_id = c.id AND m.deleted_at IS NULL AND l.deleted_at IS NULL AND v.deleted_at IS NULL AND ${where})`;

const EVENT_SELECT = `SELECT e.*,
  (SELECT COUNT(*) FROM courses c WHERE c.event_id = e.id AND c.deleted_at IS NULL) AS course_count
  FROM course_events e`;
const COURSE_SELECT = `SELECT c.*,
  (SELECT COUNT(*) FROM course_modules m WHERE m.course_id = c.id AND m.deleted_at IS NULL) AS module_count,
  (SELECT COUNT(*) FROM course_lessons l JOIN course_modules m ON m.id = l.module_id
    WHERE m.course_id = c.id AND m.deleted_at IS NULL AND l.deleted_at IS NULL) AS lesson_count,
  (SELECT COUNT(*) FROM course_lessons l JOIN course_modules m ON m.id = l.module_id
    WHERE m.course_id = c.id AND m.deleted_at IS NULL AND l.deleted_at IS NULL AND l.status = 'published') AS published_lesson_count,
  ${courseVideoCount("v.status = 'ready'")} AS videos_ready,
  ${courseVideoCount("v.status IN ('queued', 'processing')")} AS videos_processing,
  ${courseVideoCount("v.status = 'failed'")} AS videos_failed
  FROM courses c`;
const MODULE_SELECT = `SELECT m.*,
  (SELECT COUNT(*) FROM course_lessons l WHERE l.module_id = m.id AND l.deleted_at IS NULL) AS lesson_count
  FROM course_modules m`;
const LESSON_SELECT = `SELECT l.*, m.course_id,
  (SELECT COUNT(*) FROM course_lesson_files f WHERE f.lesson_id = l.id AND f.deleted_at IS NULL) AS file_count
  FROM course_lessons l JOIN course_modules m ON m.id = l.module_id`;

function eventOut(ctx: CrmContext, id: string): CourseEventDetail {
  const row = ctx.db.all<EventListRow>(`${EVENT_SELECT} WHERE e.id = ?`, id)[0];
  if (row === undefined) throw notFound('course event', id);
  return { ...eventsOut(ctx, [row])[0]!, translations: translationsOf(ctx, 'event', id) };
}

function courseRow(ctx: CrmContext, id: string): CourseListRow {
  const row = ctx.db.all<CourseListRow>(`${COURSE_SELECT} WHERE c.id = ?`, id)[0];
  if (row === undefined) throw notFound('course', id);
  return row;
}

function courseOut(ctx: CrmContext, id: string): CourseDetail {
  return {
    ...coursesOut(ctx, [courseRow(ctx, id)])[0]!,
    translations: translationsOf(ctx, 'course', id),
  };
}

function moduleOut(ctx: CrmContext, id: string): CourseModuleDetail {
  const row = ctx.db.all<ModuleListRow>(`${MODULE_SELECT} WHERE m.id = ?`, id)[0];
  if (row === undefined) throw notFound('course module', id);
  return { ...modulesOut(ctx, [row])[0]!, translations: translationsOf(ctx, 'module', id) };
}

function lessonOut(ctx: CrmContext, id: string): CourseLessonDetail {
  const row = ctx.db.all<LessonListRow>(`${LESSON_SELECT} WHERE l.id = ?`, id)[0];
  if (row === undefined) throw notFound('course lesson', id);
  return {
    ...lessonsOut(ctx, [row])[0]!,
    content: parseContent(row.content),
    translations: translationsOf(ctx, 'lesson', id),
  };
}

// ----------------------------------------------------------------- helpers

/** An image of the media library, not in its trash. */
function checkImage(ctx: CrmContext, file: string | null | undefined): void {
  if (file === undefined || file === null) return;
  const row = ctx.db.all<{ content_type: string }>(
    `SELECT content_type FROM media_files WHERE file = ? AND deleted_at IS NULL`,
    file,
  )[0];
  if (row === undefined) throw invalid('image_file', `media file ${file} not found`);
  if (!row.content_type.startsWith('image/')) throw invalid('image_file', 'not an image');
}

/** Next position among the live rows sharing `parent` (`column IS value`). */
export function nextPosition(
  ctx: CrmContext,
  table: string,
  parent: { column: string; value: string | null } | null,
): number {
  const row = ctx.db.all<{ p: number }>(
    `SELECT COALESCE(MAX(position), -1) + 1 AS p FROM ${table} WHERE deleted_at IS NULL${
      parent === null ? '' : ` AND ${parent.column} IS ?`
    }`,
    ...(parent === null ? [] : [parent.value]),
  )[0];
  return row?.p ?? 0;
}

function likePattern(q: string | undefined): string | null {
  const trimmed = q?.trim() ?? '';
  return trimmed === '' ? null : `%${trimmed.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * `include_total=true` of a list: the rows of `from` (a table and its WHERE,
 * the same filters as the page without the cursor), else null.
 */
export function countIf(
  ctx: CrmContext,
  includeTotal: 'true' | 'false' | undefined,
  from: string,
  params: readonly SqlValue[],
): number | null {
  if (includeTotal !== 'true') return null;
  return ctx.db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`, ...params)[0]?.n ?? 0;
}

/** Keyset on (position, id). */
export function positionCursor(
  cursor: string | undefined,
): { position: number; id: string } | null {
  if (cursor === undefined) return null;
  const decoded = decodeCursor(cursor);
  if (typeof decoded.v !== 'number') throw new CrmError('bad_request', 'invalid cursor');
  return { position: decoded.v, id: decoded.id };
}

/** Writes `position` 0..n-1 in the given order; the ids must be exactly the live children. */
function reorder(
  ctx: CrmContext,
  table: string,
  parent: { column: string; value: string | null } | null,
  ids: readonly string[],
): { ids: string[] } {
  const live = new Set(
    ctx.db
      .all<{ id: string }>(
        `SELECT id FROM ${table} WHERE deleted_at IS NULL${parent === null ? '' : ` AND ${parent.column} IS ?`}`,
        ...(parent === null ? [] : [parent.value]),
      )
      .map((r) => r.id),
  );
  const given = new Set(ids);
  if (given.size !== ids.length) throw invalid('ids', 'duplicate ids');
  const stranger = ids.find((id) => !live.has(id));
  if (stranger !== undefined) throw invalid('ids', `${stranger} is not a child of this parent`);
  if (given.size !== live.size)
    throw invalid('ids', 'every child of the parent must be listed once');
  ids.forEach((id, position) =>
    ctx.db.run(`UPDATE ${table} SET position = ? WHERE id = ?`, position, id),
  );
  return { ids: [...ids] };
}

const CHILDREN: Readonly<
  Record<
    CourseEntityKind | 'file',
    { table: string; fk: string; kind: CourseEntityKind | 'file' } | null
  >
> = {
  event: { table: 'courses', fk: 'event_id', kind: 'course' },
  course: { table: 'course_modules', fk: 'course_id', kind: 'module' },
  module: { table: 'course_lessons', fk: 'module_id', kind: 'lesson' },
  lesson: { table: 'course_lesson_files', fk: 'lesson_id', kind: 'file' },
  file: null,
};

/**
 * Moves the subtree below `id` between trash states: `from` → `to` on every
 * descendant whose `deleted_at IS from` (null = live). Deleting stamps the
 * whole subtree with the root's timestamp; restoring brings back only what
 * carries it, so content deleted earlier on its own stays in the trash.
 * Returns the ids moved per level.
 */
function cascade(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
  from: number | null,
  to: number | null,
  now: number,
): Partial<Record<CourseEntityKind | 'file', string[]>> {
  const moved: Partial<Record<CourseEntityKind | 'file', string[]>> = {};
  let level = CHILDREN[kind];
  let parents = [id];
  while (level !== null && parents.length > 0) {
    // Below a lesson: its files (next statement) and its videos.
    if (level.kind === 'file') cascadeVideos(ctx, parents, from, to, now);
    parents = ctx.db
      .all<{ id: string }>(
        `UPDATE ${level.table} SET deleted_at = ?, updated_at = ?
         WHERE ${level.fk} IN (SELECT value FROM json_each(?)) AND deleted_at IS ? RETURNING id`,
        to,
        now,
        JSON.stringify(parents),
        from,
      )
      .map((r) => r.id);
    moved[level.kind] = parents;
    level = CHILDREN[level.kind];
  }
  return moved;
}

/**
 * Student counters after `id` and its subtree moved in or out of the trash
 * (L5): a lesson or the lessons of a module shift the enrollments of their
 * course; a course or the courses of an event are rebuilt in batches by the
 * TenantDb alarm (every enrollment of the course moves).
 */
function countersAfterMove(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
  moved: Partial<Record<CourseEntityKind | 'file', string[]>>,
  change: 'delete' | 'restore',
  now: number,
): void {
  if (kind === 'event' || kind === 'course') {
    queueCourseRecalc(ctx.db, kind === 'course' ? [id] : (moved.course ?? []), now);
    return;
  }
  const lessons = kind === 'lesson' ? [id] : (moved.lesson ?? []);
  const courseId = ctx.db.all<{ course_id: string }>(
    kind === 'lesson'
      ? `SELECT m.course_id FROM course_lessons l JOIN course_modules m ON m.id = l.module_id WHERE l.id = ?`
      : `SELECT course_id FROM course_modules WHERE id = ?`,
    id,
  )[0]?.course_id;
  if (courseId !== undefined) shiftEnrollments(ctx.db, courseId, lessons, change, now);
}

function softDelete(ctx: CrmContext, kind: CourseEntityKind, id: string): Deleted {
  liveRow(ctx, kind, id);
  const now = ctx.now();
  ctx.db.run(
    `UPDATE ${ENTITY_TABLES[kind]} SET deleted_at = ?, updated_at = ? WHERE id = ?`,
    now,
    now,
    id,
  );
  countersAfterMove(ctx, kind, id, cascade(ctx, kind, id, null, now, now), 'delete', now);
  return { id, deleted: true };
}

/**
 * Brings an entity back from the trash with the descendants deleted together
 * with it; it takes its old place among its siblings, or goes last when a
 * live sibling holds that position now (e.g. after a reorder). Its parent
 * must be live (409). Past the 30 days it is gone (404): the purge may
 * already be deleting its files, so it never comes back half purged.
 */
function restore(
  ctx: CrmContext,
  kind: CourseEntityKind,
  id: string,
  parent: { kind: CourseEntityKind; column: string; value: string | null } | null,
): void {
  const row = anyRow<{ deleted_at: number | null; position: number }>(ctx, kind, id);
  if (row.deleted_at === null) return;
  if (row.deleted_at < trashCutoff(ctx.now())) throw notFound(kind, id);
  if (parent !== null && parent.value !== null) {
    const owner = anyRow<{ deleted_at: number | null }>(ctx, parent.kind, parent.value);
    if (owner.deleted_at !== null) {
      throw new CrmError('conflict', `restore the ${parent.kind} ${parent.value} first`, [
        { path: parent.column, message: 'parent_deleted' },
      ]);
    }
  }
  const table = ENTITY_TABLES[kind];
  const taken =
    ctx.db.all<{ id: string }>(
      `SELECT id FROM ${table} WHERE deleted_at IS NULL AND position = ?${
        parent === null ? '' : ` AND ${parent.column} IS ?`
      } LIMIT 1`,
      row.position,
      ...(parent === null ? [] : [parent.value]),
    ).length > 0;
  const position = taken
    ? nextPosition(
        ctx,
        table,
        parent === null ? null : { column: parent.column, value: parent.value },
      )
    : row.position;
  const now = ctx.now();
  ctx.db.run(
    `UPDATE ${table} SET deleted_at = NULL, position = ?, updated_at = ? WHERE id = ?`,
    position,
    now,
    id,
  );
  countersAfterMove(
    ctx,
    kind,
    id,
    cascade(ctx, kind, id, row.deleted_at, null, now),
    'restore',
    now,
  );
}

/** Changes the status; true when the entity moved to published. */
function setStatus(
  ctx: CrmContext,
  kind: 'course' | 'lesson',
  id: string,
  status: CourseStatus,
): boolean {
  const before = liveRow<CourseRow | LessonRow>(ctx, kind, id);
  const now = ctx.now();
  // published_at records every move to published; it stays when going back to draft.
  ctx.db.run(
    `UPDATE ${ENTITY_TABLES[kind]} SET
       published_at = CASE WHEN ? = 'published' AND status <> 'published' THEN ? ELSE published_at END,
       status = ?, updated_at = ?
     WHERE id = ?`,
    status,
    now,
    status,
    now,
    id,
  );
  // Student percentages and completions count the published lessons only (nothing moves without a change).
  if (kind === 'lesson' && before.status !== status) {
    const courseId = ctx.db.all<{ course_id: string }>(
      `SELECT course_id FROM course_modules WHERE id = ?`,
      (before as LessonRow).module_id,
    )[0]?.course_id;
    if (courseId !== undefined) {
      shiftEnrollments(
        ctx.db,
        courseId,
        [id],
        status === 'published' ? 'publish' : 'unpublish',
        now,
      );
    }
  }
  return status === 'published' && before.status !== 'published';
}

/** SET clause of a PATCH: only the provided fields. */
function patch(
  ctx: CrmContext,
  table: string,
  id: string,
  fields: Record<string, SqlValue | undefined>,
): void {
  const entries = Object.entries(fields).filter(
    (entry): entry is [string, SqlValue] => entry[1] !== undefined,
  );
  ctx.db.run(
    `UPDATE ${table} SET ${[...entries.map(([key]) => `${key} = ?`), 'updated_at = ?'].join(', ')} WHERE id = ?`,
    ...entries.map(([, value]) => value),
    ctx.now(),
    id,
  );
}

// ------------------------------------------------------------------ events

export function listEvents(
  ctx: CrmContext,
  input: ListCourseEventsQuery,
): PageWithTotal<CourseEvent> {
  const after = positionCursor(input.cursor);
  const like = likePattern(input.q);
  const filter = `(? = 1 OR e.deleted_at IS NULL) AND (? IS NULL OR lower(e.title) LIKE ? ESCAPE '\\')`;
  const filterParams = [input.include_deleted === 'true' ? 1 : 0, like, like];
  const rows = ctx.db.all<EventListRow>(
    `${EVENT_SELECT}
     WHERE ${filter} AND (? IS NULL OR e.position > ? OR (e.position = ? AND e.id > ?))
     ORDER BY e.position, e.id LIMIT ?`,
    ...filterParams,
    after?.position ?? null,
    after?.position ?? null,
    after?.position ?? null,
    after?.id ?? null,
    input.limit + 1,
  );
  const page = paginate(rows, input.limit, (row) => ({ v: row.position, id: row.id }));
  return {
    data: eventsOut(ctx, page.rows),
    next_cursor: page.nextCursor,
    total: countIf(ctx, input.include_total, `course_events e WHERE ${filter}`, filterParams),
  };
}

export function getEvent(ctx: CrmContext, input: { id: string }): CourseEventDetail {
  return eventOut(ctx, input.id);
}

export function createEvent(ctx: CrmContext, input: CreateCourseEventInput): CourseEventDetail {
  checkImage(ctx, input.image_file);
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO course_events (id, title, description, image_file, position, tag_match_mode, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.title,
    input.description ?? '',
    input.image_file ?? null,
    nextPosition(ctx, 'course_events', null),
    matchModeOf(input, 'any'),
    ctx.actor.id,
    now,
    now,
  );
  writeAccess(ctx, 'event', id, input.access);
  return eventOut(ctx, id);
}

export function updateEvent(
  ctx: CrmContext,
  input: { id: string; data: UpdateCourseEventInput },
): CourseEventDetail {
  const row = liveRow<EventRow>(ctx, 'event', input.id);
  const d = input.data;
  checkImage(ctx, d.image_file);
  patch(ctx, 'course_events', row.id, {
    title: d.title,
    description: d.description,
    image_file: d.image_file,
    tag_match_mode: matchModeOf(d, row.tag_match_mode),
  });
  writeAccess(ctx, 'event', row.id, d.access);
  return eventOut(ctx, row.id);
}

/** The event and everything below it go to the trash together. */
export function deleteEvent(ctx: CrmContext, input: { id: string }): Deleted {
  return softDelete(ctx, 'event', input.id);
}

export function restoreEvent(ctx: CrmContext, input: { id: string }): CourseEventDetail {
  restore(ctx, 'event', input.id, null);
  return eventOut(ctx, input.id);
}

export function reorderEvents(ctx: CrmContext, input: { ids: string[] }): { ids: string[] } {
  return reorder(ctx, 'course_events', null, input.ids);
}

// ----------------------------------------------------------------- courses

export function listCourses(ctx: CrmContext, input: ListCoursesQuery): PageWithTotal<Course> {
  const after = positionCursor(input.cursor);
  const like = likePattern(input.q);
  const eventFilter =
    input.event_id === undefined ? 'any' : input.event_id === 'none' ? 'none' : 'id';
  const filter = `(? = 1 OR c.deleted_at IS NULL)
       AND (? = 'any' OR (? = 'none' AND c.event_id IS NULL) OR (? = 'id' AND c.event_id = ?))
       AND (? IS NULL OR c.status = ?) AND (? IS NULL OR lower(c.title) LIKE ? ESCAPE '\\')`;
  const filterParams = [
    input.include_deleted === 'true' ? 1 : 0,
    eventFilter,
    eventFilter,
    eventFilter,
    eventFilter === 'id' ? (input.event_id ?? null) : null,
    input.status ?? null,
    input.status ?? null,
    like,
    like,
  ];
  const rows = ctx.db.all<CourseListRow>(
    `${COURSE_SELECT}
     WHERE ${filter}
       AND (? IS NULL OR c.position > ? OR (c.position = ? AND c.id > ?))
     ORDER BY c.position, c.id LIMIT ?`,
    ...filterParams,
    after?.position ?? null,
    after?.position ?? null,
    after?.position ?? null,
    after?.id ?? null,
    input.limit + 1,
  );
  const page = paginate(rows, input.limit, (row) => ({ v: row.position, id: row.id }));
  return {
    data: coursesOut(ctx, page.rows),
    next_cursor: page.nextCursor,
    total: countIf(ctx, input.include_total, `courses c WHERE ${filter}`, filterParams),
  };
}

export function getCourse(ctx: CrmContext, input: { id: string }): CourseDetail {
  return courseOut(ctx, input.id);
}

export function createCourse(ctx: CrmContext, input: CreateCourseInput): CourseDetail {
  const eventId = input.event_id ?? null;
  if (eventId !== null) liveParent(ctx, 'event', eventId, 'event_id');
  checkImage(ctx, input.image_file);
  const locale = input.locale ?? getWorkspace(ctx).language ?? DEFAULT_LOCALE;
  assertLocale(locale);
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO courses (id, event_id, title, description, image_file, locale, status, position, tag_match_mode,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    id,
    eventId,
    input.title,
    input.description ?? '',
    input.image_file ?? null,
    locale,
    nextPosition(ctx, 'courses', { column: 'event_id', value: eventId }),
    matchModeOf(input, 'any'),
    ctx.actor.id,
    now,
    now,
  );
  writeAccess(ctx, 'course', id, input.access);
  return courseOut(ctx, id);
}

export function updateCourse(
  ctx: CrmContext,
  input: { id: string; data: UpdateCourseInput },
): CourseDetail {
  const row = liveRow<CourseRow>(ctx, 'course', input.id);
  const d = input.data;
  checkImage(ctx, d.image_file);
  if (d.locale !== undefined) assertLocale(d.locale);
  let position: number | undefined;
  if (d.event_id !== undefined && d.event_id !== row.event_id) {
    if (d.event_id !== null) liveParent(ctx, 'event', d.event_id, 'event_id');
    position = nextPosition(ctx, 'courses', { column: 'event_id', value: d.event_id });
  }
  patch(ctx, 'courses', row.id, {
    title: d.title,
    event_id: d.event_id,
    position,
    description: d.description,
    image_file: d.image_file,
    locale: d.locale,
    tag_match_mode: matchModeOf(d, row.tag_match_mode),
  });
  writeAccess(ctx, 'course', row.id, d.access);
  return courseOut(ctx, row.id);
}

export function deleteCourse(ctx: CrmContext, input: { id: string }): Deleted {
  return softDelete(ctx, 'course', input.id);
}

export function restoreCourse(ctx: CrmContext, input: { id: string }): CourseDetail {
  const row = anyRow<CourseRow>(ctx, 'course', input.id);
  restore(ctx, 'course', row.id, { kind: 'event', column: 'event_id', value: row.event_id });
  return courseOut(ctx, row.id);
}

export function publishCourse(ctx: CrmContext, input: { id: string }): CourseDetail {
  setStatus(ctx, 'course', input.id, 'published');
  return courseOut(ctx, input.id);
}

export function unpublishCourse(ctx: CrmContext, input: { id: string }): CourseDetail {
  setStatus(ctx, 'course', input.id, 'draft');
  return courseOut(ctx, input.id);
}

/** Courses outside any event (`event_id` null) or of one event. */
export function reorderCourses(
  ctx: CrmContext,
  input: { event_id: string | null; ids: string[] },
): { ids: string[] } {
  if (input.event_id !== null) liveRow(ctx, 'event', input.event_id);
  return reorder(ctx, 'courses', { column: 'event_id', value: input.event_id }, input.ids);
}

/**
 * Copy of a course in draft: structure, texts, translations and access rules
 * of the modules and lessons not in the trash. Lessons are copied in draft
 * too; attachments and videos are not copied.
 */
export function duplicateCourse(
  ctx: CrmContext,
  input: { id: string; data: DuplicateCourseInput },
): CourseDetail {
  const source = liveRow<CourseRow>(ctx, 'course', input.id);
  const now = ctx.now();
  const courseId = ctx.newId();
  ctx.db.run(
    `INSERT INTO courses (id, event_id, title, description, image_file, locale, status, position, tag_match_mode,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    courseId,
    source.event_id,
    input.data.title ?? `${source.title} (copy)`.slice(0, 200),
    source.description,
    source.image_file,
    source.locale,
    nextPosition(ctx, 'courses', { column: 'event_id', value: source.event_id }),
    source.tag_match_mode,
    ctx.actor.id,
    now,
    now,
  );
  copyRulesAndTranslations(ctx, 'course', source.id, courseId, now);
  const modules = ctx.db.all<ModuleRow>(
    `SELECT * FROM course_modules WHERE course_id = ? AND deleted_at IS NULL ORDER BY position, id`,
    source.id,
  );
  for (const module of modules) {
    const moduleId = ctx.newId();
    ctx.db.run(
      `INSERT INTO course_modules (id, course_id, title, description, position, lessons_desc, tag_match_mode,
         created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      moduleId,
      courseId,
      module.title,
      module.description,
      module.position,
      module.lessons_desc,
      module.tag_match_mode,
      ctx.actor.id,
      now,
      now,
    );
    copyRulesAndTranslations(ctx, 'module', module.id, moduleId, now);
    const lessons = ctx.db.all<LessonRow>(
      `SELECT * FROM course_lessons WHERE module_id = ? AND deleted_at IS NULL ORDER BY position, id`,
      module.id,
    );
    for (const lesson of lessons) {
      const lessonId = ctx.newId();
      ctx.db.run(
        `INSERT INTO course_lessons (id, module_id, title, description, content, status, position, tag_match_mode,
           created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
        lessonId,
        moduleId,
        lesson.title,
        lesson.description,
        lesson.content,
        lesson.position,
        lesson.tag_match_mode,
        ctx.actor.id,
        now,
        now,
      );
      copyRulesAndTranslations(ctx, 'lesson', lesson.id, lessonId, now);
    }
  }
  return courseOut(ctx, courseId);
}

/** Modules and lessons in admin order (position), live ones unless asked otherwise. */
export function courseOutline(
  ctx: CrmContext,
  input: { id: string; include_deleted?: 'true' | 'false' },
): CourseOutline {
  const course = coursesOut(ctx, [courseRow(ctx, input.id)])[0]!;
  const all = input.include_deleted === 'true' ? 1 : 0;
  const modules = modulesOut(
    ctx,
    ctx.db.all<ModuleListRow>(
      `${MODULE_SELECT} WHERE m.course_id = ? AND (? = 1 OR m.deleted_at IS NULL) ORDER BY m.position, m.id`,
      course.id,
      all,
    ),
  );
  const lessons = lessonsOut(
    ctx,
    ctx.db.all<LessonListRow>(
      `${LESSON_SELECT} WHERE m.course_id = ? AND (? = 1 OR (l.deleted_at IS NULL AND m.deleted_at IS NULL))
       ORDER BY l.position, l.id`,
      course.id,
      all,
    ),
  );
  return {
    course,
    modules: modules.map((module) => ({
      ...module,
      lessons: lessons.filter((l) => l.module_id === module.id),
    })),
  };
}

// ----------------------------------------------------------------- modules

export function getModule(ctx: CrmContext, input: { id: string }): CourseModuleDetail {
  return moduleOut(ctx, input.id);
}

export function createModule(ctx: CrmContext, input: CreateCourseModuleInput): CourseModuleDetail {
  liveParent(ctx, 'course', input.course_id, 'course_id');
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO course_modules (id, course_id, title, description, position, lessons_desc, tag_match_mode,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.course_id,
    input.title,
    input.description ?? '',
    nextPosition(ctx, 'course_modules', { column: 'course_id', value: input.course_id }),
    input.lessons_desc === true ? 1 : 0,
    matchModeOf(input, 'any'),
    ctx.actor.id,
    now,
    now,
  );
  writeAccess(ctx, 'module', id, input.access);
  return moduleOut(ctx, id);
}

export function updateModule(
  ctx: CrmContext,
  input: { id: string; data: UpdateCourseModuleInput },
): CourseModuleDetail {
  const row = liveRow<ModuleRow>(ctx, 'module', input.id);
  const d = input.data;
  patch(ctx, 'course_modules', row.id, {
    title: d.title,
    description: d.description,
    lessons_desc: d.lessons_desc === undefined ? undefined : d.lessons_desc ? 1 : 0,
    tag_match_mode: matchModeOf(d, row.tag_match_mode),
  });
  writeAccess(ctx, 'module', row.id, d.access);
  return moduleOut(ctx, row.id);
}

export function deleteModule(ctx: CrmContext, input: { id: string }): Deleted {
  return softDelete(ctx, 'module', input.id);
}

export function restoreModule(ctx: CrmContext, input: { id: string }): CourseModuleDetail {
  const row = anyRow<ModuleRow>(ctx, 'module', input.id);
  restore(ctx, 'module', row.id, { kind: 'course', column: 'course_id', value: row.course_id });
  return moduleOut(ctx, row.id);
}

export function reorderModules(
  ctx: CrmContext,
  input: { course_id: string; ids: string[] },
): { ids: string[] } {
  liveRow(ctx, 'course', input.course_id);
  return reorder(ctx, 'course_modules', { column: 'course_id', value: input.course_id }, input.ids);
}

// ----------------------------------------------------------------- lessons

export function getLesson(ctx: CrmContext, input: { id: string }): CourseLessonDetail {
  return lessonOut(ctx, input.id);
}

export function createLesson(ctx: CrmContext, input: CreateCourseLessonInput): CourseLessonDetail {
  liveParent(ctx, 'module', input.module_id, 'module_id');
  const content =
    input.content === undefined || input.content === null
      ? null
      : sanitizeContent(input.content, 'content');
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO course_lessons (id, module_id, title, description, content, status, position, tag_match_mode,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    id,
    input.module_id,
    input.title,
    input.description ?? '',
    content,
    nextPosition(ctx, 'course_lessons', { column: 'module_id', value: input.module_id }),
    matchModeOf(input, 'any'),
    ctx.actor.id,
    now,
    now,
  );
  writeAccess(ctx, 'lesson', id, input.access);
  return lessonOut(ctx, id);
}

/** A lesson moves only between modules of its own course, and goes last. */
export function updateLesson(
  ctx: CrmContext,
  input: { id: string; data: UpdateCourseLessonInput },
): CourseLessonDetail {
  const row = liveRow<LessonRow>(ctx, 'lesson', input.id);
  const d = input.data;
  let position: number | undefined;
  if (d.module_id !== undefined && d.module_id !== row.module_id) {
    const target = liveParent<ModuleRow>(ctx, 'module', d.module_id, 'module_id');
    const current = anyRow<ModuleRow>(ctx, 'module', row.module_id);
    if (target.course_id !== current.course_id) {
      throw new CrmError(
        'validation_failed',
        'a lesson can only move to a module of the same course',
        [{ path: 'module_id', message: 'cross_course_move' }],
      );
    }
    position = nextPosition(ctx, 'course_lessons', { column: 'module_id', value: target.id });
  }
  patch(ctx, 'course_lessons', row.id, {
    module_id: d.module_id,
    position,
    title: d.title,
    description: d.description,
    content:
      d.content === undefined
        ? undefined
        : d.content === null
          ? null
          : sanitizeContent(d.content, 'content'),
    tag_match_mode: matchModeOf(d, row.tag_match_mode),
  });
  writeAccess(ctx, 'lesson', row.id, d.access);
  return lessonOut(ctx, row.id);
}

export function deleteLesson(ctx: CrmContext, input: { id: string }): Deleted {
  return softDelete(ctx, 'lesson', input.id);
}

export function restoreLesson(ctx: CrmContext, input: { id: string }): CourseLessonDetail {
  const row = anyRow<LessonRow>(ctx, 'lesson', input.id);
  restore(ctx, 'lesson', row.id, { kind: 'module', column: 'module_id', value: row.module_id });
  return lessonOut(ctx, row.id);
}

/**
 * `course.lesson_published` when the lesson becomes published while its course
 * is already published (a new lesson of a running course); launching a course
 * sends nothing for the lessons it already had (spec §3).
 */
export function publishLesson(ctx: CrmContext, input: { id: string }): CourseLessonDetail {
  if (setStatus(ctx, 'lesson', input.id, 'published')) {
    const row = ctx.db.all<{
      module_id: string;
      course_id: string;
      course_status: CourseStatus;
      published_at: number;
    }>(
      `SELECT l.module_id, m.course_id, c.status AS course_status, l.published_at
       FROM course_lessons l JOIN course_modules m ON m.id = l.module_id JOIN courses c ON c.id = m.course_id
       WHERE l.id = ?`,
      input.id,
    )[0];
    if (row?.course_status === 'published') {
      emit(ctx, 'course.lesson_published', {
        courseId: row.course_id,
        moduleId: row.module_id,
        lessonId: input.id,
        publishedAt: iso(row.published_at) ?? '',
      });
    }
  }
  return lessonOut(ctx, input.id);
}

export function unpublishLesson(ctx: CrmContext, input: { id: string }): CourseLessonDetail {
  setStatus(ctx, 'lesson', input.id, 'draft');
  return lessonOut(ctx, input.id);
}

export function reorderLessons(
  ctx: CrmContext,
  input: { module_id: string; ids: string[] },
): { ids: string[] } {
  liveRow(ctx, 'module', input.module_id);
  return reorder(ctx, 'course_lessons', { column: 'module_id', value: input.module_id }, input.ids);
}

// ------------------------------------------------------------ translations

interface TranslationKey {
  entity_kind: string;
  entity_id: string;
  locale: string;
}

function checkTranslationKey(ctx: CrmContext, key: TranslationKey): CourseEntityKind {
  const kind = key.entity_kind;
  assertEntityKind(kind);
  assertLocale(key.locale);
  liveRow(ctx, kind, key.entity_id);
  return kind;
}

/** Replaces a translation; with every field null it is removed. */
export function putTranslation(
  ctx: CrmContext,
  input: TranslationKey & { data: PutCourseTranslationInput },
): { translation: CourseTranslation | null } {
  const kind = checkTranslationKey(ctx, input);
  const d = input.data;
  if (kind !== 'lesson' && d.content != null) throw invalid('content', 'only lessons have content');
  const title = d.title ?? null;
  // An empty description is no override: students see the base text.
  const description = d.description === undefined || d.description === '' ? null : d.description;
  const cleaned = d.content == null ? null : sanitizeContent(d.content, 'content');
  // Nor is an empty document (what the editor leaves once cleared).
  const content = cleaned === null || isEmptyContent(parseContent(cleaned)) ? null : cleaned;
  if (title === null && description === null && content === null) {
    ctx.db.run(
      `DELETE FROM course_translations WHERE entity_kind = ? AND entity_id = ? AND locale = ?`,
      kind,
      input.entity_id,
      input.locale,
    );
    return { translation: null };
  }
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO course_translations (entity_kind, entity_id, locale, title, description, content, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (entity_kind, entity_id, locale) DO UPDATE SET
       title = excluded.title, description = excluded.description, content = excluded.content, updated_at = excluded.updated_at`,
    kind,
    input.entity_id,
    input.locale,
    title,
    description,
    content,
    now,
    now,
  );
  const row = ctx.db.all<Parameters<typeof translationOf>[0]>(
    `SELECT * FROM course_translations WHERE entity_kind = ? AND entity_id = ? AND locale = ?`,
    kind,
    input.entity_id,
    input.locale,
  )[0]!;
  return { translation: translationOf(row) };
}

export function deleteTranslation(
  ctx: CrmContext,
  input: TranslationKey,
): {
  entity_kind: CourseEntityKind;
  entity_id: string;
  locale: CourseTranslation['locale'];
  deleted: true;
} {
  const kind = checkTranslationKey(ctx, input);
  const locale = input.locale;
  assertLocale(locale);
  const removed = ctx.db.all<{ locale: string }>(
    `DELETE FROM course_translations WHERE entity_kind = ? AND entity_id = ? AND locale = ? RETURNING locale`,
    kind,
    input.entity_id,
    locale,
  );
  if (removed.length === 0) throw notFound('translation', `${kind}/${input.entity_id}/${locale}`);
  return { entity_kind: kind, entity_id: input.entity_id, locale, deleted: true };
}
