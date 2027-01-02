import Hls from 'hls.js/light';

/**
 * HLS engine of the player (`/video-hls.js`), loaded only where Media Source
 * (or Managed Media Source) exists and when a video is about to start. Old
 * iPhones play HLS on their own.
 */

export interface EngineOptions {
  readonly playlist: string;
  readonly start: number;
  /** Signed query to use now (renewed when it is about to end), empty when the files are public. */
  readonly query: () => Promise<string>;
  /** Short sides of the renditions, by level. */
  readonly onLevels: (sides: number[]) => void;
  readonly onLevel: (level: number) => void;
  readonly onFailure: () => void;
}
export interface Engine {
  /** -1: automatic. */
  setLevel(level: number): void;
  destroy(): void;
}

function attach(media: HTMLVideoElement, options: EngineOptions): Engine {
  const hls = new Hls({
    enableWorker: false,
    startPosition: options.start,
    capLevelToPlayerSize: true,
    // Most visitors leave early: not the whole video in advance.
    maxMaxBufferLength: 60,
    // A first guess for the connection: the video starts sharp on most of them.
    abrEwmaDefaultEstimate: 2_000_000,
    // Awaited before the request is opened. Playlists name their files with the query first given.
    xhrSetup: async (xhr, url) => {
      const query = await options.query();
      xhr.open('GET', query === '' ? url : (url.split('?')[0] ?? url) + query, true);
    },
  });
  let recovered = false;
  hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) =>
    options.onLevels(data.levels.map((level) => Math.min(level.width, level.height))),
  );
  hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => options.onLevel(data.level));
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
      recovered = true;
      hls.recoverMediaError();
      return;
    }
    options.onFailure();
  });
  hls.loadSource(options.playlist);
  hls.attachMedia(media);
  return {
    setLevel(level) {
      hls.currentLevel = level;
    },
    destroy: () => hls.destroy(),
  };
}

export interface HlsModule {
  supported: () => boolean;
  attach: typeof attach;
}
declare global {
  interface Window {
    amableVideoHls?: HlsModule;
  }
}

window.amableVideoHls ??= { supported: () => Hls.isSupported(), attach };
