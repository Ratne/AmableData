import { videoStatsSchema, type VideoEvent, type VideoStats } from '@amable/api-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestTenant, outbox, type TestTenant } from '../crm/helpers';
import {
  OTHER_DOMAINS,
  VIDEO_DAILY_MESSAGES_MAX,
  VIDEO_DAILY_VIEWERS_MAX,
  type VideoEventsMessage,
} from '../../src/videos/ingest';
import { button, contact, newVideo, queuedVersion, readyVersion, viewing } from './helpers';

const DAY = 86_400_000;
const NOON = Date.UTC(2026, 9, 15, 12);
const TODAY = '2026-10-15';

let t: TestTenant;
let video: ReturnType<typeof newVideo>;
/** The button and the moment of the video. */
let cta: string;
let moment: string;

beforeEach(() => {
  t = createTestTenant();
  video = newVideo(t, { ctas: [button(30)], moments: [{ name: 'Price', at_s: 60 }] });
  cta = video.definition.ctas[0]!.id;
  moment = video.definition.moments[0]!.id;
});

const ingest = (...items: VideoEventsMessage[]) => t.op('videos.ingest', { items });
const watch = (events: VideoEvent[], extra: Parameters<typeof viewing>[2] = {}) =>
  viewing(video.embed_id, events, extra);
const stats = (days = 30, id = video.id): VideoStats => t.op('videos.stats', { id, days });
const day = (at: string, id = video.id) =>
  t.db.all<Record<string, number>>(
    `SELECT * FROM video_stats_daily WHERE video_id = ? AND day = ?`,
    id,
    at,
  )[0];
const play: VideoEvent = { t: 'play', at: 0 };
const progress = (
  steps: Array<[number, number]>,
  muted_steps: Array<[number, number]> = [],
  s = 1,
  m = 0,
): VideoEvent => ({ t: 'progress', s, m, steps, muted_steps });

/** Video events on the way to the automations. */
const started = () => outbox(t).filter((event) => event.type.startsWith('video.'));
/** Video events on the timeline of a contact. */
const timeline = (contactId: string) =>
  t.db
    .all<{ type: string; data: string }>(
      `SELECT type, data FROM crm_activities WHERE contact_id = ? AND type LIKE 'video.%' ORDER BY id`,
      contactId,
    )
    .map((row) => ({ type: row.type, ...(JSON.parse(row.data) as Record<string, unknown>) }));

describe('counting: a message counts once', () => {
  it('sent twice, in the same batch or in a later one', () => {
    const message = watch([{ t: 'load' }, play], { id: 'message-0000000001', viewer: 'v1' });
    expect(ingest(message, structuredClone(message))).toEqual({ counted: 1, emitted: 0 });
    // The queue delivers the whole batch again.
    expect(ingest(message, structuredClone(message))).toEqual({ counted: 0, emitted: 0 });
    expect(day(TODAY)).toMatchObject({ loads: 1, plays: 1, viewers: 1, events: 1 });
    // Same id after midnight: still the same message.
    expect(ingest({ ...message, at: NOON + DAY })).toEqual({ counted: 0, emitted: 0 });
    expect(day('2026-10-16')).toBeUndefined();
  });

  it('the same id on another video is another message', () => {
    const other = newVideo(t, {}, 'Other');
    const id = 'message-0000000002';
    expect(ingest(watch([play], { id }), viewing(other.embed_id, [play], { id }))).toEqual({
      counted: 2,
      emitted: 0,
    });
    expect([day(TODAY)?.['plays'], day(TODAY, other.id)?.['plays']]).toEqual([1, 1]);
  });

  it('of an unknown or deleted video it is not counted, the others of the batch are', () => {
    const gone = newVideo(t, {}, 'Gone');
    t.op('videos.delete', { id: gone.id });
    expect(
      ingest(viewing('x'.repeat(21), [play]), viewing(gone.embed_id, [play]), watch([play])),
    ).toEqual({ counted: 1, emitted: 0 });
    expect(t.db.all(`SELECT video_id FROM video_stats_daily`)).toEqual([{ video_id: video.id }]);
  });
});

