import { beforeEach, describe, expect, it } from 'vitest';
import { lessonAudience, LESSON_AUDIENCE_MAX } from '../../src/courses/visibility';
import type { SqlValue } from '../../src/crm/db/sql';
import { createTestTenant, type TestTenant } from '../crm/helpers';
import { failure } from './portal-helpers';

/**
 * `courses.lessonAudience` (spec §6, `lesson_published`): the contacts who can
 * see a lesson, page by page. Every answer is checked against the single
 * access rule (`courses.lessons.access`) for every contact.
 */

let t: TestTenant;
let tags: Record<'paid' | 'preview' | 'banned' | 'vip' | 'gone', string>;
/** Live contacts, by tags: 0 none, 1 paid, 2 paid+vip, 3 paid+banned, 4 preview, 5 preview+banned, 6 vip, 7 paid+preview+vip, 8 gone, 9 paid+gone. */
let contacts: string[];

type Access = { include: string[]; exclude: string[] };

function lesson(moduleId: string, title: string, access?: Access): string {
  const created = t.op('courses.lessons.create', {
    module_id: moduleId,
    title,
    ...(access === undefined ? {} : { access }),
  });
  t.op('courses.lessons.publish', { id: created.id });
  return created.id;
}

/** Every page with a small limit, so the keyset is exercised. */
function audience(lessonId: string, limit = 2): string[] {
  const ids: string[] = [];
  let after = '';
  for (let call = 0; call < 100; call += 1) {
    const page = t.op('courses.lessonAudience', { lessonId, after, limit });
    expect(page.contactIds.length).toBeLessThanOrEqual(limit);
    ids.push(...page.contactIds);
    if (page.next === null) return ids;
    expect(page.next > after).toBe(true);
    after = page.next;
  }
  throw new Error('the audience did not end');
}

/** The same answer from the per-contact access rule. */
function expected(lessonId: string): string[] {
  return t.db
    .all<{ id: string }>(`SELECT id FROM crm_contacts WHERE deleted_at IS NULL ORDER BY id`)
    .map((r) => r.id)
    .filter(
      (id) => t.op('courses.lessons.access', { lesson_id: lessonId, contact_id: id }).visible,
    );
}

const pick = (...indexes: number[]) => indexes.map((i) => contacts[i]!).sort();

beforeEach(() => {
  t = createTestTenant();
  const tag = (name: string) => t.op('tags.create', { name }).id;
  tags = {
    paid: tag('Paid'),
    preview: tag('Preview'),
    banned: tag('Banned'),
    vip: tag('Vip'),
    gone: tag('Gone'),
  };
  const combos: Array<Array<keyof typeof tags>> = [
    [],
    ['paid'],
    ['paid', 'vip'],
    ['paid', 'banned'],
    ['preview'],
    ['preview', 'banned'],
    ['vip'],
    ['paid', 'preview', 'vip'],
    ['gone'],
    ['paid', 'gone'],
  ];
  contacts = combos.map(
    (names, i) =>
      t.op('contacts.create', {
        given_name: `C${i}`,
        tag_ids: names.map((name) => tags[name]),
      }).id,
  );
  // A deleted and a merged contact holding the paid tag never count.
  const deleted = t.op('contacts.create', { given_name: 'Deleted', tag_ids: [tags.paid] }).id;
  t.op('contacts.delete', { id: deleted });
  const merged = t.op('contacts.create', { given_name: 'Merged', tag_ids: [tags.paid] }).id;
  t.op('contacts.merge', { targetId: contacts[1]!, sourceIds: [merged] });
});

