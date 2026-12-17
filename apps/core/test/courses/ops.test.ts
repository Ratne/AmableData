import { beforeEach, describe, expect, it } from 'vitest';
import { createTestTenant, type TestTenant } from '../crm/helpers';

let t: TestTenant;

beforeEach(() => {
  t = createTestTenant();
});

function failure(fn: () => unknown): {
  code: string;
  status: number;
  details?: Array<{ path: string; message: string }>;
} {
  try {
    fn();
  } catch (error) {
    const shape = (
      error as {
        shape?: {
          code: string;
          status: number;
          details?: Array<{ path: string; message: string }>;
        };
      }
    ).shape;
    if (shape !== undefined) return shape;
    throw error;
  }
  throw new Error('expected the operation to fail');
}

const deletedAt = (table: string, id: string) =>
  t.db.all<{ deleted_at: number | null }>(`SELECT deleted_at FROM ${table} WHERE id = ?`, id)[0]
    ?.deleted_at;

/** Event → course → two modules, lessons L1, L2 in M1 and L3 in M2. */
function tree() {
  const event = t.op('courses.events.create', { title: 'Spring' });
  const course = t.op('courses.create', { title: 'Photography', event_id: event.id });
  const m1 = t.op('courses.modules.create', { course_id: course.id, title: 'Basics' });
  const m2 = t.op('courses.modules.create', { course_id: course.id, title: 'Light' });
  const l1 = t.op('courses.lessons.create', { module_id: m1.id, title: 'Camera' });
  const l2 = t.op('courses.lessons.create', { module_id: m1.id, title: 'Lens' });
  const l3 = t.op('courses.lessons.create', { module_id: m2.id, title: 'Sun' });
  return { event, course, m1, m2, l1, l2, l3 };
}

