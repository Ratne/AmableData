import { createHash } from 'node:crypto';
import { EDGE_GATEWAY_DEV_SECRET, type GatewayRequest } from '@amable/api-types';
import { signVideoUrl, VIDEO_URL_NATIVE_TTL_S, VIDEO_URL_TTL_S } from '@amable/portal';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { clearShortlinkCaches } from '../src/shortlinks/redirect';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const { app } = await import('../src/index');

/**
 * Student portal on the edge (spec §5.1-5.3, §4.7) with a fake core: host
 * isolation, fail-closed lookup, dev mirror, `index.html` headers, the API
 * relay (CSRF, session cookie) and the signed video route.
 */

const TENANT = { id: 't_acme', slug: 'acme', name: 'Acme Academy' };
const PORTAL = 'learn.acme.test';
const ORIGIN = `https://${PORTAL}`;
const VIDEO = '01JZ00000000000000000000V1';
const JOB = '01JZ00000000000000000000J1';
const SESSION = 'S'.repeat(43);
const OTHER_SESSION = 'O'.repeat(43);
const NEW_SESSION = 'N'.repeat(43);
const USED_LINK = 'U'.repeat(43);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

const CONFIG = {
  name: 'Learn </script><b>',
  welcome: null,
  color: '#112233',
  logo: false,
  locale: 'it',
  locales: ['en', 'it', 'es'],
  password_login: true,
  turnstile_sitekey: null,
};

interface Call {
  op: string;
  tenant: GatewayRequest['tenant'];
  input: Record<string, unknown>;
}

function fakeCore(hosts: Record<string, 'portal' | 'shortlink'>) {
  const calls: Call[] = [];
  let down = false;
  const fail = (status: number, code: string) =>
    Response.json({ ok: false, error: { code, status, message: code } }, { status });
  const fetch = async (_url: string, init?: RequestInit): Promise<Response> => {
    if (down) throw new Error('Network connection lost');
    const envelope = JSON.parse(String(init?.body)) as GatewayRequest;
    const call = {
      op: envelope.op,
      tenant: envelope.tenant,
      input: (envelope.input ?? {}) as Record<string, unknown>,
    };
    calls.push(call);
    const ok = (value: unknown) => Response.json({ ok: true, tenant: TENANT, value });
    switch (call.op) {
      case 'shortlinks.host': {
        if ('slug' in call.tenant)
          return call.tenant.slug === 'acme'
            ? ok({ kind: 'portal', domainId: null })
            : fail(404, 'not_found');
        // The core answers the `www.` of a connected domain with the domain.
        const hostname =
          call.tenant.host in hosts ? call.tenant.host : call.tenant.host.replace(/^www\./, '');
        const kind = hosts[hostname];
        return kind === undefined
          ? fail(404, 'not_found')
          : ok({ kind, domainId: `dom_${kind}`, hostname });
      }
      case 'portal.config':
        return ok(CONFIG);
      case 'portal.auth.consume':
        if ((call.input['body'] as { token?: string } | undefined)?.token === USED_LINK) {
          return Response.json(
            {
              ok: false,
              error: { code: 'unauthorized', status: 401, message: 'invalid or expired link' },
            },
            { status: 401 },
          );
        }
        return new Response(JSON.stringify({ ok: true, bound: true }), {
          headers: {
            'content-type': 'application/json',
            'x-amable-portal-session': NEW_SESSION,
            'x-amable-portal-session-expires': String(Date.now() + 30 * 86_400_000),
          },
        });
      case 'portal.me.get':
        return call.input['session'] === SESSION
          ? Response.json({ email: 'ada@example.test' })
          : Response.json(
              {
                ok: false,
                error: { code: 'unauthorized', status: 401, message: 'session_invalid' },
              },
              { status: 401 },
            );
      case 'portal.auth.logout':
        return Response.json({ ok: true });
      case 'pages.media':
        return new Response('img', { headers: { 'content-type': 'image/png' } });
      default:
        return fail(404, 'unknown_op');
    }
  };
  return { calls, fetch, setDown: (value: boolean) => (down = value) };
}

