import { COURSE_ACCESS_MAX_TAGS, type CourseAccess } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import {
  accessCopy,
  accessDraft,
  accessInput,
  accessPatch,
  accessSummary,
  deletedTags,
  OPEN_ACCESS,
  removeAccessTag,
  sameAccess,
  setAccessTags,
} from '../../src/features/courses/lib/access';

const tag = (id: string, deleted = false) => ({ id, name: `Tag ${id}`, deleted });

const saved: CourseAccess = {
  match: 'all',
  include: [tag('a'), tag('gone', true)],
  exclude: [tag('x'), tag('old', true)],
};

describe('access draft', () => {
  it('reads the saved rules and the deleted tags they still name', () => {
    expect(accessDraft(saved)).toEqual({
      match: 'all',
      include: ['a', 'gone'],
      exclude: ['x', 'old'],
    });
    expect(accessDraft(undefined)).toEqual(OPEN_ACCESS);
    expect([...deletedTags(saved)]).toEqual([
      ['gone', 'Tag gone'],
      ['old', 'Tag old'],
    ]);
    expect(deletedTags(undefined).size).toBe(0);
  });

  it('moves a tag out of the other list instead of keeping it in both', () => {
    const draft = { match: 'any' as const, include: ['a', 'b'], exclude: ['x'] };
    expect(setAccessTags(draft, 'exclude', ['x', 'a'])).toEqual({
      match: 'any',
      include: ['b'],
      exclude: ['x', 'a'],
    });
    expect(setAccessTags(draft, 'include', ['a', 'b', 'x'])).toEqual({
      match: 'any',
      include: ['a', 'b', 'x'],
      exclude: [],
    });
  });

  it('drops duplicates and stops at the server maximum', () => {
    const many = Array.from({ length: COURSE_ACCESS_MAX_TAGS + 5 }, (_, i) => `t${String(i)}`);
    const next = setAccessTags(OPEN_ACCESS, 'include', ['t0', ...many]);
    expect(next.include).toHaveLength(COURSE_ACCESS_MAX_TAGS);
    expect(next.include[0]).toBe('t0');
    expect(new Set(next.include).size).toBe(COURSE_ACCESS_MAX_TAGS);
  });

  it('removes a tag from whichever list holds it', () => {
    const draft = accessDraft(saved);
    expect(removeAccessTag(draft, 'gone').include).toEqual(['a']);
    expect(removeAccessTag(draft, 'old').exclude).toEqual(['x']);
  });

  it('compares rules whatever the order of the tags', () => {
    const a = { match: 'any' as const, include: ['a', 'b'], exclude: ['x'] };
    expect(sameAccess(a, { ...a, include: ['b', 'a'] })).toBe(true);
    expect(sameAccess(a, { ...a, match: 'all' })).toBe(false);
    expect(sameAccess(a, { ...a, include: ['a'] })).toBe(false);
    expect(sameAccess(a, { ...a, exclude: ['x', 'y'] })).toBe(false);
  });
});

describe('access request body', () => {
  it('cannot be built while a deleted tag is still in the rules', () => {
    const draft = accessDraft(saved);
    const deleted = deletedTags(saved);
    expect(accessInput(draft, deleted)).toBeNull();
    expect(accessInput(removeAccessTag(draft, 'gone'), deleted)).toBeNull();
    expect(accessInput(removeAccessTag(removeAccessTag(draft, 'gone'), 'old'), deleted)).toEqual({
      match: 'all',
      include: ['a'],
      exclude: ['x'],
    });
  });

  it('is left out of the update when the rules did not change, even with deleted tags', () => {
    const initial = accessDraft(saved);
    const deleted = deletedTags(saved);
    expect(accessPatch(initial, initial, deleted)).toEqual({ valid: true, patch: {} });
    expect(accessPatch(initial, { ...initial, match: 'any' }, deleted)).toEqual({
      valid: false,
      patch: {},
    });
    const cleaned = removeAccessTag(removeAccessTag(initial, 'gone'), 'old');
    expect(accessPatch(initial, cleaned, deleted)).toEqual({
      valid: true,
      patch: { access: { match: 'all', include: ['a'], exclude: ['x'] } },
    });
  });

  it('sends empty lists to clear the rules', () => {
    const initial = { match: 'any' as const, include: ['a'], exclude: [] };
    expect(accessPatch(initial, OPEN_ACCESS, new Map())).toEqual({
      valid: true,
      patch: { access: { match: 'any', include: [], exclude: [] } },
    });
  });
});

describe('access editor copy', () => {
  it('says that no tags open the content to everyone only where no level is above', () => {
    const open = OPEN_ACCESS;
    expect(accessCopy(open, new Map(), true)).toEqual({
      help: 'courses.access.helpTop',
      includePlaceholder: 'courses.access.includePlaceholderTop',
    });
    expect(accessCopy(open, new Map(), false)).toEqual({
      help: 'courses.access.help',
      includePlaceholder: 'courses.access.includePlaceholder',
    });
  });

  it('drops the "no tags" placeholder while a deleted tag keeps the level closed', () => {
    const draft = accessDraft(saved);
    const deleted = deletedTags(saved);
    expect(accessCopy(draft, deleted, true).includePlaceholder).toBeNull();
    expect(accessCopy(draft, deleted, false).includePlaceholder).toBeNull();
    // A deleted tag only among the exclusions does not close the level.
    const excludeOnly = { match: 'any' as const, include: [], exclude: ['old'] };
    expect(accessCopy(excludeOnly, deleted, false).includePlaceholder).toBe(
      'courses.access.includePlaceholder',
    );
  });
});

describe('access badges', () => {
  it('flags tag access, exclusions and rules on deleted tags', () => {
    expect(accessSummary({ match: 'any', include: [], exclude: [] })).toEqual({
      restricted: false,
      excludes: false,
      deletedTag: false,
    });
    expect(accessSummary(saved)).toEqual({ restricted: true, excludes: true, deletedTag: true });
    expect(accessSummary({ match: 'any', include: [], exclude: [tag('old', true)] })).toEqual({
      restricted: false,
      excludes: true,
      deletedTag: true,
    });
  });
});
