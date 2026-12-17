import { z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  contactCoursesSchema,
  courseReportSchema,
  courseStudentsExportQuerySchema,
  courseStudentsPageSchema,
  idParamSchema,
  listCourseStudentsQuerySchema,
  type CourseStudent,
} from '@amable/api-types';
import { callCrm, crmRoute, json } from '../crm/api/core';
import { callMail } from '../email/http';
import { isValidTimeZone } from '../email/settings';
import { audit, getTenant, jsonError, type AppEnv } from '../middleware';
import { csvStream } from '../reports/csv';
import { COURSE_STUDENTS_PAGE_MAX } from './stats';

const statsTag = ['Course statistics'];

/** Columns of the students CSV. */
const COURSE_STUDENTS_CSV_HEADER = [
  'contact_id',
  'name',
  'email',
  'progress_percent',
  'completed_lessons',
  'published_lessons',
  'watched',
  'watched_seconds',
  'started_at',
  'last_activity_at',
  'completed_at',
] as const;

/** `DD/MM/YYYY` in the workspace time zone (dates of the CSV exports). */
export function csvDate(timeZone: string): (iso: string | null) => string | null {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return (iso) => (iso === null ? null : format.format(Date.parse(iso)));
}

/** Whole seconds as `H:MM:SS`. */
export function clockDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

function studentCells(
  row: CourseStudent,
  published: number,
  date: (iso: string | null) => string | null,
): Array<string | number | null> {
  return [
    row.contact_id,
    row.name,
    row.email,
    row.percent,
    row.completed_lessons,
    published,
    clockDuration(row.watched_s),
    Math.round(row.watched_s),
    date(row.started_at),
    date(row.last_activity_at),
    date(row.completed_at),
  ];
}

/** Statistics REST routes of the courses (relative to `/api/v2/t/{slug}`, spec §3). */
export function registerCourseStatsRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute(
      'courses:read',
      {
        method: 'get',
        path: '/courses/{id}/students',
        tags: statsTag,
        summary: 'Students of a course with their progress',
        description:
          'Contacts enrolled in the course (their first activity in the student portal), deleted contacts left out. `q` matches the name or the primary email. `sort`: `last_activity` (default), `progress` (completed lessons) or `watched` (seconds played), `direction` desc by default. `percent` = completed lessons over the published lessons of the course, rounded down. `include_total=true` also counts the matches. Also needs `contacts:read`.',
        request: { params: idParamSchema, query: listCourseStudentsQuerySchema },
        responses: { 200: json(courseStudentsPageSchema, 'A page of students') },
      },
      { anyOf: ['contacts:read'] },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'courses.students.list', {
          course_id: c.req.valid('param').id,
          ...c.req.valid('query'),
        }),
        200,
      ),
  );
  router.openapi(
    crmRoute(
      'courses:read',
      {
        method: 'get',
        path: '/courses/{id}/students/export',
        tags: statsTag,
        summary: 'Export the students of a course as CSV',
        description:
          'Every student matching `q`, streamed as CSV (UTF-8 with BOM) in contact order, which stays stable while students keep watching during the export. Dates are DD/MM/YYYY in the workspace time zone, `watched` is H:MM:SS. Needs `contacts:export` or `reports:export`, and `contacts:read`. Audited as `courses.students_exported`.',
        request: { params: idParamSchema, query: courseStudentsExportQuerySchema },
        responses: {
          200: { description: 'CSV file', content: { 'text/csv': { schema: z.string() } } },
        },
      },
      { anyOf: ['contacts:export', 'reports:export'] },
    ),
    async (c) => {
      // Names and emails leave the workspace: reading contacts is needed too.
      if (!getTenant(c).can('contacts:read')) {
        return jsonError(c, 403, 'forbidden', { missing: ['contacts:read'] });
      }
      const { id } = c.req.valid('param');
      const { q } = c.req.valid('query');
      const read = (cursor: string | undefined, include_total: 'true' | undefined) =>
        callCrm(c, 'courses.students.list', {
          course_id: id,
          q,
          sort: 'contact',
          direction: 'asc',
          limit: COURSE_STUDENTS_PAGE_MAX,
          cursor,
          include_total,
        });
      const [first, zone] = await Promise.all([
        read(undefined, 'true'),
        callMail(c, 'settings.timezone', {}).then(
          ({ timezone }) => timezone,
          () => 'UTC',
        ),
      ]);
      const date = csvDate(isValidTimeZone(zone) ? zone : 'UTC');
      await audit(c, 'courses.students_exported', {
        target: id,
        details: { rows: first.total, q: q ?? null },
      });
      async function* pages(): AsyncGenerator<Array<Array<string | number | null>>> {
        let page = first;
        for (;;) {
          yield page.data.map((row) => studentCells(row, page.published_lessons, date));
          if (page.next_cursor === null) return;
          page = await read(page.next_cursor, undefined);
        }
      }
      const day = new Date().toISOString().slice(0, 10).split('-').reverse().join('-');
      return c.body(csvStream(COURSE_STUDENTS_CSV_HEADER, pages()), 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="course-${id}-students-${day}.csv"`,
        'cache-control': 'no-store',
      });
    },
  );
  router.openapi(
    crmRoute('courses:read', {
      method: 'get',
      path: '/courses/{id}/report',
      tags: statsTag,
      summary: 'Per-lesson report of a course',
      description:
        'Every lesson not in the trash, in admin order: how many students started it (opened the player or marked it) and completed it, and among the students who played its video the average seconds played and the average furthest point reached (whole percent rounded down; both null without video progress). Deleted contacts are left out.',
      request: { params: idParamSchema },
      responses: { 200: json(courseReportSchema, 'The report') },
    }),
    async (c) =>
      c.json(await callCrm(c, 'courses.report', { course_id: c.req.valid('param').id }), 200),
  );
  router.openapi(
    crmRoute(
      'courses:read',
      {
        method: 'get',
        path: '/contacts/{id}/courses',
        tags: statsTag,
        summary: 'Course progress of a contact',
        description:
          'The courses the contact started (not in the trash), latest activity first, each with its counters and every lesson not in the trash: started, completed (by the player or by hand), seconds played, last position and furthest point of the video. Portal account and sessions: GET /contacts/{id}/portal. Also needs `contacts:read`.',
        request: { params: idParamSchema },
        responses: { 200: json(contactCoursesSchema, 'Course progress') },
      },
      { anyOf: ['contacts:read'] },
    ),
    async (c) =>
      c.json(
        await callCrm(c, 'courses.contactProgress', { contact_id: c.req.valid('param').id }),
        200,
      ),
  );
}