/** R2 with the HLS files of one video job; `ops` records every read of a tenant file. */
function videoBucket(files: Record<string, string>, ops: string[] = []) {
  const objects = new Map(
    Object.entries(files).map(([key, text]) => [key, new TextEncoder().encode(text)]),
  );
  return {
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      if (key.startsWith('tenants/')) ops.push(`get ${key.split('/').pop() ?? ''}`);
      const bytes = objects.get(key);
      if (bytes === undefined) return null;
      const r = options?.range;
      const slice = r === undefined ? bytes : bytes.slice(r.offset, r.offset + r.length);
      return {
        size: bytes.byteLength,
        body: new Response(slice).body,
        text: () => Promise.resolve(new TextDecoder().decode(slice)),
      };
    },
    async head(key: string) {
      if (key.startsWith('tenants/')) ops.push(`head ${key.split('/').pop() ?? ''}`);
      const bytes = objects.get(key);
      return bytes === undefined ? null : { key, size: bytes.byteLength };
    },
    async put() {},
    async list() {
      return { objects: [], truncated: false };
    },
  };
}

const HLS = `tenants/${TENANT.id}/courses/videos/${VIDEO}/hls/${JOB}`;

function setup(
  options: {
    env?: Partial<Env>;
    hosts?: Record<string, 'portal' | 'shortlink'>;
    files?: Record<string, string>;
  } = {},
) {
  const core = fakeCore(options.hosts ?? { [PORTAL]: 'portal', 'go.acme.test': 'shortlink' });
  const r2: string[] = [];
  const env = {
    ENVIRONMENT: 'dev',
    CORE: { fetch: core.fetch } as unknown as Fetcher,
    FILES: videoBucket(options.files ?? {}, r2) as unknown as R2Bucket,
    ...options.env,
  } as Env;
  const request = (url: string, init: RequestInit = {}) => app.request(url, init, env);
  return { core, env, request, r2 };
}

beforeEach(() => clearShortlinkCaches());

