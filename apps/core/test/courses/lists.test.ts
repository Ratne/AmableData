import { beforeEach, describe, expect, it } from 'vitest';
import { createTestTenant, type TestTenant } from '../crm/helpers';

/**
 * Admin lists of the courses with numbered pages (M8 L4): `include_total`
 * counts the matches of the same filters on every page, the keyset pages stop
 * exactly at the end, and the trash is listed by the server (what comes back
 * with what, what waits for its container), newest first.
 */

let t: TestTenant;

beforeEach(() => {
  t = createTestTenant();
});

function failure(fn: () => unknown): { status: number } {
  try {
    fn();
  } catch (error) {
    const shape = (error as { shape?: { status: number } }).shape;
    if (shape !== undefined) return shape;
    throw error;
  }
  throw new Error('expected the operation to fail');
}

/** Every page of a list, following `next_cursor`. */
function walk<T extends { id: string }>(
  read: (cursor: string | undefined) => {
    data: T[];
    next_cursor: string | null;
    total: number | null;
  },
): { ids: string[][]; totals: Array<number | null> } {
  const ids: string[][] = [];
  const totals: Array<number | null> = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i += 1) {
    const page = read(cursor);
    ids.push(page.data.map((row) => row.id));
    totals.push(page.total);
    if (page.next_cursor === null) return { ids, totals };
    cursor = page.next_cursor;
  }
  throw new Error('the pages never end');
}

describe('courses lists with totals', () => {
  it('counts the courses of the same filters on every page, and only when asked', () => {
    const event = t.op('courses.events.create', { title: 'Spring' });
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1)
      ids.push(t.op('courses.create', { title: `Photo ${String(i)}`, event_id: event.id }).id);
    const other = t.op('courses.create', { title: 'Video' }).id;
    t.op('courses.publish', { id: ids[0]! });
    t.op('courses.delete', { id: ids[4]! });

    // Exactly two full pages and one short one; the total never depends on the cursor.
    const all = walk((cursor) => t.op('courses.list', { limit: 2, cursor, include_total: 'true' }));
    const whole = t.op('courses.list', { limit: 50 }).data.map((course) => course.id);
    expect([...whole].sort()).toEqual([...ids.slice(0, 4), other].sort());
    expect(all.ids.flat()).toEqual(whole);
    expect(all.ids.map((page) => page.length)).toEqual([2, 2, 1]);
    expect(all.totals).toEqual([5, 5, 5]);
    // A page that ends exactly at the last row has no next page.
    const exact = t.op('courses.list', { limit: 5, include_total: 'true' });
    expect([exact.data.length, exact.next_cursor, exact.total]).toEqual([5, null, 5]);
    expect(t.op('courses.list', { limit: 4, include_total: 'true' }).next_cursor).not.toBeNull();

    const count = (filter: Record<string, string>) =>
      t.op('courses.list', { limit: 1, include_total: 'true', ...filter }).total;
    expect(count({ event_id: event.id })).toBe(4);
    expect(count({ event_id: 'none' })).toBe(1);
    expect(count({ status: 'published' })).toBe(1);
    expect(count({ q: 'photo' })).toBe(4);
    expect(count({ q: 'photo', include_deleted: 'true' })).toBe(5);
    expect(count({ q: '100%' })).toBe(0);
    expect(t.op('courses.list', { limit: 2 }).total).toBeNull();
    expect(t.op('courses.list', { limit: 2, include_total: 'false' }).total).toBeNull();
  });

  it('counts the events and the files of a lesson the same way', () => {
    for (const title of ['Alpha', 'Beta', 'Gamma']) t.op('courses.events.create', { title });
    const gone = t.op('courses.events.create', { title: 'Delta' });
    t.op('courses.events.delete', { id: gone.id });
    const events = walk((cursor) =>
      t.op('courses.events.list', { limit: 2, cursor, include_total: 'true' }),
    );
    expect(events.ids.map((page) => page.length)).toEqual([2, 1]);
    expect(events.totals).toEqual([3, 3]);
    expect(
      t.op('courses.events.list', { limit: 2, include_deleted: 'true', include_total: 'true' })
        .total,
    ).toBe(4);
    expect(t.op('courses.events.list', { limit: 2, q: 'ALP', include_total: 'true' }).total).toBe(
      1,
    );
    expect(t.op('courses.events.list', { limit: 2 }).total).toBeNull();

    const course = t.op('courses.create', { title: 'Files' });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const lesson = t.op('courses.lessons.create', { module_id: module.id, title: 'L' });
    const other = t.op('courses.lessons.create', { module_id: module.id, title: 'Other' });
    let n = 0;
    const file = (lessonId: string, name: string) =>
      t.op('courses.files.create', {
        id: `01JFILE${String((n += 1)).padStart(19, '0')}`,
        lesson_id: lessonId,
        r2_key: `files/${name}`,
        filename: `${name}.pdf`,
        content_type: 'application/pdf',
        size: 10,
        role: 'attachment',
        locale: null,
      });
    const files = ['a', 'b', 'c'].map((name) => file(lesson.id, name).id);
    file(other.id, 'z');
    t.op('courses.files.delete', { id: files[1]! });
    const live = walk((cursor) =>
      t.op('courses.files.list', {
        lesson_id: lesson.id,
        limit: 1,
        cursor,
        include_total: 'true',
      }),
    );
    expect(live.ids).toEqual([[files[0]], [files[2]]]);
    expect(live.totals).toEqual([2, 2]);
    expect(
      t.op('courses.files.list', {
        lesson_id: lesson.id,
        limit: 50,
        include_deleted: 'true',
        include_total: 'true',
      }).total,
    ).toBe(3);
    expect(t.op('courses.files.list', { lesson_id: lesson.id, limit: 50 }).total).toBeNull();
  });
});

