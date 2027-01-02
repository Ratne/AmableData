import { describe, expect, it, vi } from 'vitest';
import {
  createPreviewControls,
  type PlayerHandle,
} from '../../src/features/videos/lib/preview-controls';

/** The handle of the player, started in silence as most videos do. */
function fakePlayer() {
  const listeners = new Map<string, Set<() => void>>();
  const emit = (name: string) => listeners.get(name)?.forEach((listener) => listener());
  const handle = {
    seconds: 3,
    duration: 90,
    paused: false,
    muted: true,
    play: vi.fn(() => {
      handle.paused = false;
      emit('play');
    }),
    pause: vi.fn(() => {
      handle.paused = true;
    }),
    seek: vi.fn((seconds: number) => {
      handle.seconds = seconds;
    }),
    on: (name: string, listener: () => void) => {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set.add(listener));
      return () => set.delete(listener);
    },
    destroy: vi.fn(),
  };
  return { handle, emit, player: handle as unknown as PlayerHandle };
}

describe('controls of the preview', () => {
  it('leaves the silent start to show a second, then plays with sound', () => {
    const controls = createPreviewControls();
    const { handle, emit, player } = fakePlayer();
    const media = { muted: true } as HTMLVideoElement;
    controls.attach(player, media);
    emit('previewstart');

    controls.seek(40);
    expect(handle.pause).toHaveBeenCalledOnce();
    expect(controls.seconds()).toBe(40);

    controls.toggle();
    expect(media.muted).toBe(false);
    expect(controls.paused()).toBe(false);

    // Once heard, moving along the video does not stop it.
    controls.seek(50);
    expect(handle.pause).toHaveBeenCalledOnce();
  });

  it('tells the editors about every change, and has nothing to say without a player', () => {
    const controls = createPreviewControls();
    const { emit, player } = fakePlayer();
    const changed = vi.fn();
    const stop = controls.subscribe(changed);
    expect([controls.seconds(), controls.paused()]).toEqual([0, true]);
    controls.attach(player, null);
    emit('time');
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    emit('time');
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
