import type { CourseAccessDecision, CourseStatus, CourseTagMatchMode } from '@amable/api-types';

/**
 * Access rules of the courses module (plan spec §2): the ONE place that says
 * whether a contact may see a lesson. Pure functions, no database: callers
 * load the contact's live tags and the rules of the chain
 * `[event?, course, module, lesson]` and ask here.
 *
 * 1. Exclusion: a level of the chain excludes a live tag the contact has →
 *    denied. It wins over everything and is inherited downwards. Excludes on
 *    deleted tags are ignored.
 * 2. A level is restricted when it has at least one `include` rule, even on a
 *    deleted tag (fail-closed): with `any` only live include tags count and a
 *    level left without any grants nobody; with `all` a deleted include tag
 *    makes the level unsatisfiable.
 * 3. No restricted level in the chain → open.
 * 4. Granted when at least one restricted level is satisfied (a tag on the
 *    course opens the whole course; a rule on one lesson can open that lesson
 *    alone, e.g. a preview). Otherwise denied.
 * 5. Visible to a student = access open/granted, course and lesson published,
 *    no level in the trash.
 * 6. A module or course is visible with at least one visible lesson, an event
 *    with at least one visible course.
 */

export interface AccessRule {
  readonly tagId: string;
  readonly mode: 'include' | 'exclude';
  /** The CRM tag is deleted. */
  readonly tagDeleted: boolean;
}

export interface AccessLevel {
  readonly match: CourseTagMatchMode;
  readonly rules: readonly AccessRule[];
}

/** One level of a lesson chain as stored. */
export interface ChainLevel extends AccessLevel {
  readonly deleted: boolean;
}

export interface LessonChain {
  /** null for a course outside any event. */
  readonly event: ChainLevel | null;
  readonly course: ChainLevel & { readonly status: CourseStatus };
  readonly module: ChainLevel;
  readonly lesson: ChainLevel & { readonly status: CourseStatus };
}

function restricted(level: AccessLevel): boolean {
  return level.rules.some((rule) => rule.mode === 'include');
}

function satisfied(level: AccessLevel, tags: ReadonlySet<string>): boolean {
  const includes = level.rules.filter((rule) => rule.mode === 'include');
  if (level.match === 'all') {
    return includes.every((rule) => !rule.tagDeleted && tags.has(rule.tagId));
  }
  return includes.some((rule) => !rule.tagDeleted && tags.has(rule.tagId));
}

function excludes(level: AccessLevel, tags: ReadonlySet<string>): boolean {
  return level.rules.some(
    (rule) => rule.mode === 'exclude' && !rule.tagDeleted && tags.has(rule.tagId),
  );
}

/** Rules 1-4 on a chain, root first. `tags` are the contact's live tags. */
export function evaluateAccess(
  tags: ReadonlySet<string>,
  chain: readonly AccessLevel[],
): CourseAccessDecision {
  if (chain.some((level) => excludes(level, tags))) return 'excluded';
  const gated = chain.filter(restricted);
  if (gated.length === 0) return 'open';
  return gated.some((level) => satisfied(level, tags)) ? 'granted' : 'not_granted';
}

export function isGranted(decision: CourseAccessDecision): boolean {
  return decision === 'open' || decision === 'granted';
}

/** Rule 5 for one lesson, from its own chain only (no other content loaded). */
export function lessonVisibility(
  tags: ReadonlySet<string>,
  chain: LessonChain,
): { access: CourseAccessDecision; visible: boolean } {
  const levels = [chain.event, chain.course, chain.module, chain.lesson].filter(
    (level): level is ChainLevel => level !== null,
  );
  const access = evaluateAccess(tags, levels);
  const visible =
    isGranted(access) &&
    chain.course.status === 'published' &&
    chain.lesson.status === 'published' &&
    levels.every((level) => !level.deleted);
  return { access, visible };
}

/** The whole content tree, as loaded for the catalog or an admin preview. */
export interface CourseStructure {
  readonly events: ReadonlyMap<string, ChainLevel>;
  readonly courses: ReadonlyMap<
    string,
    ChainLevel & { readonly eventId: string | null; readonly status: CourseStatus }
  >;
  readonly modules: ReadonlyMap<string, ChainLevel & { readonly courseId: string }>;
  readonly lessons: ReadonlyMap<
    string,
    ChainLevel & { readonly moduleId: string; readonly status: CourseStatus }
  >;
}

export interface StructureVisibility {
  readonly lessons: ReadonlyMap<string, { access: CourseAccessDecision; visible: boolean }>;
  readonly modules: ReadonlySet<string>;
  readonly courses: ReadonlySet<string>;
  readonly events: ReadonlySet<string>;
}

/**
 * Rules 5-6 over the whole tree. A lesson whose module, course or event is
 * missing from the structure (or points to an unknown event) is not visible.
 */
export function structureVisibility(
  tags: ReadonlySet<string>,
  structure: CourseStructure,
): StructureVisibility {
  const lessons = new Map<string, { access: CourseAccessDecision; visible: boolean }>();
  const modules = new Set<string>();
  const courses = new Set<string>();
  const events = new Set<string>();
  for (const [id, lesson] of structure.lessons) {
    const module = structure.modules.get(lesson.moduleId);
    const course = module === undefined ? undefined : structure.courses.get(module.courseId);
    const event = course?.eventId == null ? null : structure.events.get(course.eventId);
    if (module === undefined || course === undefined || event === undefined) {
      lessons.set(id, { access: 'not_granted', visible: false });
      continue;
    }
    const result = lessonVisibility(tags, { event, course, module, lesson });
    lessons.set(id, result);
    if (!result.visible) continue;
    modules.add(lesson.moduleId);
    courses.add(module.courseId);
    if (course.eventId !== null) events.add(course.eventId);
  }
  return { lessons, modules, courses, events };
}
