import type {
  CourseAccessDecision,
  CoursePreview,
  CourseStatus,
  CourseTagMatchMode,
} from '@amable/api-types';
import { getContactRow } from '../crm/contacts';
import type { CrmContext } from '../crm/context';
import { invalid, notFound } from '../crm/errors';
import {
  lessonVisibility,
  structureVisibility,
  type AccessRule,
  type ChainLevel,
  type CourseStructure,
  type LessonChain,
} from './access';
import { evaluatorRules, iso, rulesOf } from './model';

/**
 * Loads what the pure evaluator (`access.ts`) needs. A single lesson reads
 * only its own chain (primary keys + the chain's rules); the catalog and the
 * admin preview load the whole tree once.
 */

/** Live tags of a contact (links to deleted tags do not count). */
export function contactLiveTags(ctx: CrmContext, contactId: string): Set<string> {
  return new Set(
    ctx.db
      .all<{ tag_id: string }>(
        `SELECT ct.tag_id FROM crm_contact_tags ct JOIN crm_tags t ON t.id = ct.tag_id AND t.deleted_at IS NULL
         WHERE ct.contact_id = ?`,
        contactId,
      )
      .map((r) => r.tag_id),
  );
}

interface ChainRow {
  lesson_id: string;
  lesson_status: CourseStatus;
  lesson_match: CourseTagMatchMode;
  lesson_deleted: number | null;
  module_id: string;
  module_match: CourseTagMatchMode;
  module_deleted: number | null;
  course_id: string;
  course_status: CourseStatus;
  course_match: CourseTagMatchMode;
  course_deleted: number | null;
  event_id: string | null;
  event_match: CourseTagMatchMode | null;
  event_deleted: number | null;
  event_exists: number | null;
}

/** The chain of one lesson with its rules (primary keys + the chain's rules), null when unknown. */
function loadLessonChain(ctx: CrmContext, lessonId: string): LessonChain | null {
  const row = ctx.db.all<ChainRow>(
    `SELECT l.id AS lesson_id, l.status AS lesson_status, l.tag_match_mode AS lesson_match, l.deleted_at AS lesson_deleted,
       m.id AS module_id, m.tag_match_mode AS module_match, m.deleted_at AS module_deleted,
       c.id AS course_id, c.status AS course_status, c.tag_match_mode AS course_match, c.deleted_at AS course_deleted,
       c.event_id, e.tag_match_mode AS event_match, e.deleted_at AS event_deleted, CASE WHEN e.id IS NULL THEN NULL ELSE 1 END AS event_exists
     FROM course_lessons l
     JOIN course_modules m ON m.id = l.module_id
     JOIN courses c ON c.id = m.course_id
     LEFT JOIN course_events e ON e.id = c.event_id
     WHERE l.id = ?`,
    lessonId,
  )[0];
  if (row === undefined) return null;
  const rules = ctx.db.all<{
    entity_kind: string;
    entity_id: string;
    tag_id: string;
    mode: 'include' | 'exclude';
    tag_deleted: number;
  }>(
    // (kind, id) pairs: each one is a primary key lookup; the id alone scanned the whole table.
    `SELECT a.entity_kind, a.entity_id, a.tag_id, a.mode, t.deleted_at IS NOT NULL AS tag_deleted
     FROM course_access_tags a JOIN crm_tags t ON t.id = a.tag_id
     WHERE (a.entity_kind, a.entity_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))`,
    JSON.stringify([
      ['lesson', row.lesson_id],
      ['module', row.module_id],
      ['course', row.course_id],
      ...(row.event_id === null ? [] : [['event', row.event_id]]),
    ]),
  );
  const rulesFor = (kind: string, id: string): AccessRule[] =>
    rules
      .filter((r) => r.entity_kind === kind && r.entity_id === id)
      .map((r) => ({ tagId: r.tag_id, mode: r.mode, tagDeleted: r.tag_deleted === 1 }));
  const level = (
    kind: string,
    id: string,
    match: CourseTagMatchMode,
    deleted: number | null,
  ): ChainLevel => ({
    match,
    rules: rulesFor(kind, id),
    deleted: deleted !== null,
  });
  // A course pointing to a missing event cannot be shown: treat that event as deleted.
  const event =
    row.event_id === null
      ? null
      : row.event_exists === null
        ? { match: 'any' as const, rules: [], deleted: true }
        : level('event', row.event_id, row.event_match ?? 'any', row.event_deleted);
  return {
    event,
    course: {
      ...level('course', row.course_id, row.course_match, row.course_deleted),
      status: row.course_status,
    },
    module: level('module', row.module_id, row.module_match, row.module_deleted),
    lesson: {
      ...level('lesson', row.lesson_id, row.lesson_match, row.lesson_deleted),
      status: row.lesson_status,
    },
  };
}

