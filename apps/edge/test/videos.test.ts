import {
  defaultVideoDefinition,
  publicVideoDefinition,
  type VideoDelivery,
  type VideoPublicConfig,
} from '@amable/api-types';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { videoEdgeRoutes } from '../src/video/routes';
import { signedQuery, validQuery, VIDEO_SIGNATURE_TTL_S } from '../src/video/sign';

const EMBED = 'V1M6MsP5rgC3o9USVhxQ2';
const JOB = '01JGZ0000000000000000000J1';
const OLD_JOB = '01JGZ0000000000000000000J0';
const SOURCE = '01JGZ0000000000000000000S1';
const EDGE = 'https://edge.example';
const SECRET = 'a-secret-of-the-installation-long-enough';

const source = { id: SOURCE, jobId: JOB, durationS: 90, width: 1280, height: 720, poster: true };

function delivery(overrides: Partial<VideoDelivery> = {}): VideoDelivery {
  return {
    tenantId: 't_1',
    embedId: EMBED,
    name: 'Launch <b>',
    version: 3,
    source,
    previous: [],
    definition: publicVideoDefinition(defaultVideoDefinition()),
    captions: [{ locale: 'it', label: 'Italiano' }],
    allowedDomains: [],
    ownDomains: [],
    expiry: { at: null, mode: 'message', text: '', url: '' },
    ...overrides,
  };
}

const PLAYLIST = '#EXTM3U\n#EXTINF:6,\n720p_00000.ts\n#EXT-X-ENDLIST';

/** Edge with a core that answers `video`, and the files of one version in R2. */
function edge(video: VideoDelivery | null) {
  const calls: Array<{ op: string; input: Record<string, unknown> }> = [];
  const asked: string[] = [];
  const files = new Map([
    [`tenants/t_1/videos/${SOURCE}/hls/${JOB}/master.m3u8`, PLAYLIST],
    [`tenants/t_1/videos/${SOURCE}/hls/${JOB}/720p_00000.ts`, 'SEGMENT'],
    [`tenants/t_1/videos/${SOURCE}/hls/${JOB}/poster.jpg`, 'JPEG'],
    [`tenants/t_1/videos/OLD/hls/${OLD_JOB}/720p_00000.ts`, 'OLD SEGMENT'],
  ]);
  const env = {
    ENVIRONMENT: 'production',
    EDGE_GATEWAY_SECRET: SECRET,
    FILES: {
      head: async (key: string) => {
        const body = files.get(key);
        return body === undefined ? null : { size: body.length };
      },
      get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
        asked.push(key);
        const body = files.get(key);
        if (body === undefined) return null;
        const range = options?.range;
        const part =
          range === undefined ? body : body.slice(range.offset, range.offset + range.length);
        return { body: new Response(part).body, size: body.length, httpEtag: '"x"' };
      },
    } as unknown as R2Bucket,
    CORE: {
      fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
        const call = JSON.parse(String(init?.body)) as (typeof calls)[number];
        calls.push(call);
        if (call.op === 'videos.delivery' && video === null) {
          return Response.json(
            { ok: false, error: { code: 'not_found', status: 404, message: 'nope' } },
            { status: 404 },
          );
        }
        const value =
          call.op === 'videos.delivery'
            ? video
            : call.op === 'videos.caption'
              ? { vtt: 'WEBVTT\n\n00:00.000 --> 00:01.000\nCiao' }
              : { ok: true };
        return Response.json({
          ok: true,
          tenant: { id: 't_1', slug: 'acme', name: 'Acme' },
          value,
        });
      },
    } as unknown as Fetcher,
  } as unknown as Env;
  return {
    calls,
    asked,
    request: (path: string, init: RequestInit = {}) =>
      videoEdgeRoutes.request(new URL(path, EDGE).href, init, env),
  };
}

const base = `/vd/acme/${EMBED}`;
const from = (origin: string) => ({ headers: { origin } });
const configOf = async (response: Response) => (await response.json()) as VideoPublicConfig;

