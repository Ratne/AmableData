import { app as edgeApp, PublicCache, type Env as EdgeEnv } from '@amable/app-edge';
import type { PublicCacheChange } from '@amable/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearShortlinkCaches } from '../../../edge/src/shortlinks/redirect';
import { handlePagePublicUrlOp } from '../../src/pages/gateway';
import { handleEdgeGateway } from '../../src/public/gateway';
import { collectWaits, inspectableTenantDb, leadDefinition } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeR2 } from './helpers';

vi.mock('cloudflare:workers', () => {
  class Entry {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  }
  return { DurableObject: Entry, WorkerEntrypoint: Entry };
});

/**
 * Stand-in of Cloudflare's cache in front of an entrypoint, as measured on a real
 * worker: the key is path + query WITHOUT the hostname, only `public` answers are
 * kept, an old copy is served while a new one is made, and a 5xx leaves it alone.
 */
function cacheInFront(env: EdgeEnv) {
  const copies = new Map<string, { response: Response; until: number; tags: string[] }>();
  const asked: string[] = [];
  const clock = { now: 0 };
  let background: Promise<unknown> = Promise.resolve();
  const matching = (tags: readonly string[]) =>
    [...copies].filter(([, copy]) => copy.tags.some((tag) => tags.includes(tag)));
  const cache = {
    purge: async ({ tags }: { tags: string[] }) => {
      for (const [key] of matching(tags)) copies.delete(key);
      return { success: true, errors: [] };
    },
  };
  const ctx = {
    cache,
    exports: {} as Record<string, unknown>,
    waitUntil: (task: Promise<unknown>) => void (background = Promise.all([background, task])),
  };
  const entry = new (
    PublicCache as unknown as new (ctx: unknown, env: EdgeEnv) => InstanceType<typeof PublicCache>
  )(ctx, env);
  const make = async (key: string, request: Request) => {
    asked.push(decodeURIComponent(key));
    const response = await entry.fetch(request);
    const control = response.headers.get('cache-control') ?? '';
    if (response.status >= 500) return response;
    if (!control.includes('public')) {
      copies.delete(key);
      return response;
    }
    copies.set(key, {
      response: response.clone(),
      until: clock.now + Number(/max-age=(\d+)/.exec(control)?.[1] ?? 0),
      tags: (response.headers.get('cache-tag') ?? '').split(','),
    });
    return response;
  };
  ctx.exports['PublicCache'] = {
    refresh: (change: PublicCacheChange) => entry.refresh(change),
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      const key = url.pathname + url.search;
      const copy = copies.get(key);
      if (copy === undefined) return make(key, request);
      if (copy.until <= clock.now) ctx.waitUntil(make(key, request));
      return copy.response.clone();
    },
  };
  return {
    ctx,
    asked,
    clock,
    settled: async () => {
      for (let seen; seen !== background;) await (seen = background);
    },
    /** A visitor of another data center: this cache knows nothing yet. */
    elsewhere: () => copies.clear(),
  };
}

/** The R2 bucket of the edge: strong consistency, conditional writes, tags in the metadata. */
function copiesBucket() {
  const objects = new Map<
    string,
    { body: string; etag: string; customMetadata: Record<string, string> }
  >();
  let writes = 0;
  const bucket = {
    get: async (key: string) => {
      const object = objects.get(key);
      return object === undefined
        ? null
        : { ...object, json: async () => JSON.parse(object.body) as unknown };
    },
    head: async (key: string) => objects.get(key) ?? null,
    put: async (key: string, body: string, options: R2PutOptions) => {
      const only = options.onlyIf;
      const refused =
        only instanceof Headers
          ? only.get('if-none-match') === '*' && objects.has(key)
          : only !== undefined && objects.get(key)?.etag !== only.etagMatches;
      if (refused) return null;
      objects.set(key, {
        body,
        etag: `e${String((writes += 1))}`,
        customMetadata: options.customMetadata ?? {},
      });
      return {};
    },
    delete: async (key: string) => void objects.delete(key),
    /** Two at a time, so that every listing has to follow the cursor. */
    list: async ({ prefix = '', cursor = '0' }: R2ListOptions) => {
      const found = [...objects].filter(([key]) => key.startsWith(prefix));
      const next = Number(cursor) + 2;
      return {
        objects: found
          .slice(Number(cursor), next)
          .map(([key, o]) => ({ key, customMetadata: o.customMetadata })),
        truncated: next < found.length,
        cursor: String(next),
      };
    },
  } as unknown as R2Bucket;
  return {
    bucket,
    objects,
    age: (ms: number) => {
      for (const o of objects.values())
        o.customMetadata['made'] = String(Number(o.customMetadata['made']) - ms);
    },
  };
}

const BASE = '/api/v2/t';
let h: Harness;
let tenants: ReturnType<typeof inspectableTenantDb>;
let media: ReturnType<typeof fakeR2>;
let owner: TestClient;
let edgeEnv: EdgeEnv;
let front: ReturnType<typeof cacheInFront>;
let coreDown: boolean;
let coreCalls: number;
/** While set, the core answers with what it knew when asked, but late. */
let hold: Promise<void> | null;
let notices: Promise<unknown>[];
let waits: ReturnType<typeof collectWaits>;
let files: ReturnType<typeof copiesBucket>;

const visit = async (url: string, headers: Record<string, string> = {}, country?: string) => {
  const request = Object.assign(new Request(url, { headers }), { cf: { country } });
  const res = await edgeApp.request(
    request,
    undefined,
    edgeEnv,
    Object.assign(waits.ctx, { exports: front.ctx.exports }),
  );
  return { status: res.status, headers: res.headers, text: await res.text() };
};
const told = async () => {
  await Promise.all(notices.splice(0));
  await front.settled();
};
const pagesAsked = () => front.asked.filter((key) => key.startsWith('/page')).length;

