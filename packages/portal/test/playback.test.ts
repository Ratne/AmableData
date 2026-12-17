// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PortalApi } from '../src/app/api';
import { browserPlaybackMode } from '../src/app/Player';
import { nativeRenewalDue, VIDEO_URL_REFRESH_S } from '../src/app/quality';

/**
 * Old iPhones (iOS < 17.1: no Media Source, no Managed Media Source, native
 * HLS) get video URLs not bound to the cookie (spec §4.7, L1): the detection
 * runs the bundled hls.js check on what the browser exposes.
 */

const video = (m3u8: CanPlayTypeResult) => ({
  canPlayType: (type: string): CanPlayTypeResult =>
    type === 'application/vnd.apple.mpegurl' ? m3u8 : '',
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('native HLS detection', () => {
  it('plays natively without Media Source when the browser knows HLS', () => {
    expect('MediaSource' in window).toBe(false);
    expect(browserPlaybackMode(video('maybe'))).toBe('native');
    expect(browserPlaybackMode(video(''))).toBe('none');
  });

  it('keeps the bundled player with Media Source or Managed Media Source, even with native HLS', () => {
    vi.stubGlobal('MediaSource', { isTypeSupported: () => true });
    expect(browserPlaybackMode(video('maybe'))).toBe('mse');
    vi.unstubAllGlobals();
    vi.stubGlobal('ManagedMediaSource', { isTypeSupported: () => true });
    expect(browserPlaybackMode(video('maybe'))).toBe('mse');
    // A Media Source that plays none of the codecs: the browser's own player where it has one.
    vi.unstubAllGlobals();
    vi.stubGlobal('MediaSource', { isTypeSupported: () => false });
    expect(browserPlaybackMode(video('probably'))).toBe('native');
  });
});

describe('fallback video URLs', () => {
  it('asks the lesson for them only from a native player', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      urls.push(url);
      return Promise.resolve(Response.json({ ok: true }));
    });
    const native = new PortalApi('/_portal/acme', { nativeHls: true });
    await native.lesson('L1');
    await native.course('C1');
    await native.me();
    await new PortalApi('').lesson('L2');
    await new PortalApi('', { nativeHls: false }).lesson('L3');
    expect(urls).toEqual([
      '/_portal/acme/portal/api/lessons/L1?hls=native',
      '/_portal/acme/portal/api/courses/C1',
      '/_portal/acme/portal/api/me',
      '/portal/api/lessons/L2',
      '/portal/api/lessons/L3',
    ]);
  });

  it('renews them after an error of the native player once they ran out, at most once a minute', () => {
    const expires = 10_000;
    expect(nativeRenewalDue(expires, expires - VIDEO_URL_REFRESH_S - 1, 0)).toBe(false);
    expect(nativeRenewalDue(expires, expires + 5, 0)).toBe(true);
    expect(nativeRenewalDue(expires, expires + 5, expires - 30)).toBe(false);
    expect(nativeRenewalDue(expires, expires + 5, expires + 5 - VIDEO_URL_REFRESH_S)).toBe(true);
  });
});
