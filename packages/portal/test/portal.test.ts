import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  PORTAL_PAGE_RE,
  PORTAL_STRINGS,
  signVideoUrl,
  verifyVideoUrl,
  videoQuery,
  videoSignedMessage,
  VIDEO_URL_NATIVE_TTL_S,
  VIDEO_URL_TTL_S,
} from '../src/index';
import { STYLES } from '../src/app/styles';
import { buildBundle, renderModule } from '../scripts/build.mjs';

const ID = '01JZ0000000000000000000000';
const JOB = '01JZ0000000000000000000001';
const SESSION = createHash('sha256').update('session-token').digest('hex');
const NOW = 1_800_000_000;
const facts = { tenantId: 't_1', videoId: ID, jobId: JOB, exp: NOW + 600, sessionHash: SESSION };

describe('portal strings', () => {
  it('has every key in every language', () => {
    for (const locale of ['it', 'es'] as const) {
      expect(Object.keys(PORTAL_STRINGS[locale]).sort()).toEqual(
        Object.keys(PORTAL_STRINGS.en).sort(),
      );
    }
  });
});

describe('portal pages', () => {
  it('lists the SPA paths only', () => {
    for (const path of ['/', '/accesso', '/profilo', `/corsi/${ID}`, `/lezioni/${ID}`]) {
      expect(PORTAL_PAGE_RE.test(path), path).toBe(true);
    }
    for (const path of ['/p/demo/x', '/f/x', '/accesso/', `/corsi/${ID}/x`, '/corsi/abc', '/e']) {
      expect(PORTAL_PAGE_RE.test(path), path).toBe(false);
    }
  });
});

describe('signed video URLs', () => {
  it('signs the spec message with the derived key', async () => {
    const key = createHmac('sha256', 'secret').update('amable/video-url/v1').digest();
    const expected = createHmac('sha256', key)
      .update(`v1|t_1|${ID}|hls/${JOB}|${String(NOW + 600)}|${SESSION}`)
      .digest('base64url');
    expect(videoSignedMessage(facts)).toBe(
      `v1|t_1|${ID}|hls/${JOB}|${String(NOW + 600)}|${SESSION}`,
    );
    expect(await signVideoUrl('secret', facts)).toBe(expected);
  });

  it('accepts only the same facts, secret and a live expiry within the TTL', async () => {
    const sig = await signVideoUrl('secret', facts);
    expect(await verifyVideoUrl('secret', facts, sig, NOW)).toBe(true);
    expect(await verifyVideoUrl('other', facts, sig, NOW)).toBe(false);
    for (const change of [
      { tenantId: 't_2' },
      { videoId: '01JZ0000000000000000000009' },
      { jobId: '01JZ0000000000000000000009' },
      { sessionHash: createHash('sha256').update('other').digest('hex') },
      { exp: NOW + 601 },
    ]) {
      expect(await verifyVideoUrl('secret', { ...facts, ...change }, sig, NOW)).toBe(false);
    }
    expect(await verifyVideoUrl('secret', facts, sig, NOW + 601)).toBe(false);
    const far = { ...facts, exp: NOW + VIDEO_URL_TTL_S + 61 };
    expect(await verifyVideoUrl('secret', far, await signVideoUrl('secret', far), NOW)).toBe(false);
    const edge = { ...facts, exp: NOW + VIDEO_URL_TTL_S + 60 };
    expect(await verifyVideoUrl('secret', edge, await signVideoUrl('secret', edge), NOW)).toBe(
      true,
    );
    const forged = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
    expect(await verifyVideoUrl('secret', facts, forged, NOW)).toBe(false);
  });

  it('signs the fallback of the native players (v1n) without the session, for 1 hour at most', async () => {
    const native = { ...facts, sessionHash: null };
    const message = `v1n|t_1|${ID}|hls/${JOB}|${String(NOW + 600)}`;
    expect(videoSignedMessage(native)).toBe(message);
    const key = createHmac('sha256', 'secret').update('amable/video-url/v1').digest();
    const sig = await signVideoUrl('secret', native);
    expect(sig).toBe(createHmac('sha256', key).update(message).digest('base64url'));
    expect(videoQuery(JOB, NOW + 600, sig, true)).toBe(
      `p=${JOB}&e=${String(NOW + 600)}&n=1&s=${sig}`,
    );
    expect(videoQuery(JOB, NOW + 600, sig)).toBe(`p=${JOB}&e=${String(NOW + 600)}&s=${sig}`);

    expect(await verifyVideoUrl('secret', native, sig, NOW)).toBe(true);
    for (const change of [
      { tenantId: 't_2' },
      { videoId: '01JZ0000000000000000000009' },
      { jobId: '01JZ0000000000000000000009' },
      { exp: NOW + 601 },
    ]) {
      expect(await verifyVideoUrl('secret', { ...native, ...change }, sig, NOW)).toBe(false);
    }
    // Expired; further than 1 hour (+ skew) away, even when signed so.
    expect(await verifyVideoUrl('secret', native, sig, NOW + 601)).toBe(false);
    const far = { ...native, exp: NOW + VIDEO_URL_NATIVE_TTL_S + 61 };
    expect(await verifyVideoUrl('secret', far, await signVideoUrl('secret', far), NOW)).toBe(false);
    const limit = { ...native, exp: NOW + VIDEO_URL_NATIVE_TTL_S + 60 };
    expect(await verifyVideoUrl('secret', limit, await signVideoUrl('secret', limit), NOW)).toBe(
      true,
    );
    // A cookie URL valid for 2 hours is not a fallback one, and the other way round.
    const cookieSig = await signVideoUrl('secret', facts);
    expect(await verifyVideoUrl('secret', native, cookieSig, NOW)).toBe(false);
    expect(await verifyVideoUrl('secret', facts, sig, NOW)).toBe(false);
    const forged = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
    expect(await verifyVideoUrl('secret', native, forged, NOW)).toBe(false);
  });
});

