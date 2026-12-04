import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { handleEdgeGateway } from '../../src/public/gateway';
import type { TestTenant } from '../crm/helpers';
import { inspectableTenantDb, collectWaits } from '../forms/helpers';
import { createHarness, seedTenant, type Harness } from '../helpers/harness';
import { fakeR2 } from './helpers';

// The edge entry exports its Durable Object class, which needs the Workers runtime.
vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

const SECRET = 'e2e-edge-gateway-secret';
const SITE_MAIN = 'st_aaaaaaaaaaaaaaaaaaaa';
const SITE_SHOP = 'st_bbbbbbbbbbbbbbbbbbbb';

let h: Harness;
let db: TestTenant;
let edgeEnv: EdgeEnv;
let pageId = '';
let hostPageId = '';
const waits = collectWaits();
const files = fakeR2();

function edge(url: string, init: RequestInit = {}) {
  return edgeApp.request(url, init, edgeEnv, waits.ctx);
}

function fakeAnalytics(): EdgeEnv['ANALYTICS'] {
  const sites: Record<string, string[]> = { [SITE_MAIN]: ['acme.test'], [SITE_SHOP]: ['shop.example'] };
  return {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      indexList: () => Promise.resolve(Object.keys(sites)),
      getSite: () => {
        const id = name.replace(/^site:/, '');
        const hostnames = sites[id];
        return Promise.resolve(hostnames === undefined ? null : { site: { id, hostnames }, deleted: false });
      },
    }),
  } as unknown as EdgeEnv['ANALYTICS'];
}

beforeAll(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDGE_GATEWAY_SECRET = SECRET;
  h.env.FILES = files;
  const acme = await seedTenant(h, 'acme');
  await h.env.DB.prepare(
    `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('dom_1', ?, 'shop.example', 'pages', 'verified', 0)`,
  )
    .bind(acme.id)
    .run();
  db = tenants.tenant(acme.id);

  const page = db.op('pages.create', {
    title: 'Spring sale',
    path: '/spring',
    document: {
      editorKind: 'canvas',
      body: [
        {
          id: 'root',
          type: 'container',
          children: [
            { id: 'h', type: 'heading', settings: { title: 'Spring <em>sale</em>', htmlTag: 'h1' } },
            { id: 'img', type: 'image', settings: { image: { url: 'https://t.acme.example/m/acme/01HXMEDIA00000000000000000.png' } } },
            { id: 'f', type: 'form', settings: { formId: '01FORMID' } },
            { id: 'b', type: 'booking', settings: { eventSlug: 'demo-call' } },
          ],
        },
      ],
    },
  });
  pageId = page.id;
  db.op('pages.update', {
    id: pageId,
    data: { seo: { title: 'Spring sale | Acme', description: 'Up to 50% off', og_image: 'https://cdn.acme.test/og.png' }, settings: { lang: 'it' } },
  });
  db.op('pages.publish', { id: pageId });

  hostPageId = db.op('pages.create', { title: 'Shop home', path: '/', host: 'shop.example' }).id;
  db.op('pages.publish', { id: hostPageId });
  const hidden = db.op('pages.create', { title: 'Hidden', path: '/thanks', host: 'shop.example' });
  db.op('pages.update', { id: hidden.id, data: { seo: { noindex: true } } });
  db.op('pages.publish', { id: hidden.id });

  db.op('pages.createMedia', {
    id: '01HXMEDIA00000000000000000',
    r2_key: 'tenants/acme/media/01HXMEDIA00000000000000000.png',
    file: '01HXMEDIA00000000000000000.png',
    filename: 'hero.png',
    content_type: 'image/png',
    size: 4,
    sha256: 'deadbeef',
  });
  await files.put('tenants/acme/media/01HXMEDIA00000000000000000.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

  edgeEnv = {
    EDGE_GATEWAY_SECRET: SECRET,
    ANALYTICS: fakeAnalytics(),
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
    } as unknown as Fetcher,
  } as EdgeEnv;
});

