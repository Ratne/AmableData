import { goalTriggerSchema, type GoalNode } from '@amable/api-types';
import { loadCatalog } from '@amable/i18n/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { automationClient } from '../../src/features/automations/api/client';
import { GoalPanel } from '../../src/features/automations/components/goal-panel';
import { defaultTrigger } from '../../src/features/automations/lib/defaults';
import { I18nProvider } from '../../src/i18n';

/** Video queries answered per video id (`error` fails that video). */
const videos = new Map<string, unknown>();

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueries: ({ queries }: { queries: Array<{ queryKey: readonly unknown[] }> }) =>
    queries.map(({ queryKey }) => {
      const data = videos.get(String(queryKey[3]));
      return data === 'error' ? { data: undefined, isError: true } : { data, isError: false };
    }),
}));
vi.mock('../../src/features/automations/api/hooks', () => ({
  useReferences: () => ({ data: [{ id: 'v1', name: 'Launch' }], isError: false }),
  useAutomationApi: () => ({ slug: 'acme', api: {} }),
  automationKeys: { video: (slug: string, id: string) => ['automations', slug, 'video', id] },
}));
vi.mock('../../src/features/crm/api/hooks', () => ({
  usePipelines: () => ({ data: [] }),
  useCustomFields: () => ({ fields: [] }),
}));

const video = (name: string) => ({
  name,
  definition: {
    moments: [{ id: `${name}-m`, name: 'Offer', at_s: 880 }],
    ctas: [{ id: `${name}-c`, label: 'Buy now' }],
  },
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

describe('video triggers in the automation editor', () => {
  beforeAll(async () => {
    await loadCatalog('en');
  });
  afterEach(() => {
    videos.clear();
    vi.unstubAllGlobals();
  });

  it('are ready to use for any video as soon as they are chosen', () => {
    for (const type of [
      'video_played',
      'video_moment_reached',
      'video_completed',
      'video_cta_clicked',
    ] as const) {
      expect(defaultTrigger(type)).toEqual({ type });
      expect(goalTriggerSchema.safeParse(defaultTrigger(type)).success, type).toBe(true);
      expect(render(defaultTrigger(type)), type).toContain('Any video');
    }
    const percent = defaultTrigger('video_percent_reached');
    expect(percent).toEqual({ type: 'video_percent_reached', percent: 50 });
    expect(goalTriggerSchema.safeParse(percent).success).toBe(true);
    expect(render(percent)).toContain('Percentage watched');
  });

  it('asks for a video before its moments or CTAs, then names them', () => {
    videos.set('v1', video('Launch'));
    videos.set('v2', video('Replay'));
    expect(render({ type: 'video_moment_reached' })).toContain(
      'Choose a video to pick its moments',
    );
    expect(render({ type: 'video_cta_clicked' })).toContain('Choose a video to pick its CTAs');
    const moment = render({
      type: 'video_moment_reached',
      video_ids: ['v1'],
      moment_ids: ['Launch-m'],
    });
    expect(moment).toContain('>Offer<');
    const both = render({
      type: 'video_cta_clicked',
      video_ids: ['v1', 'v2'],
      cta_ids: ['Launch-c', 'Replay-c'],
    });
    expect(both).toContain('Launch · Buy now');
    expect(both).toContain('Replay · Buy now');
  });

  it('falls back to the ids when a video cannot be read', () => {
    videos.set('v1', 'error');
    expect(
      render({ type: 'video_moment_reached', video_ids: ['v1'], moment_ids: ['a', 'b'] }),
    ).toContain('value="a, b"');
    expect(render({ type: 'video_cta_clicked', cta_ids: ['a'] })).toContain('value="a"');
  });

  it('lists the videos of every page in the picker', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      const page = Number(new URL(url, 'https://app.example.com').searchParams.get('page'));
      return Promise.resolve(
        Response.json({
          data: [{ id: `v${page}`, name: `Video ${page}` }],
          total: 401,
          page,
          per_page: 200,
        }),
      );
    });
    const rows = await automationClient('acme').references('/videos');
    expect(rows.map(({ id, name }) => [id, name])).toEqual([
      ['v1', 'Video 1'],
      ['v2', 'Video 2'],
      ['v3', 'Video 3'],
    ]);
    expect(asked).toHaveLength(3);
  });
});
