import { BOOKING_WIDGET_BUNDLE_HASH } from '@amable/booking/bundle';
import { CHECKOUT_LIVE_BUNDLE_HASH, CHECKOUT_WIDGET_BUNDLE_HASH } from '@amable/checkout/bundle';
import { FORMS_WIDGET_BUNDLE_HASH } from '@amable/forms/bundle';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFonts } from '../src/pages/fonts';
import { app } from '../src/index';
import type { Env } from '../src/env';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const FILE = '/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2';
const CSS = `@font-face { font-family: 'Inter'; src: url(https://fonts.gstatic.com${FILE}) format('woff2'); }`;
const doc = (heading: string, body: string) =>
  ({ editorKind: 'canvas', body: [], tokens: { fontHeading: heading, fontBody: body } }) as never;

const answers = (make: (url: string) => Response | Promise<Response>) => {
  const fetched = vi.fn((input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(make(String(input))),
  );
  vi.stubGlobal('fetch', fetched);
  return fetched;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('page fonts', () => {
  it('takes each family on its own: one failure leaves the others', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetched = answers((url) => {
      if (url.includes('Inter')) return new Response(CSS);
      if (url.includes('Impact')) return new Response('missing', { status: 400 });
      throw new TypeError('offline');
    });
    expect(await pageFonts(doc('Inter', 'Impact'))).toEqual({
      Inter: `@font-face { font-family: 'Inter'; src: url(/m/_fonts${FILE}) format('woff2'); }`,
      Impact: '',
    });
    expect(new Headers(fetched.mock.calls[0]?.[1]?.headers).get('user-agent')).toContain('Chrome/');
    expect(await pageFonts(doc('Inter', 'Poppins'))).not.toHaveProperty('Poppins');
    answers(() => new Response('busy', { status: 503 }));
    expect(await pageFonts(doc('Inter', 'Inter'))).toEqual({});
  });
});

describe('limits', () => {
  it('leaves the link to a stylesheet too heavy to put in the page, and to families past the eighth', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    answers(() => new Response(CSS.repeat(1_000)));
    expect(await pageFonts(doc('Inter', 'Inter'))).toEqual({});
    const fetched = answers(() => new Response(CSS));
    const body = Array.from({ length: 12 }, (_, i) => ({
      styles: [{ props: { fontFamily: `Font ${String(i)}` } }],
    }));
    const many = {
      editorKind: 'canvas',
      body,
      tokens: { fontHeading: 'Inter', fontBody: 'Inter' },
    } as never;
    expect(Object.keys(await pageFonts(many))).toHaveLength(8);
    expect(fetched).toHaveBeenCalledTimes(8);
  });
});

describe('GET /m/_fonts', () => {
  const get = (path: string) => app.request(`https://site.example${path}`, {}, {} as Env);

  it('serves a font file for a year, and only font files', async () => {
    const fetched = answers(() => new Response('font', { headers: { 'set-cookie': 'a=1' } }));
    const res = await get(`/m/_fonts${FILE}`);
    expect([
      res.status,
      await res.text(),
      res.headers.get('content-type'),
      res.headers.get('cache-control'),
      res.headers.get('set-cookie'),
    ]).toEqual([200, 'font', 'font/woff2', 'public, max-age=31536000, immutable', null]);
    expect(fetched.mock.calls[0]?.[0]).toBe(`https://fonts.gstatic.com${FILE}`);
    for (const bad of [
      '/s/inter/v20/a.ttf',
      '/s/inter/latest/a.woff2',
      '/s/in%2Fter/v20/a.woff2',
      '/s/..%2f/v2/a.woff2',
    ]) {
      expect((await get(`/m/_fonts${bad}`)).status, bad).toBe(404);
    }
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('sends the browser to Google when the file does not arrive', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    answers(() => Promise.reject(new TypeError('offline')));
    const res = await get(`/m/_fonts${FILE}`);
    expect([res.status, res.headers.get('location'), res.headers.get('cache-control')]).toEqual([
      302,
      `https://fonts.gstatic.com${FILE}`,
      'no-store',
    ]);
  });
});

describe('widget scripts', () => {
  it('stay in the browser for a year only when the address has the current version', async () => {
    const cache = async (path: string) =>
      (await app.request(`https://site.example${path}`, {}, {} as Env)).headers.get(
        'cache-control',
      );
    for (const [path, hash] of [
      ['/forms.js', FORMS_WIDGET_BUNDLE_HASH],
      ['/booking.js', BOOKING_WIDGET_BUNDLE_HASH],
      ['/checkout.js', CHECKOUT_WIDGET_BUNDLE_HASH],
      ['/checkout-live.js', CHECKOUT_LIVE_BUNDLE_HASH],
    ] as const) {
      expect(await cache(`${path}?v=${hash}`)).toBe('public, max-age=31536000, immutable');
      for (const other of [path, `${path}?v=old`]) {
        expect(await cache(other)).toBe('public, max-age=3600, stale-while-revalidate=86400');
      }
    }
  });
});