describe('signed addresses', () => {
  const facts = { tenantId: 't_1', embedId: EMBED, scope: JOB };
  const now = Date.UTC(2027, 0, 2);

  it('opens only its own version, until it ends', async () => {
    const { query, exp } = await signedQuery(SECRET, facts, now);
    const params = new URLSearchParams(query);
    expect(exp).toBe(now / 1000 + VIDEO_SIGNATURE_TTL_S);
    expect(await validQuery(SECRET, facts, params, now)).toBe(true);
    expect(await validQuery(SECRET, facts, params, exp * 1000 + 1000)).toBe(false);
    for (const other of [
      { ...facts, tenantId: 't_2' },
      { ...facts, embedId: 'V1otherotherotherxxxx' },
      { ...facts, scope: OLD_JOB },
      { ...facts, scope: 'page' },
    ]) {
      expect(await validQuery(SECRET, other, params, now)).toBe(false);
    }
    expect(await validQuery('another secret', facts, params, now)).toBe(false);
  });

  it('refuses a moved deadline and broken values', async () => {
    const { query, exp } = await signedQuery(SECRET, facts, now);
    const sig = new URLSearchParams(query).get('s') ?? '';
    for (const broken of [
      `e=${String(exp + 60)}&s=${sig}`,
      `e=${String(exp)}`,
      `e=abc&s=${sig}`,
      '',
    ]) {
      expect(await validQuery(SECRET, facts, new URLSearchParams(broken), now)).toBe(false);
    }
  });
});

describe('scripts', () => {
  it('serves the player and its engine to any website', async () => {
    const { request } = edge(null);
    for (const [path, mark] of [
      ['/video.js', 'data-amable-video'],
      ['/video-hls.js', 'amableVideoHls'],
    ] as const) {
      const response = await request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      expect(await response.text()).toContain(mark);
    }
  });
});

describe('config', () => {
  it('gives an open video without signatures', async () => {
    const { request } = edge(delivery());
    const response = await request(`${base}/config`);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await configOf(response)).toMatchObject({
      state: 'ready',
      tenant: 'acme',
      source_id: SOURCE,
      playlist: `${base}/hls/${JOB}/master.m3u8`,
      poster: `${base}/poster.jpg?v=${SOURCE}`,
      captions: [{ locale: 'it', label: 'Italiano', src: `${base}/captions/it.vtt?v=3` }],
      renew_at: null,
    });
  });

  it('answers 404 to an unknown video and to addresses that are not one', async () => {
    const { request, calls } = edge(null);
    expect((await request(`${base}/config`)).status).toBe(404);
    const before = calls.length;
    expect((await request('/vd/acme/..%2f..%2fx/config')).status).toBe(404);
    expect((await request(`/vd/AC%20ME/${EMBED}/config`)).status).toBe(404);
    expect(calls).toHaveLength(before);
  });

  it('says when it is being prepared and when it is over, without any address', async () => {
    const waiting = await configOf(
      await edge(delivery({ source: null })).request(`${base}/config`),
    );
    expect(waiting).toEqual({ state: 'processing', embed_id: EMBED });
    const over = edge(
      delivery({
        expiry: { at: Date.now() - 1, mode: 'redirect', text: 'Over', url: 'https://x.example/' },
      }),
    );
    expect(await configOf(await over.request(`${base}/config`))).toEqual({
      state: 'expired',
      embed_id: EMBED,
      mode: 'redirect',
      text: 'Over',
      url: 'https://x.example/',
    });
    for (const file of [`hls/${JOB}/master.m3u8`, 'captions/it.vtt']) {
      expect((await over.request(`${base}/${file}`)).status).toBe(410);
    }
  });
});

