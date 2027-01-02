import type { PublicVideoCta, VideoReadyConfig } from '@amable/api-types';
import { VIDEO_PERCENTS } from '@amable/api-types/video-steps';
import type { Engine, HlsModule } from './hls';
import { Session, type SessionFacts } from './session';
import { keys, type Store } from './store';
import { isCurrent, readCues, resumePoint, visibleCtas, type Cue, type Position } from './timeline';

/**
 * One video on the page: playback, what shows at each second, what is
 * remembered and reported. The interface (`Player.tsx`) draws `state` and
 * calls these methods; the page script listens with `on` and `at`.
 *
 * Phases: `idle` (still image and play button), `resume` (asks where to start),
 * `preview` (silent, with the prompt over it), `playing`, `paused`, `away` (the
 * visitor left the tab), `ended`, `failed`. Calls to action, moments and page
 * content follow the video in the preview too; plays, percentages and
 * completion count from the first click.
 */
type Phase =
  | 'idle'
  | 'resume'
  | 'preview'
  | 'playing'
  | 'paused'
  | 'away'
  | 'ended'
  | 'failed'
  | 'unsupported';

export interface State {
  readonly phase: Phase;
  readonly seconds: number;
  readonly muted: boolean;
  readonly volume: number;
  readonly rate: number;
  /** Waiting for data while it should be playing. */
  readonly waiting: boolean;
  /** Paused by the visitor: the exit panel shows only then. */
  readonly byVisitor: boolean;
  /** Second where the video started again on its own: the notice with "Start over". */
  readonly resumed: number | null;
  readonly levels: readonly number[];
  readonly level: number;
  /** Chosen quality, -1 for automatic. */
  readonly chosen: number;
  readonly caption: string | null;
}

/** Names and payloads of the events of the page script. */
export interface VideoEventMap {
  previewstart: object;
  play: object;
  pause: object;
  ended: object;
  time: object;
  moment: { moment_id: string; name: string };
  ctashown: { cta_id: string };
  ctaclicked: { cta_id: string };
  formsubmitted: { cta_id: string; form_id: string; submission_id: string };
  revealed: { element: Element };
}
export type VideoEventName = keyof VideoEventMap;
export interface VideoTime {
  seconds: number;
  duration: number;
  percent: number;
}
type Listener = (event: VideoTime & Record<string, unknown>) => void;
type ReachListener = (event: VideoTime & { first: boolean }) => void;

export interface ControllerOptions {
  readonly store: Store;
  readonly session: Omit<SessionFacts, 'returning' | 'source' | 'duration'>;
  readonly makeSession: (facts: SessionFacts) => Session | null;
  /** The facts of the video asked again (signature about to end, playback failure). */
  readonly reload: () => Promise<VideoReadyConfig | null>;
  readonly loadHls: () => Promise<HlsModule | null>;
  readonly loadText: (url: string) => Promise<string | null>;
  /** This browser cannot play the video at all. */
  readonly unsupported: () => void;
}

const SAVE_EVERY_S = 5;
const RETURNING_AFTER_S = 30;
/** A playback failure is retried on its own, at most these times a minute. */
const MAX_RECOVERIES = 3;

/** Every player of the page: one at a time has the sound. */
const players = new Set<VideoController>();

export class VideoController {
  readonly media: HTMLVideoElement;
  readonly store: Store;
  readonly session: Session | null;
  /** Already watched part of it in an earlier visit. */
  readonly returning: boolean;
  config: VideoReadyConfig;
  state: State;

