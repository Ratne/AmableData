// @vitest-environment jsdom
import {
  completeVideoCta,
  defaultVideoDefinition,
  publicVideoDefinition,
  type VideoCtaInput,
  type VideoDefinition,
  type VideoEventsBody,
  type VideoGalleryPublic,
  type VideoPublicConfig,
} from '@amable/api-types';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { VIDEO_BUNDLE } from '../generated/bundle';

/** The player as the pages get it, in a page with a browser that plays nothing by itself. */

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready: () => unknown): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i += 1) await wait(10);
  expect(Boolean(ready())).toBe(true);
}

const answers = new Map<string, VideoPublicConfig | number>();
const galleries = new Map<string, VideoGalleryPublic>();
const sent: Array<VideoEventsBody['events'][number]> = [];

beforeAll(() => {
  const media = HTMLMediaElement.prototype;
  const paused = new WeakMap<object, boolean>();
  const seconds = new WeakMap<object, number>();
  Object.defineProperty(media, 'paused', {
    get(this: object) {
      return paused.get(this) ?? true;
    },
  });
  Object.defineProperty(media, 'currentTime', {
    get(this: object) {
      return seconds.get(this) ?? 0;
    },
    set(this: object, to: number) {
      seconds.set(this, to);
    },
  });
  media.canPlayType = () => 'maybe';
  media.play = function play() {
    paused.set(this, false);
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  };
  media.pause = function pause() {
    if (paused.get(this) !== false) return;
    paused.set(this, true);
    this.dispatchEvent(new Event('pause'));
  };
  Object.defineProperty(document, 'fullscreenElement', { value: null });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url);
    if (init.method === 'POST') {
      sent.push(...(JSON.parse(String(init.body)) as VideoEventsBody).events);
      return Promise.resolve(new Response('{}'));
    }
    const [, , , name = '', rest = ''] = pathname.split('/');
    const answer = (name === 'gallery' ? galleries.get(rest) : answers.get(name)) ?? 404;
    return Promise.resolve(
      typeof answer === 'number'
        ? new Response('{}', { status: answer })
        : new Response(JSON.stringify(answer)),
    );
  });
  const script = document.createElement('script');
  script.type = 'text/plain';
  script.src = 'https://go.example.test/video.js';
  document.head.append(script);
  new Function(VIDEO_BUNDLE)();
});

beforeEach(() => {
  sent.length = 0;
  document.body.innerHTML = '';
  show('visible');
});
afterEach(() => vi.useRealTimers());

const show = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

interface Player {
  readonly paused: boolean;
  play(): void;
  on(name: 'ctashown', fn: (event: { cta_id: string }) => void): void;
}

let made = 0;
/** A page with one video of 100 seconds, started with sound. */
async function page(ctas: VideoCtaInput[], more: Partial<VideoDefinition> = {}, around = '') {
  made += 1;
  const id = `video-of-the-test-${String(made)}`;
  answers.set(id, {
    state: 'ready',
    embed_id: id,
    tenant: 'acme',
    version: 1,
    source_id: 'src_1',
    duration_s: 100,
    width: 1280,
    height: 720,
    playlist: `/vd/acme/${id}/master.m3u8`,
    poster: null,
    captions: [],
    renew_at: null,
    now: Date.now(),
    definition: publicVideoDefinition({
      ...defaultVideoDefinition(),
      ...more,
      ctas: ctas.map((cta) => completeVideoCta(cta, () => 'new')),
    }),
  });
  document.body.innerHTML = `<div data-amable-video="${id}" data-amable-tenant="acme"></div>${around.replaceAll('EMBED', id)}`;
  const el = document.querySelector<HTMLElement>('[data-amable-video]')!;
  const api = window.amableVideo as unknown as {
    scan(): void;
    get(id: string): Player | null;
  };
  api.scan();
  await until(() => api.get(id) !== null);
  await wait(20);
  const player = api.get(id)!;
  const shown = new Set<string>();
  player.on('ctashown', (event) => shown.add(event.cta_id));
  player.play();
  await wait(20);
  const shadow = el.shadowRoot!;
  const video = shadow.querySelector('video')!;
  const at = async (second: number) => {
    video.currentTime = second;
    video.dispatchEvent(new Event('timeupdate'));
    await wait(20);
  };
  const cta = (name: string) => shadow.querySelector<HTMLElement>(`[data-cta="${name}"]`);
  return { id, el, shadow, player, shown, at, cta };
}

