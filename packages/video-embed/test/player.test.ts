import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  completeVideoCta,
  defaultVideoDefinition,
  publicVideoDefinition,
  videoEventsBodySchema,
  type VideoCtaInput,
  type VideoEventsBody,
} from '@amable/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBundles, renderModule } from '../scripts/build.mjs';
import { Session } from '../src/widget/session';
import { randomId } from '../src/widget/store';
import { STRINGS } from '../src/widget/strings';
import {
  barShare,
  clock,
  currentChapter,
  ranges,
  readCues,
  readMark,
  resumePoint,
  stepOf,
  visibleCtas,
  type Position,
} from '../src/widget/timeline';

const cta = (id: string, start_s: number, rest: Partial<VideoCtaInput> = {}) => {
  const full = completeVideoCta(
    {
      id,
      label: id,
      type: 'button',
      start_s,
      button: { text: id, url: 'https://x.example/' },
      ...rest,
    },
    () => 'new',
  );
  const [shown] = publicVideoDefinition({ ...defaultVideoDefinition(), ctas: [full] }).ctas;
  if (shown === undefined) throw new Error('no call to action');
  return shown;
};
const at = (seconds: number | null, rest: Partial<Position> = {}): Position => ({
  seconds,
  reached: seconds ?? -1,
  before: -1,
  ended: false,
  closed: new Set(),
  ...rest,
});
const ids = (list: ReturnType<typeof visibleCtas>) => list.map(({ id }) => id);

describe('calls to action on screen', () => {
  const offer = cta('offer', 100);
  const teaser = cta('teaser', 20, { end_s: 40, sticky: false });

  it('follow the second of the video', () => {
    expect(ids(visibleCtas([offer, teaser], at(null)))).toEqual([]);
    expect(ids(visibleCtas([offer, teaser], at(19.9)))).toEqual([]);
    expect(ids(visibleCtas([offer, teaser], at(20)))).toEqual(['teaser']);
    expect(ids(visibleCtas([offer, teaser], at(40)))).toEqual([]);
    // A jump shows only the one of that second, not the ones it passed.
    expect(ids(visibleCtas([offer, teaser], at(500)))).toEqual(['offer']);
  });

  it('stay once shown, also at the next visits, unless they are for one time', () => {
    expect(ids(visibleCtas([offer], at(5, { reached: 120 })))).toEqual(['offer']);
    expect(ids(visibleCtas([offer], at(null, { reached: 120, before: 120 })))).toEqual(['offer']);
    const loose = cta('loose', 100, { sticky: false });
    expect(ids(visibleCtas([loose], at(5, { reached: 120 })))).toEqual([]);
    const once = cta('once', 100, { once: true });
    expect(ids(visibleCtas([once], at(150)))).toEqual(['once']);
    expect(ids(visibleCtas([once], at(150, { before: 120, reached: 150 })))).toEqual([]);
  });

  it('are one per place: the current one wins over one that only stays', () => {
    const first = cta('first', 10, { end_s: 20 });
    const center = cta('center', 12, { placement: 'overlay_center' });
    expect(ids(visibleCtas([first, offer, center], at(15, { reached: 150 })))).toEqual([
      'first',
      'center',
    ]);
  });

  it('end with the video when asked, and disappear when closed', () => {
    const during = cta('during', 10, { after_end: false });
    expect(ids(visibleCtas([during], at(90)))).toEqual(['during']);
    expect(ids(visibleCtas([during, offer], at(120, { ended: true })))).toEqual(['offer']);
    expect(ids(visibleCtas([offer], at(120, { closed: new Set(['offer']) })))).toEqual([]);
  });
});

