import type { VideoEvent } from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import { triggerMatches, type EngineEvent } from '../../src/automation/goals';
import { TRIGGER_EVENTS } from '../../src/automation/graph';
import {
  createEngineHarness,
  edge,
  goal,
  graph,
  seq,
  tagStep,
  type EngineHarness,
} from './helpers';

/** Video triggers: what an identified viewer does on a video, and the texts its steps can use. */

const event = (type: string, payload: Record<string, unknown>): EngineEvent => ({
  id: 'e',
  type,
  occurredAt: '2027-01-02T10:00:00.000Z',
  payload: { contactId: 'c1', ...payload },
});

describe('video trigger matching', () => {
  it('listens to the video events and filters by video', () => {
    expect(TRIGGER_EVENTS.video_played).toEqual(['video.play']);
    expect(TRIGGER_EVENTS.video_completed).toEqual(['video.completed']);
    for (const [type, name] of [
      ['video_played', 'video.play'],
      ['video_completed', 'video.completed'],
    ] as const) {
      const seen = event(name, { videoId: 'v1' });
      expect(triggerMatches({ type }, seen)).toBe(true);
      expect(triggerMatches({ type, video_ids: [] }, seen)).toBe(true);
      expect(triggerMatches({ type, video_ids: ['v2', 'v1'] }, seen)).toBe(true);
      expect(triggerMatches({ type, video_ids: ['v2'] }, seen)).toBe(false);
    }
  });

  it('filters by moment, percent and call to action, with the video when both are set', () => {
    expect(TRIGGER_EVENTS.video_moment_reached).toEqual(['video.moment_reached']);
    expect(TRIGGER_EVENTS.video_percent_reached).toEqual(['video.percent_reached']);
    expect(TRIGGER_EVENTS.video_cta_clicked).toEqual(['video.cta_clicked']);

    const moment = event('video.moment_reached', { videoId: 'v1', momentId: 'm1' });
    const onMoment = (video_ids?: string[], moment_ids?: string[]) =>
      triggerMatches(
        {
          type: 'video_moment_reached',
          ...(video_ids === undefined ? {} : { video_ids }),
          ...(moment_ids === undefined ? {} : { moment_ids }),
        },
        moment,
      );
    expect(onMoment()).toBe(true);
    expect(onMoment(['v1'], ['m2', 'm1'])).toBe(true);
    expect(onMoment(['v1'], ['m2'])).toBe(false);
    expect(onMoment(['v2'], ['m1'])).toBe(false);

    const half = event('video.percent_reached', { videoId: 'v1', percent: 50 });
    expect(triggerMatches({ type: 'video_percent_reached', percent: 50 }, half)).toBe(true);
    expect(triggerMatches({ type: 'video_percent_reached', percent: 75 }, half)).toBe(false);
    expect(
      triggerMatches({ type: 'video_percent_reached', percent: 50, video_ids: ['v2'] }, half),
    ).toBe(false);

    const click = event('video.cta_clicked', { videoId: 'v1', ctaId: 'a1' });
    expect(triggerMatches({ type: 'video_cta_clicked' }, click)).toBe(true);
    expect(triggerMatches({ type: 'video_cta_clicked', cta_ids: ['a1'] }, click)).toBe(true);
    expect(triggerMatches({ type: 'video_cta_clicked', cta_ids: ['a2'] }, click)).toBe(false);
    expect(
      triggerMatches({ type: 'video_cta_clicked', video_ids: ['v2'], cta_ids: ['a1'] }, click),
    ).toBe(false);
  });
});

/** A video with a moment at second 880 and a button. */
function salesVideo(h: EngineHarness) {
  const video = h.tenant.op('videos.create', {
    name: 'Launch',
    allow_html: false,
    definition: {
      moments: [{ name: 'Offer', at_s: 880 }],
      ctas: [
        {
          label: 'Buy now',
          type: 'button',
          start_s: 880,
          button: { text: 'Buy', url: 'https://a.example.com' },
        },
      ],
    },
  });
  const { moments, ctas } = video.definition;
  return { ...video, momentId: moments[0]?.id ?? '', ctaId: ctas[0]?.id ?? '' };
}

