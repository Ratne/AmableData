import { describe, expect, it } from 'vitest';
import { openPage, type Page } from './helpers';

type Fake = Record<string, unknown>;

/** A browser that measured `entries` (by type) and knows only those types. */
function browser(entries: Record<string, Fake[]>, navigation: Fake = { responseStart: 120 }) {
  const live: Array<{
    type: string;
    callback: (list: { getEntries(): Fake[] }) => void;
    pending: Fake[];
    on: boolean;
  }> = [];
  class Observer {
    static supportedEntryTypes = Object.keys(entries);
    private readonly me;
    constructor(callback: (list: { getEntries(): Fake[] }) => void) {
      this.me = { type: '', callback, pending: [] as Fake[], on: true };
    }
    observe({ type }: { type: string }) {
      this.me.type = type;
      live.push(this.me);
      this.me.callback({ getEntries: () => entries[type] ?? [] });
    }
    takeRecords() {
      return this.me.pending.splice(0);
    }
    disconnect() {
      this.me.on = false;
    }
  }
  return {
    live,
    before: (win: Window) => {
      Object.defineProperty(win, 'PerformanceObserver', { value: Observer });
      Object.defineProperty(win.performance, 'getEntriesByType', {
        value: () => [navigation],
        configurable: true,
      });
    },
  };
}

function hide(page: Page) {
  Object.defineProperty(page.win.document, 'visibilityState', {
    value: 'hidden',
    configurable: true,
  });
  page.win.document.dispatchEvent(new page.dom.window.Event('visibilitychange'));
}
const vitalsOf = (page: Page) => page.sent.filter((event) => event.type === 'vitals');

const LCP = [{ startTime: 900 }, { startTime: 1800 }];
const shift = (startTime: number, value: number, hadRecentInput = false) => ({
  startTime,
  value,
  hadRecentInput,
});

describe('speed of the page load', () => {
  it('is sent once, when the page is left, without ids or attribution', () => {
    const b = browser({
      'largest-contentful-paint': LCP,
      // 0.05 + 0.1 in one window; 0.12 in another; the shift caused by a click does not count.
      'layout-shift': [
        shift(100, 0.05),
        shift(600, 0.1),
        shift(5000, 0.12),
        shift(5100, 0.9, true),
      ],
      event: [
        { interactionId: 0, duration: 900 },
        { interactionId: 7, duration: 184 },
        { interactionId: 8, duration: 64 },
      ],
    });
    const page = openPage({ before: b.before });
    expect(vitalsOf(page)).toEqual([]);
    b.live.find((o) => o.type === 'event')!.pending.push({ interactionId: 9, duration: 240 });
    hide(page);
    hide(page);
    page.win.dispatchEvent(new page.dom.window.Event('pagehide'));
    const [event, ...more] = vitalsOf(page);
    expect(more).toEqual([]);
    expect(event?.data).toEqual({
      ttfb: 120,
      lcp: 1800,
      cls: expect.closeTo(0.15, 6) as number,
      inp: 240,
    });
    expect(Object.keys(event ?? {}).sort()).toEqual(
      ['at', 'cl', 'data', 'id', 'site', 'sh', 'sw', 'type', 'url', 'vh', 'vw'].sort(),
    );
    expect(b.live.every((o) => !o.on)).toBe(true);
  });

  it('counts a first tap too short for the list of interactions', () => {
    const page = openPage({
      before: browser({ event: [], 'first-input': [{ interactionId: 3, duration: 24 }] }).before,
    });
    hide(page);
    expect(vitalsOf(page)[0]?.data).toEqual({ ttfb: 120, inp: 24 });
  });

  it('counts from the moment a prerendered page is shown', () => {
    const b = browser(
      { 'largest-contentful-paint': LCP },
      { responseStart: 120, activationStart: 1500 },
    );
    const page = openPage({ before: b.before });
    hide(page);
    expect(vitalsOf(page)[0]?.data).toEqual({ ttfb: 0, lcp: 300 });
  });

  it('sends only what the browser can measure, and nothing where it cannot', () => {
    const partial = openPage({ before: browser({ 'largest-contentful-paint': LCP }).before });
    hide(partial);
    expect(vitalsOf(partial)[0]?.data).toEqual({ ttfb: 120, lcp: 1800 });
    const old = openPage();
    hide(old);
    expect(vitalsOf(old)).toEqual([]);
    expect(old.sent[0]?.type).toBe('pageview');
  });

  it('never stops the visit from being counted', () => {
    const page = openPage({
      before: (win) => {
        browser({ 'largest-contentful-paint': LCP }).before(win);
        Object.defineProperty(win.performance, 'getEntriesByType', {
          value: () => {
            throw new Error('not here');
          },
        });
      },
    });
    hide(page);
    expect(page.sent.map((event) => event.type)).toEqual(['pageview']);
  });

  it('skips pages opened in the background and stops with an opt-out', () => {
    const background = openPage({
      before: (win) => {
        browser({ 'largest-contentful-paint': LCP }).before(win);
        Object.defineProperty(win.document, 'visibilityState', {
          value: 'hidden',
          configurable: true,
        });
      },
    });
    hide(background);
    expect(vitalsOf(background)).toEqual([]);
    const out = openPage({ before: browser({ 'largest-contentful-paint': LCP }).before });
    out.handle.command('optout');
    hide(out);
    expect(vitalsOf(out)).toEqual([]);
  });
});