describe('courses trash list', () => {
  it('lists events and courses newest first, a course deleted with its event under it', () => {
    const live = t.op('courses.events.create', { title: 'Live' });
    const old = t.op('courses.events.create', { title: 'Old' });
    const gone = t.op('courses.events.create', { title: 'Gone' });
    t.op('courses.create', { title: 'In live, kept', event_id: live.id });
    const noEvent = t.op('courses.create', { title: 'No event' });
    const before = t.op('courses.create', { title: 'Before gone', event_id: gone.id });
    t.op('courses.create', { title: 'With gone 1', event_id: gone.id });
    t.op('courses.create', { title: 'With gone 2', event_id: gone.id });
    const inLive = t.op('courses.create', { title: 'In live', event_id: live.id });

    t.op('courses.delete', { id: noEvent.id });
    t.op('courses.events.delete', { id: old.id });
    t.op('courses.delete', { id: before.id });
    t.op('courses.events.delete', { id: gone.id });
    t.op('courses.delete', { id: inLive.id });

    const page = t.op('courses.trash.list', { limit: 50, include_total: 'true' });
    expect(page.total).toBe(5);
    expect(page.next_cursor).toBeNull();
    expect(
      page.data.map((item) => [item.kind, item.title, item.parent, item.with_children]),
    ).toEqual([
      ['course', 'In live', { id: live.id, title: 'Live', deleted: false }, 0],
      ['event', 'Gone', null, 2],
      ['course', 'Before gone', { id: gone.id, title: 'Gone', deleted: true }, 0],
      ['event', 'Old', null, 0],
      ['course', 'No event', null, 0],
    ]);
    const times = page.data.map((item) => Date.parse(item.deleted_at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);

    // Page by page: same rows, same total, no repeats.
    const pages = walk((cursor) =>
      t.op('courses.trash.list', { limit: 2, cursor, include_total: 'true' }),
    );
    expect(pages.ids.flat()).toEqual(page.data.map((item) => item.id));
    expect(pages.ids.map((ids) => ids.length)).toEqual([2, 2, 1]);
    expect(pages.totals).toEqual([5, 5, 5]);

    // Restoring the event brings its two courses back with it; the one deleted before waits no more.
    t.op('courses.events.restore', { id: gone.id });
    const after = t.op('courses.trash.list', { limit: 50, include_total: 'true' });
    expect(after.total).toBe(4);
    expect(after.data.some((item) => item.title.startsWith('With gone'))).toBe(false);
    expect(after.data.find((item) => item.id === before.id)?.parent).toEqual({
      id: gone.id,
      title: 'Gone',
      deleted: false,
    });
    expect(t.op('courses.trash.list', { limit: 50 }).total).toBeNull();
  });

  it('lists the modules and lessons of one course, a lesson deleted with its module under it', () => {
    const course = t.op('courses.create', { title: 'C' });
    const otherCourse = t.op('courses.create', { title: 'Other' });
    const keep = t.op('courses.modules.create', { course_id: course.id, title: 'Keep' });
    const gone = t.op('courses.modules.create', { course_id: course.id, title: 'Gone' });
    const elsewhere = t.op('courses.modules.create', { course_id: otherCourse.id, title: 'X' });
    const lesson = (moduleId: string, title: string) =>
      t.op('courses.lessons.create', { module_id: moduleId, title }).id;
    const alone = lesson(keep.id, 'Alone');
    lesson(keep.id, 'Live');
    const before = lesson(gone.id, 'Before');
    lesson(gone.id, 'With 1');
    lesson(gone.id, 'With 2');
    const otherLesson = lesson(elsewhere.id, 'Other course');

    t.op('courses.lessons.delete', { id: before });
    t.op('courses.modules.delete', { id: gone.id });
    t.op('courses.lessons.delete', { id: alone });
    t.op('courses.lessons.delete', { id: otherLesson });

    const page = t.op('courses.trash.list', {
      course_id: course.id,
      limit: 50,
      include_total: 'true',
    });
    expect(page.total).toBe(3);
    expect(
      page.data.map((item) => [item.kind, item.title, item.parent, item.with_children]),
    ).toEqual([
      ['lesson', 'Alone', { id: keep.id, title: 'Keep', deleted: false }, 0],
      ['module', 'Gone', null, 2],
      ['lesson', 'Before', { id: gone.id, title: 'Gone', deleted: true }, 0],
    ]);
    const pages = walk((cursor) =>
      t.op('courses.trash.list', { course_id: course.id, limit: 1, cursor, include_total: 'true' }),
    );
    expect(pages.ids.flat()).toEqual(page.data.map((item) => item.id));
    expect(pages.totals).toEqual([3, 3, 3]);
    // The home trash has no modules or lessons; an empty trash counts 0.
    expect(t.op('courses.trash.list', { limit: 50, include_total: 'true' }).total).toBe(0);
    expect(
      t
        .op('courses.trash.list', { course_id: otherCourse.id, limit: 50, include_total: 'true' })
        .data.map((item) => item.title),
    ).toEqual(['Other course']);
  });

  it('refuses an unknown course and a cursor that is not one of the trash', () => {
    expect(
      failure(() =>
        t.op('courses.trash.list', { course_id: '01JZZZZZZZZZZZZZZZZZZZZZZZ', limit: 5 }),
      ).status,
    ).toBe(404);
    expect(failure(() => t.op('courses.trash.list', { limit: 5, cursor: 'garbage' })).status).toBe(
      400,
    );
  });
});