describe('counting: totals', () => {
  it('adds up each kind of event on its day (UTC)', () => {
    const midnight = Date.UTC(2026, 9, 16);
    ingest(
      watch([{ t: 'load' }, { t: 'preview' }], { at: midnight - 1 }),
      watch([play, progress([], [], 20, 5), { t: 'percent', p: 25 }], { at: midnight - 1 }),
      watch([progress([], [], 10.5, 0), { t: 'complete' }], { at: midnight }),
    );
    ingest(watch([{ t: 'load' }, play], { at: midnight }));
    expect(day(TODAY)).toMatchObject({
      loads: 1,
      previews: 1,
      plays: 1,
      completes: 0,
      watched_s: 20,
      muted_s: 5,
      events: 2,
    });
    expect(day('2026-10-16')).toMatchObject({
      loads: 1,
      previews: 0,
      plays: 1,
      completes: 1,
      watched_s: 10.5,
      events: 2,
    });
  });

  it('viewers count once a day, and who keeps nothing in the browser never', () => {
    ingest(
      watch([{ t: 'load' }], { viewer: 'a' }),
      watch([play], { viewer: 'a' }),
      watch([play], { viewer: 'b', returning: true }),
      watch([play], { viewer: null }),
    );
    ingest(watch([play], { viewer: 'b', returning: true }));
    expect(day(TODAY)).toMatchObject({
      viewers: 2,
      returning_viewers: 1,
      viewers_capped: 0,
      plays: 4,
    });
    ingest(watch([play], { viewer: 'a', at: NOON + DAY }));
    expect(day('2026-10-16')).toMatchObject({ viewers: 1 });
  });

  it('only the calls to action and moments of the video are counted', () => {
    ingest(
      watch([
        { t: 'cta_view', id: cta, at: 30 },
        { t: 'cta_click', id: cta, at: 41 },
        { t: 'cta_view', id: 'unknown', at: 1 },
        { t: 'cta_click', id: 'unknown', at: 1 },
        { t: 'moment', id: moment, at: 60 },
        { t: 'moment', id: cta, at: 60 },
      ]),
      watch([
        { t: 'cta_view', id: cta, at: 30 },
        { t: 'cta_click', id: cta, at: 50 },
      ]),
    );
    expect(
      t.db.all(
        `SELECT kind, value, n, clicks, click_s FROM video_breakdown_daily ORDER BY kind, value`,
      ),
    ).toEqual([
      { kind: 'cta', value: cta, n: 2, clicks: 2, click_s: 91 },
      { kind: 'moment', value: moment, n: 1, clicks: 0, click_s: 0 },
    ]);
  });
});

describe('counting: steps of the video', () => {
  const stored = (sourceId: string) => {
    const row = t.db.all<{ steps: string; muted_steps: string }>(
      `SELECT steps, muted_steps FROM video_retention_daily WHERE source_id = ? AND day = ?`,
      sourceId,
      TODAY,
    )[0];
    return row === undefined
      ? null
      : [JSON.parse(row.steps) as number[], JSON.parse(row.muted_steps) as number[]];
  };

  it('one visit per step, with sound and silent apart, never past the end', () => {
    const { id: source } = readyVersion(t, video.id, { durationS: 10 });
    // Ranges that touch each other and a step past the end of a 5 step video.
    ingest(
      watch(
        [
          progress(
            [
              [0, 1],
              [1, 2],
            ],
            [[0, 0]],
          ),
        ],
        { source },
      ),
    );
    expect(stored(source)).toEqual([
      [1, 1, 1, 0, 0],
      [1, 0, 0, 0, 0],
    ]);
    ingest(
      watch([progress([[0, 0]])], { source }),
      watch([progress([[4, 199]], [[9, 12]])], { source }),
    );
    expect(stored(source)).toEqual([
      [2, 1, 1, 0, 1],
      [1, 0, 0, 0, 0],
    ]);
  });

  it('a version of another video, unknown or not processed has no steps', () => {
    const other = newVideo(t, {}, 'Other');
    const { id: foreign } = readyVersion(t, other.id, { durationS: 10 });
    const waiting = queuedVersion(t, video.id);
    ingest(
      ...[foreign, waiting, 'unknown'].map((source) =>
        watch([progress([[0, 1]], [], 7)], { source }),
      ),
    );
    expect(t.db.all(`SELECT * FROM video_retention_daily`)).toEqual([]);
    // The seconds watched are counted all the same.
    expect(day(TODAY)).toMatchObject({ watched_s: 21 });
  });

  it('who is still watching a replaced version counts on that version', () => {
    const { id: old } = readyVersion(t, video.id, { durationS: 10 });
    ingest(watch([progress([[0, 4]])], { source: old }));
    const { id: next } = readyVersion(t, video.id, { durationS: 4 });
    ingest(
      watch([progress([[0, 0]])], { source: old }),
      watch([progress([[1, 1]])], { source: next }),
    );
    expect(stored(old)?.[0]).toEqual([2, 1, 1, 1, 1]);
    expect(stored(next)?.[0]).toEqual([0, 1]);
    // The curve is the one of the version online.
    expect(stats().retention).toEqual({
      duration_s: 4,
      step_s: 2,
      points: [
        { at_s: 0, viewers: 0, muted: 0 },
        { at_s: 2, viewers: 1, muted: 0 },
      ],
    });
    expect(stats().replaced_at).toHaveLength(1);
  });
});