describe('courses content ops', () => {
  it('creates the hierarchy in order, with drafts and the workspace language', () => {
    const { event, course, m1, m2, l1, l2 } = tree();
    expect(event).toMatchObject({
      position: 0,
      course_count: 0,
      tag_match_mode: 'any',
      translations: [],
    });
    expect(t.op('courses.events.get', { id: event.id }).course_count).toBe(1);
    expect(course).toMatchObject({
      status: 'draft',
      published_at: null,
      locale: 'en',
      position: 0,
    });
    expect([m1.position, m2.position, l1.position, l2.position]).toEqual([0, 1, 0, 1]);
    expect(l2).toMatchObject({
      course_id: course.id,
      module_id: m1.id,
      status: 'draft',
      content: null,
      file_count: 0,
    });
    expect(t.op('courses.get', { id: course.id })).toMatchObject({
      module_count: 2,
      lesson_count: 3,
      published_lesson_count: 0,
    });

    t.op('workspace.settings.update', { language: 'it' });
    expect(t.op('courses.create', { title: 'Italiano' }).locale).toBe('it');
    expect(t.op('courses.create', { title: 'Español', locale: 'es' }).locale).toBe('es');
  });

  it('rejects missing parents and media that is not a live image', () => {
    expect(failure(() => t.op('courses.create', { title: 'X', event_id: 'nope' }))).toMatchObject({
      status: 422,
    });
    expect(
      failure(() => t.op('courses.modules.create', { course_id: 'nope', title: 'X' })),
    ).toMatchObject({ status: 422 });
    expect(
      failure(() => t.op('courses.lessons.create', { module_id: 'nope', title: 'X' })),
    ).toMatchObject({ status: 422 });
    t.db.run(
      `INSERT INTO media_files (id, r2_key, file, filename, content_type, size, created_at, deleted_at) VALUES
         ('md1', 'k1', 'cover.webp', 'cover.webp', 'image/webp', 1, 0, NULL),
         ('md2', 'k2', 'doc.pdf', 'doc.pdf', 'application/pdf', 1, 0, NULL),
         ('md3', 'k3', 'gone.png', 'gone.png', 'image/png', 1, 0, 5)`,
    );
    expect(t.op('courses.events.create', { title: 'E', image_file: 'cover.webp' }).image_file).toBe(
      'cover.webp',
    );
    for (const file of ['doc.pdf', 'gone.png', 'missing.png']) {
      expect(
        failure(() => t.op('courses.create', { title: 'C', image_file: file })).details?.[0]?.path,
      ).toBe('image_file');
    }
    const { course } = tree();
    t.op('courses.delete', { id: course.id });
    expect(
      failure(() => t.op('courses.modules.create', { course_id: course.id, title: 'X' }))
        .details?.[0]?.path,
    ).toBe('course_id');
    expect(
      failure(() => t.op('courses.update', { id: course.id, data: { title: 'X' } })),
    ).toMatchObject({ status: 404 });
  });

  it('lists events and courses by position with a keyset cursor and filters', () => {
    const e1 = t.op('courses.events.create', { title: 'One' });
    const e2 = t.op('courses.events.create', { title: 'Two' });
    const a = t.op('courses.create', { title: 'Alpha', event_id: e1.id });
    const b = t.op('courses.create', { title: 'Beta' });
    const c = t.op('courses.create', { title: 'Gamma' });
    t.op('courses.create', { title: 'Delta', event_id: e2.id });
    t.op('courses.publish', { id: b.id });

    const first = t.op('courses.list', { limit: 2, event_id: 'none' });
    expect(first.data.map((x) => x.id)).toEqual([b.id, c.id]);
    expect(first.next_cursor).toBeNull();
    const page1 = t.op('courses.list', { limit: 2 });
    const page2 = t.op('courses.list', { limit: 2, cursor: page1.next_cursor ?? undefined });
    expect([...page1.data, ...page2.data].map((x) => x.title).sort()).toEqual([
      'Alpha',
      'Beta',
      'Delta',
      'Gamma',
    ]);
    expect(page2.next_cursor).toBeNull();
    expect(t.op('courses.list', { limit: 50, event_id: e1.id }).data.map((x) => x.id)).toEqual([
      a.id,
    ]);
    expect(t.op('courses.list', { limit: 50, status: 'published' }).data.map((x) => x.id)).toEqual([
      b.id,
    ]);
    expect(t.op('courses.list', { limit: 50, q: 'amm' }).data.map((x) => x.id)).toEqual([c.id]);
    expect(failure(() => t.op('courses.list', { limit: 50, cursor: 'garbage' })).status).toBe(400);

    t.op('courses.events.delete', { id: e2.id });
    expect(t.op('courses.events.list', { limit: 50 }).data.map((x) => x.id)).toEqual([e1.id]);
    const withTrash = t.op('courses.events.list', { limit: 50, include_deleted: 'true' }).data;
    expect(withTrash.map((x) => [x.id, x.deleted_at !== null])).toEqual([
      [e1.id, false],
      [e2.id, true],
    ]);
    expect(t.op('courses.events.list', { limit: 1 }).data[0]).toMatchObject({
      id: e1.id,
      course_count: 1,
    });
  });

  it('soft-deletes a subtree with one timestamp and restores only that', () => {
    const { event, course, m1, m2, l1, l2, l3 } = tree();
    t.db.run(
      `INSERT INTO course_lesson_files (id, lesson_id, r2_key, filename, content_type, size, created_at, updated_at)
       VALUES ('f1', ?, 'k', 'a.pdf', 'application/pdf', 1, 1, 1)`,
      l1.id,
    );
    // Deleted on its own before the event: it must stay in the trash.
    t.op('courses.lessons.delete', { id: l2.id });
    const earlier = deletedAt('course_lessons', l2.id);

    expect(t.op('courses.events.delete', { id: event.id })).toEqual({
      id: event.id,
      deleted: true,
    });
    const stamp = deletedAt('course_events', event.id);
    expect(stamp).toBeTypeOf('number');
    expect(stamp).not.toBe(earlier);
    for (const [table, id] of [
      ['courses', course.id],
      ['course_modules', m1.id],
      ['course_modules', m2.id],
      ['course_lessons', l1.id],
      ['course_lessons', l3.id],
      ['course_lesson_files', 'f1'],
    ] as const) {
      expect(deletedAt(table, id), `${table} ${id}`).toBe(stamp);
    }
    expect(deletedAt('course_lessons', l2.id)).toBe(earlier);
    expect(failure(() => t.op('courses.events.delete', { id: event.id })).status).toBe(404);
    // A child cannot come back while its parent is in the trash.
    const blocked = failure(() => t.op('courses.restore', { id: course.id }));
    expect(blocked).toMatchObject({
      status: 409,
      details: [{ path: 'event_id', message: 'parent_deleted' }],
    });
    expect(failure(() => t.op('courses.lessons.restore', { id: l1.id })).status).toBe(409);

    const restored = t.op('courses.events.restore', { id: event.id });
    expect(restored.deleted_at).toBeNull();
    for (const [table, id] of [
      ['courses', course.id],
      ['course_modules', m1.id],
      ['course_modules', m2.id],
      ['course_lessons', l1.id],
      ['course_lessons', l3.id],
      ['course_lesson_files', 'f1'],
    ] as const) {
      expect(deletedAt(table, id), `${table} ${id}`).toBeNull();
    }
    expect(deletedAt('course_lessons', l2.id)).toBe(earlier);
    // Restoring something live changes nothing; the lone lesson comes back at its old place.
    expect(t.op('courses.events.restore', { id: event.id }).id).toBe(event.id);
    const lone = t.op('courses.lessons.restore', { id: l2.id });
    expect(lone).toMatchObject({ deleted_at: null, position: 1 });
    expect(t.op('courses.get', { id: course.id }).lesson_count).toBe(3);
  });

  it('cascades a module delete to its lessons only', () => {
    const { course, m1, m2, l1, l3 } = tree();
    t.op('courses.modules.delete', { id: m1.id });
    expect(deletedAt('course_lessons', l1.id)).toBe(deletedAt('course_modules', m1.id));
    expect(deletedAt('course_modules', m2.id)).toBeNull();
    expect(deletedAt('course_lessons', l3.id)).toBeNull();
    const outline = t.op('courses.outline', { id: course.id });
    expect(outline.modules.map((m) => m.id)).toEqual([m2.id]);
    const full = t.op('courses.outline', { id: course.id, include_deleted: 'true' });
    expect(full.modules.map((m) => [m.id, m.lessons.length])).toEqual([
      [m1.id, 2],
      [m2.id, 1],
    ]);
    // "Undo" right after the delete: the module is first again, not moved to the end.
    expect(t.op('courses.modules.restore', { id: m1.id })).toMatchObject({
      deleted_at: null,
      position: 0,
      lesson_count: 2,
    });
    expect(t.op('courses.outline', { id: course.id }).modules.map((m) => m.id)).toEqual([
      m1.id,
      m2.id,
    ]);
  });

  it('restores a root at its old place unless a live sibling took it, then last', () => {
    const { course, m1, l1, l2 } = tree();
    const l4 = t.op('courses.lessons.create', { module_id: m1.id, title: 'Tripod' });
    t.op('courses.lessons.delete', { id: l1.id });
    expect(t.op('courses.lessons.restore', { id: l1.id }).position).toBe(0);
    const order = () =>
      t.op('courses.outline', { id: course.id }).modules[0]?.lessons.map((l) => l.id);
    expect(order()).toEqual([l1.id, l2.id, l4.id]);
    // A reorder after the delete gives its place (1) to another lesson: it goes last.
    t.op('courses.lessons.delete', { id: l2.id });
    t.op('courses.lessons.reorder', { module_id: m1.id, ids: [l4.id, l1.id] });
    expect(t.op('courses.lessons.restore', { id: l2.id }).position).toBe(2);
    expect(order()).toEqual([l4.id, l1.id, l2.id]);
    // Events have no parent: the same rule over all the live events.
    const other = t.op('courses.events.create', { title: 'Autumn' });
    const event = t.op('courses.events.get', { id: course.event_id ?? '' });
    t.op('courses.events.delete', { id: event.id });
    expect(t.op('courses.events.restore', { id: event.id }).position).toBe(0);
    t.op('courses.events.delete', { id: event.id });
    t.op('courses.events.reorder', { ids: [other.id] });
    expect(t.op('courses.events.restore', { id: event.id }).position).toBe(1);
  });

  it('reorders only with exactly the children of the parent', () => {
    const { course, m1, m2, l1, l2, l3 } = tree();
    const bad = [[l2.id], [l1.id, l2.id, l3.id], [l1.id, l1.id], [l2.id, 'nope']];
    for (const ids of bad) {
      expect(
        failure(() => t.op('courses.lessons.reorder', { module_id: m1.id, ids })),
        ids.join(),
      ).toMatchObject({
        status: 422,
        details: [{ path: 'ids' }],
      });
    }
    expect(t.op('courses.lessons.reorder', { module_id: m1.id, ids: [l2.id, l1.id] })).toEqual({
      ids: [l2.id, l1.id],
    });
    const outline = t.op('courses.outline', { id: course.id });
    expect(outline.modules[0]?.lessons.map((l) => l.id)).toEqual([l2.id, l1.id]);

    t.op('courses.modules.reorder', { course_id: course.id, ids: [m2.id, m1.id] });
    expect(t.op('courses.outline', { id: course.id }).modules.map((m) => m.id)).toEqual([
      m2.id,
      m1.id,
    ]);
    expect(
      failure(() => t.op('courses.modules.reorder', { course_id: 'nope', ids: [m1.id] })).status,
    ).toBe(404);

    const standalone = [
      t.op('courses.create', { title: 'A' }),
      t.op('courses.create', { title: 'B' }),
    ];
    expect(
      failure(() =>
        t.op('courses.reorder', {
          event_id: null,
          ids: [course.id, ...standalone.map((c) => c.id)],
        }),
      ).status,
    ).toBe(422);
    t.op('courses.reorder', { event_id: null, ids: [standalone[1]!.id, standalone[0]!.id] });
    expect(t.op('courses.list', { limit: 50, event_id: 'none' }).data.map((c) => c.title)).toEqual([
      'B',
      'A',
    ]);
    // Trashed children are not part of the order.
    t.op('courses.lessons.delete', { id: l1.id });
    expect(t.op('courses.lessons.reorder', { module_id: m1.id, ids: [l2.id] })).toEqual({
      ids: [l2.id],
    });
  });

  it('moves a lesson only between modules of the same course', () => {
    const { m1, m2, l1 } = tree();
    const other = t.op('courses.create', { title: 'Other' });
    const foreign = t.op('courses.modules.create', { course_id: other.id, title: 'Foreign' });
    expect(
      failure(() => t.op('courses.lessons.update', { id: l1.id, data: { module_id: foreign.id } })),
    ).toMatchObject({
      status: 422,
      code: 'validation_failed',
      details: [{ path: 'module_id', message: 'cross_course_move' }],
    });
    const moved = t.op('courses.lessons.update', {
      id: l1.id,
      data: { module_id: m2.id, title: 'Camera 2' },
    });
    expect(moved).toMatchObject({ module_id: m2.id, position: 1, title: 'Camera 2' });
    expect(t.op('courses.modules.get', { id: m1.id }).lesson_count).toBe(1);
  });

  it('records published_at on every move to published', () => {
    const { course, l1 } = tree();
    const published = t.op('courses.publish', { id: course.id });
    expect(published.status).toBe('published');
    const first = published.published_at;
    expect(first).not.toBeNull();
    expect(t.op('courses.publish', { id: course.id }).published_at).toBe(first);
    const draft = t.op('courses.unpublish', { id: course.id });
    expect(draft).toMatchObject({ status: 'draft', published_at: first });
    const again = t.op('courses.publish', { id: course.id }).published_at;
    expect(again).not.toBe(first);

    expect(t.op('courses.lessons.publish', { id: l1.id })).toMatchObject({ status: 'published' });
    expect(t.op('courses.get', { id: course.id }).published_lesson_count).toBe(1);
    expect(t.op('courses.lessons.unpublish', { id: l1.id }).published_at).not.toBeNull();
    t.op('courses.lessons.delete', { id: l1.id });
    expect(failure(() => t.op('courses.lessons.publish', { id: l1.id })).status).toBe(404);
  });

  it('duplicates structure, texts, translations and rules in draft, without files', () => {
    const tag = t.op('tags.create', { name: 'Paid' });
    const { course, m1, l1, l2, l3 } = tree();
    t.op('courses.update', {
      id: course.id,
      data: { description: 'Learn', access: { include: [tag.id], exclude: [] } },
    });
    t.op('courses.lessons.update', {
      id: l1.id,
      data: {
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }],
        },
      },
    });
    t.op('courses.translations.put', {
      entity_kind: 'lesson',
      entity_id: l1.id,
      locale: 'it',
      data: { title: 'Fotocamera' },
    });
    t.op('courses.translations.put', {
      entity_kind: 'module',
      entity_id: m1.id,
      locale: 'es',
      data: { title: 'Bases' },
    });
    t.op('courses.publish', { id: course.id });
    t.op('courses.lessons.publish', { id: l1.id });
    t.op('courses.lessons.delete', { id: l2.id });
    t.db.run(
      `INSERT INTO course_lesson_files (id, lesson_id, r2_key, filename, content_type, size, created_at, updated_at)
       VALUES ('f1', ?, 'k', 'a.pdf', 'application/pdf', 1, 1, 1)`,
      l1.id,
    );

    const copy = t.op('courses.duplicate', { id: course.id, data: {} });
    expect(copy).toMatchObject({
      title: 'Photography (copy)',
      description: 'Learn',
      status: 'draft',
      published_at: null,
      event_id: course.event_id,
      position: 1,
      module_count: 2,
      lesson_count: 2,
      published_lesson_count: 0,
    });
    expect(copy.access.include.map((x) => x.id)).toEqual([tag.id]);
    const outline = t.op('courses.outline', { id: copy.id });
    expect(outline.modules.map((m) => m.lessons.map((l) => l.title))).toEqual([
      ['Camera'],
      ['Sun'],
    ]);
    const lesson = t.op('courses.lessons.get', { id: outline.modules[0]!.lessons[0]!.id });
    expect(lesson).toMatchObject({ status: 'draft', file_count: 0, content: { type: 'doc' } });
    expect(lesson.translations).toMatchObject([{ locale: 'it', title: 'Fotocamera' }]);
    expect(t.op('courses.modules.get', { id: outline.modules[0]!.id }).translations).toMatchObject([
      { locale: 'es', title: 'Bases' },
    ]);
    expect(lesson.id).not.toBe(l1.id);
    expect(outline.modules[1]!.lessons[0]!.id).not.toBe(l3.id);
    expect(t.op('courses.duplicate', { id: course.id, data: { title: 'Mine' } }).title).toBe(
      'Mine',
    );
  });

  it('upserts translations and removes them when every field is null', () => {
    const { event, course, l1 } = tree();
    const saved = t.op('courses.translations.put', {
      entity_kind: 'course',
      entity_id: course.id,
      locale: 'it',
      data: { title: 'Fotografia', description: 'Impara' },
    });
    expect(saved.translation).toMatchObject({
      entity_kind: 'course',
      locale: 'it',
      title: 'Fotografia',
      content: null,
    });
    // PUT replaces: the omitted description becomes null.
    const replaced = t.op('courses.translations.put', {
      entity_kind: 'course',
      entity_id: course.id,
      locale: 'it',
      data: { title: 'Foto' },
    });
    expect(replaced.translation).toMatchObject({ title: 'Foto', description: null });
    expect(t.op('courses.get', { id: course.id }).translations).toHaveLength(1);
    expect(
      t.op('courses.translations.put', {
        entity_kind: 'course',
        entity_id: course.id,
        locale: 'it',
        data: { title: null },
      }),
    ).toEqual({ translation: null });
    expect(t.op('courses.get', { id: course.id }).translations).toEqual([]);
    // An empty description is no override.
    expect(
      t.op('courses.translations.put', {
        entity_kind: 'course',
        entity_id: course.id,
        locale: 'es',
        data: { description: '' },
      }),
    ).toEqual({ translation: null });
    // Nor is an empty document (what the editor leaves once cleared), even after cleaning.
    expect(
      t.op('courses.translations.put', {
        entity_kind: 'lesson',
        entity_id: l1.id,
        locale: 'es',
        data: { content: { type: 'doc', content: [{ type: 'paragraph' }] } },
      }),
    ).toEqual({ translation: null });
    expect(
      t.op('courses.translations.put', {
        entity_kind: 'lesson',
        entity_id: l1.id,
        locale: 'es',
        data: {
          title: 'Cámara',
          content: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '' }] }],
          },
        },
      }).translation,
    ).toMatchObject({ title: 'Cámara', content: null });

    const content = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ciao' }] }],
    };
    expect(
      t.op('courses.translations.put', {
        entity_kind: 'lesson',
        entity_id: l1.id,
        locale: 'it',
        data: { content },
      }).translation?.content,
    ).toEqual(content);
    expect(
      failure(() =>
        t.op('courses.translations.put', {
          entity_kind: 'event',
          entity_id: event.id,
          locale: 'it',
          data: { content },
        }),
      ),
    ).toMatchObject({ status: 422, details: [{ path: 'content' }] });
    expect(
      failure(() =>
        t.op('courses.translations.put', {
          entity_kind: 'quiz',
          entity_id: event.id,
          locale: 'it',
          data: {},
        }),
      ).status,
    ).toBe(422);
    expect(
      failure(() =>
        t.op('courses.translations.put', {
          entity_kind: 'event',
          entity_id: event.id,
          locale: 'fr',
          data: {},
        }),
      ).status,
    ).toBe(422);
    expect(
      failure(() =>
        t.op('courses.translations.put', {
          entity_kind: 'event',
          entity_id: 'nope',
          locale: 'it',
          data: {},
        }),
      ).status,
    ).toBe(404);

    expect(
      t.op('courses.translations.delete', {
        entity_kind: 'lesson',
        entity_id: l1.id,
        locale: 'it',
      }),
    ).toEqual({
      entity_kind: 'lesson',
      entity_id: l1.id,
      locale: 'it',
      deleted: true,
    });
    expect(
      failure(() =>
        t.op('courses.translations.delete', {
          entity_kind: 'lesson',
          entity_id: l1.id,
          locale: 'it',
        }),
      ).status,
    ).toBe(404);
  });

  it('sanitizes lesson content and caps it at 256 KB', () => {
    const { m1 } = tree();
    const lesson = t.op('courses.lessons.create', {
      module_id: m1.id,
      title: 'Links',
      content: {
        type: 'doc',
        extra: 'dropped',
        content: [
          {
            type: 'paragraph',
            attrs: { textAlign: 'center', onclick: 'alert(1)', style: 'color:red' },
            content: [
              {
                type: 'text',
                text: 'bad',
                marks: [{ type: 'link', attrs: { href: 'java\tscript:alert(1)' } }],
              },
              {
                type: 'text',
                text: 'good',
                marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank' } }],
              },
              { type: 'image', attrs: { src: 'data:text/html;base64,PHNjcmlwdD4=' } },
              { type: '<script>', text: 'x' },
              { type: 'text', text: '' },
            ],
          },
        ],
      },
    });
    expect(lesson.content).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { textAlign: 'center' },
          content: [
            { type: 'text', text: 'bad' },
            {
              type: 'text',
              text: 'good',
              marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank' } }],
            },
            { type: 'image' },
          ],
        },
      ],
    });
    const huge = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(270_000) }] }],
    };
    expect(
      failure(() => t.op('courses.lessons.update', { id: lesson.id, data: { content: huge } })),
    ).toMatchObject({
      status: 413,
      code: 'payload_too_large',
    });
    expect(
      t.op('courses.lessons.update', { id: lesson.id, data: { content: null } }).content,
    ).toBeNull();
  });
});

