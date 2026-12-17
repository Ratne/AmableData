import type {
  CourseEntityKind,
  CourseTrashItem,
  ListCourseTrashQuery,
  PageWithTotal,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { CrmError } from '../crm/errors';
import { decodeCursor, paginate, toIso } from '../crm/util';
import { countIf } from './content';
import { anyRow } from './model';

/**
 * The trash of the courses as the admin pages show it, newest first: the
 * events and courses of the workspace, or the modules and lessons of one
 * course. Deleting a level moves its subtree with the same `deleted_at` and
 * restoring it brings back exactly those rows, so a course deleted together
 * with its event (a lesson with its module) is not an item of its own: it is
 * counted in `with_children`. One deleted on its own inside a deleted parent
 * waits for it (`parent.deleted`). Keyset on (`deleted_at`, `id`) descending.
 */

interface TrashRow {
  kind: CourseEntityKind;
  id: string;
  title: string;
  deleted_at: number;
  parent_id: string | null;
  parent_title: string | null;
  parent_deleted_at: number | null;
  with_children: number;
}

const HOME_ITEMS = `
  SELECT 'event' AS kind, e.id, e.title, e.deleted_at, NULL AS parent_id, NULL AS parent_title,
    NULL AS parent_deleted_at,
    (SELECT COUNT(*) FROM courses c WHERE c.event_id = e.id AND c.deleted_at = e.deleted_at) AS with_children
  FROM course_events e WHERE e.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'course', c.id, c.title, c.deleted_at, c.event_id, e.title, e.deleted_at, 0
  FROM courses c LEFT JOIN course_events e ON e.id = c.event_id
  WHERE c.deleted_at IS NOT NULL AND (e.deleted_at IS NULL OR e.deleted_at <> c.deleted_at)`;

/** Bound twice: the course id. */
const COURSE_ITEMS = `
  SELECT 'module' AS kind, m.id, m.title, m.deleted_at, NULL AS parent_id, NULL AS parent_title,
    NULL AS parent_deleted_at,
    (SELECT COUNT(*) FROM course_lessons l WHERE l.module_id = m.id AND l.deleted_at = m.deleted_at) AS with_children
  FROM course_modules m WHERE m.course_id = ? AND m.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'lesson', l.id, l.title, l.deleted_at, m.id, m.title, m.deleted_at, 0
  FROM course_lessons l JOIN course_modules m ON m.id = l.module_id
  WHERE m.course_id = ? AND l.deleted_at IS NOT NULL
    AND (m.deleted_at IS NULL OR m.deleted_at <> l.deleted_at)`;

function itemOut(row: TrashRow): CourseTrashItem {
  return {
    kind: row.kind,
    id: row.id,
    title: row.title,
    deleted_at: toIso(row.deleted_at),
    parent:
      row.parent_id === null
        ? null
        : {
            id: row.parent_id,
            title: row.parent_title ?? '',
            deleted: row.parent_deleted_at !== null,
          },
    with_children: row.with_children,
  };
}

/** `GET /courseTrash`: one page of the trash (404 for an unknown course). */
export function listTrash(
  ctx: CrmContext,
  input: ListCourseTrashQuery,
): PageWithTotal<CourseTrashItem> {
  const course = input.course_id;
  if (course !== undefined) anyRow(ctx, 'course', course);
  const items = course === undefined ? HOME_ITEMS : COURSE_ITEMS;
  const params = course === undefined ? [] : [course, course];
  let after: { v: number; id: string } | null = null;
  if (input.cursor !== undefined) {
    const decoded = decodeCursor(input.cursor);
    if (typeof decoded.v !== 'number') throw new CrmError('bad_request', 'invalid cursor');
    after = { v: decoded.v, id: decoded.id };
  }
  const rows = ctx.db.all<TrashRow>(
    `SELECT * FROM (${items})
     WHERE (? IS NULL OR deleted_at < ? OR (deleted_at = ? AND id < ?))
     ORDER BY deleted_at DESC, id DESC LIMIT ?`,
    ...params,
    after?.v ?? null,
    after?.v ?? null,
    after?.v ?? null,
    after?.id ?? null,
    input.limit + 1,
  );
  const page = paginate(rows, input.limit, (row) => ({ v: row.deleted_at, id: row.id }));
  return {
    data: page.rows.map(itemOut),
    next_cursor: page.nextCursor,
    total: countIf(ctx, input.include_total, `(${items})`, params),
  };
}