describe('bar, position and marks', () => {
  it('runs ahead at the start, always forward, and ends with the video', () => {
    for (const curve of ['linear', 'light', 'medium', 'strong'] as const) {
      const points = Array.from({ length: 101 }, (_, i) => barShare(i / 100, curve));
      expect(points[0]).toBe(0);
      expect(points[100]).toBe(1);
      expect(points.every((value, i) => i === 0 || value > (points[i - 1] ?? 1))).toBe(true);
    }
    expect(barShare(0.1, 'linear')).toBeCloseTo(0.1);
    expect(barShare(0.1, 'strong')).toBeGreaterThan(barShare(0.1, 'medium'));
    expect(barShare(2, 'medium')).toBe(1);
  });

  it('proposes to start again only from the middle of the video', () => {
    expect(resumePoint(null, 100)).toBeNull();
    expect(resumePoint(8, 100)).toBeNull();
    expect(resumePoint(50, 100)).toBe(50);
    expect(resumePoint(96, 100)).toBeNull();
    // The video was replaced by a shorter one.
    expect(resumePoint(500, 100)).toBeNull();
  });

  it('reads the marks of the page', () => {
    expect(readMark('abc_-9:880')).toEqual({ id: 'abc_-9', seconds: 880 });
    expect(readMark(' abc : 14:40 ')).toEqual({ id: 'abc', seconds: 880 });
    expect(readMark('abc:1:02:03')).toEqual({ id: 'abc', seconds: 3723 });
    expect(readMark('abc:12.5')).toEqual({ id: 'abc', seconds: 12.5 });
    for (const wrong of ['', 'abc', '880', 'abc:', 'abc:x', 'a b:880']) {
      expect(readMark(wrong)).toBeNull();
    }
  });

  it('writes the time and finds the chapter', () => {
    expect([0, 65, 3723, 90_061].map(clock)).toEqual(['0:00', '1:05', '1:02:03', '1d 01:01:01']);
    const chapters = [
      { title: 'a', start_s: 0 },
      { title: 'b', start_s: 60 },
    ];
    expect([0, 59, 60, 600].map((second) => currentChapter(chapters, second))).toEqual([
      0, 0, 1, 1,
    ]);
  });

  it('groups the steps in ranges', () => {
    expect(ranges([5, 1, 2, 3, 9, 8])).toEqual([
      [1, 3],
      [5, 5],
      [8, 9],
    ]);
    expect(stepOf(0, 90)).toBe(0);
    expect(stepOf(3.9, 90)).toBe(1);
    expect(stepOf(90, 90)).toBe(44);
    expect(stepOf(5000, 1000)).toBe(99);
  });
});

describe('captions', () => {
  it('reads the cues as plain text', () => {
    const vtt =
      'WEBVTT\n\nNOTE a note\n\n1\n00:00:01.000 --> 00:00:03.500 align:center\n<v Anna>Hi &amp; <i>welcome</i></v>\nsecond line\n\n01:00:00.000 --> 01:00:02.000\n&lt;script&gt;\n\n00:05.000 --> 00:06.000\n';
    expect(readCues(vtt)).toEqual([
      { start: 1, end: 3.5, text: 'Hi & welcome\nsecond line' },
      { start: 3600, end: 3602, text: '<script>' },
    ]);
  });
});

