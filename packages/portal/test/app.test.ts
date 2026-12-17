import { describe, expect, it } from 'vitest';
import { PORTAL_PAGE_RE, PORTAL_STRINGS, type PortalTrack } from '../src/index';
import { detailOf, failureKind, videoChanged, type ApiFailure } from '../src/app/api';
import {
  contrastRatio,
  DEFAULT_PRIMARY,
  formatBytes,
  formatDuration,
  lessonCount,
  themeColors,
} from '../src/app/format';
import { chapterTrack, localeChoice, uiLocale } from '../src/app/locale';
import {
  playbackMode,
  qualityLevels,
  qualityOptions,
  signedQuery,
  VIDEO_URL_REFRESH_S,
  videoUrlsExpiring,
  withSignedQuery,
} from '../src/app/quality';
import {
  linkTokenOf,
  needsSession,
  parseRoute,
  routePath,
  type PortalRoute,
} from '../src/app/router';

const ID = '01JZ0000000000000000000000';
const TOKEN = 'A'.repeat(42) + '_';

describe('portal app router', () => {
  it('maps every page path to its route and back, with and without the dev base', () => {
    const routes: PortalRoute[] = [
      { name: 'catalog' },
      { name: 'signIn' },
      { name: 'profile' },
      { name: 'course', id: ID },
      { name: 'lesson', id: ID },
    ];
    for (const base of ['', '/_portal/demo']) {
      for (const route of routes) {
        const path = routePath(route, base);
        expect(parseRoute(path, base), path).toEqual(route);
        // The edge answers every path the app makes with the app itself.
        expect(PORTAL_PAGE_RE.test(path.slice(base.length)), path).toBe(true);
      }
    }
    expect(parseRoute('/_portal/demo', '/_portal/demo')).toEqual({ name: 'catalog' });
  });

  it('treats unknown paths and paths outside the base as not found', () => {
    for (const [path, base] of [
      ['/corsi/abc', ''],
      [`/corsi/${ID}/x`, ''],
      ['/accesso/', ''],
      ['/p/demo/x', ''],
      ['/accesso', '/_portal/demo'],
      ['/_portal/demox/accesso', '/_portal/demo'],
      [`/lezioni/${ID.toLowerCase()}`, ''],
    ] as const) {
      expect(parseRoute(path, base), `${base}${path}`).toEqual({ name: 'notFound' });
    }
  });

  it('asks for a session on every page but the sign-in and not-found ones', () => {
    expect(needsSession({ name: 'signIn' })).toBe(false);
    expect(needsSession({ name: 'notFound' })).toBe(false);
    for (const name of ['catalog', 'profile'] as const) expect(needsSession({ name })).toBe(true);
    expect(needsSession({ name: 'lesson', id: ID })).toBe(true);
  });

  it('reads the magic link token only from an exact #token= hash', () => {
    expect(linkTokenOf(`#token=${TOKEN}`)).toBe(TOKEN);
    for (const hash of [
      '',
      '#token=short',
      `#token=${TOKEN}x`,
      `#x=1&token=${TOKEN}`,
      `#token=${TOKEN.slice(1)}=`,
    ]) {
      expect(linkTokenOf(hash), hash).toBeNull();
    }
  });
});