describe('courses translated content', () => {
  it('sanitizes translated lesson content like the base content and caps it at 256 KB', () => {
    const { l1 } = tree();
    const saved = t.op('courses.translations.put', {
      entity_kind: 'lesson',
      entity_id: l1.id,
      locale: 'it',
      data: {
        content: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              attrs: { textAlign: 'left', onclick: 'alert(1)', style: 'color:red' },
              content: [
                {
                  type: 'text',
                  text: 'bad',
                  marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                },
                {
                  type: 'text',
                  text: 'good',
                  marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
                },
              ],
            },
          ],
        },
      },
    });
    expect(saved.translation?.content).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { textAlign: 'left' },
          content: [
            { type: 'text', text: 'bad' },
            {
              type: 'text',
              text: 'good',
              marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
            },
          ],
        },
      ],
    });
    const huge = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(270_000) }] }],
    };
    expect(
      failure(() =>
        t.op('courses.translations.put', {
          entity_kind: 'lesson',
          entity_id: l1.id,
          locale: 'it',
          data: { content: huge },
        }),
      ),
    ).toMatchObject({ status: 413, code: 'payload_too_large' });
    // The failed write left the saved translation as it was.
    expect(t.op('courses.lessons.get', { id: l1.id }).translations[0]?.content).toEqual(
      saved.translation?.content,
    );
  });
});

