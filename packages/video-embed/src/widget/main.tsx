import { mountEach, scriptOrigin, shadowBox, startScanning } from '@amable/forms/widget/embed';
import { resolvePublicLocale } from '@amable/i18n/locale';
import type { VideoEventsBody, VideoPublicConfig, VideoReadyConfig } from '@amable/api-types';
import { render } from 'preact';
import { loadConfig, loadGallery, sendEvents, withPlace, type Loaded, type Place } from './api';
import { VideoController, type VideoEventName, type VideoTime } from './controller';
import { Gallery } from './Gallery';
import type { HlsModule } from './hls';
import { deviceKind, pageIdentity } from './identity';
import { Player } from './Player';
import { Session } from './session';
import { keys, Store } from './store';
import { STRINGS, type Strings } from './strings';
import { GALLERY_STYLES, NOTICE_STYLES, playerStyles } from './styles';
import { readMark } from './timeline';

/**
 * Embed entry (`/video.js`): mounts every
 * `<div data-amable-video="<embedId>" data-amable-tenant="<slug>">` and every
 * `<div data-amable-video-gallery="<embedId>" …>` of the page, now and when
 * added later, shows the elements with `data-amable-show-at="<embedId>:<seconds>"`
 * (and hides the ones with `data-amable-hide-at`) and gives the page script
 * `window.amableVideo`. Talks to the origin the script was loaded from.
 * `amableVideo.mount` renders an in-memory configuration (editor preview).
 */

/** Hash of the HLS engine built with this file. */
declare const HLS_VERSION: string;

const BASE = scriptOrigin();
/** A video still in preparation is asked again this often. */
const PROCESSING_MS = 20_000;
/** A video that closes looks this often whether its visitor is done. */
const BUSY_MS = 2000;
const MOUNTED = 'data-amable-mounted';

/** One video for the script of the page. */
export interface VideoHandle {
  readonly id: string;
  readonly seconds: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly muted: boolean;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  at(seconds: number, fn: (event: VideoTime & { first: boolean }) => void): void;
  on(name: VideoEventName, fn: (event: VideoTime & Record<string, unknown>) => void): () => void;
}
type ReadyListener = (video: VideoHandle) => void;

interface Mounted {
  readonly el: HTMLElement;
  readonly video: VideoController;
  readonly handle: VideoHandle;
  destroy(): void;
}
const mounted = new Map<HTMLElement, Mounted>();
let waiting: Array<{ id: string; fn: ReadyListener }> = [];
/** Given by the page with `identify`, for the videos still to come. */
let declared: VideoEventsBody['identity'];

const stringsOf = (setting: string): Strings =>
  STRINGS[resolvePublicLocale(setting, navigator.languages)];

const handleOf = (video: VideoController): VideoHandle => ({
  id: video.config.embed_id,
  get seconds() {
    return video.state.seconds;
  },
  get duration() {
    return video.config.duration_s;
  },
  get paused() {
    return video.media.paused;
  },
  get muted() {
    return video.media.muted;
  },
  play: () => void video.play(),
  pause: () => video.hold(),
  seek: (seconds) => video.seek(seconds),
  at: (seconds, fn) => video.at(seconds, fn),
  on: (name, fn) => video.on(name, fn),
});

let loadingHls: Promise<HlsModule | null> | null = null;
function loadHls(): Promise<HlsModule | null> {
  if (window.amableVideoHls !== undefined) return Promise.resolve(window.amableVideoHls);
  loadingHls ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = `${BASE}/video-hls.js?v=${HLS_VERSION}`;
    script.onload = () => resolve(window.amableVideoHls ?? null);
    script.onerror = () => {
      loadingHls = null;
      script.remove();
      resolve(null);
    };
    document.head.appendChild(script);
  });
  return loadingHls;
}

async function loadText(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { credentials: 'same-origin' });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

/** The addresses of the answer are paths on the origin of the script. */
const absolute = (place: Place, config: VideoReadyConfig): VideoReadyConfig => ({
  ...config,
  playlist: withPlace(place, config.playlist),
  poster: config.poster === null ? null : withPlace(place, config.poster),
  captions: config.captions.map((caption) => ({
    ...caption,
    src: withPlace(place, caption.src, true),
  })),
});

