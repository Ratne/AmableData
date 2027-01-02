import { createHash } from 'node:crypto';
import { VIDEO_FRAME_SCRIPT } from '@amable/api-types';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { pageResponse, trackerSite } from '../src/pages/render';
import { pagesCatchAll, pagesEdgeRoutes } from '../src/pages/routes';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

function analytics(sites: Record<string, string[]>, fail = false): Env['ANALYTICS'] {
  return {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      indexList: () => (fail ? Promise.reject(new Error('down')) : Promise.resolve(Object.keys(sites))),
      getSite: () => {
        const id = name.replace(/^site:/, '');
        const hostnames = sites[id];
        return Promise.resolve(hostnames === undefined ? null : { site: { id, hostnames }, deleted: false });
      },
    }),
  } as unknown as Env['ANALYTICS'];
}

describe('landing tracker site', () => {
  const env = { ANALYTICS: analytics({ st_one: ['one.test'], st_two: ['two.test'], st_three: ['www.three.test'] }) } as Env;

  it('prefers the page setting, then the host match (subdomains included), then the first site', async () => {
    const id = async (e: Env, explicit: string | null, host: string) => (await trackerSite(e, 't1', explicit, host)).id;
    expect(await id(env, 'st_explicit', 'two.test')).toBe('st_explicit');
    expect(await id(env, null, 'www.two.test')).toBe('st_two');
    expect(await id(env, null, 'three.test')).toBe('st_three');
    expect(await id(env, null, 'other.test')).toBe('st_one');
    expect(await trackerSite({ ANALYTICS: analytics({}) } as Env, 't1', null, 'x.test')).toEqual({ id: null, degraded: false });
    // A failed lookup still serves the page, but the copy without tracker is not kept.
    expect(await trackerSite({ ANALYTICS: analytics({}, true) } as Env, 't1', null, 'x.test')).toEqual({ id: null, degraded: true });
  });
});

describe('headers of a published page', () => {
  const published = async (body: unknown[]) => {
    const value = {
      page: { id: 'p1', title: 'Launch', host: null, path: '/launch' },
      document: { editorKind: 'canvas', tokens: { fontHeading: '', fontBody: '' }, body },
      seo: { title: null, description: null, canonical: null, og_image: null, noindex: false },
      settings: { analytics_site_id: 'st_one', favicon: null, lang: 'it' },
    };
    const env = {
      ENVIRONMENT: 'dev',
      CORE: {
        fetch: () =>
          Promise.resolve(
            Response.json({ ok: true, tenant: { id: 't1', slug: 'acme', name: 'Acme' }, value }),
          ),
      },
    } as unknown as Env;
    const res = await pageResponse(env, {
      ref: { slug: 'acme' },
      host: null,
      path: '/launch',
      url: 'https://e.test/p/acme/launch',
    });
    expect(res.status).toBe(200);
    return res;
  };
  const node = (id: string, type: string, settings: object, children: unknown[] = []) => ({
    id,
    type,
    settings,
    styles: [],
    children,
    locked: false,
  });

  it('lets a CRM video play and open a checkout, and serves the offer hidden', async () => {
    const res = await published([
      node('v', 'video-embed', { embedId: 'V1StGXR8_Z5jdHi6B-myT' }),
      node('c', 'container', { _showAt: '14:40' }, [node('h', 'heading', { title: 'Offer' })]),
    ]);
    expect(res.headers.get('permissions-policy')).toContain('payment=(self "https://js.stripe.com")');
    const csp = res.headers.get('content-security-policy') ?? '';
    for (const part of ["media-src 'self' https: blob:", "worker-src 'self' blob:", 'https://js.stripe.com', 'https://challenges.cloudflare.com'])
      expect(csp).toContain(part);
    // The frame of a call to action of custom HTML follows the policy of this page.
    const hash = createHash('sha256').update(VIDEO_FRAME_SCRIPT).digest('base64');
    expect(csp).toContain(`'sha256-${hash}'`);
    const html = await res.text();
    expect(html).toContain('data-amable-video="V1StGXR8_Z5jdHi6B-myT" data-amable-tenant="acme"');
    expect(html).toContain('data-amable-show-at="V1StGXR8_Z5jdHi6B-myT:880" hidden');
    expect(html).toMatch(/<script async src="\/video\.js[?"]/);

    const plain = await published([node('h', 'heading', { title: 'Hi' })]);
    expect(plain.headers.get('permissions-policy')).toBeNull();
    expect(plain.headers.get('content-security-policy')).not.toContain('blob:');
    expect(plain.headers.get('content-security-policy')).not.toContain(hash);
  });
});

describe('landing edge routes without the core binding', () => {
  it('answers 503 for pages, 404 for malformed URLs and serves robots.txt', async () => {
    const env = { ANALYTICS: analytics({}) } as Env;
    expect((await pagesEdgeRoutes.request('https://e.test/p/acme/x', {}, env)).status).toBe(503);
    expect((await pagesEdgeRoutes.request('https://e.test/p/bad_slug!/x', {}, env)).status).toBe(404);
    expect((await pagesEdgeRoutes.request('https://e.test/m/acme/not-a-file', {}, env)).status).toBe(404);
    const { Hono } = await import('hono');
    const app = new Hono<{ Bindings: Env }>().get('*', pagesCatchAll);
    const robots = await app.request('https://shop.test/robots.txt', {}, env);
    expect(await robots.text()).toBe('User-agent: *\nAllow: /\nSitemap: https://shop.test/sitemap.xml\n');
  });
});
