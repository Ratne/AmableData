import { GOAL_TRIGGER_TYPES, goalTriggerSchema, type GoalNode } from '@amable/api-types';
import { loadCatalog } from '@amable/i18n/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GoalPanel } from '../../src/features/automations/components/goal-panel';
import { defaultTrigger, GOAL_TYPES } from '../../src/features/automations/lib/defaults';
import { I18nProvider } from '../../src/i18n';

/** Outline queries answered per course id (`error` fails that course). */
const outlines = new Map<string, unknown>();

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueries: ({ queries }: { queries: Array<{ queryKey: readonly unknown[] }> }) =>
    queries.map(({ queryKey }) => {
      const data = outlines.get(String(queryKey[3]));
      return data === 'error' ? { data: undefined, isError: true } : { data, isError: false };
    }),
}));
vi.mock('../../src/features/automations/api/hooks', () => ({
  useReferences: () => ({ data: [{ id: 'k1', name: 'Photography' }], isError: false }),
}));
vi.mock('../../src/features/crm/api/hooks', () => ({
  usePipelines: () => ({ data: [] }),
  useCustomFields: () => ({ fields: [] }),
}));
vi.mock('../../src/features/courses/api/hooks', () => ({
  useCourses: () => ({ slug: 'acme', api: {} }),
  courseKeys: { outline: (slug: string, id: string) => ['courses', slug, 'outline', id] },
}));

const outline = (id: string, title: string) => ({
  course: { id, title },
  modules: [{ id: `${id}-m`, title: 'Basics', lessons: [{ id: `${id}-l`, title: 'Camera' }] }],
});

function render(trigger: GoalNode['triggers'][number]): string {
  const node: GoalNode = { id: 'g', type: 'goal', position: { x: 0, y: 0 }, triggers: [trigger] };
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(GoalPanel, {
        node,
        onChange: () => undefined,
        disabled: false,
        slug: 'acme',
        issues: [],
      }),
    ),
  );
}

describe('course triggers in the automation editor', () => {
  beforeAll(async () => {
    await loadCatalog('en');
  });

  it('offers every trigger, the course ones ready to use (any course)', () => {
    expect([...GOAL_TYPES].sort()).toEqual([...GOAL_TRIGGER_TYPES].sort());
    for (const type of [
      'course_started',
      'lesson_completed',
      'course_completed',
      'lesson_published',
    ] as const) {
      expect(defaultTrigger(type)).toEqual({ type });
      expect(goalTriggerSchema.safeParse(defaultTrigger(type)).success, type).toBe(true);
    }
  });

  it('asks for a course before the lessons, then names them by module', () => {
    outlines.clear();
    outlines.set('k1', outline('k1', 'Photography'));
    outlines.set('k2', outline('k2', 'Video'));
    expect(render({ type: 'lesson_completed' })).toContain('Choose a course to pick its lessons');
    const one = render({ type: 'lesson_completed', course_ids: ['k1'], lesson_ids: ['k1-l'] });
    expect(one).toContain('Basics · Camera');
    expect(one).not.toContain('Photography · Basics');
    const two = render({
      type: 'lesson_completed',
      course_ids: ['k1', 'k2'],
      lesson_ids: ['k1-l', 'k2-l'],
    });
    expect(two).toContain('Photography · Basics · Camera');
    expect(two).toContain('Video · Basics · Camera');
  });

  it('falls back to lesson ids when the outline cannot be read', () => {
    outlines.clear();
    outlines.set('k1', 'error');
    const html = render({ type: 'lesson_completed', course_ids: ['k1'], lesson_ids: ['a', 'b'] });
    expect(html).toContain('value="a, b"');
    expect(render({ type: 'lesson_completed', lesson_ids: ['a'] })).toContain('value="a"');
  });

  it('explains who achieves a lesson published goal', () => {
    expect(render({ type: 'lesson_published' })).toContain(
      'Every contact who can see the new lesson achieves the goal',
    );
    expect(render({ type: 'course_started' })).not.toContain('Every contact who can see');
    expect(render({ type: 'course_completed', course_ids: ['k1'] })).toContain('Photography');
  });
});
