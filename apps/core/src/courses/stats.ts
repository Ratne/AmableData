import type {
  ContactCourses,
  CourseReport,
  CourseStudentSort,
  CourseStudentsPage,
} from '@amable/api-types';
import { displayName, getContactRow } from '../crm/contacts';
import type { CrmContext } from '../crm/context';
import type { SqlValue } from '../crm/db/sql';
import { CrmError } from '../crm/errors';
import { decodeCursor, paginate, toIso } from '../crm/util';
import { anyRow } from './model';
import { progressPercent, publishedLessonCount } from './progress';

/**
 * Admin statistics of the courses (spec §3): the students of a course on the
 * denormalized counters of `course_enrollments` (keyset on the sort value and
 * the contact id, served by the indexes of migration 0045), the per-lesson
 * report, and the progress of one contact. Deleted contacts are left out.
 */

/** Largest page of the students list (the REST query stops at 200, the CSV export reads 500). */
export const COURSE_STUDENTS_PAGE_MAX = 500;

/**
 * Orders of the list. `contact` is internal, for the CSV export: the contact id never changes
 * while the export reads its pages (a student who watches meanwhile moves in the other orders,
 * and would be read twice or missed).
 */
type CourseStudentOrder = CourseStudentSort | 'contact';

const SORT_COLUMNS: Readonly<Record<CourseStudentOrder, string>> = {
  last_activity: 'e.last_activity_at',
  progress: 'e.completed_lessons',
  watched: 'e.watched_s',
  contact: 'e.contact_id',
};

function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

interface StudentRow {
  contact_id: string;
  given_name: string | null;
  family_name: string | null;
  primary_email: string | null;
  started_at: number;
  last_activity_at: number;
  completed_at: number | null;
  completed_lessons: number;
  watched_s: number;
  sort_value: number | string;
}

export interface ListCourseStudentsInput {
  course_id: string;
  q?: string | undefined;
  sort: CourseStudentOrder;
  direction: 'asc' | 'desc';
  limit: number;
  cursor?: string | undefined;
  include_total?: 'true' | 'false' | undefined;
}

/** The report aggregates of the course are being rebuilt (after a backup restore): not complete yet. */
function rebuildingStats(ctx: CrmContext, courseId: string): boolean {
  return (
    ctx.db.all(`SELECT 1 FROM course_recalc WHERE course_id = ? AND stats = 1`, courseId).length > 0
  );
}