describe('files', () => {
  it('serves the version online, whole and in parts', async () => {
    const { request, asked } = edge(delivery());
    const playlist = await request(`${base}/hls/${JOB}/master.m3u8`);
    expect(await playlist.text()).toBe(PLAYLIST);
    expect(playlist.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(playlist.headers.get('cache-control')).toContain('public');
    const segment = await request(`${base}/hls/${JOB}/720p_00000.ts`);
    expect(await segment.text()).toBe('SEGMENT');
    const part = await request(`${base}/hls/${JOB}/720p_00000.ts`, {
      headers: { range: 'bytes=1-3' },
    });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 1-3/7');
    expect(part.headers.get('access-control-allow-origin')).toBe('*');
    expect(await part.text()).toBe('EGM');
    expect(asked.every((key) => key.startsWith('tenants/t_1/videos/'))).toBe(true);
  });

  it('never serves another version, the upload or other files', async () => {
    const { request, asked } = edge(delivery());
    for (const path of [
      `hls/${OLD_JOB}/720p_00000.ts`,
      `hls/${JOB}/source.mp4`,
      `hls/${JOB}/..%2F..%2Fsource`,
      `hls/${JOB}/720p_00009.ts`,
      `hls/not-a-job/720p_00000.ts`,
    ]) {
      expect((await request(`${base}/${path}`)).status).toBe(404);
    }
    expect(asked).toEqual([`tenants/t_1/videos/${SOURCE}/hls/${JOB}/720p_00009.ts`]);
  });

  it('keeps the version just replaced for who was watching it, for its time only', async () => {
    const old = { ...source, id: 'OLD', jobId: OLD_JOB };
    const path = `${base}/hls/${OLD_JOB}/720p_00000.ts`;
    const still = edge(delivery({ previous: [{ ...old, until: Date.now() + 1000 }] }));
    expect(await (await still.request(path)).text()).toBe('OLD SEGMENT');
    const gone = edge(delivery({ previous: [{ ...old, until: Date.now() - 1 }] }));
    expect((await gone.request(path)).status).toBe(404);
  });

  it('has one address for the image: ours, or the one chosen', async () => {
    const { request } = edge(delivery());
    const image = await request(`${base}/poster.jpg`);
    expect(await image.text()).toBe('JPEG');
    expect(image.headers.get('cache-control')).toBe('public, max-age=300');
    const fixed = await request(`${base}/poster.jpg?v=${SOURCE}`);
    expect(fixed.headers.get('cache-control')).toContain('immutable');
    const definition = {
      ...publicVideoDefinition(defaultVideoDefinition()),
      poster_url: 'https://media.example/cover.png',
    };
    const chosen = await edge(delivery({ definition })).request(`${base}/poster.jpg`);
    expect(chosen.status).toBe(302);
    expect(chosen.headers.get('location')).toBe('https://media.example/cover.png');
  });

  it('serves the captions of the video only', async () => {
    const { request, calls } = edge(delivery());
    const file = await request(`${base}/captions/it.vtt?v=3`);
    expect(file.headers.get('content-type')).toContain('text/vtt');
    expect(await file.text()).toContain('Ciao');
    expect((await request(`${base}/captions/en.vtt`)).status).toBe(404);
    expect(calls.filter((call) => call.op === 'videos.caption')).toHaveLength(1);
  });
});

describe('video limited to some websites', () => {
  const limited = () => edge(delivery({ allowedDomains: ['shop.example'] }));

  it('answers its websites and their subdomains, nobody else', async () => {
    const { request } = limited();
    for (const origin of ['https://shop.example', 'https://www.shop.example']) {
      expect((await request(`${base}/config`, from(origin))).status).toBe(200);
    }
    for (const init of [
      {},
      from('https://evil.example'),
      from('https://notshop.example'),
      from('https://shop.example.evil.example'),
      from('null'),
      { headers: { referer: 'https://evil.example/shop.example' } },
    ]) {
      const response = await request(`${base}/config`, init);
      expect(response.status).toBe(403);
      // Readable by the page: the player says why.
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
    }
  });

  it('opens its files only with the signature given to the website', async () => {
    const { request } = limited();
    const config = await configOf(await request(`${base}/config`, from('https://shop.example')));
    if (config.state !== 'ready') throw new Error('not ready');
    expect(config.renew_at).toBeGreaterThan(Date.now() + 3 * 3600_000);
    const playlist = await request(config.playlist);
    expect(playlist.headers.get('cache-control')).toBe('no-store');
    const line = (await playlist.text()).split('\n')[2] ?? '';
    expect(line).toMatch(/^720p_00000\.ts\?e=\d+&s=[\w-]{43}$/);
    const segment = await request(`${base}/hls/${JOB}/${line}`);
    expect(await segment.text()).toBe('SEGMENT');
    expect(segment.headers.get('cache-control')).toContain('private');
    for (const query of ['', `?${line.split('?')[1]?.replace('e=1', 'e=2') ?? ''}`]) {
      for (const file of ['master.m3u8', '720p_00000.ts']) {
        const refused = await request(
          `${base}/hls/${JOB}/${file}${query}`,
          from('https://shop.example'),
        );
        expect(refused.status).toBe(403);
      }
    }
    expect((await request(`${base}/captions/it.vtt`)).status).toBe(403);
  });

  it('shows our page only in a frame of its websites, and its requests only with the page signature', async () => {
    const { request } = limited();
    expect((await request(base)).status).toBe(403);
    expect((await request(base, { headers: { referer: 'https://evil.example/' } })).status).toBe(
      403,
    );
    const page = await request(base, { headers: { referer: 'https://www.shop.example/' } });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain(
      'frame-ancestors https://shop.example https://*.shop.example http://shop.example http://*.shop.example',
    );
    const html = await page.text();
    expect(html).toContain('data-amable-host="www.shop.example"');
    const query = /data-amable-hosted="([^"]+)"/.exec(html)?.[1]?.replace('&amp;', '&') ?? '';
    const ours = { headers: { origin: EDGE, referer: `${EDGE}${base}` } };
    expect((await request(`${base}/config?${query}`, ours)).status).toBe(200);
    expect((await request(`${base}/config`, ours)).status).toBe(403);
  });

  it('allows the landing pages of its own workspace on our address, not the ones of others', async () => {
    const { request } = limited();
    const page = (path: string) => ({ headers: { origin: EDGE, referer: `${EDGE}${path}` } });
    expect((await request(`${base}/config`, page('/p/acme/offer'))).status).toBe(200);
    expect((await request(`${base}/config`, page('/p/other/offer'))).status).toBe(403);
    // No referrer: we cannot tell whose page it is.
    expect((await request(`${base}/config`, from(EDGE))).status).toBe(403);
  });

  it('allows the domains of its own workspace, not the ones connected by others', async () => {
    const at = (origin: string, path = '/offer') => ({
      headers: { origin, referer: `${origin}${path}` },
    });
    const { request } = edge(
      delivery({ allowedDomains: ['shop.example'], ownDomains: ['promo.acme.example'] }),
    );
    // The page and the player are on the same host: every connected domain reaches the same worker.
    const config = (origin: string, path?: string) =>
      request(`${origin}${base}/config`, at(origin, path));
    expect((await config('https://promo.acme.example')).status).toBe(200);
    expect((await config('https://promo.other.example')).status).toBe(403);
    expect((await config('https://promo.acme.example', '/p/other/offer')).status).toBe(403);
    // Embed code of our address pasted in a page of the workspace.
    expect((await request(`${base}/config`, from('https://promo.acme.example'))).status).toBe(200);
  });
});

