import { describe, expect, it } from 'vitest';
import {
  courseStart,
  progressBody,
  resumePoint,
  seeked,
  sent,
  shouldSend,
  tickDue,
  TICK_EVERY_S,
  unsent,
  WATCH_START,
  watched,
  type PlaybackSample,
  type WatchState,
} from '../src/app/progress';

const play = (time: number, rate = 1): PlaybackSample => ({
  time,
  playing: true,
  seeking: false,
  rate,
});

function run(samples: ReadonlyArray<PlaybackSample | 'seek'>, start: WatchState = WATCH_START) {
  return samples.reduce<WatchState>(
    (state, sample) => (sample === 'seek' ? seeked(state) : watched(state, sample)),
    start,
  );
}

describe('time played', () => {
  it('adds the timeupdate steps while playing, at any speed', () => {
    const steps = Array.from({ length: 121 }, (_, i) => play(i * 0.25));
    expect(run(steps).pending).toBeCloseTo(30, 6);
    // Twice the speed: the media time played is what counts.
    const fast = Array.from({ length: 61 }, (_, i) => play(i * 0.5, 2));
    expect(run(fast).pending).toBeCloseTo(30, 6);
    expect(TICK_EVERY_S).toBe(30);
  });

  it('ignores seeks, pauses and jumps without a seek event', () => {
    const state = run([
      play(10),
      play(10.25),
      play(10.5),
      'seek',
      { ...play(300), seeking: true },
      play(300.25),
      play(300.5),
      // A jump the browser did not announce (a lost event): not playback.
      play(900),
      play(900.25),
      // Paused: the time does not move on, the next step starts again from there.
      { ...play(900.25), playing: false },
      play(905),
      play(905.25),
      // Backwards without a seek event: nothing.
      play(800),
    ]);
    expect(state.pending).toBeCloseTo(0.5 + 0.25 + 0.25 + 0.25, 6);
    expect(state.last).toBe(800);
    // A short seek (within a normal step) is not playback either: the seek event resets.
    expect(run([play(10), 'seek', play(12), play(12.25)]).pending).toBeCloseTo(0.25, 6);
    // A speed of 8 makes longer steps normal.
    expect(run([play(0, 8), play(3, 8), play(6, 8)]).pending).toBe(6);
    expect(run([play(0), play(Number.NaN)]).last).toBeNull();
  });
});

describe('ticks', () => {
  it('ticks every 30 s of playback; a call that fails keeps its seconds and waits 30 s more', () => {
    const steps = (from: number, seconds: number) =>
      Array.from({ length: seconds * 4 + 1 }, (_, i) => play(from + i * 0.25));
    let state = run(steps(0, 29));
    expect(tickDue(state)).toBe(false);
    state = run(steps(29, 1), state);
    expect(tickDue(state)).toBe(true);
    // The tick fails: nothing is lost, and the next try is not at the next timeupdate.
    state = unsent(sent(state), 30);
    expect(state.pending).toBeCloseTo(30, 6);
    expect(tickDue(run([play(30.25)], state))).toBe(false);
    state = run(steps(30, 30), state);
    expect(tickDue(state)).toBe(true);
    expect(state.pending).toBeCloseTo(60, 6);
    // Sent: back to zero and to the normal 30 s.
    expect(sent(state)).toMatchObject({ pending: 0, due: TICK_EVERY_S });
  });
});

describe('when progress is sent', () => {
  it('always at the end, otherwise only with time played or a new position after a first call', () => {
    expect(shouldSend('ended', 0, 50, null)).toBe(true);
    expect(shouldSend('tick', 30, 50, null)).toBe(true);
    expect(shouldSend('tick', 0, 50, 10)).toBe(false);
    expect(shouldSend('pause', 1.5, 50, null)).toBe(true);
    // Opened and seeked without playing: nothing starts.
    expect(shouldSend('hidden', 0, 50, null)).toBe(false);
    // After a call, a new position is the resume point.
    expect(shouldSend('hidden', 0, 50, 10)).toBe(true);
    expect(shouldSend('pause', 0, 10.5, 10)).toBe(false);
  });

  it('builds the body with the length of the media, else the one of the core', () => {
    const base = { videoId: 'V', position: 42.12345, pending: 29.98765, reason: 'tick' as const };
    expect(progressBody({ ...base, duration: 120.5, fallback: 100 })).toEqual({
      video_id: 'V',
      position_s: 42.123,
      watched_delta_s: 29.988,
      duration_s: 120.5,
      reason: 'tick',
    });
    expect(progressBody({ ...base, duration: Number.NaN, fallback: 100 })?.duration_s).toBe(100);
    expect(
      progressBody({ ...base, position: 140, duration: Number.NaN, fallback: 100 }),
    ).toMatchObject({ position_s: 100 });
    expect(progressBody({ ...base, duration: Number.NaN, fallback: null })).toBeNull();
    expect(progressBody({ ...base, duration: 0, fallback: 0 })).toBeNull();
    expect(
      progressBody({ ...base, position: -3, pending: -1, duration: 60, fallback: null }),
    ).toMatchObject({
      position_s: 0,
      watched_delta_s: 0,
    });
  });
});

describe('resume point', () => {
  it('starts again past 10 s and before 95% of the video', () => {
    expect(resumePoint(null, 100)).toBeNull();
    expect(resumePoint(10, 100)).toBeNull();
    expect(resumePoint(10.5, 100)).toBe(10.5);
    expect(resumePoint(94.9, 100)).toBe(94.9);
    expect(resumePoint(95, 100)).toBeNull();
    // Unknown length: the core's rule stands.
    expect(resumePoint(500, null)).toBe(500);
    expect(resumePoint(Number.NaN, 100)).toBeNull();
  });
});

describe('course page button', () => {
  const lesson = (id: string, started = false, completed = false) => ({ id, started, completed });

  it('starts at the first lesson, continues at the first not completed, reviews a finished course', () => {
    expect(courseStart([])).toBeNull();
    expect(courseStart([lesson('a'), lesson('b')])).toEqual({ lessonId: 'a', action: 'start' });
    expect(courseStart([lesson('a', true), lesson('b')])).toEqual({
      lessonId: 'a',
      action: 'continue',
    });
    expect(courseStart([lesson('a', true, true), lesson('b'), lesson('c', true)])).toEqual({
      lessonId: 'b',
      action: 'continue',
    });
    expect(courseStart([lesson('a', true, true), lesson('b', true, true)])).toEqual({
      lessonId: 'a',
      action: 'review',
    });
  });
});