describe('publish → edge SSR', () => {
  it('serves the published page on the /p/<slug> fallback URL with SEO, tracker and native embeds', async () => {
    const res = await edge('https://t.acme.example/p/acme/spring');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+' 'sha256-[A-Za-z0-9+/=]+' https:\/\/challenges\.cloudflare\.com/);
    expect(csp).toContain("object-src 'none'");
    const html = await res.text();
    expect(html).toContain('<html lang="it">');
    expect(html).toContain('<title>Spring sale | Acme</title>');
    expect(html).toContain('<meta name="description" content="Up to 50% off"/>');
    expect(html).toContain('<link rel="canonical" href="https://t.acme.example/p/acme/spring"/>');
    expect(html).toContain('<meta property="og:title" content="Spring sale | Acme"/>');
    expect(html).toContain('<meta property="og:image" content="https://cdn.acme.test/og.png"/>');
    expect(html).toContain('<meta property="og:url" content="https://t.acme.example/p/acme/spring"/>');
    expect(html).toContain(`<meta name="amable-page-id" content="${pageId}"/>`);
    expect(html).toContain('<h1 class="b-heading">Spring <em>sale</em></h1>');
    expect(html).toContain('src="/m/acme/01HXMEDIA00000000000000000.png"');
    expect(html).toContain(`<div data-amable-form="01FORMID" data-amable-tenant="acme" data-amable-page="${pageId}"></div>`);
    expect(html).toContain(`<div data-amable-booking="demo-call" data-amable-tenant="acme" data-amable-page="${pageId}"></div>`);
    expect(html).toContain('<script async src="/forms.js"></script>');
    expect(html).toContain('<script async src="/booking.js"></script>');
    // No site matches the edge host: the tenant's first site gets the pageviews.
    expect(html).toContain(`<script defer data-site="${SITE_MAIN}" src="/s.js"></script>`);
    expect(html).not.toContain('noindex');
  });

  it('serves pages on a connected hostname with the matching analytics site, sitemap and robots', async () => {
    const res = await edge('https://shop.example/');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Shop home</title>');
    expect(html).toContain('<link rel="canonical" href="https://shop.example/"/>');
    expect(html).toContain(`data-site="${SITE_SHOP}"`);

    const hidden = await edge('https://shop.example/thanks');
    expect(hidden.headers.get('x-robots-tag')).toBe('noindex');
    expect(await hidden.text()).toContain('<meta name="robots" content="noindex,nofollow"/>');

    const sitemap = await edge('https://shop.example/sitemap.xml');
    expect(sitemap.headers.get('content-type')).toContain('application/xml');
    const xml = await sitemap.text();
    expect(xml).toContain('<loc>https://shop.example/</loc>');
    expect(xml).not.toContain('/thanks');

    const robots = await edge('https://shop.example/robots.txt');
    expect(await robots.text()).toContain('Sitemap: https://shop.example/sitemap.xml');

    const fallbackSitemap = await edge('https://t.acme.example/p/acme/sitemap.xml');
    expect(await fallbackSitemap.text()).toContain('<loc>https://t.acme.example/p/acme/spring</loc>');
  });

  it('serves the same pages with and without www, pointing search engines at the address of the page', async () => {
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at)
       SELECT 'dom_www', tenant_id, 'www.shop.example', 'app', 'verified', 0 FROM domains WHERE id = 'dom_1'`,
    ).run();
    const res = await edge('https://www.shop.example/');
    expect(res.status).toBe(200);
    expect(res.headers.get('link')).toBe('<https://shop.example/>; rel="canonical"');
    const html = await res.text();
    expect(html).toContain('<title>Shop home</title>');
    expect(html).toContain('<link rel="canonical" href="https://shop.example/"/>');
    expect(html).toContain(`data-site="${SITE_SHOP}"`);
    expect((await edge('https://shop.example/')).headers.get('link')).toBeNull();
    expect(await (await edge('https://www.shop.example/sitemap.xml')).text()).toContain('<loc>https://shop.example/</loc>');
  });

  it('serves a raw HTML page as written, with the tracker and the relaxed CSP', async () => {
    const source =
      '<!doctype html><html lang="it"><head><title>Hand made</title><style>body{background:#111}</style></head>' +
      '<body><h1 onclick="go()">Hand made</h1><script>function go(){}</script>' +
      '<div data-amable-form="01FORMID" data-amable-tenant="acme"></div><script async src="/forms.js"></script></body></html>';
    const raw = db.op('pages.create', { title: 'Hand made', path: '/hand-made', document: { editorKind: 'html', html: source } });
    expect(raw.editor_kind).toBe('html');
    db.op('pages.publish', { id: raw.id });
    const res = await edge('https://t.acme.example/p/acme/hand-made');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self' 'unsafe-inline' https:");
    const html = await res.text();
    const tracker = `<script defer data-site="${SITE_MAIN}" src="/s.js"></script>`;
    expect(html).toBe(source.replace('</body>', `<script>${'window.amable=window.amable||function(){(window.amable.q=window.amable.q||[]).push(arguments)};'}</script>${tracker}\n</body>`));
    expect(html).not.toContain('b-container');
  });

  it('applies folder code to live pages without publishing, also through the HTML cache', async () => {
    const stored = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: (req: Request) => Promise.resolve(stored.get(req.url)?.clone()),
        put: (req: Request, res: Response) => {
          res.headers.set('age', '120');
          return Promise.resolve(void stored.set(req.url, res));
        },
      },
    });
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    // The edge memoizes resolutions per isolate for 10 s.
    const get = async () => {
      now += 11_000;
      const res = await edge('https://t.acme.example/p/acme/coded');
      // Cached or not, the browser asks again after a minute.
      expect([res.headers.get('cache-control'), res.headers.get('age')]).toEqual(['public, max-age=60', null]);
      return { html: await res.text(), csp: res.headers.get('content-security-policy') ?? '' };
    };
    try {
      const root = db.op('pages.folders.create', { name: 'Brand' });
      const sub = db.op('pages.folders.create', { name: 'Promo', parent_id: root.id });
      const page = db.op('pages.create', { title: 'Coded', path: '/coded', folder_id: sub.id });
      db.op('pages.publish', { id: page.id });
      const before = await get();
      expect(before.csp).not.toContain("'unsafe-inline' https:;");

      db.op('pages.folders.setCode', { id: root.id, data: { css: '.brand{color:red}', head: '<script>px()</script>' } });
      const after = await get();
      expect(after.html).toContain('<style data-b-style>.brand{color:red}</style>');
      expect(after.html).toContain('<script>px()</script>');
      expect(after.csp).toContain("script-src 'self' 'unsafe-inline' https:");
      expect((await get()).html).toBe(after.html);
      expect(stored.size).toBe(2);

      db.op('pages.folders.moveItems', { ids: [page.id], folder_id: null });
      const moved = await get();
      expect(moved).toEqual(before);
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('answers 404 for unknown pages, unpublished pages and unknown hosts', async () => {
    expect((await edge('https://t.acme.example/p/acme/nope')).status).toBe(404);
    expect((await edge('https://unknown.example/')).status).toBe(404);
    db.op('pages.unpublish', { id: hostPageId });
    // The edge memoizes resolutions per isolate for 10 s.
    const later = Date.now() + 11_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      const gone = await edge('https://shop.example/');
      expect(gone.status).toBe(404);
      expect(await gone.text()).toContain('404');
    } finally {
      clock.mockRestore();
    }
  });

  it('streams media files from R2 through the core raw op', async () => {
    const res = await edge('https://shop.example/m/acme/01HXMEDIA00000000000000000.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(new Uint8Array(await res.arrayBuffer())[1]).toBe(0x50);
    expect((await edge('https://shop.example/m/acme/01HXMISSING000000000000000.png')).status).toBe(404);
    expect((await edge('https://shop.example/m/acme/..%2Fsecret')).status).toBe(404);
  });

  it('answers Range requests with 206 so Safari can play and seek videos', async () => {
    const url = 'https://shop.example/m/acme/01HXMEDIA00000000000000000.png';
    const part = await edge(url, { headers: { range: 'bytes=1-2' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 1-2/4');
    expect(part.headers.get('content-length')).toBe('2');
    expect(part.headers.get('accept-ranges')).toBe('bytes');
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([0x50, 0x4e]);
    const tail = await edge(url, { headers: { range: 'bytes=-1' } });
    expect(tail.status).toBe(206);
    expect(tail.headers.get('content-range')).toBe('bytes 3-3/4');
    const open = await edge(url, { headers: { range: 'bytes=2-' } });
    expect(open.headers.get('content-range')).toBe('bytes 2-3/4');
    // An end past the file is clamped to the real size: headers match the bytes.
    const long = await edge(url, { headers: { range: 'bytes=1-999999999' } });
    expect(long.headers.get('content-range')).toBe('bytes 1-3/4');
    expect(long.headers.get('content-length')).toBe('3');
    expect([...new Uint8Array(await long.arrayBuffer())]).toEqual([0x50, 0x4e, 0x47]);
    files.gets.length = 0;
    const past = await edge(url, { headers: { range: 'bytes=10-20' } });
    expect(past.status).toBe(416);
    expect(past.headers.get('content-range')).toBe('bytes */4');
    expect(files.gets).toHaveLength(0);
    // Multi or malformed ranges are ignored: whole file, 200.
    const multi = await edge(url, { headers: { range: 'bytes=0-1,2-3' } });
    expect(multi.status).toBe(200);
    expect(multi.headers.get('content-length')).toBe('4');
  });
});