const form = (rest: Partial<VideoCtaInput> = {}): VideoCtaInput => ({
  id: 'ask',
  label: 'Ask',
  type: 'form',
  placement: 'overlay_center',
  start_s: 10,
  form: { form_id: 'frm_1', resume_on_submit: true },
  ...rest,
});
const product = (rest: Partial<VideoCtaInput> = {}): VideoCtaInput => ({
  id: 'buy',
  label: 'Buy',
  type: 'product',
  start_s: 10,
  product: { checkout_id: 'chk_1', text: 'Buy now' },
  ...rest,
});
const dialog = () => document.querySelector('body > div:not([data-amable-video])');

it('counts the play, the moments and the calls to action at their second', async () => {
  const { at, cta, shown } = await page(
    [product()],
    { moments: [{ id: 'mo_1', name: 'Price', at_s: 20, once: true }] },
    '<p hidden data-amable-show-at="EMBED:30">Offer</p>',
  );
  const offer = document.querySelector('p')!;
  await at(9);
  expect(cta('buy')).toBeNull();
  await at(11);
  expect(cta('buy')?.textContent).toContain('Buy now');
  await until(() => shown.has('buy'));
  await at(21);
  expect(offer.hidden).toBe(true);
  await at(31);
  expect(offer.hidden).toBe(false);
  cta('buy')?.querySelector('button')?.click();
  await until(() => sent.some((event) => event.t === 'cta_click'));
  expect(sent.filter(({ t }) => t !== 'progress')).toMatchObject([
    { t: 'load' },
    { t: 'preview' },
    { t: 'play' },
    { t: 'cta_view', id: 'buy', at: 11 },
    { t: 'moment', id: 'mo_1', at: 20 },
    { t: 'percent', p: 25 },
    { t: 'cta_click', id: 'buy', at: 31 },
  ]);
});

it('a form over the video keeps what was written when the visitor changes tab', async () => {
  const { el, at, cta, player, shadow, shown } = await page([form({ pause_on_show: false })]);
  await at(11);
  await until(() => shown.has('ask'));
  const box = el.querySelector<HTMLElement>('[data-amable-form]')!;
  expect(box.slot).toBe('cta-ask');
  show('hidden');
  await wait(20);
  expect(player.paused).toBe(true);
  // Out of the way of the question, not thrown away.
  expect(cta('ask')?.hidden).toBe(true);
  show('visible');
  await wait(20);
  shadow.querySelector<HTMLButtonElement>('.av-main')?.click();
  await wait(20);
  expect(cta('ask')?.hidden).toBe(false);
  expect(el.querySelector('[data-amable-form]')).toBe(box);
});

it('a form does not go away while someone writes in it', async () => {
  const { el, at, cta, shadow } = await page([
    form({ pause_on_show: false, end_s: 20, sticky: false }),
    form({ id: 'next', start_s: 20 }),
  ]);
  await at(11);
  const field = document.createElement('input');
  el.querySelector('[data-amable-form]')?.append(field);
  field.focus();
  await at(25);
  expect(cta('ask')).not.toBeNull();
  expect(cta('next')).toBeNull();
  // Written: a click on a label, or the button that turns off while sending, throws nothing away.
  field.value = 'ada@example.test';
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  field.blur();
  await at(26);
  expect(cta('ask')).not.toBeNull();
  // Back to the video: its time is over.
  shadow
    .querySelector('.av-stage')
    ?.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
  await wait(20);
  expect(cta('ask')).toBeNull();
  expect(cta('next')).not.toBeNull();
});