describe('portal app language', () => {
  const config = { locale: 'it' as const, locales: ['en', 'it', 'es'] as const };

  it('follows the student once signed in, the page language before', () => {
    expect(uiLocale(config, null)).toBe('it');
    expect(uiLocale(config, { locale: 'es' })).toBe('es');
  });

  it('never picks a language the portal does not offer', () => {
    expect(uiLocale({ locale: 'it', locales: ['it', 'en'] }, { locale: 'es' })).toBe('it');
    expect(uiLocale({ locale: 'es', locales: ['en'] }, null)).toBe('en');
  });

  it('turns the "automatic" menu value into null', () => {
    expect(localeChoice('')).toBeNull();
    expect(localeChoice('de')).toBeNull();
    expect(localeChoice('es')).toBe('es');
  });

  it('picks the chapters in the student language, else the first chapters track', () => {
    const track = (id: string, kind: PortalTrack['kind'], locale: PortalTrack['locale']) => ({
      id,
      kind,
      locale,
      url: `/portal/api/files/${id}`,
    });
    const tracks = [
      track('s-it', 'subtitles', 'it'),
      track('c-en', 'chapters', 'en'),
      track('c-it', 'chapters', 'it'),
    ];
    expect(chapterTrack(tracks, 'it')?.id).toBe('c-it');
    expect(chapterTrack(tracks, 'es')?.id).toBe('c-en');
    expect(chapterTrack([tracks[0]!], 'it')).toBeNull();
  });
});

describe('portal player quality', () => {
  it('lists the rungs best first by short side, without empty levels', () => {
    expect(
      qualityLevels([
        { width: 854, height: 480 },
        { width: 1920, height: 1080 },
        { width: 0, height: 0 },
        { width: 720, height: 1280 },
      ]),
    ).toEqual([
      { index: 1, label: '1080p' },
      { index: 3, label: '720p' },
      { index: 0, label: '480p' },
    ]);
  });

  it('offers Auto first, naming the level playing now when known', () => {
    const levels = qualityLevels([
      { width: 1280, height: 720 },
      { width: 1920, height: 1080 },
    ]);
    const labels = { auto: 'Auto', autoNow: (q: string) => `Auto (${q})` };
    expect(qualityOptions(levels, null, labels)).toEqual([
      { value: '-1', label: 'Auto' },
      { value: '1', label: '1080p' },
      { value: '0', label: '720p' },
    ]);
    expect(qualityOptions(levels, 0, labels)[0]).toEqual({ value: '-1', label: 'Auto (720p)' });
    expect(qualityOptions(levels, 7, labels)[0]?.label).toBe('Auto');
  });

  it('plays with the bundled player whenever media source exists', () => {
    expect(playbackMode({ mse: true, nativeHls: true })).toBe('mse');
    expect(playbackMode({ mse: false, nativeHls: true })).toBe('native');
    expect(playbackMode({ mse: false, nativeHls: false })).toBe('none');
  });
});

describe('portal player signed URLs', () => {
  const master = `/_portal/demo/v/${ID}/master.m3u8?p=JOB&e=100&s=old`;

  it('renews before the URLs expire, not long before', () => {
    expect(videoUrlsExpiring(10_000, 10_000 - VIDEO_URL_REFRESH_S - 1)).toBe(false);
    expect(videoUrlsExpiring(10_000, 10_000 - VIDEO_URL_REFRESH_S)).toBe(true);
    expect(videoUrlsExpiring(10_000, 10_001)).toBe(true);
  });

  it('swaps the signed query of every player request for the newest one', () => {
    const fresh = signedQuery(`/_portal/demo/v/${ID}/master.m3u8?p=JOB&e=200&s=new`);
    expect(signedQuery(master)).toBe('?p=JOB&e=100&s=old');
    expect(signedQuery('/v/x/master.m3u8')).toBe('');
    expect(withSignedQuery(master, fresh)).toBe(
      `/_portal/demo/v/${ID}/master.m3u8?p=JOB&e=200&s=new`,
    );
    expect(
      withSignedQuery(`http://h/_portal/demo/v/${ID}/720p_00001.ts?p=JOB&e=100&s=old`, fresh),
    ).toBe(`http://h/_portal/demo/v/${ID}/720p_00001.ts?p=JOB&e=200&s=new`);
    expect(withSignedQuery(`/v/${ID}/poster.jpg`, fresh)).toBe(`/v/${ID}/poster.jpg${fresh}`);
  });
});