describe('portal app bundle', () => {
  it('is committed up to date and small', async () => {
    const bundle = await buildBundle();
    const generated = readFileSync(join(import.meta.dirname, '../generated/bundle.ts'), 'utf8');
    expect(generated).toBe(renderModule(bundle));
    // The video player library is inside (never from a CDN): most of the size.
    expect(bundle.length).toBeLessThan(480_000);
    expect(gzipSync(bundle).length).toBeLessThan(150_000);
    expect(bundle).toContain('amable-portal-config');
  });

  it('runs under the page CSP and strips the link token before anything else', async () => {
    const bundle = await buildBundle();
    for (const unsafe of ['eval(', 'new Function', 'new Worker(', 'document.write']) {
      expect(bundle, unsafe).not.toContain(unsafe);
    }
    const strip = bundle.indexOf('history.replaceState(null,"",location.pathname+location.search)');
    expect(strip).toBeGreaterThan(-1);
    expect(strip).toBeLessThan(bundle.indexOf('MediaSource'));
    expect(strip).toBeLessThan(bundle.indexOf('challenges.cloudflare.com'));
  });

  it('runs on the Safari of iOS 15 and 16 (native HLS fallback, spec §4.7)', async () => {
    const bundle = await buildBundle();
    // Regex syntax and APIs those versions lack: the page would stay blank or break.
    for (const missing of [
      '(?<=',
      '(?<!',
      'structuredClone(',
      'Object.hasOwn(',
      '.at(',
      '.findLast(',
      '.findLastIndex(',
      '.toSorted(',
      '.toReversed(',
      '.toSpliced(',
      'AbortSignal.timeout(',
      'AbortSignal.any(',
      'Object.groupBy(',
      'Promise.withResolvers(',
      '.showModal(',
      'requestIdleCallback(',
    ]) {
      expect(bundle, missing).not.toContain(missing);
    }
    for (const missing of [
      ':has(',
      'dvh',
      'svh',
      'lvh',
      'color-mix(',
      '@container',
      '@layer',
      'inset:',
    ]) {
      expect(STYLES, missing).not.toContain(missing);
    }
    // `overflow-wrap:anywhere` came with Safari 15.4: `word-break:break-word` covers the older ones.
    const anywhere = STYLES.match(/overflow-wrap:anywhere/g) ?? [];
    expect(anywhere.length).toBeGreaterThan(0);
    expect(STYLES.match(/word-break:break-word;overflow-wrap:anywhere/g)).toHaveLength(
      anywhere.length,
    );
    // Inline styles too (the profile address).
    const inline = bundle.match(/overflowWrap:"anywhere"/g) ?? [];
    expect(bundle.match(/wordBreak:"break-word",overflowWrap:"anywhere"/g) ?? []).toHaveLength(
      inline.length,
    );
  });
});