  readonly #options: ControllerOptions;
  readonly #changed = new Set<() => void>();
  readonly #listeners = new Map<VideoEventName, Set<Listener>>();
  #marks: Array<{ seconds: number; fn: ReachListener }> = [];
  readonly #cleanup: Array<() => void> = [];
  #engine: Engine | null = null;
  #hls: Promise<HlsModule | null> | null = null;
  #attached = false;
  #destroyed = false;
  /** With sound at least once in this visit. */
  #played = false;
  #started = false;
  #heard = false;
  /** Furthest second of this visit; -1 before it starts. */
  #visit = -1;
  /** Furthest second of this visit with sound: the moments up to there are in the statistics. */
  #listened = -1;
  readonly #before: number;
  readonly #listenedBefore: number;
  /** Milliseconds between the clock of the server and the one of the browser. */
  readonly #clock: number;
  #savedAt = -1;
  #lastSecond = -1;
  #watched = 0;
  #recoveries: number[] = [];
  #completed = false;
  readonly #percents = new Set<number>();
  readonly #shown = new Set<string>();
  readonly #used = new Set<string>();
  #closed: ReadonlySet<string>;
  #cues: readonly Cue[] = [];
  #captionLocale: string | null = null;
  #goneWhile: 'preview' | 'playing' | null = null;

  constructor(config: VideoReadyConfig, options: ControllerOptions) {
    const { store } = options;
    const id = config.embed_id;
    this.config = config;
    this.#clock = config.now - Date.now();
    this.#options = options;
    this.store = store;
    this.returning = store.get(keys.returning(id)) !== null;
    this.#before = store.number(keys.reached(id)) ?? -1;
    this.#listenedBefore = store.number(keys.listened(id)) ?? -1;
    this.#closed = new Set((store.get(keys.sent(id)) ?? '').split(',').filter(Boolean));
    this.session = options.makeSession({
      ...options.session,
      returning: this.returning,
      source: config.source_id,
      duration: config.duration_s,
    });
    this.state = {
      phase: 'idle',
      seconds: 0,
      muted: false,
      volume: 1,
      rate: 1,
      waiting: false,
      byVisitor: false,
      resumed: null,
      levels: [],
      level: -1,
      chosen: -1,
      caption: null,
    };
    this.media = document.createElement('video');
    this.media.playsInline = true;
    this.media.setAttribute('playsinline', '');
    this.media.preload = 'auto';
    this.media.disablePictureInPicture = true;
    if (config.poster !== null) this.media.poster = config.poster;
    this.#listen();
    this.session?.add({ t: 'load' });
    players.add(this);
  }

  // ------------------------------------------------------------ state

  subscribe(changed: () => void): () => void {
    this.#changed.add(changed);
    return () => this.#changed.delete(changed);
  }