const heading = (title: string) => ({
  editorKind: 'canvas',
  body: [
    {
      id: 'root',
      type: 'container',
      children: [{ id: 'h', type: 'heading', settings: { title, htmlTag: 'h1' } }],
    },
  ],
});

async function publishPage(slug: string, input: Record<string, unknown>): Promise<string> {
  const created = await owner.post(`${BASE}/${slug}/pages`, input);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = String(created.body['id']);
  expect((await owner.post(`${BASE}/${slug}/pages/${id}/publish`)).status).toBe(200);
  await told();
  return id;
}

beforeEach(async () => {
  clearShortlinkCaches();
  h = await createHarness();
  h.env.EDGE_GATEWAY_SECRET = 'public-cache-secret';
  h.env.EDGE_ORIGIN = 'https://edge.example';
  tenants = inspectableTenantDb();
  media = fakeR2();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = media;
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  files = copiesBucket();
  const user = await seedUser(h, { email: 'owner@acme.test' });
  for (const [slug, host] of [
    ['acme', 'acme.example'],
    ['rival', 'rival.example'],
  ] as const) {
    const tenant = await seedTenant(h, slug);
    await addMember(h, user.id, tenant.id, 'owner');
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES (?, ?, ?, 'app', 'verified', 0)`,
    )
      .bind(`dom_${slug}`, tenant.id, host)
      .run();
  }
  owner = await login(h, user.email);
  waits = collectWaits();
  coreDown = false;
  coreCalls = 0;
  hold = null;
  notices = [];
  edgeEnv = {
    EDGE_GATEWAY_SECRET: h.env.EDGE_GATEWAY_SECRET,
    FILES: files.bucket,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        coreCalls += 1;
        if (coreDown) return Promise.resolve(new Response('down', { status: 503 }));
        const answer = handleEdgeGateway(new Request(input, init), h.env, waits.ctx);
        const held = hold;
        return held === null ? answer : answer.then((response) => held.then(() => response));
      },
    } as unknown as Fetcher,
  } as EdgeEnv;
  front = cacheInFront(edgeEnv);
  const analytics = {
    idFromName: (name: string) => name,
    get: () => ({
      indexList: () => Promise.resolve([]),
      refreshPublicCache: (change: PublicCacheChange) => {
        const done = (
          front.ctx.exports['PublicCache'] as { refresh(c: PublicCacheChange): Promise<void> }
        ).refresh(change);
        notices.push(done);
        return done;
      },
    }),
  };
  h.env.ANALYTICS = analytics as unknown as typeof h.env.ANALYTICS;
  edgeEnv.ANALYTICS = analytics as unknown as EdgeEnv['ANALYTICS'];
});

describe('public cache of the edge', () => {
  it('never gives the copy of one site to another with the same path', async () => {
    await publishPage('acme', {
      title: 'Acme',
      path: '/offer',
      host: 'acme.example',
      document: heading('Acme offer'),
    });
    await publishPage('rival', {
      title: 'Rival',
      path: '/offer',
      host: 'rival.example',
      document: heading('Rival offer'),
    });
    for (let round = 0; round < 2; round += 1) {
      expect((await visit('https://acme.example/offer')).text).toContain('Acme offer');
      expect((await visit('https://rival.example/offer')).text).toContain('Rival offer');
      expect((await visit('https://unknown.example/offer')).status).toBe(404);
    }
    // Same path under the edge origin, one address per workspace.
    await publishPage('acme', { title: 'A', path: '/home', document: heading('Acme home') });
    await publishPage('rival', { title: 'R', path: '/home', document: heading('Rival home') });
    expect((await visit('https://edge.example/p/acme/home')).text).toContain('Acme home');
    expect((await visit('https://edge.example/p/rival/home')).text).toContain('Rival home');
  });

  it('shares one copy between ad parameters, and has it ready before the first visit', async () => {
    await publishPage('acme', {
      title: 'Ads',
      path: '/ads',
      host: 'acme.example',
      document: heading('Ads'),
    });
    coreCalls = 0;
    const plain = await visit('https://acme.example/ads');
    // No call: the page was ready, and so was its host answer (not a short link or portal domain).
    expect(coreCalls).toBe(0);
    const made = pagesAsked();
    const ad = await visit('https://acme.example/ads?gclid=abc&utm_source=google', {
      cookie: 'x=1',
      authorization: 'Bearer y',
    });
    expect(ad.text).toBe(plain.text);
    expect(plain.text).not.toContain('gclid');
    expect(pagesAsked()).toBe(made);
    expect(plain.headers.get('cache-control')).toBe('public, max-age=60');
    expect(plain.headers.get('cache-tag')).toBeNull();
  });

  it('shows a publish at once and removes a withdrawn, deleted or moved page at once', async () => {
    const id = await publishPage('acme', {
      title: 'One',
      path: '/one',
      host: 'acme.example',
      document: heading('First version'),
    });
    const url = `${BASE}/acme/pages/${id}`;
    expect((await visit('https://acme.example/one')).text).toContain('First version');

    const draft = await owner.get(url);
    const saved = await owner.request('PUT', `${url}/draft`, {
      document: heading('Second version'),
      base_revision: draft.body['draft_revision'],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await told();
    expect((await visit('https://acme.example/one')).text).toContain('First version');
    expect((await owner.post(`${url}/publish`)).status).toBe(200);
    await told();
    expect((await visit('https://acme.example/one')).text).toContain('Second version');

    expect((await owner.patch(url, { path: '/moved' })).status).toBe(200);
    await told();
    const left = await visit('https://acme.example/one');
    expect([left.status, left.headers.get('location')]).toEqual([301, 'https://acme.example/moved']);
    expect((await visit('https://acme.example/moved')).text).toContain('Second version');

    expect((await owner.post(`${url}/unpublish`)).status).toBe(200);
    await told();
    expect((await visit('https://acme.example/moved')).status).toBe(404);

    // A 404 is never kept: publishing again shows the page at once.
    expect((await owner.post(`${url}/publish`)).status).toBe(200);
    await told();
    expect((await visit('https://acme.example/moved')).status).toBe(200);
    expect((await owner.delete(url)).status).toBe(200);
    await told();
    expect((await visit('https://acme.example/moved')).status).toBe(404);
  });

  describe('pages that changed address', () => {
    const where = async (url: string) => {
      const { status, headers } = await visit(url);
      return `${String(status)} ${headers.get('location') ?? ''}`.trim();
    };
    const addFolder = async (name: string, parent_id?: string) =>
      String((await owner.post(`${BASE}/acme/pageFolders`, { name, parent_id })).body['id']);
    /** Accepts the preview, as the dialog does. */
    const setAddress = async (id: string, data: Record<string, unknown>) => {
      const url = `${BASE}/acme/pageFolders/${id}/address`;
      const preview = await owner.patch(url, { ...data, dry_run: true });
      const { confirm } = preview.body['addresses'] as { confirm: string };
      const saved = await owner.patch(url, { ...data, confirm_address_change: confirm });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      await told();
    };
    let site: string;
    let inside: string;

    beforeEach(async () => {
      await h.env.DB.prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at)
         SELECT 'dom_www', tenant_id, 'www.acme.example', 'app', 'verified', 0 FROM domains WHERE id = 'dom_acme'`,
      ).run();
      site = await addFolder('Diari');
      inside = await addFolder('Corsi', site);
    });

    it('sends old links to the new address at once, with the query of the visitor', async () => {
      await publishPage('acme', {
        title: 'Quaderni',
        path: '/quaderni',
        folder_id: inside,
        document: heading('Quaderni'),
      });
      const old = 'https://edge.example/p/acme/quaderni';
      // Already in the cache and among the copies before the change.
      expect((await visit(old)).text).toContain('Quaderni');

      await setAddress(site, { host: 'acme.example' });
      expect(await where(`${old}?utm_source=ads&session_id=cs_1`)).toBe(
        '302 https://acme.example/quaderni?utm_source=ads&session_id=cs_1',
      );
      expect((await visit('https://acme.example/quaderni')).text).toContain('Quaderni');

      await setAddress(inside, { slug: 'corsi' });
      expect(await where('https://acme.example/quaderni?x=1')).toBe('301 https://acme.example/corsi/quaderni?x=1');
      // With `www.` visitors stay there: that choice is not ours.
      expect(await where('https://www.acme.example/quaderni')).toBe('301 https://www.acme.example/corsi/quaderni');
      expect(await where(old)).toBe('302 https://acme.example/corsi/quaderni');
      expect((await visit('https://acme.example/quaderni')).headers.get('cache-control')).toBe('no-cache');
      const sitemap = await visit('https://acme.example/sitemap.xml');
      expect(sitemap.text).toContain('https://acme.example/corsi/quaderni');
      expect(sitemap.text).not.toContain('<loc>https://acme.example/quaderni</loc>');

      // Another data center, with the core down: the copy alone is enough.
      front.elsewhere();
      coreDown = true;
      expect(await where('https://acme.example/quaderni')).toBe('301 https://acme.example/corsi/quaderni');
      coreDown = false;
    });

    it('keeps a copy that an earlier release of the edge can still show', async () => {
      const id = await publishPage('acme', { title: 'One', path: '/one', host: 'acme.example', document: heading('One') });
      expect((await owner.patch(`${BASE}/acme/pages/${id}`, { path: '/two' })).status).toBe(200);
      await told();
      await visit('https://acme.example/one');
      await told();
      const copy = [...files.objects].find(([key]) => decodeURIComponent(decodeURIComponent(key)).endsWith('acme.example/one'));
      expect((JSON.parse(copy![1].body) as { body: string }).body).toContain(
        '<meta http-equiv="refresh" content="0;url=https://acme.example/two"/>',
      );
    });

    it('can go back where it was, without loops', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', folder_id: inside, document: heading('Uno') });
      await setAddress(site, { host: 'acme.example' });
      await setAddress(inside, { slug: 'corsi' });
      expect(await where('https://acme.example/uno')).toBe('301 https://acme.example/corsi/uno');
      await setAddress(inside, { slug: '' });
      expect(await where('https://acme.example/uno')).toBe('200');
      expect(await where('https://acme.example/corsi/uno')).toBe('301 https://acme.example/uno');
    });

    it('ends with the last of two changes made one right after the other', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', folder_id: inside, document: heading('Uno') });
      await setAddress(site, { host: 'acme.example' });
      await visit('https://acme.example/uno');
      await told();
      const url = `${BASE}/acme/pageFolders/${inside}/address`;
      const change = async (slug: string) => {
        const preview = await owner.patch(url, { slug, dry_run: true });
        const { confirm } = preview.body['addresses'] as { confirm: string };
        expect((await owner.patch(url, { slug, confirm_address_change: confirm })).status).toBe(200);
      };
      // The copies of the first change are being made when the second one, an undo, arrives.
      let release = () => {};
      hold = new Promise((resolve) => (release = resolve));
      coreCalls = 0;
      await change('corsi');
      await vi.waitFor(() => expect(coreCalls).toBeGreaterThan(0));
      hold = null;
      const first = notices.splice(0);
      await change('');
      await told();
      release();
      await Promise.all(first);
      await told();

      front.elsewhere();
      expect(await where('https://acme.example/uno')).toBe('200');
      expect(await where('https://acme.example/corsi/uno')).toBe('301 https://acme.example/uno');
    });

    it('makes a copy again when an older change writes it while it is being made', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', folder_id: inside, document: heading('Uno') });
      await setAddress(site, { host: 'acme.example' });
      await visit('https://acme.example/uno');
      await told();
      const url = `${BASE}/acme/pageFolders/${inside}/address`;
      /** Its copies wait for the returned function. */
      const change = async (slug: string) => {
        const preview = await owner.patch(url, { slug, dry_run: true });
        const { confirm } = preview.body['addresses'] as { confirm: string };
        let release = () => {};
        hold = new Promise((resolve) => (release = resolve));
        coreCalls = 0;
        expect((await owner.patch(url, { slug, confirm_address_change: confirm })).status).toBe(200);
        // The old address, the new one and the workspace link.
        await vi.waitFor(() => expect(coreCalls).toBeGreaterThan(1));
        const made = notices.splice(0);
        return async () => {
          release();
          await Promise.all(made);
        };
      };
      const first = await change('corsi');
      const second = await change('');
      hold = null;
      await first();
      await second();
      await told();
      front.elsewhere();
      expect(await where('https://acme.example/uno')).toBe('200');
      expect(await where('https://acme.example/corsi/uno')).toBe('301 https://acme.example/uno');
    });

    it('leaves no loop when a change over many pages runs out of time', async () => {
      const paths = Array.from({ length: 10 }, (_, i) => `/pag-${i}`);
      for (const path of paths) {
        await publishPage('acme', { title: path, path, folder_id: inside, document: heading(path) });
      }
      await setAddress(site, { host: 'acme.example' });
      await setAddress(inside, { slug: 'corsi' });
      for (const path of paths) expect(await where(`https://acme.example${path}`)).toBe(`301 https://acme.example/corsi${path}`);
      await told();

      // The undo: the time for the copies ends when only some are made again.
      const clock = Date.now;
      coreCalls = 0;
      const late = vi.spyOn(Date, 'now').mockImplementation(() => clock() + (coreCalls > 4 ? 60_000 : 0));
      await setAddress(inside, { slug: '' });
      late.mockRestore();
      front.elsewhere();
      for (const path of paths) {
        expect(await where(`https://acme.example${path}`), path).toBe('200');
        expect(await where(`https://acme.example/corsi${path}`), path).toBe(`301 https://acme.example${path}`);
      }
    });

    it('leaves no loop when the core is down while a change is undone', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', folder_id: inside, document: heading('Uno') });
      await setAddress(site, { host: 'acme.example' });
      await setAddress(inside, { slug: 'corsi' });
      expect(await where('https://acme.example/uno')).toBe('301 https://acme.example/corsi/uno');
      await told();
      coreDown = true;
      await setAddress(inside, { slug: '' });
      coreDown = false;
      front.elsewhere();
      expect(await where('https://acme.example/uno')).toBe('200');
      expect(await where('https://acme.example/corsi/uno')).toBe('301 https://acme.example/uno');
    });

    it('shows at once a page published at an address another one left', async () => {
      const id = await publishPage('acme', { title: 'One', path: '/one', host: 'acme.example', document: heading('One') });
      expect((await owner.patch(`${BASE}/acme/pages/${id}`, { path: '/two' })).status).toBe(200);
      await told();
      expect(await where('https://acme.example/one')).toBe('301 https://acme.example/two');
      await publishPage('acme', { title: 'New', path: '/one', host: 'acme.example', document: heading('New one') });
      expect((await visit('https://acme.example/one')).text).toContain('New one');
      expect((await visit('https://acme.example/two')).text).toContain('One');
    });

    it('goes back to the workspace address when the domain is disconnected, and returns with it', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', folder_id: site, document: heading('Uno') });
      await setAddress(site, { host: 'acme.example' });
      const old = 'https://edge.example/p/acme/uno';
      expect(await where(old)).toBe('302 https://acme.example/uno');

      await stepUp(h, owner);
      for (const id of ['dom_acme', 'dom_www']) {
        expect((await owner.delete(`${BASE}/acme/domains/${id}`)).status).toBe(200);
      }
      await told();
      expect((await visit(old)).text).toContain('Uno');

      const tenant = await h.env.DB.prepare(`SELECT id FROM tenants WHERE slug = 'acme'`).first<{ id: string }>();
      await h.env.DB.prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('dom_back', ?, 'acme.example', 'app', 'verified', 0)`,
      )
        .bind(tenant!.id)
        .run();
      await (front.ctx.exports['PublicCache'] as { refresh(c: PublicCacheChange): Promise<unknown> }).refresh({
        purge: ['host:acme.example'],
        warm: [],
      });
      expect(await where(old)).toBe('302 https://acme.example/uno');
    });

    it('keeps the pages of a disconnected domain online when the core fails during a folder change', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', folder_id: site, document: heading('Uno') });
      await setAddress(site, { host: 'acme.example' });
      await stepUp(h, owner);
      for (const id of ['dom_acme', 'dom_www']) {
        expect((await owner.delete(`${BASE}/acme/domains/${id}`)).status).toBe(200);
      }
      await told();
      const link = 'https://edge.example/p/acme/uno';
      expect((await visit(link)).text).toContain('Uno');
      await told();
      coreDown = true;
      const code = { css: '.brand{color:red}' };
      expect((await owner.patch(`${BASE}/acme/pageFolders/${site}/code`, code)).status).toBe(200);
      await told();
      front.elsewhere();
      const answer = await visit(link);
      expect([answer.status, answer.text.includes('Uno')]).toEqual([200, true]);
    });

    it('keeps the workspace links in dev, where no domain leads to the local edge', async () => {
      const id = await publishPage('acme', { title: 'Uno', path: '/uno', host: 'acme.example', document: heading('Uno') });
      const link = 'https://edge.example/p/acme/uno';
      const shown = async () => (await owner.get(`${BASE}/acme/pages/${id}`)).body['public_url'];
      expect([await where(link), await shown()]).toEqual(['302 https://acme.example/uno', 'https://acme.example/uno']);
      h.env.ENVIRONMENT = 'dev';
      await (front.ctx.exports['PublicCache'] as { refresh(c: PublicCacheChange): Promise<unknown> }).refresh({
        purge: ['host:acme.example'],
        warm: [],
      });
      expect([await where(link), await shown()]).toEqual(['200', link]);
    });

    it('gives each page its own workspace link while the domain is disconnected', async () => {
      const first = await publishPage('acme', { title: 'Prima', path: '/offerta', folder_id: site, document: heading('Prima') });
      const second = await publishPage('acme', { title: 'Seconda', path: '/altra', folder_id: site, document: heading('Seconda') });
      await setAddress(site, { host: 'acme.example' });
      const at = (path: string) => `https://edge.example/p/acme${path}`;
      // The two pages swap their addresses on the domain.
      for (const [id, path] of [[first, '/attesa'], [second, '/offerta'], [first, '/altra']] as const) {
        expect((await owner.patch(`${BASE}/acme/pages/${id}`, { path })).status).toBe(200);
        await told();
        // Like the domain: the page that has the address now, else the one that left it.
        const now = path === '/attesa' ? '/attesa' : '/offerta';
        expect(await where(at('/offerta'))).toBe(`302 https://acme.example${now}`);
      }

      await stepUp(h, owner);
      for (const id of ['dom_acme', 'dom_www']) {
        expect((await owner.delete(`${BASE}/acme/domains/${id}`)).status).toBe(200);
      }
      await told();
      const links = (await owner.get(`${BASE}/acme/pages`)).body['data'] as { id: string; public_url: string }[];
      for (const [id, title, path] of [[first, 'Prima', '/altra'], [second, 'Seconda', '/offerta']] as const) {
        expect(links.find((page) => page.id === id)!.public_url).toBe(at(path));
        const answer = await visit(at(path));
        expect([answer.status, answer.text.includes(`<h1 class=`) && answer.text.includes(title)]).toEqual([200, true]);
      }
      // Nobody was ever given this one.
      expect(await where(at('/attesa'))).toBe('404');
    });

    it('serves the pages as before while the object of the workspace still runs the previous release', async () => {
      await publishPage('acme', { title: 'Uno', path: '/uno', host: 'acme.example', document: heading('Uno') });
      await publishPage('acme', { title: 'Due', path: '/due', document: heading('Due') });
      const { namespace } = tenants;
      h.env.TENANT_DB = {
        idFromName: (name: string) => namespace.idFromName(name),
        get: (id: DurableObjectId) => {
          const stub = namespace.get(id);
          return {
            crm: async (...call: Parameters<typeof stub.crm>) => {
              const result = (await stub.crm(...call)) as { value?: { moved_from?: unknown } };
              delete result.value?.moved_from;
              return result;
            },
          };
        },
      } as unknown as typeof h.env.TENANT_DB;
      for (const url of ['https://acme.example/uno', 'https://edge.example/p/acme/uno', 'https://edge.example/p/acme/due']) {
        files.objects.clear();
        front.elsewhere();
        expect(await where(url), url).toBe('200');
      }
    });

    it('sends old links to the host that serves the new path, when the domain and its www do not serve the same ones', async () => {
      await h.env.DB.prepare(`UPDATE domains SET paths = '["/offerte"]' WHERE id = 'dom_acme'`).run();
      const id = await publishPage('acme', { title: 'Uno', path: '/offerte/uno', host: 'acme.example', document: heading('Uno') });
      for (const path of ['/offerte/due', '/nuova']) {
        expect((await owner.patch(`${BASE}/acme/pages/${id}`, { path })).status).toBe(200);
        await told();
        const onlyWww = path === '/nuova' ? 'www.' : '';
        expect(await where('https://acme.example/offerte/uno')).toBe(`301 https://${onlyWww}acme.example${path}`);
        expect(await where('https://www.acme.example/offerte/uno')).toBe(`301 https://www.acme.example${path}`);
      }
    });

    it('never sends visitors or funnels to a domain that is not connected', async () => {
      const id = await publishPage('acme', { title: 'Uno', path: '/uno', host: 'spento.example', document: heading('Uno') });
      expect((await visit('https://edge.example/p/acme/uno')).text).toContain('Uno');
      const funnel = async () => {
        const tenant = await h.env.DB.prepare(`SELECT id FROM tenants WHERE slug = 'acme'`).first<{ id: string }>();
        const client = { ip: null, userAgent: null, country: null, visitorId: null, referer: null, acceptLanguage: null };
        const { body } = await handlePagePublicUrlOp(h.env, waits.ctx, client, { tenant_id: tenant!.id, page_id: id });
        return body.ok ? body.value.url : body.error;
      };
      expect(await funnel()).toBe('https://edge.example/p/acme/uno');
      // Only its twin is connected, and only on some paths.
      await h.env.DB.prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, paths, created_at)
         SELECT 'dom_twin', tenant_id, 'www.spento.example', 'app', 'verified', '["/uno"]', 0 FROM domains WHERE id = 'dom_acme'`,
      ).run();
      expect(await funnel()).toBe('https://www.spento.example/uno');
      await h.env.DB.prepare(`UPDATE domains SET status = 'pending' WHERE id = 'dom_twin'`).run();
      expect(await funnel()).toBe('https://edge.example/p/acme/uno');
      await h.env.DB.prepare(`UPDATE domains SET status = 'verified' WHERE id = 'dom_twin'`).run();
      await h.env.DB.prepare(`UPDATE domains SET paths = '["/altro"]' WHERE id = 'dom_twin'`).run();
      expect(await funnel()).toBe('https://edge.example/p/acme/uno');
      // Pages could be given a click tracking domain by hand: it answers them too. An email domain does not.
      await h.env.DB.prepare(`UPDATE domains SET kind = 'tracking', paths = '[]' WHERE id = 'dom_twin'`).run();
      expect(await funnel()).toBe('https://www.spento.example/uno');
      await h.env.DB.prepare(`UPDATE domains SET kind = 'sending' WHERE id = 'dom_twin'`).run();
      expect(await funnel()).toBe('https://edge.example/p/acme/uno');
    });
  });

  it('puts a folder code change online at once on every page of the workspace', async () => {
    const folder = await owner.post(`${BASE}/acme/pageFolders`, { name: 'Brand' });
    const folderId = String(folder.body['id']);
    await publishPage('acme', {
      title: 'Coded',
      path: '/coded',
      host: 'acme.example',
      folder_id: folderId,
      document: heading('Coded'),
    });
    expect((await visit('https://acme.example/coded')).text).not.toContain('.brand{');
    const changed = await owner.request('PATCH', `${BASE}/acme/pageFolders/${folderId}/code`, {
      css: '.brand{color:red}',
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    await told();
    expect((await visit('https://acme.example/coded')).text).toContain('.brand{color:red}');
  });

  it('does not make the first visitor of another data center wait for the core', async () => {
    const id = await publishPage('acme', {
      title: 'Far',
      path: '/far',
      host: 'acme.example',
      document: heading('Near'),
    });
    await visit('https://acme.example/far');
    await told();
    front.elsewhere();
    clearShortlinkCaches();
    coreCalls = 0;
    expect((await visit('https://acme.example/far')).text).toContain('Near');
    expect(coreCalls).toBe(0);

    // An old copy is still served, and renewed behind the visit. Here the change went unnoticed.
    await owner.request('PUT', `${BASE}/acme/pages/${id}/draft`, {
      document: heading('Newer'),
      base_revision: 1,
    });
    const { refresh } = front.ctx.exports['PublicCache'] as Record<string, unknown>;
    Object.assign(front.ctx.exports['PublicCache'] as object, {
      refresh: () => Promise.reject(new Error('lost')),
    });
    expect((await owner.post(`${BASE}/acme/pages/${id}/publish`)).status).toBe(200);
    await Promise.allSettled(notices.splice(0));
    Object.assign(front.ctx.exports['PublicCache'] as object, { refresh });
    files.age(10 * 60_000);
    front.elsewhere();
    expect((await visit('https://acme.example/far')).text).toContain('Near');
    await told();
    front.elsewhere();
    expect((await visit('https://acme.example/far')).text).toContain('Newer');
  });

  it('never brings a withdrawn page back from its copy, nor lets an older answer replace a newer one', async () => {
    const id = await publishPage('acme', {
      title: 'Race',
      path: '/race',
      host: 'acme.example',
      document: heading('Old'),
    });
    files.age(10 * 60_000);
    front.elsewhere();
    // A visit starts renewing the old copy; the publish writes the new one before it ends.
    let release = () => {};
    await visit('https://acme.example/');
    hold = new Promise((resolve) => (release = resolve));
    coreCalls = 0;
    expect((await visit('https://acme.example/race')).text).toContain('Old');
    await vi.waitFor(() => expect(coreCalls).toBe(1));
    hold = null;
    await owner.request('PUT', `${BASE}/acme/pages/${id}/draft`, {
      document: heading('New'),
      base_revision: 1,
    });
    await owner.post(`${BASE}/acme/pages/${id}/publish`);
    await Promise.all(notices.splice(0));
    release();
    await told();
    front.elsewhere();
    expect((await visit('https://acme.example/race')).text).toContain('New');

    await owner.post(`${BASE}/acme/pages/${id}/unpublish`);
    await told();
    expect([...files.objects.keys()].some((k) => k.includes('race'))).toBe(false);
    front.elsewhere();
    expect((await visit('https://acme.example/race')).status).toBe(404);
  });

  it('does not let a slow first answer replace a publish', async () => {
    const id = await publishPage('acme', {
      title: 'First',
      path: '/first',
      host: 'acme.example',
      document: heading('Old'),
    });
    files.objects.clear();
    front.elsewhere();
    await visit('https://acme.example/other');
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    coreCalls = 0;
    const slow = visit('https://acme.example/first');
    await vi.waitFor(() => expect(coreCalls).toBe(1));
    hold = null;
    await owner.request('PUT', `${BASE}/acme/pages/${id}/draft`, {
      document: heading('New'),
      base_revision: 1,
    });
    await owner.post(`${BASE}/acme/pages/${id}/publish`);
    await Promise.all(notices.splice(0));
    release();
    expect((await slow).text).toContain('Old');
    await told();
    front.elsewhere();
    expect((await visit('https://acme.example/first')).text).toContain('New');
  });

  it('keeps the pages online when the core fails in the middle of a folder change', async () => {
    const folder = await owner.post(`${BASE}/acme/pageFolders`, { name: 'Brand' });
    const folderId = String(folder.body['id']);
    for (const path of ['/uno', '/due', '/tre']) {
      await publishPage('acme', {
        title: path,
        path,
        host: 'acme.example',
        folder_id: folderId,
        document: heading(`Page ${path}`),
      });
    }
    coreDown = true;
    await owner.request('PATCH', `${BASE}/acme/pageFolders/${folderId}/code`, {
      css: '.brand{color:red}',
    });
    await told();
    expect((await visit('https://acme.example/uno')).text).toContain('Page /uno');
    // A single page is another matter: what was withdrawn must not stay.
    coreDown = false;
    await owner.request('PATCH', `${BASE}/acme/pageFolders/${folderId}/code`, {
      css: '.brand{color:blue}',
    });
    await told();
    for (const path of ['/uno', '/due', '/tre']) {
      expect((await visit(`https://acme.example${path}`)).text).toContain('.brand{color:blue}');
    }
  });

  it('keeps images ready, a year in the browser, and drops them when the file is deleted', async () => {
    const file = '01HXMEDIA00000000000000000.png';
    tenants.tenant('t_acme').op('pages.createMedia', {
      id: file.slice(0, 26),
      r2_key: `tenants/t_acme/media/${file}`,
      file,
      filename: 'logo.png',
      content_type: 'image/png',
      size: 4,
      sha256: 'deadbeef',
    });
    await media.put(`tenants/t_acme/media/${file}`, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const url = `https://acme.example/m/acme/${file}`;
    const first = await visit(url);
    expect(first.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect([...first.headers.keys()].filter((name) => name.startsWith('x-browser'))).toEqual([]);
    coreCalls = 0;
    expect((await visit(url)).status).toBe(200);
    expect(coreCalls).toBe(0);
    expect((await owner.delete(`${BASE}/acme/media/${file.slice(0, 26)}`)).status).toBe(200);
    await told();
    expect((await visit(url)).status).toBe(404);
  });

  it('takes the pages of a removed domain offline', async () => {
    await publishPage('acme', {
      title: 'Gone',
      path: '/gone',
      host: 'acme.example',
      document: heading('Gone'),
    });
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('dom_www', 't_acme', 'www.acme.example', 'app', 'verified', 0)`,
    ).run();
    expect((await visit('https://acme.example/gone')).status).toBe(200);
    expect((await visit('https://www.acme.example/gone')).status).toBe(200);
    await h.env.DB.prepare(`DELETE FROM domains WHERE id = 'dom_www'`).run();
    await stepUp(h, owner);
    const removed = await owner.delete(`${BASE}/acme/domains/dom_acme`);
    expect(removed.status, JSON.stringify(removed.body)).toBeLessThan(300);
    await told();
    expect((await visit('https://acme.example/gone')).status).toBe(404);
    expect((await visit('https://www.acme.example/gone')).status).toBe(404);
  });

  it('keeps the page online while the core is down and never stores the failure', async () => {
    await publishPage('acme', {
      title: 'Up',
      path: '/up',
      host: 'acme.example',
      document: heading('Still here'),
    });
    front.clock.now += 3600;
    coreDown = true;
    expect((await visit('https://acme.example/up')).text).toContain('Still here');
    await told();
    expect((await visit('https://acme.example/up')).text).toContain('Still here');
    expect((await visit('https://acme.example/other')).status).toBe(503);
    coreDown = false;
    expect((await visit('https://acme.example/other')).status).toBe(404);
  });

  it('shares the form configuration, adding the country of each visitor', async () => {
    const form = await owner.post(`${BASE}/acme/forms`, {
      name: 'Lead',
      definition: leadDefinition(),
    });
    const id = String(form.body['id']);
    const url = `https://edge.example/f/acme/${id}/config`;
    const config = async (country: string) => {
      const res = await visit(url, {}, country);
      expect(res.status).toBe(200);
      return JSON.parse(res.text) as { name: string; visitor_country: string | null };
    };
    expect((await config('IT')).visitor_country).toBe('IT');
    expect((await config('ES')).visitor_country).toBe('ES');
    expect((await config('')).visitor_country).toBeNull();
    expect(front.asked.filter((key) => key.startsWith('/form'))).toHaveLength(1);

    expect((await owner.patch(`${BASE}/acme/forms/${id}`, { name: 'Renamed' })).status).toBe(200);
    await told();
    expect((await config('IT')).name).toBe('Renamed');
    expect((await visit('https://edge.example/f/rival/' + id + '/config')).status).toBe(404);
  });
});