describe('portal app formatting', () => {
  it('formats video lengths', () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
    expect(formatDuration(-1)).toBeNull();
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65.4)).toBe('1:05');
    expect(formatDuration(754)).toBe('12:34');
    expect(formatDuration(3723)).toBe('1:02:03');
  });

  it('formats file sizes in the student number format', () => {
    expect(formatBytes(512, 'en')).toBe('512 B');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(1536, 'it')).toBe('1,5 KB');
    expect(formatBytes(5 * 1024 * 1024, 'es')).toBe('5 MB');
    expect(formatBytes(3 * 1024 ** 4, 'en')).toBe('3,072 GB');
  });

  it('counts lessons with the singular for one', () => {
    for (const locale of ['en', 'it', 'es'] as const) {
      const s = PORTAL_STRINGS[locale];
      expect(lessonCount(1, s)).toBe(s.lessonsOne);
      expect(lessonCount(3, s)).toBe(s.lessonsOther.replace('{count}', '3'));
      expect(lessonCount(0, s)).toContain('0');
    }
  });

  it('keeps button text and links readable on the workspace colour', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(themeColors(null).primary).toBe(DEFAULT_PRIMARY);
    expect(themeColors('#not-a-color').primary).toBe(DEFAULT_PRIMARY);
    const dark = themeColors('#1E3A8A');
    expect(dark).toEqual({ primary: '#1e3a8a', onPrimary: '#ffffff', accent: '#1e3a8a' });
    const light = themeColors('#ffd400');
    expect(light.onPrimary).toBe('#111827');
    expect(light.accent).toBe('#111827');
    for (const color of ['#2255aa', '#ffd400', '#10b981', '#ef4444', '#ffffff', '#000000']) {
      const theme = themeColors(color);
      expect(contrastRatio(theme.primary, theme.onPrimary), color).toBeGreaterThanOrEqual(
        4.5 * 0.9,
      );
      expect(contrastRatio(theme.accent, '#ffffff'), color).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('portal API failures', () => {
  const failure = (status: number, message = '', error = ''): ApiFailure => ({
    status,
    error,
    message,
    details: [],
  });

  it('maps answers to what the app shows', () => {
    expect(failureKind(failure(0))).toBe('network');
    expect(failureKind(failure(401, 'session_invalid'))).toBe('session');
    expect(failureKind(failure(403, 'no_access', 'forbidden'))).toBe('forbidden');
    expect(failureKind(failure(403, 'portal_disabled', 'forbidden'))).toBe('unavailable');
    expect(failureKind(failure(404))).toBe('notFound');
    expect(failureKind(failure(429))).toBe('rateLimited');
    expect(failureKind(failure(500))).toBe('server');
    expect(failureKind(failure(502))).toBe('server');
  });

  it('reads the reason of a field', () => {
    const policy = {
      ...failure(422),
      details: [{ path: 'password', message: 'password_breached' }],
    };
    expect(detailOf(policy, 'password')).toBe('password_breached');
    expect(detailOf(policy, 'email')).toBeNull();
  });

  it('tells a progress call refused because the lesson has another video now', () => {
    const changed = {
      ...failure(422),
      details: [{ path: 'video_id', message: 'not_current_video' }],
    };
    expect(videoChanged(changed)).toBe(true);
    expect(videoChanged({ ...failure(422), details: [{ path: 'position_s', message: 'x' }] })).toBe(
      false,
    );
    expect(videoChanged(failure(429))).toBe(false);
    expect(videoChanged(failure(0))).toBe(false);
  });
});

describe('portal strings', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it('fills every key in every language, with the same placeholders and no long dash', () => {
    const en = PORTAL_STRINGS.en;
    for (const locale of ['en', 'it', 'es'] as const) {
      const strings = PORTAL_STRINGS[locale];
      for (const key of Object.keys(en) as Array<keyof typeof en>) {
        const text = strings[key];
        expect(text.trim(), `${locale}.${key}`).not.toBe('');
        expect(text, `${locale}.${key}`).not.toContain('—');
        expect(placeholders(text), `${locale}.${key}`).toEqual(placeholders(en[key]));
      }
    }
  });
});
