import type { PortalProgressInput } from '../types';

/**
 * Progress of the player (spec §6), pure so it can be tested: the seconds
 * really played (from the `timeupdate` steps while playing, at any speed,
 * never a seek), when to send them, and where the player starts again.
 */

/** Seconds of playback between two `tick` calls. */
export const TICK_EVERY_S = 30;
/** Largest step between two `timeupdate` events still counted as playback, per unit of speed. */
const MAX_STEP_S = 4;
/** The player starts again from the last position only past this point… */
const RESUME_MIN_S = 10;
/** …and before this share of the video (the rest of the rule is on the core: `resume_s`). */
const RESUME_MAX_RATIO = 0.95;

export interface WatchState {
  /** Media time of the previous `timeupdate` while playing; null after a pause or a seek. */
  readonly last: number | null;
  /** Seconds played and not sent yet. */
  readonly pending: number;
  /** `pending` that makes the next tick (30 s more after a call that did not go through). */
  readonly due: number;
}

export const WATCH_START: WatchState = { last: null, pending: 0, due: TICK_EVERY_S };

export interface PlaybackSample {
  readonly time: number;
  readonly playing: boolean;
  readonly seeking: boolean;
  readonly rate: number;
}

/** A `timeupdate`: adds the media time played since the previous one, unless it is a jump. */
export function watched(state: WatchState, sample: PlaybackSample): WatchState {
  if (!sample.playing || sample.seeking || !Number.isFinite(sample.time)) {
    return { ...state, last: null };
  }
  const step = state.last === null ? 0 : sample.time - state.last;
  const counted = step > 0 && step <= MAX_STEP_S * Math.max(1, sample.rate) ? step : 0;
  return { ...state, last: sample.time, pending: state.pending + counted };
}

/** A seek started: the next step is not playback. */
export function seeked(state: WatchState): WatchState {
  return { ...state, last: null };
}

/** Time for a `tick` call. */
export function tickDue(state: WatchState): boolean {
  return state.pending >= state.due;
}

/** The pending seconds went out with a call. */
export function sent(state: WatchState): WatchState {
  return { ...state, pending: 0, due: TICK_EVERY_S };
}

/**
 * A call that did not go through (network, limit, server): its seconds go with the next one,
 * which waits 30 s more of playback instead of firing at every `timeupdate`.
 */
export function unsent(state: WatchState, seconds: number): WatchState {
  const pending = state.pending + seconds;
  return { ...state, pending, due: pending + TICK_EVERY_S };
}

/**
 * Whether a call is worth sending: the end always (it completes the lesson),
 * a tick with time played, a pause or a page hide with time played or a new
 * position after something was already sent (the resume point). A student who
 * only opens the page and moves the slider starts nothing.
 */
export function shouldSend(
  reason: PortalProgressInput['reason'],
  pending: number,
  position: number,
  lastSent: number | null,
): boolean {
  if (reason === 'ended') return true;
  if (pending > 0) return true;
  if (reason === 'tick') return false;
  return lastSent !== null && Math.abs(position - lastSent) >= 1;
}

/** Body of a progress call; null when the length of the video is unknown. */
export function progressBody(input: {
  videoId: string;
  position: number;
  pending: number;
  /** `duration` of the media element (NaN before the metadata). */
  duration: number;
  /** Length the core gave for the video. */
  fallback: number | null;
  reason: PortalProgressInput['reason'];
}): PortalProgressInput | null {
  const length =
    Number.isFinite(input.duration) && input.duration > 0 ? input.duration : input.fallback;
  if (length === null || !(length > 0)) return null;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    video_id: input.videoId,
    position_s: round(Math.min(Math.max(input.position, 0), length)),
    watched_delta_s: round(Math.max(0, input.pending)),
    duration_s: round(length),
    reason: input.reason,
  };
}

/** Where the player starts: `resume_s` of the lesson when past 10 s and before 95% of the video. */
export function resumePoint(resume: number | null, duration: number | null): number | null {
  if (resume === null || !Number.isFinite(resume) || resume <= RESUME_MIN_S) return null;
  if (duration !== null && duration > 0 && resume >= duration * RESUME_MAX_RATIO) return null;
  return resume;
}

/**
 * The course page button: the first lesson not completed ("Start the course"
 * before any activity, "Continue" after), the first lesson again once every
 * lesson shown is completed ("Review").
 */
export function courseStart(
  lessons: ReadonlyArray<{ id: string; started: boolean; completed: boolean }>,
): { lessonId: string; action: 'start' | 'continue' | 'review' } | null {
  const first = lessons[0];
  if (first === undefined) return null;
  const next = lessons.find((lesson) => !lesson.completed);
  if (next === undefined) return { lessonId: first.id, action: 'review' };
  const active = lessons.some((lesson) => lesson.started || lesson.completed);
  return { lessonId: next.id, action: active ? 'continue' : 'start' };
}