describe('viewing events of a visit', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function visit(identity?: VideoEventsBody['identity']) {
    const sent: Array<{ body: VideoEventsBody; leaving: boolean }> = [];
    let online = true;
    const session = new Session(
      { viewer: randomId(), returning: false, source: 's1', device: 'desktop', duration: 100 },
      identity,
      async (body, leaving) => {
        sent.push({ body: structuredClone(body), leaving });
        return online;
      },
    );
    return { session, sent, setOnline: (value: boolean) => void (online = value) };
  }
  /** Plays second by second. */
  const play = (session: Session, from: number, to: number, silent = false) => {
    for (let second = from; second <= to; second += 1) session.played(second, 1, silent);
  };

  it('sends valid messages: who is watching once, seconds and new steps', async () => {
    const { session, sent } = visit({ email: 'a@b.it' });
    session.add({ t: 'load' });
    session.add({ t: 'preview' });
    await vi.advanceTimersByTimeAsync(1500);
    play(session, 0, 5, true);
    session.broke();
    session.add({ t: 'play', at: 0 }, true);
    play(session, 0, 20);
    play(session, 21, 45);
    await session.flush();
    await vi.advanceTimersByTimeAsync(0);
    for (const { body } of sent)
      expect(videoEventsBodySchema.safeParse(body).error).toBeUndefined();
    expect(sent[0]?.body.events).toEqual([{ t: 'load' }, { t: 'preview' }]);
    expect(sent.map(({ body }) => body.identity?.email)).toEqual([
      'a@b.it',
      ...Array(sent.length - 1),
    ]);
    const progress = sent.flatMap(({ body }) =>
      body.events.filter((event) => event.t === 'progress'),
    );
    expect(progress.reduce((sum, event) => sum + event.s, 0)).toBe(45);
    expect(progress.reduce((sum, event) => sum + event.m, 0)).toBe(5);
    // Steps of 2 seconds, each one once.
    const steps = progress.flatMap((event) => event.steps);
    expect(
      steps.flatMap(([first, last]) =>
        Array.from({ length: last - first + 1 }, (_, i) => first + i),
      ),
    ).toEqual(Array.from({ length: 23 }, (_, i) => i));
  });

  it('does not count jumps as watched', async () => {
    const { session, sent } = visit();
    play(session, 0, 4);
    session.broke();
    play(session, 80, 83);
    session.played(95, 1, false);
    await session.flush();
    expect(sent[0]?.body.events).toEqual([
      {
        t: 'progress',
        s: 7,
        m: 0,
        steps: [
          [0, 2],
          [40, 41],
        ],
        muted_steps: [],
      },
    ]);
  });

  it('sends again what did not go through, with the same id and in order', async () => {
    const { session, sent, setOnline } = visit();
    setOnline(false);
    session.add({ t: 'load' }, true);
    await vi.advanceTimersByTimeAsync(0);
    session.add({ t: 'complete' });
    setOnline(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent.map(({ body }) => body.events[0]?.t)).toEqual(['load', 'load', 'complete']);
    expect(sent[1]?.body.id).toBe(sent[0]?.body.id);
    expect(sent[2]?.body.id).not.toBe(sent[0]?.body.id);
  });

  it('gives up after three tries and lets everything go when the page is left', async () => {
    const { session, sent, setOnline } = visit();
    setOnline(false);
    for (let i = 0; i < 4; i += 1) {
      session.add({ t: 'load' }, true);
      await vi.advanceTimersByTimeAsync(0);
    }
    const first = sent[0]?.body.id;
    expect(sent.filter(({ body }) => body.id === first)).toHaveLength(3);
    const before = sent.length;
    await session.flush(true);
    const leaving = sent.slice(before);
    expect(leaving.length).toBeGreaterThan(0);
    expect(leaving.every((message) => message.leaving)).toBe(true);
    await session.flush(true);
    expect(sent).toHaveLength(before + leaving.length);
  });

  it('identifies a visitor later, without waiting for other events', async () => {
    const { session, sent } = visit();
    session.identify({ email: 'late@b.it' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ identity: { email: 'late@b.it' }, events: [] });
  });
});

describe('texts', () => {
  it('are complete in every language, with the same placeholders', () => {
    const marks = (text: string) => text.match(/\{\w+\}/g) ?? [];
    for (const strings of Object.values(STRINGS)) {
      for (const [key, text] of Object.entries(STRINGS.en)) {
        const translated = strings[key as keyof typeof strings];
        expect(translated, key).not.toBe('');
        expect(marks(translated), key).toEqual(marks(text));
      }
    }
  });
});

describe('bundles', () => {
  it('are committed up to date, small, without the validation library', async () => {
    const bundles = await buildBundles();
    const generated = readFileSync(join(import.meta.dirname, '../generated/bundle.ts'), 'utf8');
    expect(generated).toBe(renderModule(bundles));
    expect(bundles.player.length).toBeLessThan(100_000);
    expect(bundles.hls.length).toBeLessThan(420_000);
    for (const code of [bundles.player, bundles.hls]) expect(code).not.toContain('ZodError');
    expect(bundles.player).toContain('data-amable-video');
    // The engine is asked only when a video starts.
    expect(bundles.player).not.toContain('EXT-X-');
    expect(bundles.player).toContain('/video-hls.js?v=');
  });
});
