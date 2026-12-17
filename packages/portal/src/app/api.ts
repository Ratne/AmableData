import type { Locale } from '@amable/i18n/locale';
import { PORTAL_CSRF_HEADER } from '../gateway';
import type {
  PortalCatalog,
  PortalCourseDetail,
  PortalLessonDetail,
  PortalMe,
  PortalProgressInput,
  PortalProgressState,
} from '../types';

/**
 * Client of the portal API (`<base>/portal/api/*`, same origin). The session
 * is the HttpOnly cookie the edge sets: the app never sees a token. Every call
 * that changes something carries the CSRF header (spec §5.4).
 */

export interface ApiFailure {
  /** HTTP status; 0 when the request did not get an answer. */
  readonly status: number;
  readonly error: string;
  readonly message: string;
  readonly details: ReadonlyArray<{ readonly path: string; readonly message: string }>;
}

export type ApiResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ApiFailure };

/** What the app shows for a failed call. */
export type FailureKind =
  'network' | 'session' | 'forbidden' | 'unavailable' | 'notFound' | 'rateLimited' | 'server';

export function failureKind(failure: Pick<ApiFailure, 'status' | 'message'>): FailureKind {
  switch (failure.status) {
    case 0:
      return 'network';
    case 401:
      return 'session';
    case 403:
      return failure.message === 'portal_disabled' ? 'unavailable' : 'forbidden';
    case 404:
      return 'notFound';
    case 429:
      return 'rateLimited';
    default:
      return 'server';
  }
}

/** The field-level reasons of a 422 / 401 answer (`details[].message` of `path`). */
export function detailOf(failure: ApiFailure, path: string): string | null {
  return failure.details.find((detail) => detail.path === path)?.message ?? null;
}

/** A progress call refused because the lesson gives another video now (replaced, other language). */
export function videoChanged(failure: ApiFailure): boolean {
  return failure.status === 422 && detailOf(failure, 'video_id') === 'not_current_video';
}

export class PortalApi {
  /**
   * `nativeHls`: the browser plays HLS itself (old iPhones, `browserPlaybackMode`):
   * the lesson asks for video URLs not bound to the cookie (`?hls=native`, spec §4.7).
   */
  constructor(
    private readonly base: string,
    private readonly options: { readonly nativeHls?: boolean } = {},
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (method !== 'GET') {
      headers['content-type'] = 'application/json';
      headers[PORTAL_CSRF_HEADER] = '1';
    }
    let response: Response;
    try {
      response = await fetch(`${this.base}/portal/api/${path}`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      });
    } catch {
      return { ok: false, failure: { status: 0, error: 'network', message: '', details: [] } };
    }
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok && parsed !== null) return { ok: true, value: parsed as T };
    const field = (name: string) =>
      parsed !== null && typeof parsed[name] === 'string' ? parsed[name] : '';
    return {
      ok: false,
      failure: {
        status: response.ok ? 502 : response.status,
        error: field('error'),
        message: field('message'),
        details:
          parsed !== null && Array.isArray(parsed['details'])
            ? (parsed['details'] as ApiFailure['details'])
            : [],
      },
    };
  }

  me(): Promise<ApiResult<PortalMe>> {
    return this.call('GET', 'me');
  }

  catalog(): Promise<ApiResult<PortalCatalog>> {
    return this.call('GET', 'catalog');
  }

  course(id: string): Promise<ApiResult<PortalCourseDetail>> {
    return this.call('GET', `courses/${id}`);
  }

  lesson(id: string): Promise<ApiResult<PortalLessonDetail>> {
    return this.call('GET', `lessons/${id}${this.options.nativeHls === true ? '?hls=native' : ''}`);
  }

  /** A progress call of the player (every 30 s of playback, pause, end). */
  progress(id: string, body: PortalProgressInput): Promise<ApiResult<PortalProgressState>> {
    return this.call('POST', `lessons/${id}/progress`, body);
  }

  /**
   * The last progress call of a page that goes away (hidden, closed, left):
   * `keepalive` lets it finish after the page; `sendBeacon` cannot send the
   * CSRF header. Nobody reads the answer.
   */
  progressOnLeave(id: string, body: PortalProgressInput): void {
    void fetch(`${this.base}/portal/api/lessons/${id}/progress`, {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', [PORTAL_CSRF_HEADER]: '1' },
      body: JSON.stringify(body),
    }).catch(() => undefined);
  }

  /** "Mark as completed" and its undo. */
  complete(id: string, completed: boolean): Promise<ApiResult<PortalProgressState>> {
    return this.call('POST', `lessons/${id}/complete`, { completed });
  }

  requestLink(email: string, turnstile: string | null): Promise<ApiResult<{ ok: true }>> {
    return this.call('POST', 'auth/link', { email, ...(turnstile ? { turnstile } : {}) });
  }

  consumeLink(token: string): Promise<ApiResult<{ ok: true }>> {
    return this.call('POST', 'auth/consume', { token });
  }

  passwordSignIn(
    email: string,
    password: string,
    turnstile: string | null,
  ): Promise<ApiResult<{ ok: true }>> {
    return this.call('POST', 'auth/password', {
      email,
      password,
      ...(turnstile ? { turnstile } : {}),
    });
  }

  signOut(): Promise<ApiResult<{ ok: true }>> {
    return this.call('POST', 'auth/logout');
  }

  setLocale(locale: Locale | null): Promise<ApiResult<{ locale: Locale | null }>> {
    return this.call('PATCH', 'me', { locale });
  }

  setPassword(password: string, current: string | null): Promise<ApiResult<{ ok: true }>> {
    return this.call('PUT', 'me/password', {
      password,
      ...(current === null ? {} : { current }),
    });
  }
}
