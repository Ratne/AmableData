import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheKey } from '../../../edge/src/public/cached';
import { variantKeys, resetVariantState } from '../../src/pages/variants';
import { handleEdgeGateway } from '../../src/public/gateway';
import type { TestTenant } from '../crm/helpers';
import { collectWaits, inspectableTenantDb } from '../forms/helpers';
import { createHarness, seedTenant, type Harness } from '../helpers/harness';
import { fakeR2 } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const PHOTO = '01HXPH0T000000000000000000.png';
const CLIP = '01HXC11P000000000000000000.gif';
const ORIGINAL = new Uint8Array(1000).fill(7);
const CHROME = 'image/avif,image/webp,image/apng,*/*;q=0.8';
const OLD_SAFARI = 'image/webp,*/*';
const ANCIENT = 'image/png,*/*';

let h: Harness;
let db: TestTenant;
let env: EdgeEnv;
let files: ReturnType<typeof fakeR2>;
let waits: ReturnType<typeof collectWaits>;
/** What the fake Images was asked to make, and how it answers. */
let made: string[];
let answer: (asked: string) => { bytes: number; type?: string };

const fakeImages = () => {
  const handle = (width: string): object => ({
    transform: (t: { width: number }) => handle(String(t.width)),
    output: async ({ format, quality }: { format: string; quality?: number }) => {
      expect(quality).toBeGreaterThan(0);
      const asked = `${width} ${format}`;
      made.push(asked);
      const { bytes, type = format } = answer(asked);
      return {
        contentType: () => type,
        response: () =>
          new Response(new Uint8Array(bytes).fill(1), { headers: { 'content-type': type } }),
      };
    },
  });
  return {
    input: () => handle('full'),
    info: async () => ({ width: 1080, height: 1350, fileSize: 1000, format: 'image/png' }),
  } as unknown as ImagesBinding;
};

const get = async (path: string, accept = CHROME, headers: Record<string, string> = {}) => {
  const res = await edgeApp.request(
    `https://t.acme.example${path}`,
    { headers: { accept, ...headers } },
    env,
    waits.ctx,
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    cache: res.headers.get('cache-control'),
    vary: res.headers.get('vary'),
    bytes,
  };
};
const isOriginal = (res: { bytes: Uint8Array }) =>
  Buffer.from(res.bytes).equals(Buffer.from(ORIGINAL));