/** `GET /courses/{id}/students`: one page of the enrolled contacts. */
export function listCourseStudents(
  ctx: CrmContext,
  input: ListCourseStudentsInput,
): CourseStudentsPage {
  anyRow(ctx, 'course', input.course_id);
  const limit = Math.min(Math.max(Math.trunc(input.limit), 1), COURSE_STUDENTS_PAGE_MAX);
  const column = SORT_COLUMNS[input.sort];
  const byContact = input.sort === 'contact';
  const dir = input.direction === 'asc' ? 'ASC' : 'DESC';
  const cmp = input.direction === 'asc' ? '>' : '<';
  const filters = ['c.deleted_at IS NULL'];
  const filterParams: (string | number)[] = [];
  const q = input.q?.trim() ?? '';
  if (q !== '') {
    filters.push(
      `(TRIM(COALESCE(c.given_name, '') || ' ' || COALESCE(c.family_name, '')) LIKE ? ESCAPE '\\'
        OR c.primary_email LIKE ? ESCAPE '\\')`,
    );
    filterParams.push(likeContains(q), likeContains(q));
  }
  // By contact the primary key (contact_id, course_id) is walked in order: `+` keeps the planner
  // off the course indexes, which would sort the whole course again for every page.
  const where = [byContact ? '+e.course_id = ?' : 'e.course_id = ?', ...filters];
  const params: (string | number)[] = [input.course_id, ...filterParams];
  if (input.cursor !== undefined) {
    const after = decodeCursor(input.cursor);
    if (byContact) {
      where.push(`e.contact_id ${cmp} ?`);
      params.push(after.id);
    } else {
      if (typeof after.v !== 'number') throw new CrmError('bad_request', 'invalid cursor');
      where.push(`(${column} ${cmp} ? OR (${column} = ? AND e.contact_id ${cmp} ?))`);
      params.push(after.v, after.v, after.id);
    }
  }
  const rows = ctx.db.all<StudentRow>(
    `SELECT e.contact_id, c.given_name, c.family_name, c.primary_email, e.started_at,
       e.last_activity_at, e.completed_at, e.completed_lessons, e.watched_s, ${column} AS sort_value
     FROM course_enrollments e JOIN crm_contacts c ON c.id = e.contact_id
     WHERE ${where.join(' AND ')}
     ORDER BY ${byContact ? `e.contact_id ${dir}` : `${column} ${dir}, e.contact_id ${dir}`} LIMIT ?`,
    ...params,
    limit + 1,
  );
  const page = paginate(rows, limit, (r) => ({ v: r.sort_value, id: r.contact_id }));
  const published = publishedLessonCount(ctx.db, input.course_id);
  const total =
    input.include_total !== 'true'
      ? null
      : q === '' && !rebuildingStats(ctx, input.course_id)
        ? // Without a filter, the total of the report aggregates (L5): no count over the course.
          (ctx.db.all<{ n: number }>(
            `SELECT students AS n FROM course_stats WHERE course_id = ?`,
            input.course_id,
          )[0]?.n ?? 0)
        : (ctx.db.all<{ n: number }>(
            `SELECT COUNT(*) AS n FROM course_enrollments e JOIN crm_contacts c ON c.id = e.contact_id
             WHERE e.course_id = ? AND ${filters.join(' AND ')}`,
            input.course_id,
            ...filterParams,
          )[0]?.n ?? 0);
  return {
    data: page.rows.map((r) => ({
      contact_id: r.contact_id,
      name: displayName(r),
      email: r.primary_email,
      started_at: toIso(r.started_at),
      last_activity_at: toIso(r.last_activity_at),
      completed_at: toIso(r.completed_at),
      completed_lessons: r.completed_lessons,
      percent: progressPercent(r.completed_lessons, published),
      watched_s: r.watched_s,
    })),
    next_cursor: page.nextCursor,
    total,
    published_lessons: published,
  };
}

/** Lessons of a course not in the trash, in admin order (modules, then lessons, by position). */
function liveLessonsOf<T extends object>(
  ctx: CrmContext,
  select: string,
  join: string,
  where: string,
  ...params: SqlValue[]
): T[] {
  return ctx.db.all<T>(
    `SELECT ${select} FROM course_lessons l JOIN course_modules m ON m.id = l.module_id ${join}
     WHERE ${where} AND l.deleted_at IS NULL AND m.deleted_at IS NULL
     ORDER BY m.course_id, m.position, m.id, l.position, l.id`,
    ...params,
  );
}

/** Furthest point of a video over its length, whole percent rounded down (null without a length). */
function videoPercent(max: number, duration: number | null): number | null {
  if (duration === null || duration <= 0) return null;
  return Math.min(100, Math.floor((max * 100) / duration));
}

/** `GET /courses/{id}/report`: per lesson, started and completed counts, average time and video reached. */
export function courseReport(ctx: CrmContext, input: { course_id: string }): CourseReport {
  anyRow(ctx, 'course', input.course_id);
  const lessons = liveLessonsOf<{
    id: string;
    module_id: string;
    module_title: string;
    title: string;
    status: 'draft' | 'published';
  }>(
    ctx,
    'l.id, l.module_id, m.title AS module_title, l.title, l.status',
    '',
    'm.course_id = ?',
    input.course_id,
  );
  // Aggregates kept by the triggers of migration 0046: one row per lesson, never the progress rows.
  const stats = new Map(
    ctx.db
      .all<{
        lesson_id: string;
        started: number;
        completed: number;
        video_rows: number;
        watched_sum: number;
        ratio_sum: number;
      }>(
        `SELECT lesson_id, started, completed, video_rows, watched_sum, ratio_sum
         FROM course_lesson_stats WHERE course_id = ?`,
        input.course_id,
      )
      .map((r) => [r.lesson_id, r]),
  );
  const totals = ctx.db.all<{ students: number; completed: number }>(
    `SELECT students, completed FROM course_stats WHERE course_id = ?`,
    input.course_id,
  )[0];
  return {
    course_id: input.course_id,
    published_lessons: publishedLessonCount(ctx.db, input.course_id),
    students: totals?.students ?? 0,
    completed: totals?.completed ?? 0,
    lessons: lessons.map((lesson) => {
      const row = stats.get(lesson.id);
      const videoRows = row?.video_rows ?? 0;
      const ratio = row === undefined || videoRows <= 0 ? null : row.ratio_sum / videoRows;
      return {
        ...lesson,
        started: row?.started ?? 0,
        completed: row?.completed ?? 0,
        avg_watched_s: row === undefined || videoRows <= 0 ? null : row.watched_sum / videoRows,
        // Rounded down like every percentage of the courses (the epsilon absorbs float noise).
        avg_percent: ratio === null ? null : Math.floor(ratio * 100 + 1e-9),
      };
    }),
  };
}

