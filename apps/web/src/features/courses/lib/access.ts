import {
  COURSE_ACCESS_MAX_TAGS,
  type CourseAccess,
  type CourseAccessInput,
  type CourseTagMatchMode,
} from '@amable/api-types';

/**
 * Editing model of the access rules of one event, course, module or lesson.
 * The server replaces the rules as a whole and refuses deleted tags, so a
 * draft that still holds a deleted tag cannot be saved: the admin removes it
 * on purpose (an include on a deleted tag keeps the level closed to everyone).
 */

export interface AccessDraft {
  readonly match: CourseTagMatchMode;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export type AccessList = 'include' | 'exclude';

export const OPEN_ACCESS: AccessDraft = { match: 'any', include: [], exclude: [] };

export function accessDraft(access: CourseAccess | undefined): AccessDraft {
  if (access === undefined) return OPEN_ACCESS;
  return {
    match: access.match,
    include: access.include.map((tag) => tag.id),
    exclude: access.exclude.map((tag) => tag.id),
  };
}

/** Deleted tags still named by the rules, id → name. */
export function deletedTags(access: CourseAccess | undefined): ReadonlyMap<string, string> {
  const deleted = new Map<string, string>();
  for (const tag of [...(access?.include ?? []), ...(access?.exclude ?? [])])
    if (tag.deleted) deleted.set(tag.id, tag.name);
  return deleted;
}

/**
 * Replaces one list. A tag moves out of the other list (a tag cannot be both
 * included and excluded), duplicates are dropped and each list stops at the
 * server maximum.
 */
export function setAccessTags(
  draft: AccessDraft,
  list: AccessList,
  ids: readonly string[],
): AccessDraft {
  const next = [...new Set(ids)].slice(0, COURSE_ACCESS_MAX_TAGS);
  const chosen = new Set(next);
  const other: AccessList = list === 'include' ? 'exclude' : 'include';
  return { ...draft, [list]: next, [other]: draft[other].filter((id) => !chosen.has(id)) };
}

export function removeAccessTag(draft: AccessDraft, id: string): AccessDraft {
  return {
    ...draft,
    include: draft.include.filter((tag) => tag !== id),
    exclude: draft.exclude.filter((tag) => tag !== id),
  };
}

/** Same rules, whatever the order of the tags. */
export function sameAccess(a: AccessDraft, b: AccessDraft): boolean {
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && [...x].sort().join() === [...y].sort().join();
  return a.match === b.match && same(a.include, b.include) && same(a.exclude, b.exclude);
}

/** Request body of the rules, or null while a deleted tag is still in them. */
export function accessInput(
  draft: AccessDraft,
  deleted: ReadonlyMap<string, string>,
): CourseAccessInput | null {
  if ([...draft.include, ...draft.exclude].some((id) => deleted.has(id))) return null;
  return { match: draft.match, include: [...draft.include], exclude: [...draft.exclude] };
}

/**
 * `access` part of a create / update body: nothing when the rules did not
 * change (the server keeps them), invalid while a deleted tag is still there.
 */
export function accessPatch(
  initial: AccessDraft,
  draft: AccessDraft,
  deleted: ReadonlyMap<string, string>,
): { valid: boolean; patch: { access?: CourseAccessInput } } {
  if (sameAccess(initial, draft)) return { valid: true, patch: {} };
  const access = accessInput(draft, deleted);
  return access === null ? { valid: false, patch: {} } : { valid: true, patch: { access } };
}

/**
 * Copy of the rules editor. With no level above (an event, a course outside
 * any event) an empty include list opens the content to every contact; while
 * a deleted tag is still in it the level is closed instead, so the "no tags"
 * placeholder would be wrong (null: the picker's own placeholder).
 */
export function accessCopy(
  draft: AccessDraft,
  deleted: ReadonlyMap<string, string>,
  top: boolean,
): {
  help: 'courses.access.help' | 'courses.access.helpTop';
  includePlaceholder:
    'courses.access.includePlaceholder' | 'courses.access.includePlaceholderTop' | null;
} {
  return {
    help: top ? 'courses.access.helpTop' : 'courses.access.help',
    includePlaceholder: draft.include.some((id) => deleted.has(id))
      ? null
      : top
        ? 'courses.access.includePlaceholderTop'
        : 'courses.access.includePlaceholder',
  };
}

/** What the badges of a list row say about the rules. */
export function accessSummary(access: CourseAccess): {
  restricted: boolean;
  excludes: boolean;
  deletedTag: boolean;
} {
  return {
    restricted: access.include.length > 0,
    excludes: access.exclude.length > 0,
    deletedTag: [...access.include, ...access.exclude].some((tag) => tag.deleted),
  };
}
