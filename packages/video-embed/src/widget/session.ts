import type { VideoEvent, VideoEventsBody } from '@amable/api-types';
import { randomId } from './store';
import { ranges, stepOf } from './timeline';

/**
 * Viewing events of one visit, grouped in few messages: seconds and steps
 * played go out every 20 seconds, what the visitor does right after. A message
 * that did not go through is sent again with the same id (it counts once).
 */

/** Seconds of playback between two messages. */
const EVERY_S = 20;
/** Largest jump between two `timeupdate` events still counted as playback, per unit of speed. */
const MAX_STEP_S = 3;
const MAX_EVENTS = 50;
const MAX_TRIES = 3;
/** Messages kept while the connection is down: the oldest ones after the first are dropped. */
const MAX_WAITING = 20;
const BATCH_MS = 1200;

export interface SessionFacts {
  readonly viewer: string | null;
  readonly returning: boolean;
  readonly source: string;
  readonly device: VideoEventsBody['device'];
  readonly duration: number;
}
type Send = (body: VideoEventsBody, leaving: boolean) => Promise<boolean>;
type Identity = NonNullable<VideoEventsBody['identity']>;

export class Session {
  readonly #facts: SessionFacts;
  readonly #send: Send;
  #identity: Identity | undefined;
  #events: VideoEvent[] = [];
  #waiting: Array<{ body: VideoEventsBody; tries: number }> = [];
  #sending = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #last: number | null = null;
  #played = 0;
  #silent = 0;
  readonly #seen = { sound: new Set<number>(), silent: new Set<number>() };
  #fresh = { sound: new Set<number>(), silent: new Set<number>() };

  constructor(facts: SessionFacts, identity: Identity | undefined, send: Send) {
    this.#facts = facts;
    this.#identity = identity;
    this.#send = send;
  }

  add(event: VideoEvent, now = false): void {
    this.#events.push(event);
    if (now || this.#events.length >= MAX_EVENTS - 1) void this.flush();
    else this.#timer ??= setTimeout(() => void this.flush(), BATCH_MS);
  }

  identify(identity: Identity): void {
    this.#identity = { ...this.#identity, ...identity };
    void this.flush(false, true);
  }

  /** The video moved on while playing; `silent`: in the preview, before the first click. */
  played(seconds: number, rate: number, silent: boolean): void {
    const step = this.#last === null ? 0 : seconds - this.#last;
    this.#last = seconds;
    if (step < 0 || step > MAX_STEP_S * Math.max(1, rate)) return;
    if (silent) this.#silent += step;
    else this.#played += step;
    const kind = silent ? 'silent' : 'sound';
    for (let at = seconds - step; ; at += 1) {
      const index = stepOf(Math.min(at, seconds), this.#facts.duration);
      if (!this.#seen[kind].has(index)) {
        this.#seen[kind].add(index);
        this.#fresh[kind].add(index);
      }
      if (at >= seconds) break;
    }
    if (this.#played + this.#silent >= EVERY_S) void this.flush();
  }

  /** A pause or a jump: the next step is not playback. */
  broke(): void {
    this.#last = null;
  }

  async flush(leaving = false, identityOnly = false): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const events = this.#events;
    this.#events = [];
    if (this.#played + this.#silent > 0) {
      events.push({
        t: 'progress',
        s: round(this.#played),
        m: round(this.#silent),
        steps: ranges(this.#fresh.sound),
        muted_steps: ranges(this.#fresh.silent),
      });
      this.#played = 0;
      this.#silent = 0;
      this.#fresh = { sound: new Set(), silent: new Set() };
    }
    if (events.length > 0 || (identityOnly && this.#identity !== undefined)) {
      const { viewer, returning, source, device } = this.#facts;
      this.#waiting.push({
        tries: 0,
        body: {
          v: 1,
          id: randomId(),
          viewer,
          returning,
          source,
          device,
          ...(this.#identity === undefined ? {} : { identity: this.#identity }),
          events,
        },
      });
      this.#identity = undefined;
      if (this.#waiting.length > MAX_WAITING) this.#waiting.splice(1, 1);
    }
    if (leaving) {
      // No answer will be read: everything goes now, one message each.
      for (const { body } of this.#waiting.splice(0)) void this.#send(body, true);
      return;
    }
    if (this.#sending) return;
    this.#sending = true;
    try {
      for (let next = this.#waiting[0]; next !== undefined; next = this.#waiting[0]) {
        const done = await this.#send(next.body, false);
        next.tries += 1;
        if (!done && next.tries < MAX_TRIES) break; // Goes first at the next flush.
        // While it was going out the page may have been left: already taken.
        if (this.#waiting[0] === next) this.#waiting.shift();
      }
    } finally {
      this.#sending = false;
    }
  }
}

const round = (value: number): number => Math.round(value * 10) / 10;
