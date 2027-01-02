import type { VideoEventsBody, VideoGalleryPublic, VideoPublicConfig } from '@amable/api-types';

/** Calls of the player to the edge the script came from. */
export interface Place {
  /** Origin of the script. */
  readonly base: string;
  readonly tenant: string;
  readonly embedId: string;
  /** Hosted page only: its signature and the website around its frame. */
  readonly hosted: string;
  readonly host: string;
}

export type Loaded<T> =
  { ok: true; value: T } | { ok: false; reason: 'missing' | 'domain' | 'failed' };

async function get<T>(url: string): Promise<Loaded<T>> {
  try {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    if (response.ok) return { ok: true, value: (await response.json()) as T };
    return {
      ok: false,
      reason: response.status === 404 ? 'missing' : response.status === 403 ? 'domain' : 'failed',
    };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

const addressOf = ({ base, tenant }: Place, path: string): string =>
  `${base}/vd/${encodeURIComponent(tenant)}/${path}`;

/** An address answered by the edge, absolute, with the signature of the hosted page when it needs it. */
export function withPlace(place: Place, path: string, page = false): string {
  const url = new URL(path, place.base);
  if (page)
    for (const [name, value] of new URLSearchParams(place.hosted))
      url.searchParams.set(name, value);
  return url.toString();
}

export const loadConfig = (place: Place): Promise<Loaded<VideoPublicConfig>> =>
  get(withPlace(place, addressOf(place, `${encodeURIComponent(place.embedId)}/config`), true));

export const loadGallery = (place: Place): Promise<Loaded<VideoGalleryPublic>> =>
  get(addressOf(place, `gallery/${encodeURIComponent(place.embedId)}`));

/**
 * Sends viewing events; false when it is worth trying again. Plain text: no
 * preflight on other websites. `leaving` survives the page being closed.
 */
export async function sendEvents(
  place: Place,
  body: VideoEventsBody,
  leaving: boolean,
): Promise<boolean> {
  const url = new URL(
    withPlace(place, addressOf(place, `${encodeURIComponent(place.embedId)}/events`), true),
  );
  if (place.host !== '') url.searchParams.set('h', place.host);
  const text = JSON.stringify(body);
  if (
    leaving &&
    typeof navigator.sendBeacon === 'function' &&
    navigator.sendBeacon(url.toString(), text)
  ) {
    return true;
  }
  try {
    const response = await fetch(url.toString(), {
      method: 'POST',
      body: text,
      credentials: 'same-origin',
      keepalive: true,
    });
    return response.ok || (response.status < 500 && response.status !== 429);
  } catch {
    return false;
  }
}