describe('counting: ceilings of a day', () => {
  const counted = (values: { events?: number; viewers?: number }) =>
    t.db.run(
      `INSERT INTO video_stats_daily (video_id, day, events, viewers, updated_at) VALUES (?, ?, ?, ?, 0)`,
      video.id,
      TODAY,
      values.events ?? 0,
      values.viewers ?? 0,
    );

  it('messages', () => {
    counted({ events: VIDEO_DAILY_MESSAGES_MAX - 1 });
    expect(ingest(watch([play]), watch([play]), watch([play], { at: NOON + DAY }))).toEqual({
      counted: 2,
      emitted: 0,
    });
    expect(ingest(watch([play]))).toEqual({ counted: 0, emitted: 0 });
    expect(day(TODAY)).toMatchObject({ plays: 1, events: VIDEO_DAILY_MESSAGES_MAX });
    expect(day('2026-10-16')).toMatchObject({ plays: 1, events: 1 });
  });

  it('viewers, and the totals say so', () => {
    counted({ viewers: VIDEO_DAILY_VIEWERS_MAX - 1 });
    ingest(watch([play], { viewer: 'a' }));
    expect(stats().totals).toMatchObject({
      viewers: VIDEO_DAILY_VIEWERS_MAX,
      viewers_capped: false,
    });
    ingest(watch([play], { viewer: 'b' }));
    expect(t.db.all(`SELECT viewer FROM video_viewers_daily`)).toEqual([{ viewer: 'a' }]);
    // The plays go on.
    expect(stats().totals).toMatchObject({
      viewers: VIDEO_DAILY_VIEWERS_MAX,
      viewers_capped: true,
      plays: 2,
    });
  });

  it('websites: the ones past the ceiling count together', () => {
    for (let i = 0; i < 199; i += 1) {
      t.db.run(
        `INSERT INTO video_breakdown_daily (video_id, day, kind, value, n) VALUES (?, ?, 'domain', ?, 5)`,
        video.id,
        TODAY,
        `site${String(i)}.example`,
      );
    }
    ingest(
      ...['new.example', 'late.example', 'later.example', 'site7.example', ''].map((host) =>
        watch([play], { host }),
      ),
    );
    ingest(watch([play], { host: 'even-later.example' }), watch([play], { host: 'new.example' }));
    const of = (value: string) =>
      t.db.all<{ n: number }>(
        `SELECT n FROM video_breakdown_daily WHERE kind = 'domain' AND value = ?`,
        value,
      )[0]?.n;
    expect(['new.example', 'site7.example', OTHER_DOMAINS, 'late.example', ''].map(of)).toEqual([
      2,
      6,
      3,
      undefined,
      undefined,
    ]);
    expect(day(TODAY)).toMatchObject({ plays: 7 });
  });
});

