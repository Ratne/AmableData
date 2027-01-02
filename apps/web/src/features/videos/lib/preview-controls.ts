import { createContext, useContext, useSyncExternalStore } from 'react';

/** The player of the preview, as the editors use it: read the second on screen, jump to another. */

/** What `window.amableVideo.mount` returns (the page script handle). */
export interface PlayerHandle {
  readonly seconds: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly muted: boolean;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  on(name: 'time' | 'play' | 'pause' | 'ended' | 'previewstart', listener: () => void): () => void;
  destroy(): void;
}

export interface PreviewControls {
  readonly seconds: () => number;
  readonly paused: () => boolean;
  /** The element that plays, to take a frame from; null before it is there. */
  readonly media: () => HTMLVideoElement | null;
  readonly seek: (seconds: number) => void;
  readonly toggle: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createPreviewControls(): PreviewControls & {
  attach: (handle: PlayerHandle | null, media: HTMLVideoElement | null) => void;
} {
  let handle: PlayerHandle | null = null;
  let element: HTMLVideoElement | null = null;
  /** Started without sound and not heard yet: the prompt to listen covers what is over the video. */
  let silent = false;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    seconds: () => handle?.seconds ?? 0,
    paused: () => handle?.paused ?? true,
    media: () => element,
    seek: (seconds) => {
      if (silent) handle?.pause();
      handle?.seek(seconds);
      changed();
    },
    toggle: () => {
      if (handle?.paused === false) handle.pause();
      else {
        if (silent && element !== null) element.muted = false;
        handle?.play();
      }
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach: (next, media) => {
      handle = next;
      element = media;
      silent = false;
      next?.on('previewstart', () => (silent = true));
      next?.on('play', () => (silent = false));
      for (const name of ['time', 'play', 'pause', 'ended', 'previewstart'] as const) {
        next?.on(name, changed);
      }
      changed();
    },
  };
}

/** null where there is no video to play yet. */
export const PreviewContext = createContext<PreviewControls | null>(null);

const nothing = () => () => undefined;

/** A value of the preview, read again as it plays; null without a preview. */
export function usePreviewValue<T extends number | boolean>(
  read: (preview: PreviewControls) => T,
): T | null {
  const preview = useContext(PreviewContext);
  return useSyncExternalStore(preview?.subscribe ?? nothing, () =>
    preview === null ? null : read(preview),
  );
}

export const usePreviewSecond = () => usePreviewValue((preview) => preview.seconds());