// -------------------------------------------------------------- one video

interface MountOptions {
  readonly preview?: boolean;
  /** Opened by a click: it may start with sound. */
  readonly gesture?: boolean;
}

function placeOf(el: HTMLElement, embedId: string): Place {
  return {
    base: BASE,
    tenant: el.getAttribute('data-amable-tenant') ?? '',
    embedId,
    hosted: el.getAttribute('data-amable-hosted') ?? '',
    host: el.getAttribute('data-amable-host') ?? '',
  };
}

/** Shows the player of a configuration in an element; the one already there goes away. */
function show(
  el: HTMLElement,
  place: Place,
  answer: VideoReadyConfig,
  options: MountOptions,
  reload: () => Promise<VideoReadyConfig | null>,
): Mounted {
  mounted.get(el)?.destroy();
  const preview = options.preview === true;
  const keep = !preview && el.getAttribute('data-amable-consent') !== 'none';
  const store = new Store(keep);
  const config = absolute(place, answer);
  const video = new VideoController(config, {
    store,
    session: { viewer: store.viewer(), device: deviceKind() },
    makeSession: (facts) =>
      preview
        ? null
        : new Session(
            facts,
            keep ? { ...pageIdentity(), ...declared } : undefined,
            (body, leaving) => sendEvents(place, body, leaving),
          ),
    reload: async () => {
      const next = await reload();
      return next === null ? null : absolute(place, next);
    },
    loadHls,
    loadText,
    unsupported: () => giveUp(config.embed_id),
  });
  const box = shadowBox(el, playerStyles(config), 'data-av-box');
  render(
    <Player
      video={video}
      around={{
        place,
        host: el,
        strings: stringsOf(config.definition.appearance.language),
        preview,
        isolated: preview || el.hasAttribute('data-amable-hosted'),
      }}
    />,
    box,
  );
  const begin = whenSeen(el, () => void video.begin(options.gesture));
  const expires = config.definition.expires_at;
  const left = expires === null ? Number.POSITIVE_INFINITY : Date.parse(expires) - video.now();
  // Longer waits do not fit a timer; who watches for 24 days finds the files closed anyway.
  const expiry =
    left < 2 ** 31 ? setTimeout(() => void reload(), Math.max(0, left) + 1000) : undefined;
  const entry: Mounted = {
    el,
    video,
    handle: handleOf(video),
    destroy: () => {
      begin();
      clearTimeout(expiry);
      video.destroy();
      render(null, box);
      mounted.delete(el);
    },
  };
  mounted.set(el, entry);
  bindMarks();
  const { handle } = entry;
  if (!preview) {
    const due = waiting.filter(({ id }) => id === handle.id);
    waiting = waiting.filter(({ id }) => id !== handle.id);
    for (const { fn } of due) call(fn, handle);
  }
  return entry;
}

const call = (fn: ReadyListener, handle: VideoHandle) => {
  try {
    fn(handle);
  } catch (error) {
    // Reported as an error of the page, without stopping the other videos.
    setTimeout(() => {
      throw error;
    });
  }
};

/** Runs once when a good part of the element is on screen; returns how to give up. */
function whenSeen(el: HTMLElement, run: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    run();
    return () => undefined;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      run();
    },
    { threshold: 0.3 },
  );
  observer.observe(el);
  return () => observer.disconnect();
}