/** Access and visibility of one lesson for one contact, from the lesson's chain only. */
export function lessonAccess(
  ctx: CrmContext,
  input: { lesson_id: string; contact_id: string },
): { lesson_id: string; access: CourseAccessDecision; visible: boolean } {
  const chain = loadLessonChain(ctx, input.lesson_id);
  if (chain === null) throw notFound('course lesson', input.lesson_id);
  // Only a live contact has access: an unknown or deleted one gets a 404, like the preview.
  getContactRow(ctx, input.contact_id);
  const result = lessonVisibility(contactLiveTags(ctx, input.contact_id), chain);
  return { lesson_id: input.lesson_id, ...result };
}

/** Most contacts read by one `courses.lessonAudience` call. */
export const LESSON_AUDIENCE_MAX = 500;

/**
 * One page of the contacts who can see a lesson (the audience of
 * `lesson_published`, spec §6): live contacts after `after` in id order,
 * judged by `lessonVisibility` on the lesson's own chain. With no restricted
 * level every live contact is a candidate; otherwise only those holding a live
 * include tag of the chain (tag index, one range per tag, merged here). `next`
 * is null when nobody is left; a page may keep fewer contacts than `limit`
 * (even none) and still have a `next`. Unknown, draft or trashed lessons have
 * no audience; with `publishedAt`, neither has a lesson published since (a
 * round of a withdrawn publication ends there, the new one has its own).
 */