/** `GET /contacts/{id}/courses`: every course the contact started (not in the trash) with every lesson. */
export function contactCourses(ctx: CrmContext, input: { contact_id: string }): ContactCourses {
  const contact = getContactRow(ctx, input.contact_id);
  const enrollments = ctx.db.all<{
    course_id: string;
    title: string;
    status: 'draft' | 'published';
    started_at: number;
    last_activity_at: number;
    completed_at: number | null;
    completed_lessons: number;
    watched_s: number;
  }>(
    `SELECT e.course_id, c.title, c.status, e.started_at, e.last_activity_at, e.completed_at,
       e.completed_lessons, e.watched_s
     FROM course_enrollments e JOIN courses c ON c.id = e.course_id
     WHERE e.contact_id = ? AND c.deleted_at IS NULL
     ORDER BY e.last_activity_at DESC, e.course_id`,
    contact.id,
  );
  if (enrollments.length === 0) return { contact_id: contact.id, courses: [] };
  const lessons = liveLessonsOf<{
    course_id: string;
    lesson_id: string;
    module_title: string;
    title: string;
    status: 'draft' | 'published';
    started_at: number | null;
    completed_at: number | null;
    completed_by: string | null;
    watched_s: number | null;
    last_position_s: number | null;
    max_position_s: number | null;
    duration_s: number | null;
  }>(
    ctx,
    `m.course_id, l.id AS lesson_id, m.title AS module_title, l.title, l.status, p.started_at,
     p.completed_at, p.completed_by, p.watched_s, p.last_position_s, p.max_position_s, p.duration_s`,
    'LEFT JOIN course_progress p ON p.lesson_id = l.id AND p.contact_id = ?',
    'm.course_id IN (SELECT value FROM json_each(?))',
    contact.id,
    JSON.stringify(enrollments.map((e) => e.course_id)),
  );
  return {
    contact_id: contact.id,
    courses: enrollments.map((e) => {
      const own = lessons.filter((l) => l.course_id === e.course_id);
      // Same base as the counters: published lessons not in the trash.
      const published = own.filter((l) => l.status === 'published').length;
      return {
        course_id: e.course_id,
        title: e.title,
        status: e.status,
        started_at: toIso(e.started_at),
        last_activity_at: toIso(e.last_activity_at),
        completed_at: toIso(e.completed_at),
        completed_lessons: e.completed_lessons,
        published_lessons: published,
        percent: progressPercent(e.completed_lessons, published),
        watched_s: e.watched_s,
        lessons: own.map((l) => ({
          lesson_id: l.lesson_id,
          module_title: l.module_title,
          title: l.title,
          status: l.status,
          started_at: toIso(l.started_at),
          completed_at: toIso(l.completed_at),
          // `undone` is internal (an undo the player must not redo): not a completion.
          completed_by:
            l.completed_at !== null && (l.completed_by === 'auto' || l.completed_by === 'manual')
              ? l.completed_by
              : null,
          watched_s: l.watched_s ?? 0,
          last_position_s: l.last_position_s ?? 0,
          video_percent:
            l.max_position_s === null ? null : videoPercent(l.max_position_s, l.duration_s),
        })),
      };
    }),
  };
}