/** A message in place of the video. */
function notice(
  el: HTMLElement,
  text: string,
  action?: { label: string; run: () => void } | { label: string; url: string },
): void {
  mounted.get(el)?.destroy();
  render(
    <div class="av-root">
      <div class="av-stage">
        <div class="av-message" role="status">
          {text === '' ? <div class="av-spin" /> : <p>{text}</p>}
          {action === undefined ? null : (
            <div class="av-row">
              {'url' in action ? (
                <a href={action.url} target="_top">
                  {action.label}
                </a>
              ) : (
                <button type="button" onClick={action.run}>
                  {action.label}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    shadowBox(el, NOTICE_STYLES(), 'data-av-box'),
  );
}

function failure(
  el: HTMLElement,
  answer: Extract<Loaded<unknown>, { ok: false }>,
  retry: () => void,
) {
  const s = stringsOf('auto');
  if (answer.reason === 'failed') notice(el, s.failed, { label: s.retry, run: retry });
  else notice(el, answer.reason === 'missing' ? s.notFound : s.domain);
}

/**
 * Mounts an element when it has a place on the page: a copy hidden on this
 * device, or inside a closed popup, neither loads nor counts.
 */
function whenPlaced(el: HTMLElement, mount: () => void): void {
  if (el.getClientRects().length > 0 || typeof IntersectionObserver === 'undefined') {
    mount();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      mount();
    },
    { rootMargin: '600px' },
  );
  observer.observe(el);
}

async function mountVideo(
  el: HTMLElement,
  embedId: string,
  options: MountOptions = {},
): Promise<void> {
  const place = placeOf(el, embedId);
  const s = stringsOf('auto');
  if (place.embedId === '' || place.tenant === '') {
    notice(el, s.notFound);
    return;
  }
  notice(el, '');
  const again = () => void mountVideo(el, embedId, options);
  /** The video is over for everyone: who is writing or paying finishes first. */
  const close = (state: Exclude<VideoPublicConfig, { state: 'ready' }>) => {
    if (!el.isConnected) return;
    if (mounted.get(el)?.video.busy === true) setTimeout(() => close(state), BUSY_MS);
    else unavailable(el, state, again);
  };
  const answer = await loadConfig(place);
  if (!el.isConnected) {
    el.removeAttribute(MOUNTED);
    return;
  }
  if (!answer.ok) {
    failure(el, answer, again);
    giveUp(embedId);
  } else if (answer.value.state === 'ready') {
    show(el, place, answer.value, options, async () => {
      const next = await loadConfig(place);
      if (!next.ok) return null;
      if (next.value.state === 'ready') return next.value;
      close(next.value);
      return null;
    });
  } else unavailable(el, answer.value, again);
}

function unavailable(
  el: HTMLElement,
  answer: Exclude<VideoPublicConfig, { state: 'ready' }>,
  again: () => void,
): void {
  const s = stringsOf('auto');
  if (answer.state === 'processing') {
    notice(el, s.processing);
    setTimeout(() => {
      if (el.isConnected) again();
    }, PROCESSING_MS);
    return;
  }
  const text = answer.text === '' ? s.expired : answer.text;
  if (answer.mode !== 'redirect' || answer.url === '') {
    notice(el, text);
    return;
  }
  const to = new URL(answer.url, location.href);
  // A frame cannot move the page around it without a click; this same page would load again and again.
  if (window.top === window && to.href.split('#')[0] !== location.href.split('#')[0]) {
    location.assign(to.href);
  }
  notice(el, text, { label: s.go, url: to.href });
}

// --------------------------------------------------------------- galleries

async function mountGallery(el: HTMLElement): Promise<void> {
  const place = placeOf(el, el.getAttribute('data-amable-video-gallery') ?? '');
  const strings = stringsOf('auto');
  if (place.embedId === '' || place.tenant === '') {
    notice(el, strings.notFound);
    return;
  }
  const answer = await loadGallery(place);
  if (!answer.ok) {
    failure(el, answer, () => void mountGallery(el));
    return;
  }
  const gallery = {
    ...answer.value,
    items: answer.value.items.map((item) => ({
      ...item,
      poster: item.poster === null ? null : withPlace(place, item.poster),
    })),
  };
  render(
    <Gallery
      gallery={gallery}
      host={el}
      strings={strings}
      play={(item, box, gesture) => {
        box.setAttribute('data-amable-video', item.embed_id);
        box.setAttribute(MOUNTED, '');
        for (const name of ['data-amable-tenant', 'data-amable-consent', 'data-amable-page']) {
          const value = el.getAttribute(name);
          if (value !== null) box.setAttribute(name, value);
        }
        void mountVideo(box, item.embed_id, { gesture });
        return () => mounted.get(box)?.destroy();
      }}
    />,
    shadowBox(el, GALLERY_STYLES, 'data-av-box'),
  );
}

// ------------------------------------------------ elements shown at a second

/** The same video can be on the page twice (one copy for phones): whichever is watched counts. */
const bound = new WeakMap<Element, Set<VideoController>>();
/** Videos that cannot be watched: what they would show must not stay hidden for ever. */
const lost = new Set<string>();

function reveal(el: HTMLElement, on: boolean): void {
  el.hidden = !on;
  if (!on) {
    el.style.display = 'none';
    return;
  }
  if (el.style.display === 'none') el.style.display = '';
  // Hidden by the styles of the page.
  if (getComputedStyle(el).display === 'none') el.style.display = 'block';
}

/** Ties the marked elements to their video, or shows them at once to who already got there. */
function bindMarks(): void {
  for (const [name, on] of [
    ['data-amable-show-at', true],
    ['data-amable-hide-at', false],
  ] as const) {
    for (const el of document.querySelectorAll<HTMLElement>(`[${name}]`)) {
      const mark = readMark(el.getAttribute(name) ?? '');
      if (mark === null) continue;
      if (on && lost.has(mark.id)) {
        reveal(el, true);
        continue;
      }
      const videos = bound.get(el) ?? new Set<VideoController>();
      bound.set(el, videos);
      const copies = [...mounted.values()].filter(({ video }) => video.config.embed_id === mark.id);
      if (copies.length === 0 && videos.size === 0) {
        // The video may be still loading, or in another part of a long page.
        const reached = new Store(true).number(keys.reached(mark.id));
        if (reached !== null && reached >= mark.seconds) reveal(el, on);
      }
      for (const { video } of copies) {
        if (videos.has(video)) continue;
        videos.add(video);
        video.at(mark.seconds, () => {
          reveal(el, on);
          if (on) video.revealed(el);
        });
      }
    }
  }
}

/** Shows at once what waits for a video that will never play here. */
function giveUp(id: string): void {
  lost.add(id);
  bindMarks();
}

const playerOf = (id: string): Mounted | undefined =>
  [...mounted.values()].find(({ video }) => video.config.embed_id === id);

// ------------------------------------------------------------------- page

function scan(): void {
  for (const { el, destroy } of [...mounted.values()]) {
    if (el.isConnected) continue;
    destroy();
    // Put back later, it starts again.
    el.removeAttribute(MOUNTED);
  }
  mountEach('[data-amable-video]', (el) =>
    whenPlaced(el, () => void mountVideo(el, el.getAttribute('data-amable-video') ?? '')),
  );
  mountEach('[data-amable-video-gallery]', (el) => whenPlaced(el, () => void mountGallery(el)));
  bindMarks();
}

const api = {
  /** Runs when the video is on the page; right away when it already is. */
  ready(id: string, fn: ReadyListener): void {
    const handle = playerOf(id)?.handle ?? null;
    if (handle === null) waiting.push({ id, fn });
    else call(fn, handle);
  },
  get: (id: string): VideoHandle | null => playerOf(id)?.handle ?? null,
  /** The page knows who is watching (declared: the workspace decides whether to trust it). */
  identify({ email }: { email: string }): void {
    declared = { ...declared, email: String(email).trim() };
    for (const { video } of mounted.values())
      video.session?.identify({ email: declared.email ?? '' });
  },
  mount(
    el: HTMLElement,
    config: VideoReadyConfig,
    options: { preview?: boolean } = {},
  ): VideoHandle & { destroy: () => void } {
    const place = { ...placeOf(el, config.embed_id), tenant: config.tenant };
    const { video, destroy } = show(el, place, config, options, () => Promise.resolve(config));
    return Object.assign(handleOf(video), { destroy });
  },
  scan,
};

interface Stub {
  q?: ArrayLike<unknown>[];
  mount?: unknown;
}
declare global {
  interface Window {
    amableVideo?: typeof api | Stub;
  }
}

const before = window.amableVideo as Stub | undefined;
if (before?.mount === undefined) {
  window.amableVideo = api;
  // Calls made by the page before this script arrived.
  for (const call of before?.q ?? []) api.ready(call[0] as string, call[1] as ReadyListener);
  startScanning(scan);
}