export function lessonAudience(
  ctx: CrmContext,
  input: { lessonId: string; after: string; limit: number; publishedAt?: string },
): { contactIds: string[]; next: string | null } {
  const { after, limit } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > LESSON_AUDIENCE_MAX) {
    throw invalid('limit', `expected 1 to ${LESSON_AUDIENCE_MAX}`);
  }
  const none = { contactIds: [], next: null };
  const chain = loadLessonChain(ctx, input.lessonId);
  if (chain === null) return none;
  const levels = [chain.event, chain.course, chain.module, chain.lesson].filter(
    (level): level is ChainLevel => level !== null,
  );
  const published = chain.course.status === 'published' && chain.lesson.status === 'published';
  if (!published || levels.some((level) => level.deleted)) return none;
  if (input.publishedAt !== undefined) {
    const at = ctx.db.all<{ published_at: number | null }>(
      `SELECT published_at FROM course_lessons WHERE id = ?`,
      input.lessonId,
    )[0];
    if (iso(at?.published_at ?? null) !== input.publishedAt) return none;
  }
  const liveTags = (mode?: 'include') =>
    new Set(
      levels.flatMap((level) =>
        level.rules
          .filter((rule) => !rule.tagDeleted && (mode === undefined || rule.mode === mode))
          .map((rule) => rule.tagId),
      ),
    );
  const restricted = levels.some((level) => level.rules.some((rule) => rule.mode === 'include'));
  let candidates: string[];
  if (!restricted) {
    candidates = ctx.db
      .all<{ id: string }>(
        `SELECT id FROM crm_contacts WHERE id > ? AND deleted_at IS NULL AND merged_into_id IS NULL
         ORDER BY id LIMIT ?`,
        after,
        limit,
      )
      .map((r) => r.id);
  } else {
    // Only a holder of a live include tag can be granted (fail-closed when none is left).
    const merged = new Set<string>();
    for (const tagId of liveTags('include')) {
      for (const r of ctx.db.all<{ id: string }>(
        `SELECT contact_id AS id FROM crm_contact_tags WHERE tag_id = ? AND contact_id > ?
         ORDER BY contact_id LIMIT ?`,
        tagId,
        after,
        limit,
      )) {
        merged.add(r.id);
      }
    }
    candidates = [...merged].sort().slice(0, limit);
  }
  if (candidates.length === 0) return none;
  const next = candidates.length === limit ? (candidates[limit - 1] ?? null) : null;
  const live = restricted
    ? new Set(
        ctx.db
          .all<{ id: string }>(
            `SELECT id FROM crm_contacts WHERE id IN (SELECT value FROM json_each(?))
             AND deleted_at IS NULL AND merged_into_id IS NULL`,
            JSON.stringify(candidates),
          )
          .map((r) => r.id),
      )
    : null;
  // The chain's live tags each candidate holds: all the evaluator looks at.
  const chainTags = [...liveTags()];
  const held = new Map<string, Set<string>>();
  if (chainTags.length > 0) {
    for (const r of ctx.db.all<{ contact_id: string; tag_id: string }>(
      `SELECT contact_id, tag_id FROM crm_contact_tags
       WHERE contact_id IN (SELECT value FROM json_each(?)) AND tag_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(candidates),
      JSON.stringify(chainTags),
    )) {
      const tags = held.get(r.contact_id) ?? new Set<string>();
      tags.add(r.tag_id);
      held.set(r.contact_id, tags);
    }
  }
  const contactIds = candidates.filter(
    (id) =>
      (live === null || live.has(id)) && lessonVisibility(held.get(id) ?? new Set(), chain).visible,
  );
  return { contactIds, next };
}

export interface TreeRow {
  id: string;
  parent: string | null;
  title: string;
  status: CourseStatus | null;
  tag_match_mode: CourseTagMatchMode;
}

export interface Tree {
  structure: CourseStructure;
  rows: { events: TreeRow[]; courses: TreeRow[]; modules: TreeRow[]; lessons: TreeRow[] };
}

/**
 * Every entity not in the trash, in admin order, with its rules. With
 * `courseId`, only that course with its event, modules and lessons (the
 * portal course and lesson pages): the same evaluation on one course.
 */
export function loadTree(ctx: CrmContext, courseId?: string): Tree {
  const one = courseId !== undefined;
  const scope = one ? [courseId] : [];
  const rows = {
    events: ctx.db.all<TreeRow>(
      `SELECT id, NULL AS parent, title, NULL AS status, tag_match_mode FROM course_events
       WHERE deleted_at IS NULL ${one ? 'AND id = (SELECT event_id FROM courses WHERE id = ?)' : ''}
       ORDER BY position, id`,
      ...scope,
    ),
    courses: ctx.db.all<TreeRow>(
      `SELECT id, event_id AS parent, title, status, tag_match_mode FROM courses
       WHERE deleted_at IS NULL ${one ? 'AND id = ?' : ''} ORDER BY position, id`,
      ...scope,
    ),
    modules: ctx.db.all<TreeRow>(
      `SELECT id, course_id AS parent, title, NULL AS status, tag_match_mode FROM course_modules
       WHERE deleted_at IS NULL ${one ? 'AND course_id = ?' : ''} ORDER BY position, id`,
      ...scope,
    ),
    lessons: ctx.db.all<TreeRow>(
      `SELECT id, module_id AS parent, title, status, tag_match_mode FROM course_lessons
       WHERE deleted_at IS NULL ${one ? 'AND module_id IN (SELECT id FROM course_modules WHERE course_id = ?)' : ''}
       ORDER BY position, id`,
      ...scope,
    ),
  };
  const level = (kind: 'event' | 'course' | 'module' | 'lesson', list: TreeRow[]) => {
    const rules = rulesOf(
      ctx,
      kind,
      list.map((r) => r.id),
    );
    return (row: TreeRow): ChainLevel => ({
      match: row.tag_match_mode,
      rules: evaluatorRules(rules.get(row.id)),
      deleted: false,
    });
  };
  const eventLevel = level('event', rows.events);
  const courseLevel = level('course', rows.courses);
  const moduleLevel = level('module', rows.modules);
  const lessonLevel = level('lesson', rows.lessons);
  return {
    rows,
    structure: {
      events: new Map(rows.events.map((r) => [r.id, eventLevel(r)])),
      courses: new Map(
        rows.courses.map((r) => [
          r.id,
          { ...courseLevel(r), eventId: r.parent, status: r.status ?? 'draft' },
        ]),
      ),
      modules: new Map(
        rows.modules.map((r) => [r.id, { ...moduleLevel(r), courseId: r.parent ?? '' }]),
      ),
      lessons: new Map(
        rows.lessons.map((r) => [
          r.id,
          { ...lessonLevel(r), moduleId: r.parent ?? '', status: r.status ?? 'draft' },
        ]),
      ),
    },
  };
}

/** Rule 7 (DC-1) without the contact checks: at least one lesson of the tree is visible to these tags. */
export function hasVisibleLesson(ctx: CrmContext, contactId: string): boolean {
  const seen = structureVisibility(contactLiveTags(ctx, contactId), loadTree(ctx).structure);
  for (const lesson of seen.lessons.values()) if (lesson.visible) return true;
  return false;
}

/**
 * Admin preview "see as contact X" (read only: no session, no signed URL, no
 * progress): the catalog the contact would see and, for one course, every
 * module and lesson with its outcome.
 */
export function previewAs(
  ctx: CrmContext,
  input: { course_id: string; contact_id: string },
): CoursePreview {
  const course = ctx.db.all<{ id: string; title: string; status: CourseStatus }>(
    `SELECT id, title, status FROM courses WHERE id = ? AND deleted_at IS NULL`,
    input.course_id,
  )[0];
  if (course === undefined) throw notFound('course', input.course_id);
  getContactRow(ctx, input.contact_id);
  const tree = loadTree(ctx);
  const seen = structureVisibility(contactLiveTags(ctx, input.contact_id), tree.structure);
  const item = (row: { id: string; title: string }) => ({ id: row.id, title: row.title });
  const visibleCourses = tree.rows.courses.filter((c) => seen.courses.has(c.id));
  return {
    contact_id: input.contact_id,
    catalog: {
      events: tree.rows.events
        .filter((e) => seen.events.has(e.id))
        .map((e) => ({
          ...item(e),
          courses: visibleCourses.filter((c) => c.parent === e.id).map(item),
        })),
      courses: visibleCourses.filter((c) => c.parent === null).map(item),
    },
    course: {
      ...item(course),
      status: course.status,
      visible: seen.courses.has(course.id),
      modules: tree.rows.modules
        .filter((m) => m.parent === course.id)
        .map((m) => ({
          ...item(m),
          visible: seen.modules.has(m.id),
          lessons: tree.rows.lessons
            .filter((l) => l.parent === m.id)
            .map((l) => ({
              ...item(l),
              status: l.status ?? 'draft',
              access: seen.lessons.get(l.id)?.access ?? 'not_granted',
              visible: seen.lessons.get(l.id)?.visible ?? false,
            })),
        })),
    },
  };
}