describe('courses access rules ops', () => {
  it('validates the rules and returns them with tag names and the deleted flag', () => {
    const vip = t.op('tags.create', { name: 'VIP' });
    const late = t.op('tags.create', { name: 'Late payer' });
    const gone = t.op('tags.create', { name: 'Gone' });
    t.op('tags.delete', { id: gone.id });
    const course = t.op('courses.create', {
      title: 'C',
      access: { match: 'all', include: [vip.id, vip.id], exclude: [late.id] },
    });
    expect(course.tag_match_mode).toBe('all');
    expect(course.access).toEqual({
      match: 'all',
      include: [{ id: vip.id, name: 'VIP', deleted: false }],
      exclude: [{ id: late.id, name: 'Late payer', deleted: false }],
    });

    const cases = [
      { include: ['nope'], exclude: [] },
      { include: [gone.id], exclude: [] },
      { include: [], exclude: [gone.id] },
      { include: [vip.id], exclude: [vip.id] },
      { include: Array.from({ length: 51 }, (_, i) => `t${String(i)}`), exclude: [] },
    ];
    for (const access of cases) {
      expect(
        failure(() => t.op('courses.update', { id: course.id, data: { access } })),
        JSON.stringify(access).slice(0, 60),
      ).toMatchObject({
        status: 422,
      });
    }
    expect(
      failure(() =>
        t.op('courses.update', {
          id: course.id,
          data: { tag_match_mode: 'any', access: { match: 'all', include: [], exclude: [] } },
        }),
      ).details?.[0]?.path,
    ).toBe('access.match');
    // A failed write leaves the previous rules in place.
    expect(t.op('courses.get', { id: course.id }).access.include).toHaveLength(1);

    // Deleting the tag later keeps the rule, flagged.
    t.op('tags.delete', { id: vip.id });
    expect(t.op('courses.get', { id: course.id }).access.include).toEqual([
      { id: vip.id, name: 'VIP', deleted: true },
    ]);
    // tag_match_mode alone keeps the rules; access alone replaces them.
    expect(
      t.op('courses.update', { id: course.id, data: { tag_match_mode: 'any' } }).access.include,
    ).toHaveLength(1);
    const cleared = t.op('courses.update', {
      id: course.id,
      data: { access: { include: [], exclude: [] } },
    });
    expect(cleared.access).toEqual({ match: 'any', include: [], exclude: [] });
  });

  it('evaluates one lesson chain like the whole catalog, fail-closed on deleted tags', () => {
    const paid = t.op('tags.create', { name: 'Paid' });
    const preview = t.op('tags.create', { name: 'Preview' });
    const banned = t.op('tags.create', { name: 'Banned' });
    const event = t.op('courses.events.create', { title: 'E' });
    const course = t.op('courses.create', {
      title: 'C',
      event_id: event.id,
      access: { include: [paid.id], exclude: [] },
    });
    const module = t.op('courses.modules.create', { course_id: course.id, title: 'M' });
    const free = t.op('courses.lessons.create', {
      module_id: module.id,
      title: 'Free',
      access: { include: [preview.id], exclude: [] },
    });
    const paidOnly = t.op('courses.lessons.create', { module_id: module.id, title: 'Paid' });
    const blocked = t.op('courses.lessons.create', {
      module_id: module.id,
      title: 'Blocked',
      access: { include: [], exclude: [banned.id] },
    });
    const standalone = t.op('courses.create', { title: 'Open course' });
    const openModule = t.op('courses.modules.create', { course_id: standalone.id, title: 'M' });
    const openLesson = t.op('courses.lessons.create', { module_id: openModule.id, title: 'Open' });
    for (const lesson of [free, paidOnly, blocked, openLesson])
      t.op('courses.lessons.publish', { id: lesson.id });
    t.op('courses.publish', { id: course.id });
    t.op('courses.publish', { id: standalone.id });

    const contact = t.op('contacts.create', {
      given_name: 'Ada',
      emails: [{ email: 'ada@example.com' }],
    });
    const lessons = [free, paidOnly, blocked, openLesson];
    const check = (expected: Record<string, [string, boolean]>) => {
      const preview_ = t.op('courses.previewAs', { course_id: course.id, contact_id: contact.id });
      const fromTree = new Map(
        preview_.course.modules.flatMap((m) => m.lessons.map((l) => [l.id, [l.access, l.visible]])),
      );
      for (const lesson of lessons) {
        const chain = t.op('courses.lessons.access', {
          lesson_id: lesson.id,
          contact_id: contact.id,
        });
        if (fromTree.has(lesson.id))
          expect(fromTree.get(lesson.id), lesson.title).toEqual([chain.access, chain.visible]);
        expect([chain.access, chain.visible], lesson.title).toEqual(expected[lesson.title]);
      }
      return preview_;
    };

    let seen = check({
      Free: ['not_granted', false],
      Paid: ['not_granted', false],
      Blocked: ['not_granted', false],
      Open: ['open', true],
    });
    expect(seen.catalog).toEqual({
      events: [],
      courses: [{ id: standalone.id, title: 'Open course' }],
    });
    expect(seen.course.visible).toBe(false);

    t.op('contacts.applyTags', { id: contact.id, data: { tag_ids: [preview.id] } });
    seen = check({
      Free: ['granted', true],
      Paid: ['not_granted', false],
      Blocked: ['not_granted', false],
      Open: ['open', true],
    });
    expect(seen.catalog.events).toEqual([
      { id: event.id, title: 'E', courses: [{ id: course.id, title: 'C' }] },
    ]);

    t.op('contacts.applyTags', { id: contact.id, data: { tag_ids: [paid.id, banned.id] } });
    seen = check({
      Free: ['granted', true],
      Paid: ['granted', true],
      Blocked: ['excluded', false],
      Open: ['open', true],
    });
    expect(seen.course.modules[0]?.visible).toBe(true);

    // Deleted tags: the include keeps the course closed, the exclude stops counting.
    t.op('tags.delete', { id: paid.id });
    check({
      Free: ['granted', true],
      Paid: ['not_granted', false],
      Blocked: ['excluded', false],
      Open: ['open', true],
    });
    t.op('tags.delete', { id: banned.id });
    check({
      Free: ['granted', true],
      Paid: ['not_granted', false],
      Blocked: ['not_granted', false],
      Open: ['open', true],
    });
    t.op('courses.lessons.update', {
      id: blocked.id,
      data: { access: { include: [preview.id], exclude: [] } },
    });

    // Draft course: access unchanged, nothing visible.
    t.op('courses.unpublish', { id: course.id });
    seen = check({
      Free: ['granted', false],
      Paid: ['not_granted', false],
      Blocked: ['granted', false],
      Open: ['open', true],
    });
    expect(seen.course).toMatchObject({ status: 'draft', visible: false });
    expect(seen.catalog.events).toEqual([]);

    // A lesson in the trash is not visible from its chain either.
    t.op('courses.lessons.delete', { id: openLesson.id });
    expect(
      t.op('courses.lessons.access', { lesson_id: openLesson.id, contact_id: contact.id }),
    ).toMatchObject({ visible: false });

    expect(
      failure(() => t.op('courses.previewAs', { course_id: course.id, contact_id: 'nope' })).status,
    ).toBe(404);
    t.op('courses.delete', { id: course.id });
    expect(
      failure(() => t.op('courses.previewAs', { course_id: course.id, contact_id: contact.id }))
        .status,
    ).toBe(404);
  });

  it('reads event and module rules from the database for one lesson like for the catalog', () => {
    const vip = t.op('tags.create', { name: 'VIP' });
    const banned = t.op('tags.create', { name: 'Banned' });
    const a = t.op('tags.create', { name: 'A' });
    const b = t.op('tags.create', { name: 'B' });
    const event = t.op('courses.events.create', {
      title: 'E',
      access: { include: [vip.id], exclude: [] },
    });
    const course = t.op('courses.create', { title: 'C', event_id: event.id });
    const m1 = t.op('courses.modules.create', {
      course_id: course.id,
      title: 'Excl',
      access: { include: [], exclude: [banned.id] },
    });
    const m2 = t.op('courses.modules.create', {
      course_id: course.id,
      title: 'All',
      access: { match: 'all', include: [a.id, b.id], exclude: [] },
    });
    const one = t.op('courses.lessons.create', { module_id: m1.id, title: 'One' });
    const two = t.op('courses.lessons.create', { module_id: m2.id, title: 'Two' });
    for (const lesson of [one, two]) t.op('courses.lessons.publish', { id: lesson.id });
    t.op('courses.publish', { id: course.id });
    const newContact = (email: string) =>
      t.op('contacts.create', { given_name: 'X', emails: [{ email }] });
    const check = (contactId: string, expected: Record<string, [string, boolean]>) => {
      const preview = t.op('courses.previewAs', { course_id: course.id, contact_id: contactId });
      const fromTree = new Map(
        preview.course.modules.flatMap((m) => m.lessons.map((l) => [l.id, [l.access, l.visible]])),
      );
      for (const lesson of [one, two]) {
        const chain = t.op('courses.lessons.access', {
          lesson_id: lesson.id,
          contact_id: contactId,
        });
        expect(fromTree.get(lesson.id), lesson.title).toEqual([chain.access, chain.visible]);
        expect([chain.access, chain.visible], lesson.title).toEqual(expected[lesson.title]);
      }
    };

    const ada = newContact('ada@example.com');
    check(ada.id, { One: ['not_granted', false], Two: ['not_granted', false] });
    // The event tag opens the whole event; the module exclusion still wins below it.
    t.op('contacts.applyTags', { id: ada.id, data: { tag_ids: [vip.id] } });
    check(ada.id, { One: ['granted', true], Two: ['granted', true] });
    t.op('contacts.applyTags', { id: ada.id, data: { tag_ids: [banned.id] } });
    check(ada.id, { One: ['excluded', false], Two: ['granted', true] });
    // `all` on the module: both tags needed, and a deleted one makes it unreachable.
    const bob = newContact('bob@example.com');
    t.op('contacts.applyTags', { id: bob.id, data: { tag_ids: [a.id] } });
    check(bob.id, { One: ['not_granted', false], Two: ['not_granted', false] });
    t.op('contacts.applyTags', { id: bob.id, data: { tag_ids: [b.id] } });
    check(bob.id, { One: ['not_granted', false], Two: ['granted', true] });
    t.op('tags.delete', { id: b.id });
    check(bob.id, { One: ['not_granted', false], Two: ['not_granted', false] });
  });

  it('refuses one lesson chain for a contact that does not exist or is deleted', () => {
    const { l1 } = tree();
    t.op('courses.lessons.publish', { id: l1.id });
    expect(
      failure(() => t.op('courses.lessons.access', { lesson_id: l1.id, contact_id: 'nope' }))
        .status,
    ).toBe(404);
    const contact = t.op('contacts.create', {
      given_name: 'Ada',
      emails: [{ email: 'ada@example.com' }],
    });
    expect(
      t.op('courses.lessons.access', { lesson_id: l1.id, contact_id: contact.id }),
    ).toMatchObject({ access: 'open' });
    t.op('contacts.delete', { id: contact.id });
    expect(
      failure(() => t.op('courses.lessons.access', { lesson_id: l1.id, contact_id: contact.id }))
        .status,
    ).toBe(404);
  });
});