  #set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const changed of this.#changed) changed();
    this.#announce();
  }

  /** `play` and `pause` of the page script: only what is heard, never the preview. */
  #announce(): void {
    const heard = this.#played && this.state.phase === 'playing';
    if (heard === this.#heard) return;
    this.#heard = heard;
    if (heard) this.#emit('play', {});
    else if (this.state.phase !== 'ended') {
      this.#emit('pause', {});
      void this.session?.flush();
    }
  }

  /** Where the visitor is, for what shows on the page. */
  get position(): Position {
    return {
      seconds: this.#started ? this.state.seconds : null,
      reached: this.reached,
      before: this.#before,
      ended: this.state.phase === 'ended',
      closed: this.#closed,
    };
  }

  /** Furthest second reached by this browser, earlier visits included. */
  get reached(): number {
    return Math.max(this.#before, this.#visit);
  }

  /** The video started in this visit. */
  get started(): boolean {
    return this.#started;
  }

  get canSeek(): boolean {
    const { seeking } = this.config.definition.controls;
    return seeking === 'always' || (seeking === 'returning' && this.returning);
  }

  /** Second where a visitor who comes back can start again. */
  get resumeAt(): number | null {
    if (this.config.definition.playback.resume === 'off') return null;
    return resumePoint(
      this.store.number(keys.position(this.config.embed_id)),
      this.config.duration_s,
    );
  }

  // ---------------------------------------------------------- playback

  /** The player came into view: starts as the settings say. `gesture`: opened by a click (galleries). */
  async begin(gesture = false): Promise<void> {
    const { playback } = this.config.definition;
    const from = this.resumeAt;
    if (from !== null && playback.resume === 'ask') {
      this.#set({ phase: 'resume' });
      void this.#module();
      return;
    }
    const start = from ?? 0;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (gesture || (playback.autoplay === 'sound' && !calm)) {
      if (await this.#try(start, false)) return;
    }
    if (gesture || (playback.autoplay !== 'off' && !calm)) {
      if (await this.#try(start, true)) return;
    }
    if (this.state.phase === 'idle') void this.#module();
  }

  /** Playback that the browser may refuse. */
  async #try(start: number, muted: boolean): Promise<boolean> {
    if (this.state.phase !== 'idle') return true; // The visitor was faster.
    this.media.muted = muted;
    if (!(await this.#attach(start))) return true; // Nothing else to try: the state says why.
    if (this.state.phase !== 'idle') return true;
    try {
      await this.media.play();
    } catch {
      return this.state.phase !== 'idle';
    }
    if (this.state.phase !== 'idle') return true;
    this.#start(start, muted);
    return true;
  }

  #start(from: number, muted: boolean): void {
    const resumed =
      from > 0 && !muted && this.config.definition.playback.resume === 'auto' ? from : null;
    this.#started = true;
    if (from > 0) this.#visit = Math.max(this.#visit, from);
    this.#set({ phase: muted ? 'preview' : 'playing', muted, resumed, byVisitor: false });
    if (muted) {
      this.session?.add({ t: 'preview' });
      this.#emit('previewstart', {});
    } else {
      this.#sound();
    }
  }

  /** First sound of the visit: this is a play. */
  #sound(): void {
    for (const other of players) if (other !== this) other.#hush();
    if (this.#played) return;
    this.#played = true;
    const at = this.media.currentTime;
    if (at >= 1) this.#listened = at;
    const share = (at / this.config.duration_s) * 100;
    for (const percent of VIDEO_PERCENTS) if (percent <= share) this.#percents.add(percent);
    this.session?.add({ t: 'play', at }, true);
    this.#announce();
  }

  /** Another video of the page took the sound. */
  #hush(): void {
    if (this.state.phase === 'playing' && !this.media.muted) this.#pause('paused', false);
  }

  /** Starts, from a click: where `from` says, else where the settings say. */
  async play(from?: number): Promise<void> {
    const { phase } = this.state;
    if (phase === 'playing' && from === undefined) return;
    if (phase === 'preview') {
      this.unmute(from);
      return;
    }
    // Called inside the click: it is what allows the sound later, once the video is loaded.
    this.media.muted = phase === 'idle' || phase === 'resume' ? false : this.media.muted;
    const first = !this.#started;
    const start = from ?? (first ? (this.resumeAt ?? 0) : phase === 'ended' ? 0 : undefined);
    void this.media.play().catch(() => undefined);
    this.#set({
      phase: 'playing',
      muted: this.media.muted,
      byVisitor: false,
      waiting: first,
      seconds: start ?? this.state.seconds,
    });
    if (!(await this.#attach(start ?? 0))) return;
    if (start !== undefined && !first) this.media.currentTime = start;
    try {
      await this.media.play();
    } catch {
      if (this.state.phase === 'playing' && this.media.paused) {
        this.#set({ phase: first ? 'idle' : 'paused', waiting: false });
      }
      return;
    }
    if (first) this.#start(start ?? 0, false);
    else this.#sound();
  }

  /** The click on the silent preview. */
  unmute(from?: number): void {
    const { playback } = this.config.definition;
    this.media.muted = false;
    const start = from ?? (playback.on_unmute === 'restart' ? (this.resumeAt ?? 0) : undefined);
    this.session?.broke();
    if (start !== undefined) this.media.currentTime = start;
    void this.media.play().catch(() => undefined);
    this.#goneWhile = null;
    this.#set({
      phase: 'playing',
      muted: false,
      byVisitor: false,
      ...(start === undefined ? {} : { seconds: start }),
      resumed:
        from === undefined && playback.resume === 'auto' && (start ?? 0) > 0 ? (start ?? 0) : null,
    });
    this.#sound();
  }

  /** The visitor pauses. */
  pause(): void {
    if (this.state.phase === 'playing') this.#pause('paused', true);
  }

  /** A call to action stops the video, or a panel opens over the page. */
  hold(): void {
    if (this.state.phase === 'playing' || this.state.phase === 'preview')
      this.#pause('paused', false);
  }

  #pause(phase: 'paused' | 'away', byVisitor: boolean): void {
    this.#set({ phase, byVisitor, waiting: false });
    this.media.pause();
  }

  toggle(): void {
    if (this.state.phase === 'playing') this.pause();
    else void this.play();
  }

  seek(seconds: number): void {
    const to = Math.min(Math.max(0, seconds), Math.max(0, this.config.duration_s - 0.5));
    if (!this.#started) {
      void this.play(to);
      return;
    }
    this.session?.broke();
    this.media.currentTime = to;
    if (this.state.phase === 'ended') this.#set({ phase: 'paused', byVisitor: false });
    this.#set({ seconds: to });
    this.#reach(to);
  }

  setMuted(muted: boolean): void {
    if (this.state.phase === 'preview' && !muted) {
      this.unmute();
      return;
    }
    this.media.muted = muted;
    if (!muted && this.media.volume === 0) this.media.volume = 1;
  }

  setVolume(volume: number): void {
    this.media.volume = volume;
    this.media.muted = volume === 0;
  }

  setRate(rate: number): void {
    this.media.playbackRate = rate;
  }

  setLevel(chosen: number): void {
    this.#engine?.setLevel(chosen);
    this.#set({ chosen });
  }

  dismissResumed(): void {
    this.#set({ resumed: null });
  }

  // ------------------------------------------------------------- files

  #module(): Promise<HlsModule | null> {
    this.#hls ??= this.#options.loadHls().then((module) => {
      if (module === null) this.#hls = null; // Not downloaded: the next try asks again.
      return module;
    });
    return this.#hls;
  }

  /** Query of the signed addresses, renewed when it is about to end. */
  async #query(): Promise<string> {
    const { renew_at } = this.config;
    if (renew_at !== null && this.now() >= renew_at) await this.#renew();
    const at = this.config.playlist.indexOf('?');
    return at === -1 ? '' : this.config.playlist.slice(at);
  }

  #renewing: Promise<boolean> | null = null;
  #renew(): Promise<boolean> {
    this.#renewing ??= this.#options
      .reload()
      .then((next) => {
        if (next !== null) this.config = { ...next, definition: this.config.definition };
        return next !== null;
      })
      .finally(() => {
        this.#renewing = null;
      });
    return this.#renewing;
  }

  /** Loads the video from a second; false when this browser cannot play it. */
  async #attach(start: number): Promise<boolean> {
    if (this.#attached) return true;
    const native = this.media.canPlayType('application/vnd.apple.mpegurl') !== '';
    const mse = 'ManagedMediaSource' in window || 'MediaSource' in window;
    const module = mse ? await this.#module() : null;
    if (this.#destroyed) return false;
    if (this.#attached) return true;
    if (module?.supported() === true) {
      this.#attached = true;
      this.#engine = module.attach(this.media, {
        playlist: this.config.playlist,
        start,
        query: () => this.#query(),
        onLevels: (levels) => this.#set({ levels }),
        onLevel: (level) => this.#set({ level }),
        onFailure: () => void this.#failure(),
      });
      return true;
    }
    if (!native) {
      const failed = mse && module === null;
      this.#set({ phase: failed ? 'failed' : 'unsupported', waiting: false });
      if (!failed) this.#options.unsupported();
      return false;
    }
    await this.#query();
    if (this.#attached || this.#destroyed) return this.#attached;
    this.#attached = true;
    this.media.src = this.config.playlist;
    if (start > 0) {
      this.media.addEventListener('loadedmetadata', () => (this.media.currentTime = start), {
        once: true,
      });
    }
    return true;
  }

  #detach(): void {
    this.#engine?.destroy();
    this.#engine = null;
    this.#attached = false;
    this.media.removeAttribute('src');
    this.#set({ levels: [], level: -1, chosen: -1 });
  }

  /** Playback stopped: again on its own with fresh addresses, then with the button. */
  async #failure(): Promise<void> {
    if (this.#destroyed || this.state.phase === 'failed') return;
    const now = Date.now();
    this.#recoveries = this.#recoveries.filter((at) => now - at < 60_000);
    if (this.#recoveries.length >= MAX_RECOVERIES) {
      this.#detach();
      this.#set({ phase: 'failed', waiting: false });
      return;
    }
    this.#recoveries.push(now);
    await this.retry();
  }

  async retry(): Promise<void> {
    const { phase } = this.state;
    const at = this.media.currentTime || this.state.seconds;
    this.#detach();
    const fresh = await this.#renew();
    if (this.#destroyed) return;
    if (!fresh) {
      this.#set({ phase: 'failed', waiting: false });
      return;
    }
    if (!(await this.#attach(at))) return;
    if (phase === 'idle' || phase === 'resume') return;
    try {
      await this.media.play();
      if (phase === 'failed') this.#set({ phase: 'playing' });
      this.#started = true;
      if (!this.media.muted) this.#sound();
    } catch {
      this.#set({ phase: 'paused', waiting: false, byVisitor: false });
    }
  }

  // ------------------------------------------------------ media events

  #listen(): void {
    const { media } = this;
    const on = (target: EventTarget, name: string, fn: () => void) => {
      target.addEventListener(name, fn);
      this.#cleanup.push(() => target.removeEventListener(name, fn));
    };
    on(media, 'timeupdate', () => this.#tick());
    on(media, 'seeking', () => this.session?.broke());
    on(media, 'volumechange', () => this.#set({ muted: media.muted, volume: media.volume }));
    on(media, 'ratechange', () => this.#set({ rate: media.playbackRate }));
    on(media, 'waiting', () => this.#set({ waiting: !media.paused }));
    on(media, 'playing', () => this.#set({ waiting: false }));
    on(media, 'play', () => {
      // Started from outside the player: headphones, keys of the keyboard.
      if (this.#started && (this.state.phase === 'paused' || this.state.phase === 'away')) {
        this.#set({ phase: 'playing', byVisitor: false });
      }
    });
    on(media, 'pause', () => {
      this.session?.broke();
      if (media.ended) return;
      // Stopped by the browser or from outside the player.
      if (this.state.phase === 'playing' && this.#started) {
        this.#set({ phase: 'paused', byVisitor: false, waiting: false });
      }
      this.#save();
    });
    on(media, 'ended', () => this.#end());
    on(media, 'error', () => {
      if (this.#engine === null && this.#attached) void this.#failure();
    });
    on(document, 'visibilitychange', () => this.#visibility());
    on(window, 'pagehide', () => this.#leave());
  }

  #tick(): void {
    const { media, config } = this;
    const { phase } = this.state;
    if (!this.#started || media.seeking || (phase !== 'playing' && phase !== 'preview')) return;
    const seconds = media.currentTime;
    const silent = !this.#played;
    const step = seconds - this.state.seconds;
    if (!silent && step > 0 && step < 3) this.#watched += step;
    this.session?.played(seconds, media.playbackRate, silent);
    this.#set({ seconds, caption: this.#captionAt(seconds), waiting: false });
    this.#reach(seconds);
    if (!silent) this.#progress(seconds);
    const whole = Math.floor(seconds);
    if (whole !== this.#lastSecond) {
      this.#lastSecond = whole;
      this.#emit('time', {});
    }
    if (Math.abs(seconds - this.#savedAt) >= SAVE_EVERY_S) this.#save();
    // The last frame can stop short of the announced duration.
    if (config.duration_s - seconds < 0.05 && media.ended) this.#end();
  }

  #progress(seconds: number): void {
    const share = (seconds / this.config.duration_s) * 100;
    for (const percent of VIDEO_PERCENTS) {
      if (share < percent || this.#percents.has(percent)) continue;
      this.#percents.add(percent);
      this.session?.add({ t: 'percent', p: percent });
    }
    if (share >= this.config.definition.playback.completion_percent) this.#complete();
  }

  #complete(): void {
    if (this.#completed) return;
    this.#completed = true;
    this.session?.add({ t: 'complete' });
  }

  #end(): void {
    if (this.state.phase === 'ended') return;
    const { playback } = this.config.definition;
    const silent = this.state.phase === 'preview';
    this.session?.broke();
    if (!silent) {
      this.#progress(this.config.duration_s);
      this.#complete();
      this.store.remove(keys.position(this.config.embed_id));
    }
    if (silent || playback.loop) {
      this.media.currentTime = 0;
      void this.media.play().catch(() => undefined);
      if (!silent) this.#emit('ended', {});
      return;
    }
    this.#set({ phase: 'ended', seconds: this.config.duration_s, waiting: false, caption: null });
    this.#reach(this.config.duration_s);
    this.#emit('ended', {});
    void this.session?.flush();
  }

  // ------------------------------------------------- tab and departure

  #visibility(): void {
    if (document.visibilityState === 'hidden') {
      this.#leave();
      const { phase } = this.state;
      if (!this.config.definition.playback.smart_pause) return;
      if (phase !== 'playing' && phase !== 'preview') return;
      this.#goneWhile = phase;
      this.#pause('away', false);
      return;
    }
    const gone = this.#goneWhile;
    this.#goneWhile = null;
    if (gone === null || this.state.phase !== 'away') return;
    if (gone === 'preview' || this.config.definition.playback.smart_pause_return === 'auto') {
      void this.media.play().catch(() => undefined);
      this.#set({ phase: gone });
    }
  }

  #leave(): void {
    this.#save();
    void this.session?.flush(true);
  }

  #save(): void {
    if (!this.#started) return;
    const id = this.config.embed_id;
    const { seconds, phase } = this.state;
    this.#savedAt = seconds;
    if (this.reached >= 0) this.store.set(keys.reached(id), this.reached.toFixed(1));
    const listened = Math.max(this.#listened, this.#listenedBefore);
    if (listened >= 0) this.store.set(keys.listened(id), listened.toFixed(1));
    if (this.#watched >= RETURNING_AFTER_S) this.store.set(keys.returning(id), '1');
    if (this.#played && phase !== 'ended') {
      this.store.set(keys.position(id), seconds.toFixed(1));
    }
  }

  // --------------------------------------------------- reached seconds

  #reach(seconds: number): void {
    const from = this.#visit;
    if (seconds > from) {
      this.#visit = seconds;
      for (const moment of this.config.definition.moments) {
        if (moment.at_s <= from || moment.at_s > seconds) continue;
        if (moment.once && moment.at_s <= this.#before) continue;
        this.#emit('moment', { moment_id: moment.id, name: moment.name });
      }
    }
    if (this.#played && seconds > this.#listened) {
      // Like plays and percentages: what the silent preview showed starts no automation.
      for (const { id, at_s, once } of this.config.definition.moments) {
        if (at_s <= this.#listened || at_s > seconds || (once && at_s <= this.#listenedBefore))
          continue;
        this.session?.add({ t: 'moment', id, at: at_s });
      }
      this.#listened = seconds;
    }
    this.#fireMarks();
  }

  #fireMarks(): void {
    const { reached } = this;
    const due = this.#marks.filter((mark) => mark.seconds <= reached);
    if (due.length === 0) return;
    this.#marks = this.#marks.filter((mark) => mark.seconds > reached);
    for (const { seconds, fn } of due) {
      guarded(() => fn({ ...this.time, first: seconds > this.#before }));
    }
  }

  /** Runs once at a second of the video; right away when this browser already reached it. */
  at(seconds: number, fn: ReachListener): void {
    this.#marks.push({ seconds, fn });
    this.#fireMarks();
  }

  get time(): VideoTime {
    const duration = this.config.duration_s;
    const { seconds } = this.state;
    return { seconds, duration, percent: Math.min(100, (seconds / duration) * 100) };
  }

  on(name: VideoEventName, fn: Listener): () => void {
    const listeners = this.#listeners.get(name) ?? new Set();
    this.#listeners.set(name, listeners);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  #emit<K extends VideoEventName>(name: K, detail: VideoEventMap[K]): void {
    for (const fn of this.#listeners.get(name) ?? []) {
      guarded(() => fn({ ...this.time, ...detail }));
    }
  }

  revealed(element: Element): void {
    this.#emit('revealed', { element });
  }

  // --------------------------------------------------- calls to action

  /** What shows now; the first time each one is reported and may stop the video. */
  ctas(): PublicVideoCta[] {
    const { ctas } = this.config.definition;
    const { phase } = this.state;
    const used = ctas.filter((cta) => this.isUsed(cta) && !this.#closed.has(cta.id));
    const due = visibleCtas(ctas, this.position).filter(
      // Panels over the picture wait for the video to start; at the return to the tab none is added.
      (cta) =>
        cta.placement === 'below' ||
        (this.#started &&
          !['idle', 'resume', 'preview', 'failed'].includes(phase) &&
          (phase !== 'away' || this.#shown.has(cta.id))),
    );
    return [
      ...used,
      ...due.filter((cta) => !used.some((other) => other.placement === cta.placement)),
    ];
  }

  /** Someone is writing in its form or has its checkout open: it stays until they are done. */
  use(cta: PublicVideoCta, on: boolean): void {
    if (this.#used.has(cta.id) === on) return;
    if (on) this.#used.add(cta.id);
    else this.#used.delete(cta.id);
    this.#set({});
  }

  isUsed(cta: PublicVideoCta): boolean {
    return this.#used.has(cta.id);
  }

  /** Someone is writing or paying over this video. */
  get busy(): boolean {
    return this.#used.size > 0;
  }

  ctaShown(cta: PublicVideoCta): void {
    if (this.#shown.has(cta.id)) return;
    this.#shown.add(cta.id);
    this.session?.add({ t: 'cta_view', id: cta.id, at: this.state.seconds });
    this.#emit('ctashown', { cta_id: cta.id });
    if (cta.pause_on_show && isCurrent(cta, this.position)) this.hold();
  }

  ctaClicked(cta: PublicVideoCta): void {
    // Right away: the click may leave the page.
    this.session?.add({ t: 'cta_click', id: cta.id, at: this.state.seconds });
    void this.session?.flush();
    this.#emit('ctaclicked', { cta_id: cta.id });
  }

  formSent(cta: PublicVideoCta, formId: string, submissionId: string): void {
    this.ctaClicked(cta);
    this.#emit('formsubmitted', { cta_id: cta.id, form_id: formId, submission_id: submissionId });
    if (cta.placement === 'below') {
      if (cta.form?.resume_on_submit === true) this.#goOn();
      return;
    }
    // Over the video: closed, and it stays closed at the next visits.
    const id = this.config.embed_id;
    const sent = new Set((this.store.get(keys.sent(id)) ?? '').split(',').filter(Boolean)).add(
      cta.id,
    );
    this.store.set(keys.sent(id), [...sent].join(','));
    if (cta.form?.resume_on_submit !== true) return;
    this.close(cta);
    this.#goOn();
  }

  close(cta: PublicVideoCta): void {
    this.#closed = new Set([...this.#closed, cta.id]);
    this.#set({});
  }

  #goOn(): void {
    if (this.state.phase === 'paused') void this.play();
  }

  /** Clock of the server, for deadlines that are the same for everyone. */
  now(): number {
    return Date.now() + this.#clock;
  }

  // ---------------------------------------------------------- captions

  get captionLocale(): string | null {
    return this.#captionLocale;
  }

  async setCaptions(locale: string | null): Promise<void> {
    this.#captionLocale = locale;
    this.#cues = [];
    this.#set({ caption: null });
    const file = this.config.captions.find((caption) => caption.locale === locale);
    if (file === undefined) return;
    const text = await this.#options.loadText(file.src);
    if (text === null || this.#captionLocale !== locale) return;
    this.#cues = readCues(text);
    this.#set({ caption: this.#captionAt(this.state.seconds) });
  }

  #captionAt(seconds: number): string | null {
    const on = this.#cues.filter((cue) => cue.start <= seconds && seconds < cue.end);
    return on.length === 0 ? null : on.map((cue) => cue.text).join('\n');
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#leave();
    this.#destroyed = true;
    players.delete(this);
    for (const undo of this.#cleanup) undo();
    this.#detach();
    this.#changed.clear();
    this.#listeners.clear();
    this.#marks = [];
  }
}

/** An error in the script of the page never stops the video. */
function guarded(fn: () => void): void {
  try {
    fn();
  } catch (error) {
    setTimeout(() => {
      throw error;
    });
  }
}