it('a form only touched leaves when its time is over', async () => {
  const { el, at, cta } = await page([form({ pause_on_show: false, end_s: 20, sticky: false })]);
  await at(11);
  const field = document.createElement('input');
  el.querySelector('[data-amable-form]')?.append(field);
  field.focus();
  await at(25);
  expect(cta('ask')).not.toBeNull();
  field.blur();
  await wait(20);
  expect(cta('ask')).toBeNull();
});

it('a video that expires waits for who is paying', async () => {
  const { id, at, cta, shadow } = await page([product()], {
    expiry: {
      at: new Date(Date.now() + 1000).toISOString(),
      mode: 'message',
      text: 'The offer is over',
      url: '',
    },
  });
  await at(11);
  cta('buy')?.querySelector('button')?.click();
  await until(dialog);
  answers.set(id, {
    state: 'expired',
    embed_id: id,
    mode: 'message',
    text: 'The offer is over',
    url: '',
  });
  await wait(2800);
  expect(dialog()).not.toBeNull();
  expect(document.documentElement.style.overflow).toBe('hidden');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(document.documentElement.style.overflow).toBe('');
  await until(() => shadow.textContent?.includes('The offer is over'));
});

it('Escape closes one panel at a time and the page scrolls again', async () => {
  const { id } = await page([product()]);
  galleries.set('the-gallery-of-the-test', {
    embed_id: 'the-gallery-of-the-test',
    name: 'Videos',
    layout: 'grid',
    items: [{ embed_id: id, title: 'Launch', duration_s: 100, poster: null }],
  });
  document.body.innerHTML =
    '<div data-amable-video-gallery="the-gallery-of-the-test" data-amable-tenant="acme"></div>';
  (window.amableVideo as unknown as { scan(): void }).scan();
  const gallery = document.querySelector('[data-amable-video-gallery]')!;
  await until(() => gallery.shadowRoot?.querySelector('.ag-item, button'));
  gallery.shadowRoot?.querySelector<HTMLButtonElement>('.ag-item, button')?.click();
  await until(() =>
    document.querySelector('body > div [data-amable-video]')?.shadowRoot?.querySelector('video'),
  );
  const inside = document.querySelector('body > div [data-amable-video]')!.shadowRoot!;
  const video = inside.querySelector('video')!;
  await wait(50);
  video.currentTime = 11;
  video.dispatchEvent(new Event('timeupdate'));
  await until(() => inside.querySelector('[data-cta="buy"] button'));
  inside.querySelector<HTMLButtonElement>('[data-cta="buy"] button')?.click();
  await until(() => document.querySelector('[data-amable-checkout]'));
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  escape();
  expect(document.querySelector('[data-amable-checkout]')).toBeNull();
  expect(document.querySelector('body > div [data-amable-video]')).not.toBeNull();
  expect(document.documentElement.style.overflow).toBe('hidden');
  escape();
  expect(document.querySelector('body > div [data-amable-video]')).toBeNull();
  expect(document.documentElement.style.overflow).toBe('');
});

it('a countdown that ends does not close the checkout of who is paying', async () => {
  const deadline = new Date(Date.now() + 1500).toISOString();
  const { at, cta, el } = await page([
    product({ countdown: { kind: 'absolute', deadline, text: '{time}', on_expire: 'hide' } }),
  ]);
  await at(11);
  cta('buy')?.querySelector('button')?.click();
  await until(dialog);
  // The keyboard stays in the panel.
  expect(el.inert).toBe(true);
  await wait(2500);
  expect(dialog()?.querySelector('[data-amable-checkout="chk_1"]')).toBeTruthy();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await wait(20);
  expect(dialog()).toBeNull();
  expect(el.inert).toBe(false);
  expect(cta('buy')).toBeNull();
});

it.each([404, 403, 500])('the page keeps its offer when the video answers %d', async (status) => {
  const id = `video-that-answers-${String(status)}`;
  answers.set(id, status);
  document.body.innerHTML = `<div data-amable-video="${id}" data-amable-tenant="acme"></div><p hidden data-amable-show-at="${id}:30">Offer</p>`;
  (window.amableVideo as unknown as { scan(): void }).scan();
  await until(() => !document.querySelector('p')!.hidden);
});