describe('hosted page', () => {
  it('escapes the name and lets any website frame an open video', async () => {
    const page = await edge(delivery()).request(base);
    const html = await page.text();
    expect(html).toContain('<title>Launch &lt;b&gt;</title>');
    expect(html).toContain('data-amable-hosted=""');
    expect(page.headers.get('content-security-policy')).not.toContain('frame-ancestors');
    expect(page.headers.get('x-frame-options')).toBeNull();
  });
});

describe('viewing events', () => {
  const body = {
    v: 1,
    id: 'a'.repeat(32),
    viewer: 'b'.repeat(32),
    returning: false,
    source: SOURCE,
    device: 'desktop',
    events: [{ t: 'load' }],
  };
  const send = (value: unknown, headers: Record<string, string> = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8', ...headers },
    body: typeof value === 'string' ? value : JSON.stringify(value),
  });

  it('passes them on with the website, never the address of the page', async () => {
    const { request, calls } = edge(delivery());
    const response = await request(
      `${base}/events`,
      send(body, {
        origin: 'https://www.shop.example',
        referer: 'https://www.shop.example/?em=a@b.it',
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const track = calls.find((call) => call.op === 'videos.track');
    expect(track?.input).toEqual({ embedId: EMBED, host: 'shop.example', body });
  });

  it('takes the website around our page from the page, and only there', async () => {
    const { request, calls } = edge(delivery());
    await request(`${base}/events?h=www.shop.example`, send(body, { origin: EDGE }));
    await request(`${base}/events?h=shop.example`, send(body, { origin: 'https://real.example' }));
    const hosts = calls.filter((call) => call.op === 'videos.track').map((call) => call.input.host);
    expect(hosts).toEqual(['shop.example', 'real.example']);
  });

  it('refuses what is too large, not JSON or not an event', async () => {
    const { request, calls } = edge(delivery());
    expect((await request(`${base}/events`, send('x'.repeat(17_000)))).status).toBe(413);
    expect((await request(`${base}/events`, send('{'))).status).toBe(400);
    expect((await request(`${base}/events`, send({ ...body, extra: 1 }))).status).toBe(400);
    expect(
      (await request(`${base}/events`, send({ ...body, events: [{ t: 'moment' }] }))).status,
    ).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('refuses the websites that cannot show the video', async () => {
    const { request, calls } = edge(delivery({ allowedDomains: ['shop.example'] }));
    const response = await request(
      `${base}/events`,
      send(body, { origin: 'https://evil.example' }),
    );
    expect(response.status).toBe(403);
    expect(calls.some((call) => call.op === 'videos.track')).toBe(false);
  });
});