describe('courses.lessonAudience', () => {
  it('returns exactly the contacts the access rule shows the lesson to, page by page', () => {
    const event = t.op('courses.events.create', { title: 'Spring' });
    const course = t.op('courses.create', {
      title: 'Photography',
      event_id: event.id,
      access: { include: [tags.paid], exclude: [] },
    });
    const module = t.op('courses.modules.create', {
      course_id: course.id,
      title: 'Basics',
      access: { include: [], exclude: [tags.banned] },
    });
    const restricted = lesson(module.id, 'Paid only');
    const preview = lesson(module.id, 'Preview', { include: [tags.preview], exclude: [] });
    t.op('courses.publish', { id: course.id });

    const all = t.op('courses.create', {
      title: 'Vip and paid',
      tag_match_mode: 'all',
      access: { include: [tags.paid, tags.vip], exclude: [] },
    });
    const allModule = t.op('courses.modules.create', { course_id: all.id, title: 'M' });
    const both = lesson(allModule.id, 'Both tags');
    t.op('courses.publish', { id: all.id });

    const open = t.op('courses.create', { title: 'Open' });
    const openModule = t.op('courses.modules.create', { course_id: open.id, title: 'M' });
    const everyone = lesson(openModule.id, 'Everyone');
    // Once the tag is deleted, an exclusion on it is ignored and an include on it alone opens nothing.
    const ignored = lesson(openModule.id, 'Ignored', { include: [], exclude: [tags.gone] });
    const failClosed = lesson(openModule.id, 'Fail closed', { include: [tags.gone], exclude: [] });
    t.op('courses.publish', { id: open.id });
    expect(audience(ignored)).toEqual(pick(0, 1, 2, 3, 4, 5, 6, 7));
    expect(audience(failClosed)).toEqual(pick(8, 9));
    t.op('tags.delete', { id: tags.gone });

    const cases: Array<[string, string[]]> = [
      [restricted, pick(1, 2, 7, 9)],
      [preview, pick(1, 2, 4, 7, 9)],
      [both, pick(2, 7)],
      [everyone, pick(0, 1, 2, 3, 4, 5, 6, 7, 8, 9)],
      [ignored, pick(0, 1, 2, 3, 4, 5, 6, 7, 8, 9)],
      [failClosed, []],
    ];
    for (const [lessonId, ids] of cases) {
      expect(audience(lessonId)).toEqual(ids);
      expect(audience(lessonId, 1)).toEqual(expected(lessonId));
      expect(audience(lessonId, LESSON_AUDIENCE_MAX)).toEqual(ids);
    }
  });

  it('has no audience for a draft, a trashed or an unknown lesson', () => {
    const course = t.op('courses.create', { title: 'Open' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const live = lesson(module.id, 'Live');
    const draft = t.op('courses.lessons.create', { module_id: module.id, title: 'Draft' }).id;
    expect(audience(live)).toEqual([]);
    t.op('courses.publish', { id: course.id });
    expect(audience(live)).toEqual([...contacts].sort());
    expect(audience(draft)).toEqual([]);
    t.op('courses.modules.delete', { id: module.id });
    expect(audience(live)).toEqual([]);
    expect(t.op('courses.lessonAudience', { lessonId: 'missing', after: '', limit: 10 })).toEqual({
      contactIds: [],
      next: null,
    });
  });

  it('with a publication time, has no audience once the lesson was published again', () => {
    const course = t.op('courses.create', { title: 'Open' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const live = lesson(module.id, 'Live');
    t.op('courses.publish', { id: course.id });
    const page = (publishedAt: string) =>
      t.op('courses.lessonAudience', { lessonId: live, after: '', limit: 10, publishedAt })
        .contactIds;
    const first = t.op('courses.lessons.get', { id: live }).published_at ?? '';
    expect(page(first)).toEqual([...contacts].sort());
    t.op('courses.lessons.unpublish', { id: live });
    t.clock.now += 1_000;
    t.op('courses.lessons.publish', { id: live });
    const second = t.op('courses.lessons.get', { id: live }).published_at ?? '';
    expect(second).not.toBe(first);
    expect(page(first)).toEqual([]);
    expect(page(second)).toEqual([...contacts].sort());
  });

  it('reads a restricted audience from the tag index, never the whole contact list', () => {
    const course = t.op('courses.create', {
      title: 'Two tags',
      access: { include: [tags.preview, tags.vip], exclude: [tags.banned] },
    });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const id = lesson(module.id, 'L');
    t.op('courses.publish', { id: course.id });
    const reads: string[] = [];
    const ctx = t.ctx();
    const db = {
      ...ctx.db,
      all<R extends object>(sql: string, ...params: SqlValue[]): R[] {
        expect(params.length).toBeLessThanOrEqual(3);
        reads.push(sql.replace(/\s+/g, ' '));
        return ctx.db.all<R>(sql, ...params);
      },
    };
    const ids: string[] = [];
    let after = '';
    for (;;) {
      const page = lessonAudience({ ...ctx, db }, { lessonId: id, after, limit: 2 });
      ids.push(...page.contactIds);
      if (page.next === null) break;
      after = page.next;
    }
    expect(ids).toEqual(pick(2, 4, 6, 7));
    expect(reads.some((sql) => sql.includes('FROM crm_contact_tags WHERE tag_id = ?'))).toBe(true);
    expect(reads.some((sql) => sql.includes('FROM crm_contacts WHERE id > ?'))).toBe(false);
  });

  it('reads the rules of the lesson chain by primary key, never scanning every rule', () => {
    const course = t.op('courses.create', {
      title: 'Rules',
      access: { include: [tags.paid], exclude: [] },
    });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const id = lesson(module.id, 'L', { include: [tags.vip], exclude: [tags.banned] });
    t.op('courses.publish', { id: course.id });
    const reads: Array<{ sql: string; params: SqlValue[] }> = [];
    const ctx = t.ctx();
    const db = {
      ...ctx.db,
      all<R extends object>(sql: string, ...params: SqlValue[]): R[] {
        reads.push({ sql, params });
        return ctx.db.all<R>(sql, ...params);
      },
    };
    lessonAudience({ ...ctx, db }, { lessonId: id, after: '', limit: 2 });
    const rules = reads.filter(({ sql }) => sql.includes('FROM course_access_tags a'));
    expect(rules).toHaveLength(1);
    const plan = t.db
      .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${rules[0]!.sql}`, ...rules[0]!.params)
      .map((row) => row.detail);
    expect(plan.some((step) => /^SEARCH a USING PRIMARY KEY \(entity_kind=\? AND/.test(step))).toBe(
      true,
    );
    expect(plan.filter((step) => step.startsWith('SCAN a'))).toEqual([]);
    // Rules of every level still apply: paid or vip, never banned.
    expect(audience(id)).toEqual(pick(1, 2, 6, 7, 9));
  });

  it('rejects a page size out of 1 to the maximum', () => {
    for (const limit of [0, LESSON_AUDIENCE_MAX + 1, 1.5]) {
      expect(
        failure(() => t.op('courses.lessonAudience', { lessonId: 'x', after: '', limit })).status,
      ).toBe(422);
    }
  });
});
