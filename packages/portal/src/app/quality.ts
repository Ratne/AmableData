/** Quality menu, playback mode and signed URLs of the lesson player (pure: tested without a browser). */

export interface QualityLevel {
  /** Index of the level in the player. */
  readonly index: number;
  /** Short side, as the renditions are named (a vertical 1080x1920 video is `1080p`). */
  readonly label: string;
}

/** Quality choices of the player, best first; levels without a size are left out. */
export function qualityLevels(
  levels: ReadonlyArray<{ readonly width: number; readonly height: number }>,
): QualityLevel[] {
  return levels
    .map((level, index) => ({ index, side: Math.min(level.width, level.height) }))
    .filter((level) => level.side > 0)
    .sort((a, b) => b.side - a.side)
    .map(({ index, side }) => ({ index, label: `${String(side)}p` }));
}

/**
 * Options of the quality menu: "Auto" first (value `-1`, with the level
 * playing now when known), then every rung.
 */
export function qualityOptions(
  levels: readonly QualityLevel[],
  playing: number | null,
  labels: { readonly auto: string; readonly autoNow: (quality: string) => string },
): Array<{ value: string; label: string }> {
  const current = levels.find((level) => level.index === playing);
  return [
    { value: '-1', label: current === undefined ? labels.auto : labels.autoNow(current.label) },
    ...levels.map((level) => ({ value: String(level.index), label: level.label })),
  ];
}

/**
 * How the browser plays HLS: with Media Source Extensions or Managed Media
 * Source (the bundled player: same-origin requests that always carry the
 * session cookie), natively (old iPhones), or not at all.
 */
export function playbackMode(support: {
  readonly mse: boolean;
  readonly nativeHls: boolean;
}): 'mse' | 'native' | 'none' {
  if (support.mse) return 'mse';
  return support.nativeHls ? 'native' : 'none';
}

/** Seconds before `expires_at` when the player asks the lesson again for fresh signed URLs. */
export const VIDEO_URL_REFRESH_S = 60;

/** The signed URLs of a video need renewing (expired or about to). */
export function videoUrlsExpiring(expiresAt: number, nowS: number): boolean {
  return nowS >= expiresAt - VIDEO_URL_REFRESH_S;
}

/**
 * A native player stopped with an error: fresh URLs are worth asking when the
 * ones it plays have run out (the fallback URLs of old iPhones last 1 hour),
 * at most once a minute (a clock far off, a failure that is not the expiry).
 */
export function nativeRenewalDue(expiresAt: number, nowS: number, lastRenewalS: number): boolean {
  return videoUrlsExpiring(expiresAt, nowS) && nowS - lastRenewalS >= VIDEO_URL_REFRESH_S;
}

/** The signed query of a video URL (`?p=&e=&s=`, the same for every file of the video). */
export function signedQuery(url: string): string {
  const at = url.indexOf('?');
  return at === -1 ? '' : url.slice(at);
}

/**
 * A file URL of the player with the newest signed query: the playlists name
 * their files with the query of the URLs first handed out, so after a renewal
 * every request swaps it for the fresh one.
 */
export function withSignedQuery(url: string, query: string): string {
  const at = url.indexOf('?');
  return (at === -1 ? url : url.slice(0, at)) + query;
}