describe('synced templates', () => {
  const block = (title: string) => ({
    editorKind: 'canvas',
    body: [{ id: 'box', type: 'container', children: [{ id: 't', type: 'heading', settings: { title } }] }],
  });
  const withRef = (title: string, templateId: string) => ({
    editorKind: 'canvas',
    body: [
      { id: 'root', type: 'container', children: [{ id: 'h', type: 'heading', settings: { title } }] },
      { id: 'foot', type: 'templateRef', settings: { templateId } },
    ],
  });
  const tpl = (id: string) => `${BASE}/acme/pages/${id}`;
  /** The outcome is written by background work after the answer: wait for it. */
  const settledSync = async (id: string) => {
    for (let i = 0; i < 50; i += 1) {
      const sync = (await owner.get(tpl(id))).body['template_sync'] as { state: string } | undefined;
      if (sync !== undefined && sync.state !== 'running') return sync;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('template update never ended');
  };

  async function newTemplate(title: string): Promise<string> {
    const created = await owner.post(`${BASE}/acme/pageTemplates`, { title: 'Footer', document: block(title) });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body['kind']).toBe('template');
    const id = String(created.body['id']);
    expect((await owner.post(`${tpl(id)}/publish`)).status).toBe(200);
    await told();
    return id;
  }

  it('"Update pages" puts the new version on every published page that uses it, not on drafts', async () => {
    const id = await newTemplate('Footer v1');
    await publishPage('acme', { title: 'One', path: '/one', host: 'acme.example', document: withRef('Page one', id) });
    await publishPage('acme', { title: 'Two', path: '/two', host: 'acme.example', document: withRef('Page two', id) });
    const draft = await owner.post(`${BASE}/acme/pages`, { title: 'Draft', path: '/draft', document: withRef('Draft', id) });
    for (const path of ['/one', '/two']) expect((await visit(`https://acme.example${path}`)).text).toContain('Footer v1');
    // The ready copies carry the template: "Update pages" finds them by it.
    const tagged = [...files.objects.values()].filter((o) => o.customMetadata['tags']?.split(',').includes(`tpl:${id}`));
    expect(tagged).toHaveLength(2);
    // The template itself is never served, nor listed in the sitemap.
    expect((await visit(`https://edge.example/p/acme/_template/${id.toLowerCase()}`)).status).toBe(404);
    expect((await visit('https://acme.example/sitemap.xml')).text).not.toContain('_template');

    // Saving the template changes nothing online: only "Update pages" does.
    const current = await owner.get(tpl(id));
    const saved = await owner.request('PUT', `${tpl(id)}/draft`, {
      document: block('Footer v2'),
      base_revision: current.body['draft_revision'],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await told();
    expect((await visit('https://acme.example/one')).text).toContain('Footer v1');

    const usage = await owner.get(`${tpl(id)}/usage`);
    expect(usage.status).toBe(200);
    const used = usage.body['data'] as Array<{ title: string; live: boolean }>;
    expect(used.map((p) => [p.title, p.live])).toEqual([
      ['Draft', false],
      ['One', true],
      ['Two', true],
    ]);

    const published = await owner.post(`${tpl(id)}/publish`);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect((published.body['page'] as Record<string, unknown>)['template_sync']).toMatchObject({ state: 'running', pages: 2 });
    await told();
    expect(await settledSync(id)).toMatchObject({ state: 'done', pages: 2 });
    expect((await visit('https://acme.example/one')).text).toContain('Footer v2');
    expect((await visit('https://acme.example/two')).text).toContain('Footer v2');
    // A visitor of another data center gets the new version too.
    front.elsewhere();
    expect((await visit('https://acme.example/two')).text).toContain('Footer v2');

    const log = await h.env.DB.prepare(`SELECT action FROM audit_log WHERE target = ? ORDER BY created_at`).bind(id).all<{ action: string }>();
    expect(log.results.map((r) => r.action)).toEqual(
      expect.arrayContaining(['pages.template_created', 'pages.template_published', 'pages.template_pages_updated']),
    );
    expect(draft.status).toBe(201);
  });

  it('says so when the pages could not be updated, and lets the user try again', async () => {
    const id = await newTemplate('Footer v1');
    await publishPage('acme', { title: 'One', path: '/one', host: 'acme.example', document: withRef('Page one', id) });
    const analytics = h.env.ANALYTICS;
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get: () => ({ refreshPublicCache: () => Promise.reject(new Error('edge unreachable')) }),
    } as unknown as typeof h.env.ANALYTICS;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      expect((await owner.post(`${tpl(id)}/publish`)).status).toBe(200);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await settledSync(id)).toMatchObject({ state: 'failed', pages: 1, error: 'edge unreachable' });
    } finally {
      vi.useRealTimers();
      h.env.ANALYTICS = analytics;
    }
    const retried = await owner.post(`${tpl(id)}/updatePages`);
    expect(retried.status, JSON.stringify(retried.body)).toBe(202);
    await told();
    expect(await settledSync(id)).toMatchObject({ state: 'done', pages: 1 });
    expect((await visit('https://acme.example/one')).text).toContain('Footer v1');
  });

  it('warns when a page is published with a template that is not online, and ends an update the runtime stopped', async () => {
    const draftOnly = await owner.post(`${BASE}/acme/pageTemplates`, { title: 'Draft footer', document: block('Never live') });
    const draftId = String(draftOnly.body['id']);
    const page = await owner.post(`${BASE}/acme/pages`, { title: 'Early', path: '/early', document: withRef('Early', draftId) });
    const published = await owner.post(`${BASE}/acme/pages/${String(page.body['id'])}/publish`);
    expect(published.status).toBe(200);
    const warnings = published.body['warnings'] as Array<{ message: string }>;
    expect(warnings.some((w) => w.message.includes(`synced template ${draftId} is missing, archived or not published`))).toBe(true);

    const id = await newTemplate('Footer v1');
    await publishPage('acme', { title: 'One', path: '/one', host: 'acme.example', document: withRef('Page one', id) });
    const analytics = h.env.ANALYTICS;
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get: () => ({ refreshPublicCache: () => new Promise(() => undefined) }),
    } as unknown as typeof h.env.ANALYTICS;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      expect((await owner.post(`${tpl(id)}/publish`)).status).toBe(200);
      expect((await owner.get(tpl(id))).body['template_sync']).toMatchObject({ state: 'running' });
      vi.setSystemTime(Date.now() + 4 * 60_000);
      expect((await owner.get(tpl(id))).body['template_sync']).toMatchObject({ state: 'failed', pages: 1 });
    } finally {
      vi.useRealTimers();
      h.env.ANALYTICS = analytics;
    }
  });

  it('keeps a used template from the trash, and a template out of another template', async () => {
    const id = await newTemplate('Footer v1');
    const page = await owner.post(`${BASE}/acme/pages`, { title: 'User', path: '/user', document: withRef('User', id) });
    const refused = await owner.delete(tpl(id));
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(String(refused.body['message'])).toContain('User');

    const nested = await owner.post(`${BASE}/acme/pageTemplates`, { title: 'Nested', document: withRef('x', id) });
    expect(nested.status).toBe(422);
    const other = await newTemplate('Other');
    const current = await owner.get(tpl(other));
    const nestedSave = await owner.request('PUT', `${tpl(other)}/draft`, {
      document: withRef('x', id),
      base_revision: current.body['draft_revision'],
    });
    expect(nestedSave.status).toBe(422);
    expect((await owner.patch(tpl(other), { path: '/somewhere' })).status).toBe(422);
    expect((await owner.post(`${tpl(other)}/unpublish`)).status).toBe(422);

    // Once no page uses it, it can go.
    expect((await owner.delete(`${BASE}/acme/pages/${String(page.body['id'])}`)).status).toBe(200);
    expect((await owner.delete(tpl(id))).status).toBe(200);
  });

  it('finds the pages of a long template id and lists templates apart from pages', async () => {
    // instr, not LIKE: SQLite of Durable Objects and D1 refuses LIKE patterns over 50 bytes.
    const id = await newTemplate('Footer v1');
    expect(`"templateId":"${id}"`.length).toBeGreaterThan(20);
    await owner.post(`${BASE}/acme/pages`, { title: 'User', path: '/user', document: withRef('User', id) });
    expect(((await owner.get(`${tpl(id)}/usage`)).body['data'] as unknown[]).length).toBe(1);

    const pages = (await owner.get(`${BASE}/acme/pages`)).body['data'] as Array<{ kind: string }>;
    expect(pages.every((p) => p.kind === 'page')).toBe(true);
    const templates = (await owner.get(`${BASE}/acme/pages?kind=template`)).body['data'] as Array<{ id: string }>;
    expect(templates.map((p) => p.id)).toEqual([id]);

    const contents = await owner.get(`${BASE}/acme/pageTemplates/contents?ids=${id},missing`);
    expect(Object.keys(contents.body['data'] as object)).toEqual([id]);
  });
});