let messages = 0;
/** What the queue delivers when a player sends `events` for a contact. */
function watch(
  h: EngineHarness,
  embedId: string,
  contact: { id: string; verified: boolean },
  events: VideoEvent[],
): void {
  messages += 1;
  h.tenant.op('videos.ingest', {
    items: [
      {
        type: 'video-events',
        tenantId: 'tenant_1',
        embedId,
        at: h.clock.now,
        host: 'shop.example.com',
        viewer: `viewer-${contact.id}`,
        contact,
        body: {
          v: 1,
          id: `message-number-${String(messages).padStart(4, '0')}`,
          returning: false,
          source: 's1',
          device: 'desktop',
          events,
        },
      },
    ],
  });
}

describe('video triggers in the engine', () => {
  it('enrolls the identified viewers who reach the moment, not the declared ones', async () => {
    const h = createEngineHarness();
    const video = salesVideo(h);
    const tag = h.tag('Offer seen');
    await h.publish(
      graph(
        [
          goal('g', [
            { type: 'video_moment_reached', video_ids: [video.id], moment_ids: [video.momentId] },
          ]),
          seq('s', [tagStep('t', tag)]),
        ],
        [edge('g', 's')],
      ),
    );
    const moment: VideoEvent = { t: 'moment', id: video.momentId, at: 880 };
    const known = h.contact('Known');
    const declared = h.contact('Declared');
    const started = h.contact('Started');
    watch(h, video.embed_id, { id: known, verified: true }, [moment]);
    watch(h, video.embed_id, { id: declared, verified: false }, [moment]);
    watch(h, video.embed_id, { id: started, verified: true }, [{ t: 'play', at: 0 }]);
    await h.flush();
    expect(h.tagsOf(known)).toEqual([tag]);
    expect(h.tagsOf(declared)).toEqual([]);
    expect(h.tagsOf(started)).toEqual([]);
  });

  it('gives the steps the names behind the ids, also after the video is changed or deleted', async () => {
    const received: unknown[] = [];
    const h = createEngineHarness({
      javascript: {
        run: async (execution) => {
          received.push(execution.inputData);
          return { output: 0 };
        },
      },
    });
    const video = salesVideo(h);
    const field = (name: 'videoName' | 'embedId' | 'momentName' | 'ctaLabel' | 'second') =>
      ({ type: 'event', field: name, fallback: null }) as const;
    await h.publish(
      graph(
        [
          goal('g', [{ type: 'video_moment_reached' }, { type: 'video_cta_clicked' }]),
          seq('s', [
            {
              id: 'js',
              type: 'javascript',
              code: 'return 0',
              inputs: {
                video: field('videoName'),
                embed: field('embedId'),
                moment: field('momentName'),
                cta: field('ctaLabel'),
                second: field('second'),
              },
              outputs: [{ path: [], type: 'number' }],
            },
          ]),
        ],
        [edge('g', 's')],
      ),
      { reentry: 'multiple' },
    );
    const texts = { video: 'Launch', embed: video.embed_id };
    watch(h, video.embed_id, { id: h.contact('A'), verified: true }, [
      { t: 'moment', id: video.momentId, at: 880 },
    ]);
    await h.flush();
    expect(received.at(-1)).toEqual({ ...texts, moment: 'Offer', cta: null, second: 880 });

    watch(h, video.embed_id, { id: h.contact('B'), verified: true }, [
      { t: 'cta_click', id: video.ctaId, at: 900 },
    ]);
    await h.flush();
    expect(received.at(-1)).toEqual({ ...texts, moment: null, cta: 'Buy now', second: null });

    // Removed between the event and its processing.
    watch(h, video.embed_id, { id: h.contact('C'), verified: true }, [
      { t: 'moment', id: video.momentId, at: 880 },
    ]);
    h.tenant.op('videos.update', {
      id: video.id,
      data: { definition: { moments: [] } },
      allow_html: false,
    });
    await h.flush();
    expect(received.at(-1)).toEqual({ ...texts, moment: '', cta: null, second: null });

    watch(h, video.embed_id, { id: h.contact('D'), verified: true }, [
      { t: 'cta_click', id: video.ctaId, at: 900 },
    ]);
    h.tenant.db.run(`DELETE FROM videos WHERE id = ?`, video.id);
    await h.flush();
    expect(received.at(-1)).toEqual({ video: '', embed: '', moment: null, cta: '', second: null });
    expect(received).toHaveLength(4);
  });
});