describe('contacts who watch', () => {
  let ada: string;
  let bob: string;
  const verified = (id: string) => ({ id, verified: true });
  const declared = (id: string) => ({ id, verified: false });

  beforeEach(() => {
    ada = contact(t, 'Ada', 'ada@example.test');
    bob = contact(t, 'Bob', 'bob@example.test');
  });

  it('verified: each fact is on the timeline and starts the automations', () => {
    const result = ingest(
      watch(
        [
          { t: 'load' },
          play,
          { t: 'percent', p: 50 },
          { t: 'moment', id: moment, at: 60 },
          { t: 'cta_click', id: cta, at: 31 },
          { t: 'complete' },
          { t: 'moment', id: 'unknown', at: 1 },
          { t: 'cta_click', id: 'unknown', at: 1 },
        ],
        { viewer: 'v1', contact: verified(ada) },
      ),
    );
    expect(result).toEqual({ counted: 1, emitted: 5 });
    const refs = { contactId: ada, videoId: video.id };
    expect(started()).toEqual([
      { type: 'video.play', payload: refs },
      { type: 'video.percent_reached', payload: { ...refs, percent: 50 } },
      { type: 'video.moment_reached', payload: { ...refs, momentId: moment } },
      { type: 'video.cta_clicked', payload: { ...refs, ctaId: cta } },
      { type: 'video.completed', payload: refs },
    ]);
    expect(timeline(ada)).toEqual([
      { type: 'video.play', ...refs, videoName: 'Launch' },
      { type: 'video.percent_reached', ...refs, percent: 50, videoName: 'Launch' },
      {
        type: 'video.moment_reached',
        ...refs,
        momentId: moment,
        videoName: 'Launch',
        momentName: 'Price',
      },
      {
        type: 'video.cta_clicked',
        ...refs,
        ctaId: cta,
        videoName: 'Launch',
        ctaLabel: 'Internal name',
      },
      { type: 'video.completed', ...refs, videoName: 'Launch' },
    ]);
  });

  it('declared: only on the timeline, marked as such', () => {
    expect(
      ingest(watch([play, { t: 'complete' }], { viewer: 'v1', contact: declared(ada) })),
    ).toEqual({ counted: 1, emitted: 0 });
    expect(started()).toEqual([]);
    expect(timeline(ada)).toMatchObject([
      { type: 'video.play', declared: true },
      { type: 'video.completed', declared: true },
    ]);
  });

  it('each fact once a day per video, percent and moment', () => {
    const again = (at = NOON) =>
      ingest(watch([play, { t: 'percent', p: 25 }], { viewer: 'v1', contact: verified(ada), at }))
        .emitted;
    expect([again(), again()]).toEqual([2, 0]);
    expect(
      ingest(watch([play, { t: 'percent', p: 50 }], { viewer: 'v2', contact: verified(ada) }))
        .emitted,
    ).toBe(1);
    expect(again(NOON + DAY)).toBe(2);
    const other = newVideo(t, {}, 'Other');
    expect(
      ingest(viewing(other.embed_id, [play], { viewer: 'v1', contact: verified(ada) })).emitted,
    ).toBe(1);
    expect(ingest(watch([play], { viewer: 'v3', contact: verified(bob) })).emitted).toBe(1);
  });

  it('a browser once linked stays of its contact', () => {
    ingest(watch([{ t: 'load' }], { viewer: 'v1', contact: verified(ada) }));
    expect(ingest(watch([play], { viewer: 'v1' })).emitted).toBe(1);
    expect(ingest(watch([play], { viewer: 'v2' })).emitted).toBe(0);
    expect(started().map((event) => event.payload['contactId'])).toEqual([ada]);
    // Nothing kept in the browser: the message of the contact counts, the next ones are anonymous.
    expect(
      ingest(watch([{ t: 'complete' }], { viewer: null, contact: verified(bob) })).emitted,
    ).toBe(1);
    expect(t.db.all(`SELECT viewer, contact_id FROM video_viewers`)).toEqual([
      { viewer: 'v1', contact_id: ada },
    ]);
  });

  it('an address in the URL never replaces a proven identity, a proof replaces anything', () => {
    const who = () =>
      t.db.all<{ contact_id: string; verified: number }>(
        `SELECT contact_id, verified FROM video_viewers WHERE viewer = 'v1'`,
      )[0];
    const load = (by: { id: string; verified: boolean }, events: VideoEvent[] = [{ t: 'load' }]) =>
      ingest(watch(events, { viewer: 'v1', contact: by }));
    load(declared(bob));
    expect(who()).toEqual({ contact_id: bob, verified: 0 });
    load(verified(ada));
    expect(who()).toEqual({ contact_id: ada, verified: 1 });
    // Someone forwards the page with the address of Bob: what is watched here is still of Ada.
    expect(load(declared(bob), [play]).emitted).toBe(1);
    expect(who()).toEqual({ contact_id: ada, verified: 1 });
    expect(started()).toEqual([
      { type: 'video.play', payload: { contactId: ada, videoId: video.id } },
    ]);
    expect(timeline(bob)).toEqual([]);
    load(verified(bob));
    expect(who()).toEqual({ contact_id: bob, verified: 1 });
  });

  it('a fact only declared today does not keep its proof from starting the automations', () => {
    // Anyone can open the page with the address of Ada and click: nothing starts.
    const click: VideoEvent = { t: 'cta_click', id: cta, at: 31 };
    expect(ingest(watch([click], { viewer: 'stranger', contact: declared(ada) })).emitted).toBe(0);
    // Ada clicks for real, from the link of an email.
    expect(ingest(watch([click], { viewer: 'hers', contact: verified(ada) })).emitted).toBe(1);
    expect(started().map((event) => event.type)).toEqual(['video.cta_clicked']);
  });

  it('a contact in the trash or unknown gets nothing', () => {
    t.op('contacts.delete', { id: ada });
    const result = ingest(
      watch([play], { viewer: 'v1', contact: verified(ada) }),
      watch([play], { viewer: 'v2', contact: verified('unknown') }),
      watch([play], { viewer: null, contact: declared(ada) }),
    );
    expect(result).toEqual({ counted: 3, emitted: 0 });
    expect(started()).toEqual([]);
    expect(timeline(ada)).toEqual([]);
    expect(day(TODAY)).toMatchObject({ plays: 3 });
  });

  it('the link of an email sent to a contact merged since then leads to the contact that is left', () => {
    ingest(watch([{ t: 'load' }], { viewer: 'v1', contact: verified(ada) }));
    t.op('contacts.merge', { targetId: bob, sourceIds: [ada] });
    // The signed link still names the contact it was sent to.
    expect(ingest(watch([play], { viewer: 'v1', contact: verified(ada) })).emitted).toBe(1);
    expect(started().map((event) => event.payload['contactId'])).toEqual([bob]);
  });
});