describe('portal host isolation', () => {
  it('answers only its own paths: every other edge route is a 404 on any method', async () => {
    const { core, request } = setup();
    const paths = [
      '/p/other/x',
      '/p/acme/x',
      '/f/acme/x',
      '/f/x',
      '/b/x',
      '/c/x',
      '/sign/x/y',
      '/r/x',
      '/e',
      '/forms.js',
      '/sign.js',
      '/checkout.js',
      '/sitemap.xml',
      '/robots.txt',
      '/accesso/',
      '/corsi/abc',
      '/portal/assets/other.js',
      '/m/other/01HZZZZZZZZZZZZZZZZZZZZZZZ.png',
      '/m/_fonts/s/x/1/a.woff2',
    ];
    for (const path of paths) {
      const res = await request(`${ORIGIN}${path}`);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('cache-control'), path).toBe('no-store');
    }
    for (const path of ['/e', '/f/acme/x', '/pb', '/']) {
      expect(
        (await request(`${ORIGIN}${path}`, { method: 'POST', body: '{}' })).status,
        `POST ${path}`,
      ).toBe(404);
    }
    // Only host lookups reached the core: no other module ran on the portal host.
    expect(new Set(core.calls.map((c) => c.op))).toEqual(new Set(['shortlinks.host']));
    expect(core.calls).toHaveLength(1);
  });

  it('serves /health, the bundle, its own media and the pages of the app', async () => {
    const { core, request } = setup();
    const health = await request(`${ORIGIN}/health`);
    expect(await health.json()).toEqual({ ok: true, worker: 'amable-edge' });
    const bundle = await request(`${ORIGIN}/portal/assets/app.js`);
    expect(bundle.status).toBe(200);
    expect(bundle.headers.get('content-type')).toContain('javascript');
    const media = await request(`${ORIGIN}/m/acme/01HZZZZZZZZZZZZZZZZZZZZZZZ.png`);
    expect(media.status).toBe(200);
    expect(await media.text()).toBe('img');
    for (const path of ['/', '/accesso', '/profilo', `/corsi/${VIDEO}`, `/lezioni/${VIDEO}`]) {
      const page = await request(`${ORIGIN}${path}`);
      expect(page.status, path).toBe(200);
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    }
    expect(
      core.calls
        .filter((c) => c.op === 'portal.config')
        .every((c) => 'host' in c.tenant && c.tenant.host === PORTAL),
    ).toBe(true);
  });

  it('sends the www. of a first-level portal domain to the domain, where the session lives', async () => {
    const { core, request } = setup({ hosts: { 'school.test': 'portal' } });
    for (const method of ['GET', 'POST']) {
      const res = await request('https://www.school.test/accesso?token=a%20b', { method });
      expect([res.status, res.headers.get('location')], method).toEqual([
        308,
        'https://school.test/accesso?token=a%20b',
      ]);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect(core.calls.some((c) => c.op.startsWith('portal.'))).toBe(false);
    expect((await request('https://school.test/accesso')).status).toBe(200);
  });

  it('serves nothing of the portal on shortlink and other hosts', async () => {
    const { core, request } = setup();
    for (const url of [
      'https://go.acme.test/portal/assets/app.js',
      'https://www.other.test/portal/api/me',
      'https://www.other.test/accesso',
      'https://www.other.test/v/x/master.m3u8',
    ]) {
      const res = await request(url);
      expect(res.status, url).toBe(404);
      expect(await res.text(), url).not.toContain('amable-portal');
    }
    expect(core.calls.some((c) => c.op.startsWith('portal.'))).toBe(false);
  });

  it('fails closed for every page route when the host lookup fails, without caching the failure', async () => {
    const { core, request } = setup();
    core.setDown(true);
    const pages: Array<[string, RequestInit?]> = [
      [`${ORIGIN}/`],
      [`${ORIGIN}/accesso`],
      [`${ORIGIN}/portal/api/me`],
      [`${ORIGIN}/portal/api/auth/link`, { method: 'POST', body: '{}' }],
      [`${ORIGIN}/portal/assets/app.js`],
      [`${ORIGIN}/v/${VIDEO}/master.m3u8?p=${JOB}&e=1&s=x`],
      [`${ORIGIN}/f/acme/x`],
      [`${ORIGIN}/f/acme/x`, { method: 'POST', body: '{}' }],
      [`${ORIGIN}/f/acme/x/config`],
      ['https://www.other.test/b/acme/call'],
      ['https://www.other.test/sign/acme/token'],
      ['https://www.other.test/c/acme/offer'],
      ['https://www.other.test/c/acme/ck1/config'],
      ['https://www.other.test/p/acme'],
      ['https://www.other.test/m/acme/01HZZZZZZZZZZZZZZZZZZZZZZZ.svg'],
      ['https://www.other.test/sitemap.xml'],
      ['https://www.other.test/robots.txt'],
      ['https://www.other.test/offerta/estate'],
      // A neutral tracking path without `site` is a landing page path for the catch-all.
      ['https://www.other.test/x7k2pq/ev'],
      // The preferences page and its form are pages; only the one-click POST is not.
      ['https://www.other.test/unsub/x'],
      ['https://www.other.test/unsub/x', { method: 'POST', body: 'tracking=off' }],
      ['https://www.other.test/e/server'],
      ['https://www.other.test/nowhere', { method: 'POST', body: '{}' }],
      ['https://go.acme.test/x'],
    ];
    for (const [url, init] of pages) {
      const res = await request(url, init);
      const label = `${init?.method ?? 'GET'} ${url}`;
      expect(res.status, label).toBe(503);
      expect(res.headers.get('cache-control'), label).toBe('no-store');
      expect(res.headers.get('content-type'), label).toBe('text/plain; charset=utf-8');
      expect(await res.text(), label).toBe('Service unavailable');
    }
    // `/health` needs no lookup (domain verification).
    expect((await request(`${ORIGIN}/health`)).status).toBe(200);
    core.setDown(false);
    expect((await request(`${ORIGIN}/f/acme/x`)).status).toBe(404);
    expect((await request(`${ORIGIN}/accesso`)).status).toBe(200);
  });

  it('lets the routes that serve no page through when the host lookup fails (D1 = B)', async () => {
    const { core, request } = setup();
    core.setDown(true);
    const other = 'https://www.other.test';
    const json = { 'content-type': 'text/plain' };
    // Tracking: ingest (its own 400 for a bad event), site mode, scripts.
    for (const url of [`${other}/e`, `${other}/x7k2pq/ev`]) {
      const res = await request(url, { method: 'POST', headers: json, body: '{}' });
      expect(res.status, url).toBe(400);
      expect(await res.json(), url).toEqual({ error: 'invalid_event' });
      expect((await request(url, { method: 'OPTIONS' })).status, `OPTIONS ${url}`).toBe(204);
    }
    for (const path of ['/s.js', '/s-d.js', '/x7k2pq/ev.js', '/x7k2pq/ev-l.js']) {
      const res = await request(`${other}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toContain('javascript');
    }
    // Widget bundles.
    for (const path of ['/forms.js', '/booking.js', '/checkout.js', '/sign.js']) {
      const res = await request(`${ORIGIN}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toContain('javascript');
    }
    // Email: open pixel, click redirect (its own script-free page for a bad token), one-click unsubscribe.
    const pixel = await request(`${other}/o/x`);
    expect(pixel.status).toBe(200);
    expect(pixel.headers.get('content-type')).toBe('image/gif');
    const click = await request(`${other}/r/x`);
    expect(click.status).toBe(404);
    expect(click.headers.get('content-security-policy')).toContain("default-src 'none'");
    const oneClick = await request(`${other}/unsub/x`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    expect(oneClick.status).toBe(400);
    expect(await oneClick.text()).toBe('invalid');
    // Tracking domain probe and the Stripe webhook (its own 503 asks Stripe to retry).
    const probe = await request(`${other}/.well-known/amable-tracking`);
    expect(probe.status).toBe(200);
    expect(probe.headers.get('content-type')).toContain('application/json');
    const webhook = await request(`${other}/c/acme/stripe/webhook`, { method: 'POST', body: '{}' });
    expect(webhook.status).toBe(503);
    expect(await webhook.json()).toEqual({ error: 'unavailable' });
    // On a portal host too: nothing of these serves a page.
    expect((await request(`${ORIGIN}/o/x`)).headers.get('content-type')).toBe('image/gif');
    expect((await request(`${ORIGIN}/s.js`)).status).toBe(200);
  });

  it('mirrors a portal under /_portal/<slug> only in dev', async () => {
    const prod = setup({ env: { ENVIRONMENT: undefined, EDGE_GATEWAY_SECRET: 'secret' } });
    for (const path of ['/_portal/acme', '/_portal/acme/accesso', '/_portal']) {
      expect((await prod.request(`https://edge.example${path}`)).status, path).toBe(404);
    }
    expect(prod.core.calls.some((c) => c.op === 'portal.config')).toBe(false);

    const dev = setup();
    const page = await dev.request('http://127.0.0.1:8906/_portal/acme/accesso');
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('src="/_portal/acme/portal/assets/app.js?v=');
    expect(html).toContain('"base":"/_portal/acme"');
    expect((await dev.request('http://127.0.0.1:8906/_portal/acme/f/x')).status).toBe(404);
    expect((await dev.request('http://127.0.0.1:8906/_portal/nobody/')).status).toBe(404);
    expect(dev.core.calls.find((c) => c.op === 'portal.config')?.tenant).toEqual({ slug: 'acme' });
  });

  it('links a page not found back to the courses of the portal, in the browser language', async () => {
    const { request } = setup();
    const missing = await request(`${ORIGIN}/nowhere`, {
      headers: { 'accept-language': 'it-IT' },
    });
    expect(missing.status).toBe(404);
    const html = await missing.text();
    expect(html).toContain('<a href="/">Torna ai miei corsi</a>');
    expect(html).toContain('<div class="wrap"><div class="msg">');
    const mirrored = await setup().request('http://127.0.0.1:8906/_portal/acme/nowhere');
    expect(await mirrored.text()).toContain('<a href="/_portal/acme/">Back to my courses</a>');
  });
});

describe('portal page', () => {
  it('has the spec CSP with a fresh nonce, no caching, no framing, no indexing', async () => {
    const { request } = setup();
    const first = await request(`${ORIGIN}/accesso`);
    const second = await request(`${ORIGIN}/accesso`);
    const nonceOf = (res: Response) =>
      /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy') ?? '')?.[1] ?? '';
    const nonce = nonceOf(first);
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(nonceOf(second)).not.toBe(nonce);
    expect(first.headers.get('content-security-policy')).toBe(
      `default-src 'none'; script-src 'nonce-${nonce}' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'; frame-src https://challenges.cloudflare.com; font-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    );
    expect(
      Object.fromEntries(
        ['cache-control', 'x-robots-tag', 'x-frame-options', 'referrer-policy'].map((h) => [
          h,
          first.headers.get(h),
        ]),
      ),
    ).toEqual({
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      'x-frame-options': 'DENY',
      'referrer-policy': 'strict-origin-when-cross-origin',
    });
    const html = await first.text();
    expect(html).toContain(`<script nonce="${nonce}" defer src="/portal/assets/app.js?v=`);
    expect(html).toContain('<title>Learn &lt;/script&gt;&lt;b&gt;</title>');
    expect(html).toContain(':root{--portal-primary:#112233}');
    const inline =
      /<script type="application\/json" id="amable-portal-config">(.*?)<\/script>/s.exec(
        html,
      )?.[1] ?? '';
    expect(inline).not.toContain('</script>');
    expect(JSON.parse(inline)).toEqual({ ...CONFIG, base: '' });
  });
});

describe('portal API relay', () => {
  const json = { 'content-type': 'application/json' };
  const csrf = { ...json, origin: ORIGIN, 'x-portal-csrf': '1' };

  it('refuses every change without the portal origin and the CSRF header', async () => {
    const { core, request } = setup();
    const body = JSON.stringify({ email: 'ada@example.test' });
    const cases: Array<[Record<string, string>, string]> = [
      [json, 'missing_origin'],
      [{ ...json, origin: 'https://evil.test', 'x-portal-csrf': '1' }, 'bad_origin'],
      [{ ...json, origin: 'null', 'x-portal-csrf': '1' }, 'missing_origin'],
      [{ ...json, origin: ORIGIN }, 'missing_header'],
      [{ ...json, origin: ORIGIN, 'x-portal-csrf': 'yes' }, 'missing_header'],
    ];
    for (const [headers, reason] of cases) {
      const res = await request(`${ORIGIN}/portal/api/auth/link`, {
        method: 'POST',
        headers,
        body,
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: 'csrf_rejected', message: reason });
    }
    expect(core.calls.some((c) => c.op.startsWith('portal.'))).toBe(false);
    const text = await request(`${ORIGIN}/portal/api/auth/link`, {
      method: 'POST',
      headers: { ...csrf, 'content-type': 'text/plain' },
      body,
    });
    expect(text.status).toBe(415);
    const big = await request(`${ORIGIN}/portal/api/auth/link`, {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ email: 'x'.repeat(20_000) }),
    });
    expect(big.status).toBe(413);
    expect((await request(`${ORIGIN}/portal/api/nope`)).status).toBe(404);
    expect(
      (await request(`${ORIGIN}/portal/api/me`, { method: 'DELETE', headers: csrf })).status,
    ).toBe(404);
  });

  it('turns the internal session header into the __Host- cookie and never shows the token', async () => {
    const { core, request } = setup();
    const res = await request(`${ORIGIN}/portal/api/auth/consume`, {
      method: 'POST',
      headers: { ...csrf, cookie: `__Host-psid=${SESSION}` },
      body: JSON.stringify({ token: 'T'.repeat(43) }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(
      new RegExp(
        `^__Host-psid=${NEW_SESSION}; Max-Age=\\d+; Path=/; Secure; HttpOnly; SameSite=Lax$`,
      ),
    );
    expect(Number(/Max-Age=(\d+)/.exec(cookie)?.[1])).toBeGreaterThan(29 * 86_400);
    expect(res.headers.get('x-amable-portal-session')).toBeNull();
    expect(res.headers.get('x-amable-portal-session-expires')).toBeNull();
    const text = await res.text();
    expect(text).not.toContain(NEW_SESSION);
    expect(JSON.parse(text)).toEqual({ ok: true, bound: true });
    // The core got the old cookie (to end that session), the body and the portal host.
    const consume = core.calls.find((c) => c.op === 'portal.auth.consume');
    expect(consume?.input).toEqual({ session: SESSION, body: { token: 'T'.repeat(43) } });
    expect(consume?.tenant).toEqual({ host: PORTAL });
  });

  it('clears the cookie when the session is gone and on logout', async () => {
    const { request } = setup();
    const valid = await request(`${ORIGIN}/portal/api/me`, {
      headers: { cookie: `__Host-psid=${SESSION}` },
    });
    expect(valid.status).toBe(200);
    expect(valid.headers.get('set-cookie')).toBeNull();
    const gone = await request(`${ORIGIN}/portal/api/me`, {
      headers: { cookie: `__Host-psid=${OTHER_SESSION}` },
    });
    expect(gone.status).toBe(401);
    expect(await gone.json()).toMatchObject({ error: 'unauthorized' });
    expect(gone.headers.get('set-cookie')).toBe(
      '__Host-psid=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
    // A link used twice is a 401 too, but the session in the cookie stays.
    const used = await request(`${ORIGIN}/portal/api/auth/consume`, {
      method: 'POST',
      headers: { ...csrf, cookie: `__Host-psid=${SESSION}` },
      body: JSON.stringify({ token: USED_LINK }),
    });
    expect(used.status).toBe(401);
    expect(used.headers.get('set-cookie')).toBeNull();
    const out = await request(`${ORIGIN}/portal/api/auth/logout`, {
      method: 'POST',
      headers: { ...csrf, cookie: `__Host-psid=${SESSION}` },
    });
    expect(out.status).toBe(200);
    expect(out.headers.get('set-cookie')).toBe(
      '__Host-psid=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
  });
});

describe('signed video route', () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p.m3u8\n';
  const rendition =
    '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\n720p_00000.ts\n#EXT-X-ENDLIST\n';
  const files = {
    [`${HLS}/master.m3u8`]: master,
    [`${HLS}/720p.m3u8`]: rendition,
    [`${HLS}/720p_00000.ts`]: '0123456789',
    [`${HLS}/poster.jpg`]: 'jpeg',
    [`${HLS}/1080p.m3u8`]: '#EXTM3U\nhttps://evil.test/x.ts\n',
    [`tenants/${TENANT.id}/courses/videos/${VIDEO}/source.mp4`]: 'original',
  };

  async function signed(
    overrides: { tenantId?: string; session?: string; exp?: number; jobId?: string } = {},
  ) {
    const exp = overrides.exp ?? Math.floor(Date.now() / 1000) + VIDEO_URL_TTL_S;
    const jobId = overrides.jobId ?? JOB;
    const sig = await signVideoUrl(EDGE_GATEWAY_DEV_SECRET, {
      tenantId: overrides.tenantId ?? TENANT.id,
      videoId: VIDEO,
      jobId,
      exp,
      sessionHash: sha(overrides.session ?? SESSION),
    });
    return `p=${jobId}&e=${String(exp)}&s=${sig}`;
  }

  const get = (
    request: (url: string, init?: RequestInit) => Response | Promise<Response>,
    path: string,
    init: RequestInit = {},
    session = SESSION,
  ) =>
    request(`${ORIGIN}${path}`, {
      ...init,
      headers: {
        cookie: `__Host-psid=${session}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  it('serves the files of the signed job and rewrites playlists with the same query', async () => {
    const { request } = setup({ files });
    const query = await signed();
    const res = await get(request, `/v/${VIDEO}/master.m3u8?${query}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe(
      `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p.m3u8?${query}\n`,
    );
    expect(await (await get(request, `/v/${VIDEO}/720p.m3u8?${query}`)).text()).toContain(
      `720p_00000.ts?${query}`,
    );
    const segment = await get(request, `/v/${VIDEO}/720p_00000.ts?${query}`, {
      headers: { range: 'bytes=2-5' },
    });
    expect(segment.status).toBe(206);
    expect(segment.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(segment.headers.get('content-type')).toBe('video/mp2t');
    expect(await segment.text()).toBe('2345');
    const poster = await get(request, `/v/${VIDEO}/poster.jpg?${query}`);
    expect(poster.headers.get('content-type')).toBe('image/jpeg');
    expect(await poster.text()).toBe('jpeg');
  });

  it('reads a whole segment with one R2 call and answers HEAD without reading the file', async () => {
    const { request, r2 } = setup({ files });
    const query = await signed();
    const segment = await get(request, `/v/${VIDEO}/720p_00000.ts?${query}`);
    expect(segment.status).toBe(200);
    expect(segment.headers.get('content-length')).toBe('10');
    expect(segment.headers.get('accept-ranges')).toBe('bytes');
    expect(await segment.text()).toBe('0123456789');
    expect(r2).toEqual(['get 720p_00000.ts']);
    r2.length = 0;
    const head = await get(request, `/v/${VIDEO}/720p_00000.ts?${query}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('10');
    expect(head.headers.get('content-type')).toBe('video/mp2t');
    expect(r2).toEqual(['head 720p_00000.ts']);
    r2.length = 0;
    expect((await get(request, `/v/${VIDEO}/720p_00001.ts?${query}`)).status).toBe(404);
    expect(
      (await get(request, `/v/${VIDEO}/720p_00001.ts?${query}`, { method: 'HEAD' })).status,
    ).toBe(404);
  });

  it('refuses forged, expired, far-future, other-session and other-tenant signatures', async () => {
    const { request } = setup({ files });
    const path = `/v/${VIDEO}/master.m3u8`;
    const valid = await signed();
    const sig = new URLSearchParams(valid).get('s') ?? '';
    const forged = valid.replace(sig, `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`);
    const now = Math.floor(Date.now() / 1000);
    const refused = [
      forged,
      await signed({ exp: now - 1 }),
      await signed({ exp: now + VIDEO_URL_TTL_S + 120 }),
      await signed({ session: OTHER_SESSION }),
      await signed({ tenantId: 't_other' }),
      (await signed()).replace(`p=${JOB}`, `p=${VIDEO}`),
      valid.replace(/e=\d+/, `e=${String(now + 60)}`),
      'p=x&e=1&s=y',
      '',
    ];
    for (const query of refused) {
      expect((await get(request, `${path}?${query}`)).status, query).toBe(403);
    }
    // No cookie, or the cookie of another session.
    expect((await request(`${ORIGIN}${path}?${valid}`)).status).toBe(403);
    expect((await get(request, `${path}?${valid}`, {}, OTHER_SESSION)).status).toBe(403);
    // Signed for another job: never another prefix of the video.
    const otherJob = await signed({ jobId: '01JZ00000000000000000000J2' });
    expect((await get(request, `${path}?${otherJob}`)).status).toBe(404);
    expect((await get(request, `${path}?${valid}`, { method: 'POST' })).status).toBe(404);
  });

  async function nativeSigned(
    overrides: { tenantId?: string; videoId?: string; exp?: number; jobId?: string } = {},
  ) {
    const exp = overrides.exp ?? Math.floor(Date.now() / 1000) + VIDEO_URL_NATIVE_TTL_S;
    const jobId = overrides.jobId ?? JOB;
    const sig = await signVideoUrl(EDGE_GATEWAY_DEV_SECRET, {
      tenantId: overrides.tenantId ?? TENANT.id,
      videoId: overrides.videoId ?? VIDEO,
      jobId,
      exp,
      sessionHash: null,
    });
    return `p=${jobId}&e=${String(exp)}&n=1&s=${sig}`;
  }

  it('serves the fallback of the native players (v1n) without the cookie, same query in playlists', async () => {
    const { request } = setup({ files });
    const query = await nativeSigned();
    const res = await request(`${ORIGIN}/v/${VIDEO}/master.m3u8?${query}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(await res.text()).toBe(
      `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p.m3u8?${query}\n`,
    );
    const playlist = await request(`${ORIGIN}/v/${VIDEO}/720p.m3u8?${query}`);
    expect(await playlist.text()).toContain(`720p_00000.ts?${query}`);
    const segment = await request(`${ORIGIN}/v/${VIDEO}/720p_00000.ts?${query}`);
    expect(segment.status).toBe(200);
    expect(await segment.text()).toBe('0123456789');
    // A cookie that comes along changes nothing.
    expect((await get(request, `/v/${VIDEO}/poster.jpg?${query}`, {}, OTHER_SESSION)).status).toBe(
      200,
    );
  });

  it('refuses fallback URLs expired, longer than 1 hour, of another video or tenant, tampered or of the other kind', async () => {
    const { request } = setup({ files });
    const path = `/v/${VIDEO}/master.m3u8`;
    const valid = await nativeSigned();
    const sig = new URLSearchParams(valid).get('s') ?? '';
    const now = Math.floor(Date.now() / 1000);
    const refused = [
      valid.replace(sig, `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`),
      await nativeSigned({ exp: now - 1 }),
      // Within the 2 hours of the cookie URLs, beyond the 1 hour (+ skew) of the fallback.
      await nativeSigned({ exp: now + VIDEO_URL_NATIVE_TTL_S + 120 }),
      await nativeSigned({ videoId: '01JZ00000000000000000000V9' }),
      await nativeSigned({ tenantId: 't_other' }),
      valid.replace(`p=${JOB}`, `p=${VIDEO}`),
      valid.replace(/e=\d+/, `e=${String(now + 60)}`),
      valid.replace('n=1', 'n=0'),
      // The fallback signature without `n=1` is checked as a cookie one; a cookie one with it, as a fallback.
      valid.replace('&n=1', ''),
      (await signed()).replace('&s=', '&n=1&s='),
    ];
    for (const query of refused) {
      expect((await get(request, `${path}?${query}`)).status, query).toBe(403);
      expect((await request(`${ORIGIN}${path}?${query}`)).status, `no cookie ${query}`).toBe(403);
    }
    // Signed for another job: never another prefix of the video.
    const otherJob = await nativeSigned({ jobId: '01JZ00000000000000000000J2' });
    expect((await request(`${ORIGIN}${path}?${otherJob}`)).status).toBe(404);
  });

  it('never serves the original nor a path outside the job, and refuses foreign URIs in a playlist', async () => {
    const { request } = setup({ files });
    const query = await signed();
    for (const path of [
      `/v/${VIDEO}/source.mp4`,
      `/v/${VIDEO}/..%2Fsource.mp4`,
      `/v/${VIDEO}/../source.mp4`,
      `/v/${VIDEO}/hls/${JOB}/master.m3u8`,
      `/v/not-a-video/master.m3u8`,
      `/v/${VIDEO}/master.m3u8.bak`,
    ]) {
      expect((await get(request, `${path}?${query}`)).status, path).toBe(404);
    }
    expect((await get(request, `/v/${VIDEO}/1080p.m3u8?${query}`)).status).toBe(502);
  });
});