beforeEach(async () => {
  resetVariantState();
  made = [];
  answer = () => ({ bytes: 100 });
  h = await createHarness();
  const tenants = inspectableTenantDb();
  files = fakeR2();
  Object.assign(h.env, {
    TENANT_DB: tenants.namespace,
    FILES: files,
    IMAGES: fakeImages(),
    EDGE_GATEWAY_SECRET: 'variants',
  });
  const acme = await seedTenant(h, 'acme');
  db = tenants.tenant(acme.id);
  waits = collectWaits();
  env = {
    EDGE_GATEWAY_SECRET: 'variants',
    ANALYTICS: { idFromName: (n: string) => n, get: () => ({ indexList: async () => [] }) },
    CORE: {
      fetch: (i: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(new Request(i, init), h.env, waits.ctx),
    },
  } as unknown as EdgeEnv;
  for (const [file, type] of [
    [PHOTO, 'image/png'],
    [CLIP, 'image/gif'],
  ] as const) {
    const r2_key = `tenants/${acme.id}/media/${file}`;
    db.op('pages.createMedia', {
      id: file.slice(0, 26),
      r2_key,
      file,
      filename: 'photo.png',
      content_type: type,
      size: ORIGINAL.length,
      sha256: 'ab',
    });
    await files.put(r2_key, ORIGINAL);
  }
});

afterEach(() => vi.useRealTimers());

describe('lighter images', () => {
  it('serves the original at once, then the format each browser can show', async () => {
    const url = `/m/acme/${PHOTO}?w=640`;
    const first = await get(url);
    expect([first.status, first.type, first.cache, first.vary]).toEqual([
      200,
      'image/png',
      'public, max-age=30',
      'accept',
    ]);
    expect(isOriginal(first)).toBe(true);
    await waits.flush();
    const second = await get(url);
    expect([second.type, second.cache, second.bytes.length]).toEqual([
      'image/avif',
      'public, max-age=31536000, immutable',
      100,
    ]);
    await get(url, OLD_SAFARI);
    await get(url, ANCIENT);
    await waits.flush();
    expect((await get(url, OLD_SAFARI)).type).toBe('image/webp');
    const ancient = await get(url, ANCIENT);
    expect([ancient.type, ancient.bytes.length]).toEqual(['image/png', 100]);
    expect(made).toEqual(['640 image/avif', '640 image/webp', '640 image/png']);
  });

  it('says the type it really got: a large AVIF comes back as WebP', async () => {
    answer = () => ({ bytes: 100, type: 'image/webp' });
    await get(`/m/acme/${PHOTO}?w=1920`);
    await waits.flush();
    expect((await get(`/m/acme/${PHOTO}?w=1920`)).type).toBe('image/webp');
  });

  it('leaves the plain address, other widths, GIF and Range requests as they were', async () => {
    for (const path of [
      `/m/acme/${PHOTO}`,
      `/m/acme/${PHOTO}?w=641`,
      `/m/acme/${PHOTO}?w=99999`,
      `/m/acme/${CLIP}?w=640`,
    ]) {
      const res = await get(path);
      expect(isOriginal(res), path).toBe(true);
      expect([res.cache, res.vary], path).toEqual(['public, max-age=31536000, immutable', null]);
    }
    expect((await get(`/m/acme/${PHOTO}?w=640`, CHROME, { range: 'bytes=0-9' })).status).toBe(206);
    // An old browser asking for the same size has nothing to gain.
    expect(isOriginal(await get(`/m/acme/${PHOTO}?w=full`, ANCIENT))).toBe(true);
    await waits.flush();
    expect(made).toEqual([]);
  });

  it('keeps each version apart in the public cache', () => {
    const address = `https://t.acme.example/m/acme/${PHOTO}`;
    const keys = ['', '640.avif', '640.webp', '320.avif'].map(
      (v) => cacheKey('media', address, v).url,
    );
    expect(new Set(keys).size).toBe(4);
    expect(cacheKey('media', `${address}?w=640&gclid=1`, '640.avif').url).toBe(keys[1]);
  });

  it('keeps the original when the new one is not lighter', async () => {
    answer = () => ({ bytes: 5000 });
    await get(`/m/acme/${PHOTO}?w=640`);
    await waits.flush();
    const kept = await get(`/m/acme/${PHOTO}?w=640`);
    expect(isOriginal(kept)).toBe(true);
    expect(kept.cache).toContain('immutable');
    await waits.flush();
    expect(made).toHaveLength(1);
  });

  it('tries again a day after an error, serving the original meanwhile', async () => {
    const ask = async () => {
      const res = await get(`/m/acme/${PHOTO}?w=320`);
      await waits.flush();
      return res;
    };
    answer = () => {
      throw Object.assign(new Error('internal'), { code: 9516 });
    };
    await ask();
    const meanwhile = await ask();
    expect([isOriginal(meanwhile), meanwhile.cache]).toEqual([true, 'public, max-age=30']);
    expect(made).toHaveLength(1);
    answer = () => ({ bytes: 100 });
    vi.useFakeTimers({ now: Date.now() + 25 * 60 * 60_000, toFake: ['Date'] });
    await ask();
    expect((await ask()).type).toBe('image/avif');
    expect(made).toHaveLength(2);
  });

  it('never freezes an animated image on its first frame', async () => {
    const key = [...files.objects.keys()].find((k) => k.endsWith(PHOTO))!;
    const moving = new Uint8Array(ORIGINAL);
    moving.set(new TextEncoder().encode('acTL'), 37);
    await files.put(key, moving);
    await get(`/m/acme/${PHOTO}?w=640`);
    await waits.flush();
    const res = await get(`/m/acme/${PHOTO}?w=640`);
    expect(Buffer.from(res.bytes).equals(Buffer.from(moving))).toBe(true);
    expect(res.cache).toContain('immutable');
    expect(made).toEqual([]);
  });

  it('stops asking when the free monthly quota is used up, and starts again later', async () => {
    answer = () => {
      throw Object.assign(new Error('quota'), { code: 9422 });
    };
    for (const width of [320, 640, 960]) {
      expect(isOriginal(await get(`/m/acme/${PHOTO}?w=${String(width)}`))).toBe(true);
      await waits.flush();
    }
    expect(made).toHaveLength(1);
    answer = () => ({ bytes: 100 });
    resetVariantState();
    await get(`/m/acme/${PHOTO}?w=320`);
    await waits.flush();
    expect((await get(`/m/acme/${PHOTO}?w=320`)).type).toBe('image/avif');
  });

  it('serves nothing lighter of a deleted file, and knows every object to remove with it', async () => {
    await get(`/m/acme/${PHOTO}?w=640`);
    await waits.flush();
    const key = [...files.objects.keys()].find((k) => k.endsWith(PHOTO))!;
    const stored = [...files.objects.keys()].filter((k) => k.includes('/media-variants/'));
    expect(stored).toHaveLength(1);
    expect(variantKeys(key)).toEqual(expect.arrayContaining(stored));
    db.op('pages.deleteMedia', { id: PHOTO.slice(0, 26) });
    expect((await get(`/m/acme/${PHOTO}?w=640`)).status).toBe(404);
  });

  it('works with a core that does not know the versions yet, and without Images', async () => {
    const core = env.CORE!;
    const old = {
      fetch: async (i: RequestInfo, init?: RequestInit) =>
        String(init?.body).includes('"variant"')
          ? new Response('{}', { status: 400 })
          : core.fetch(i, init),
    };
    env.CORE = old as unknown as Fetcher;
    const fallback = await get(`/m/acme/${PHOTO}?w=640`);
    expect([isOriginal(fallback), fallback.cache]).toEqual([true, 'public, max-age=30']);
    env.CORE = core;
    delete h.env.IMAGES;
    expect(isOriginal(await get(`/m/acme/${PHOTO}?w=640`))).toBe(true);
  });
});

describe('published pages', () => {
  const publish = (input: Record<string, unknown>, settings = {}) => {
    const page = db.op('pages.create', { title: 'P', ...input } as never);
    db.op('pages.update', { id: page.id, data: { settings } });
    db.op('pages.publish', { id: page.id });
  };
  const html = async (path: string) => Buffer.from((await get(`/p/acme${path}`)).bytes).toString();

  it('measures the images once and prepares their versions before anyone asks', async () => {
    publish({
      path: '/photo',
      document: {
        editorKind: 'canvas',
        body: [{ id: 'i', type: 'image', settings: { image: { url: `/m/acme/${PHOTO}` } } }],
      },
    });
    expect(await html('/photo')).toContain(`width="1080" height="1350"`);
    expect(db.op('pages.mediaByFile', { file: PHOTO })).toMatchObject({
      width: 1080,
      height: 1350,
    });
    await waits.flush();
    expect([...new Set(made)].sort()).toEqual(
      ['320', '640', '960', 'full'].flatMap((w) => [`${w} image/avif`, `${w} image/webp`]).sort(),
    );
    expect(made).toHaveLength(8);
    const count = made.length;
    await html('/photo');
    await waits.flush();
    expect(made).toHaveLength(count);
  });

  it('follows the switch of an HTML page, on unless turned off', async () => {
    const document = {
      editorKind: 'html',
      html: `<html><body><img src="/m/acme/${PHOTO}"></body></html>`,
    };
    publish({ path: '/on', document });
    publish({ path: '/off', document }, { optimize_images: false });
    expect(await html('/on')).toContain(`<img src="/m/acme/${PHOTO}?w=full">`);
    made = [];
    expect(await html('/off')).toBe(document.html);
  });

  it('does not change the page of an installation without Images', async () => {
    delete h.env.IMAGES;
    const document = {
      editorKind: 'html',
      html: `<html><body><img src="/m/acme/${PHOTO}"></body></html>`,
    };
    publish({ path: '/plain', document });
    expect(await html('/plain')).toBe(document.html);
  });
});