describe('statistics read back what was counted', () => {
  it('nothing yet: zeros, a full calendar and no curve', () => {
    const empty = stats(7);
    expect(videoStatsSchema.parse(empty)).toEqual(empty);
    expect(empty).toMatchObject({
      days: 7,
      from: '2026-10-09',
      to: TODAY,
      totals: {
        loads: 0,
        plays: 0,
        play_rate: 0,
        unmute_rate: null,
        completion_rate: 0,
        avg_watch_s: 0,
        viewers_capped: false,
      },
      retention: null,
      domains: [],
      devices: [],
      replaced_at: [],
      updated_at: null,
    });
    expect(empty.series.map((point) => point.day)).toEqual([
      '2026-10-09',
      '2026-10-10',
      '2026-10-11',
      '2026-10-12',
      '2026-10-13',
      '2026-10-14',
      '2026-10-15',
    ]);
    expect(empty.ctas).toEqual([
      {
        id: cta,
        label: 'Internal name',
        start_s: 30,
        removed: false,
        views: 0,
        clicks: 0,
        click_rate: 0,
        avg_click_s: null,
      },
    ]);
    expect(empty.moments).toEqual([
      { id: moment, name: 'Price', at_s: 60, removed: false, count: 0 },
    ]);
  });

  it('totals, rates, days, curve, calls to action, moments, websites and devices', () => {
    const { id: source } = readyVersion(t, video.id, { durationS: 1000 });
    const yesterday = NOON - DAY;
    ingest(
      watch([{ t: 'load' }, { t: 'preview' }, progress([], [[0, 1]], 0, 15)], {
        viewer: 'a',
        source,
        at: yesterday,
      }),
      watch([play, progress([[0, 1]], [], 20)], { viewer: 'a', source, at: yesterday }),
      watch([{ t: 'load' }, { t: 'preview' }], {
        viewer: 'b',
        source,
        device: 'mobile',
        host: 'two.example',
      }),
      watch(
        [
          play,
          progress([[0, 99]], [], 100.5),
          { t: 'complete' },
          { t: 'moment', id: moment, at: 60 },
        ],
        {
          viewer: 'b',
          source,
          device: 'mobile',
          host: 'two.example',
          returning: true,
        },
      ),
      watch([{ t: 'load' }], { viewer: 'c', source }),
      watch(
        [
          { t: 'cta_view', id: cta, at: 30 },
          { t: 'cta_click', id: cta, at: 40 },
        ],
        { viewer: 'b', source },
      ),
      watch([{ t: 'load' }, { t: 'cta_view', id: cta, at: 30 }], { viewer: 'a', source }),
      watch([play], { viewer: 'd', source, at: NOON - 40 * DAY }),
    );
    const read = stats(30);
    expect(videoStatsSchema.parse(read)).toEqual(read);
    expect(read.totals).toEqual({
      loads: 4,
      previews: 2,
      plays: 2,
      completes: 1,
      watched_s: 121,
      muted_s: 15,
      avg_watch_s: 60.3,
      play_rate: 0.5,
      unmute_rate: 1,
      completion_rate: 0.5,
      viewers: 4,
      returning: 0,
      viewers_capped: false,
    });
    expect(read.series.filter((point) => point.loads > 0)).toEqual([
      {
        day: '2026-10-14',
        loads: 1,
        previews: 1,
        plays: 1,
        completes: 0,
        watched_s: 20,
        viewers: 1,
      },
      { day: TODAY, loads: 3, previews: 1, plays: 1, completes: 1, watched_s: 101, viewers: 3 },
    ]);
    expect(read.retention).toMatchObject({ duration_s: 1000, step_s: 10 });
    expect(read.retention?.points).toHaveLength(100);
    expect(read.retention?.points.slice(0, 3)).toEqual([
      { at_s: 0, viewers: 2, muted: 1 },
      { at_s: 10, viewers: 2, muted: 1 },
      { at_s: 20, viewers: 1, muted: 0 },
    ]);
    expect(read.ctas).toMatchObject([
      { id: cta, views: 2, clicks: 1, click_rate: 0.5, avg_click_s: 40 },
    ]);
    expect(read.moments).toMatchObject([{ id: moment, count: 1 }]);
    expect(read.domains).toEqual([
      { value: 'shop.example', plays: 1 },
      { value: 'two.example', plays: 1 },
    ]);
    expect(read.devices).toEqual([
      { value: 'desktop', plays: 1 },
      { value: 'mobile', plays: 1 },
    ]);
    expect(read.updated_at).not.toBeNull();
    // Today alone.
    expect(stats(1)).toMatchObject({
      from: TODAY,
      totals: { loads: 3, plays: 1 },
      series: [{ day: TODAY }],
    });
  });

  it('calls to action and moments removed from the video keep their numbers', () => {
    ingest(
      watch([
        { t: 'cta_view', id: cta, at: 30 },
        { t: 'moment', id: moment, at: 60 },
      ]),
    );
    const next = t.op('videos.update', {
      id: video.id,
      data: { definition: { ctas: [button(5)], moments: [] } },
      allow_html: false,
    });
    const read = stats();
    expect(read.ctas).toMatchObject([
      { id: next.definition.ctas[0]!.id, removed: false, views: 0 },
      { id: cta, removed: true, start_s: null, views: 1 },
    ]);
    expect(read.moments).toMatchObject([{ id: moment, removed: true, at_s: null, count: 1 }]);
  });
});
