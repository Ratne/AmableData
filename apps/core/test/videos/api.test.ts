import {
  videoGallerySchema,
  videoListSchema,
  videoSchema,
  videoStatsSchema,
  videoTemplateSchema,
  type Video,
} from '@amable/api-types';
import { beforeEach, describe, expect, it } from 'vitest';
import { publishingOpenApiDocument } from '../../src/public/mount';
import type { TestTenant } from '../crm/helpers';
import { inspectableTenantDb } from '../forms/helpers';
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
import { fakeR2 } from '../pages/helpers';
import { button, html, newVideo, readyVersion, viewing } from './helpers';

const BASE = '/api/v2/t/acme';
/** Well formed, of nothing. */
const NOBODY = '01JZZZZZZZZZZZZZZZZZZZZZZZ';

let h: Harness;
let t: TestTenant;
let owner: TestClient;

beforeEach(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  await seedTenant(h, 'acme');
  await seedTenant(h, 'beta');
  t = tenants.tenant('t_acme');
  h.env.FILES = fakeR2();
  owner = await member('owner');
});

async function member(role: Parameters<typeof addMember>[3], slug = 'acme'): Promise<TestClient> {
  const user = await seedUser(h, { email: `${role}@${slug}.test` });
  await addMember(h, user.id, `t_${slug}`, role);
  return login(h, user.email);
}

/** A client that works with an API key of the owner. */
async function keyClient(scopes: string[]) {
  await stepUp(h, owner);
  const res = await owner.post('/api/t/acme/api-keys', { name: scopes.join(' '), scopes });
  expect(res.status).toBe(201);
  const headers = { authorization: `Bearer ${String(res.body['key'])}`, origin: '' };
  const client = h.client();
  return {
    get: (path: string) => client.get(path, headers),
    post: (path: string, body: unknown) => client.post(path, body, headers),
    patch: (path: string, body: unknown) => client.patch(path, body, headers),
  };
}

const create = async (body: Record<string, unknown> = { name: 'Launch' }): Promise<Video> => {
  const res = await owner.post(`${BASE}/videos`, body);
  expect(res.status).toBe(201);
  return res.body as unknown as Video;
};
const detail = (body: Record<string, unknown>) =>
  (body['details'] as Array<{ path: string }>).map((issue) => issue.path);
const audits = async (target?: string) =>
  (
    await h.env.DB.prepare(
      `SELECT action, target, details FROM audit_log WHERE tenant_id = 't_acme' AND action LIKE 'videos.%' ORDER BY rowid`,
    ).all<{ action: string; target: string | null; details: string | null }>()
  ).results
    .filter((row) => target === undefined || row.target === target)
    .map((row) => [row.action, JSON.parse(row.details ?? '{}') as unknown]);

interface Operation {
  method: string;
  path: string;
  permission: unknown;
}
/** The routes of the module, as the published document lists them. */
const operations = (): Operation[] =>
  Object.entries(publishingOpenApiDocument().paths ?? {})
    .filter(([path]) =>
      /^\/video(?:s|Settings|Folders|Templates|Galleries|Versions)(?:\/|$)/.test(path),
    )
    .flatMap(([path, item]) =>
      Object.entries(item as Record<string, Record<string, unknown>>).map(
        ([method, operation]) => ({
          method,
          path,
          permission: operation['x-amable-permission'],
        }),
      ),
    );
const address = (path: string, base = BASE) =>
  base +
  path
    .replace('{id}', NOBODY)
    .replace('{locale}', 'it')
    .replace('{part}', '1')
    .replace('{file}', 'master.m3u8');

describe('routes and permissions', () => {
  it('every route is in the document: reading asks videos:read, all the rest videos:write', () => {
    const found = operations();
    expect(found.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(
      [
        'get /videoSettings',
        'patch /videoSettings',
        'get /videoFolders',
        'post /videoFolders',
        'patch /videoFolders/{id}',
        'delete /videoFolders/{id}',
        'get /videoTemplates',
        'post /videoTemplates',
        'patch /videoTemplates/{id}',
        'delete /videoTemplates/{id}',
        'get /videoGalleries',
        'post /videoGalleries',
        'get /videoGalleries/{id}',
        'patch /videoGalleries/{id}',
        'delete /videoGalleries/{id}',
        'get /videos',
        'post /videos',
        'get /videos/{id}',
        'patch /videos/{id}',
        'delete /videos/{id}',
        'post /videos/{id}/restore',
        'post /videos/{id}/apply-template',
        'get /videos/{id}/embed',
        'get /videos/{id}/stats',
        'get /videos/{id}/captions/{locale}',
        'put /videos/{id}/captions/{locale}',
        'delete /videos/{id}/captions/{locale}',
        'post /videos/{id}/uploads',
        'delete /videos/{id}/uploads',
        'put /videos/{id}/uploads/parts/{part}',
        'post /videos/{id}/uploads/complete',
        'post /videos/{id}/upload-url',
        'post /videos/{id}/import',
        'post /videos/{id}/retry',
        'get /videoVersions/{id}/hls/{file}',
        'get /videoVersions/{id}/source',
      ].sort(),
    );
    for (const { method, path, permission } of found) {
      expect(permission, `${method} ${path}`).toBe(
        method === 'get' ? 'videos:read' : 'videos:write',
      );
    }
  });

  it('a member without the permission gets 403 everywhere, who only reads on every change', async () => {
    const sales = await member('sales');
    const viewer = await member('viewer');
    const stranger = h.client();
    const before = await audits();
    for (const { method, path } of operations()) {
      const name = `${method} ${path}`;
      const send = (client: TestClient) =>
        method === 'get'
          ? client.get(address(path))
          : client.request(method.toUpperCase(), address(path), {});
      expect((await send(stranger)).status, name).toBe(401);
      expect((await send(sales)).status, name).toBe(403);
      if (method === 'get') expect((await send(viewer)).status, name).not.toBe(403);
      else expect((await send(viewer)).status, name).toBe(403);
    }
    expect(await audits()).toEqual(before);
    expect((await viewer.get(`${BASE}/videos`)).status).toBe(200);
  });

  it('custom HTML needs videos:html: an API key without it writes all the rest', async () => {
    const plain = await keyClient(['videos:read', 'videos:write']);
    const full = await keyClient(['videos:read', 'videos:write', 'videos:html']);
    const readOnly = await keyClient(['videos:read']);
    expect((await readOnly.post(`${BASE}/videos`, { name: 'x' })).status).toBe(403);

    const body = { name: 'Code', definition: { ctas: [html('<b>1</b>')] } };
    const refused = await plain.post(`${BASE}/videos`, body);
    expect([refused.status, refused.body['error']]).toEqual([403, 'forbidden']);
    expect((await owner.get(`${BASE}/videos`)).body).toMatchObject({ total: 0 });
    const made = await full.post(`${BASE}/videos`, body);
    expect(made.status).toBe(201);
    const video = made.body as unknown as Video;
    const [cta] = video.definition.ctas;

    const changed = [{ ...cta, html: { content: '<b>2</b>' } }];
    const path = `${BASE}/videos/${video.id}`;
    expect((await plain.patch(path, { definition: { ctas: changed } })).status).toBe(403);
    expect((await plain.get(path)).body).toMatchObject({
      definition: { ctas: [{ html: { content: '<b>1</b>' } }] },
    });
    const kept = await plain.patch(path, {
      name: 'Renamed',
      definition: { ctas: [cta, button(60, { placement: 'overlay_center' })] },
    });
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({
      name: 'Renamed',
      definition: { ctas: [cta, { type: 'button' }] },
    });
    expect((await full.patch(path, { definition: { ctas: changed } })).status).toBe(200);
    // Who wrote code is on record.
    expect((await audits(video.id)).filter(([action]) => action === 'videos.updated')).toEqual([
      ['videos.updated', { fields: 'name,ctas', custom_html: 1 }],
      ['videos.updated', { fields: 'ctas', custom_html: 1 }],
    ]);
  });
});

describe('videos', () => {
  it('created, read, changed, deleted and restored, each change in the audit log', async () => {
    const video = await create({ name: '  Launch ', definition: { ctas: [button(10)] } });
    expect(videoSchema.parse(video)).toEqual(video);
    expect(video).toMatchObject({
      name: 'Launch',
      status: 'empty',
      transcoder_available: false,
      cta_count: 1,
    });
    const path = `${BASE}/videos/${video.id}`;
    expect((await owner.get(path)).body).toEqual(video);
    const changed = await owner.patch(path, {
      name: 'Launch 2',
      definition: { playback: { autoplay: 'off' }, expiry: { at: '2027-01-01T00:00:00Z' } },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      name: 'Launch 2',
      embed_id: video.embed_id,
      definition: { playback: { autoplay: 'off' }, ctas: video.definition.ctas },
    });
    expect((await owner.delete(path)).body).toEqual({ id: video.id, deleted: true });
    expect((await owner.get(`${BASE}/videos?trash=true`)).body).toMatchObject({
      total: 1,
      data: [{ id: video.id }],
    });
    expect((await owner.patch(path, { name: 'x' })).status).toBe(404);
    expect((await owner.post(`${path}/restore`)).body).toMatchObject({ deleted_at: null });
    expect(await audits(video.id)).toEqual([
      ['videos.created', { name: 'Launch' }],
      ['videos.updated', { fields: 'name,playback,expiry' }],
      ['videos.deleted', {}],
      ['videos.restored', {}],
    ]);
  });

  it.each<[string, Record<string, unknown>, string | null]>([
    ['no name', {}, 'name'],
    ['a blank name', { name: '  ' }, 'name'],
    ['an unknown field', { name: 'a', nope: 1 }, null],
    [
      'an unknown setting',
      { name: 'a', definition: { playback: { nope: 1 } } },
      'definition.playback',
    ],
    [
      'a dangerous link',
      {
        name: 'a',
        definition: { ctas: [button(1, { button: { text: 'x', url: 'javascript:alert(1)' } })] },
      },
      'definition.ctas.0.button.url',
    ],
    ['a folder that is not there', { name: 'a', folder_id: NOBODY }, 'folder_id'],
  ])('refuses %s with the field at fault', async (_name, body, path) => {
    const res = await owner.post(`${BASE}/videos`, body);
    expect(res.status).toBe(422);
    if (path !== null) expect(detail(res.body)).toContain(path);
    expect((await owner.get(`${BASE}/videos`)).body).toMatchObject({ total: 0 });
    expect(await audits()).toEqual([]);
  });

  it('lists numbered pages with the real total, searches and filters', async () => {
    for (let i = 1; i <= 5; i += 1) {
      t.clock.now += 1000;
      newVideo(t, {}, i % 2 === 0 ? `Webinar ${String(i)}` : `Launch 100% ${String(i)}`);
    }
    const list = async (query: string) => {
      const res = await owner.get(`${BASE}/videos?${query}`);
      expect(res.status, query).toBe(200);
      const parsed = videoListSchema.parse(res.body);
      expect(parsed, query).toEqual(res.body);
      return { ...parsed, names: parsed.data.map((video) => video.name) };
    };
    expect(await list('per_page=2')).toMatchObject({
      total: 5,
      page: 1,
      per_page: 2,
      names: ['Launch 100% 5', 'Webinar 4'],
    });
    expect(await list('per_page=2&page=3')).toMatchObject({ total: 5, names: ['Launch 100% 1'] });
    expect(await list('per_page=2&page=4')).toMatchObject({ total: 5, names: [] });
    expect(await list('q=webinar&per_page=1')).toMatchObject({ total: 2, names: ['Webinar 4'] });
    // Not a wildcard.
    expect(await list('q=100%25')).toMatchObject({ total: 3 });
    expect(await list('q=%25a%25')).toMatchObject({ total: 0 });
    const folder = await owner.post(`${BASE}/videoFolders`, { name: 'Sales' });
    await create({ name: 'Inside', folder_id: folder.body['id'] });
    expect(await list(`folder_id=${String(folder.body['id'])}`)).toMatchObject({
      total: 1,
      names: ['Inside'],
    });
    expect(await list('folder_id=none')).toMatchObject({ total: 5 });
    expect(await list('status=ready')).toMatchObject({ total: 0 });
    for (const bad of ['page=0', 'per_page=201', 'status=nope', 'trash=1']) {
      expect((await owner.get(`${BASE}/videos?${bad}`)).status, bad).toBe(422);
    }
  });

  it('embed codes: this video and workspace, the name escaped', async () => {
    const video = await create({
      name: `A "great" <b>video</b>`,
      definition: { ctas: [button(42)] },
    });
    readyVersion(t, video.id);
    const res = await owner.get(`${BASE}/videos/${video.id}/embed`);
    expect(res.status).toBe(200);
    const code = res.body as Record<string, string>;
    expect(code['html']).toContain(
      `<div data-amable-video="${video.embed_id}" data-amable-tenant="acme"></div>`,
    );
    expect(code['html']).toContain(`<script async src="${code['script_url']!}"></script>`);
    expect(code['script_url']).toMatch(/^https?:\/\/[^/]+\/video\.js$/);
    expect(code['iframe']).toContain(`/vd/acme/${video.embed_id}"`);
    expect(code['iframe']).toContain('aspect-ratio:1280/720');
    expect(code['iframe']).toContain('title="A &#34;great&#34; &#60;b&#62;video&#60;/b&#62;"');
    expect(code['reveal']).toContain(`data-amable-show-at="${video.embed_id}:42"`);
    expect(code['script']).toContain(`amableVideo.ready('${video.embed_id}'`);
    // The internal id is no address.
    expect(JSON.stringify(code)).not.toContain(video.id);
  });

  it('statistics of the period asked, what was watched included', async () => {
    const video = await create({ name: 'Launch', definition: { ctas: [button(30)] } });
    readyVersion(t, video.id);
    const at = Date.now();
    t.op('videos.ingest', {
      items: [
        viewing(video.embed_id, [{ t: 'load' }, { t: 'play', at: 0 }], { at, viewer: 'a' }),
        viewing(video.embed_id, [{ t: 'load' }], { at: at - 10 * 86_400_000, viewer: 'a' }),
      ],
    });
    const res = await owner.get(`${BASE}/videos/${video.id}/stats?days=7`);
    expect(res.status).toBe(200);
    const stats = videoStatsSchema.parse(res.body);
    expect(stats).toEqual(res.body);
    expect(stats).toMatchObject({ days: 7, totals: { loads: 1, plays: 1, play_rate: 1 } });
    expect(stats.series).toHaveLength(7);
    expect([stats.series[0]?.day, stats.series[6]?.day]).toEqual([stats.from, stats.to]);
    expect((await owner.get(`${BASE}/videos/${video.id}/stats`)).body).toMatchObject({
      days: 30,
      totals: { loads: 2, plays: 1, play_rate: 0.5 },
    });
    for (const days of ['0', '91', 'x']) {
      expect((await owner.get(`${BASE}/videos/${video.id}/stats?days=${days}`)).status).toBe(422);
    }
  });

  it('captions: saved, read as text or as a file, removed', async () => {
    const video = await create();
    const path = `${BASE}/videos/${video.id}/captions/it`;
    const body = { label: 'Italiano', content: '1\n00:00:01,000 --> 00:00:02,500\nCiao' };
    const saved = await owner.request('PUT', path, body);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ captions: [{ locale: 'it', label: 'Italiano' }] });
    const read = await owner.get(path);
    expect(read.body['locale']).toBe('it');
    expect(read.body['content']).toMatch(/^WEBVTT\n[\s\S]*00:00:01\.000 --> 00:00:02\.500\nCiao/);
    const file = await owner.get(`${path}?format=vtt`);
    expect(file.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
    expect(file.body['text']).toBe(read.body['content']);
    const refused = await owner.request('PUT', path, { label: 'x', content: 'just a text' });
    expect(refused.status).toBe(422);
    const wrong = path.replace('/it', '/Italian%20');
    expect((await owner.request('PUT', wrong, body)).status).toBe(422);
    expect((await owner.delete(path)).body).toMatchObject({ captions: [] });
    expect((await owner.get(path)).status).toBe(404);
    expect((await owner.delete(path)).status).toBe(404);
    expect((await audits(video.id)).slice(1)).toEqual([
      ['videos.captions_saved', { locale: 'it' }],
      ['videos.captions_deleted', { locale: 'it' }],
    ]);
  });
});

describe('settings, folders, templates and galleries', () => {
  it('each with its own routes and audit rows', async () => {
    const settings = `${BASE}/videoSettings`;
    expect((await owner.get(settings)).body).toEqual({
      default_template_id: null,
      trust_email_param: false,
    });
    expect((await owner.patch(settings, { trust_email_param: 'yes' })).status).toBe(422);
    expect((await owner.patch(settings, { trust_email_param: true })).body).toEqual({
      default_template_id: null,
      trust_email_param: true,
    });

    const folder = (await owner.post(`${BASE}/videoFolders`, { name: 'Sales' })).body;
    const folderPath = `${BASE}/videoFolders/${String(folder['id'])}`;
    expect((await owner.patch(folderPath, { name: 'VSL' })).body).toMatchObject({ name: 'VSL' });
    const video = await create({ name: 'Launch', folder_id: folder['id'] });
    expect((await owner.get(`${BASE}/videoFolders`)).body).toMatchObject({
      data: [{ id: folder['id'], name: 'VSL', video_count: 1 }],
    });
    expect((await owner.delete(folderPath)).status).toBe(200);
    expect((await owner.get(`${BASE}/videos/${video.id}`)).body).toMatchObject({ folder_id: null });

    const template = (
      await owner.post(`${BASE}/videoTemplates`, {
        name: 'Dark',
        settings: { playback: { autoplay: 'off' } },
      })
    ).body;
    expect(videoTemplateSchema.parse(template)).toEqual(template);
    const templatePath = `${BASE}/videoTemplates/${String(template['id'])}`;
    expect((await owner.patch(templatePath, { name: 'Night' })).body).toMatchObject({
      name: 'Night',
    });
    expect((await owner.get(`${BASE}/videoTemplates`)).body).toMatchObject({
      data: [{ name: 'Night' }],
    });
    const applied = await owner.post(`${BASE}/videos/${video.id}/apply-template`, {
      template_id: template['id'],
    });
    expect(applied.body).toMatchObject({
      template_id: template['id'],
      definition: { playback: { autoplay: 'off' } },
    });
    expect((await owner.delete(templatePath)).status).toBe(200);
    expect((await owner.delete(templatePath)).status).toBe(404);

    const made = await owner.post(`${BASE}/videoGalleries`, {
      name: 'Lessons',
      items: [{ video_id: video.id }],
    });
    expect(made.status).toBe(201);
    const gallery = videoGallerySchema.parse(made.body);
    const galleryPath = `${BASE}/videoGalleries/${gallery.id}`;
    expect((await owner.patch(galleryPath, { layout: 'playlist' })).body).toMatchObject({
      layout: 'playlist',
      items: [{ video_id: video.id, title: '' }],
    });
    const read = (await owner.get(galleryPath)).body;
    expect(read).toMatchObject({ layout: 'playlist' });
    expect(read['html']).toContain(
      `<div data-amable-video-gallery="${gallery.embed_id}" data-amable-tenant="acme"></div>`,
    );
    expect((await owner.delete(galleryPath)).status).toBe(200);
    expect((await owner.get(galleryPath)).status).toBe(404);

    expect((await audits()).map(([action]) => action)).toEqual([
      'videos.settings_updated',
      'videos.folder_created',
      'videos.folder_updated',
      'videos.created',
      'videos.folder_deleted',
      'videos.template_created',
      'videos.template_updated',
      'videos.template_applied',
      'videos.template_deleted',
      'videos.gallery_created',
      'videos.gallery_updated',
      'videos.gallery_deleted',
    ]);
  });
});

describe('another workspace', () => {
  it('finds none of the ids, can link none of them and sees an empty library', async () => {
    const other = await member('owner', 'beta');
    const video = await create({ name: 'Secret', definition: { ctas: [button(1)] } });
    await owner.request('PUT', `${BASE}/videos/${video.id}/captions/it`, {
      label: 'Italiano',
      content: 'WEBVTT\n\n00:01.000 --> 00:02.000\nCiao',
    });
    const make = async (path: string, body: unknown) =>
      String((await owner.post(`${BASE}/${path}`, body)).body['id']);
    const folder = await make('videoFolders', { name: 'F' });
    const template = await make('videoTemplates', { name: 'T' });
    const gallery = await make('videoGalleries', { name: 'G', items: [{ video_id: video.id }] });
    const snapshot = (await owner.get(`${BASE}/videos/${video.id}`)).body;
    const ids: Record<string, string> = {
      videos: video.id,
      videoFolders: folder,
      videoTemplates: template,
      videoGalleries: gallery,
      videoVersions: readyVersion(t, newVideo(t, {}, 'Online').id).id,
    };
    const bodies: Record<string, unknown> = {
      'patch /videoFolders/{id}': { name: 'x' },
      'patch /videoTemplates/{id}': { name: 'x' },
      'patch /videoGalleries/{id}': { name: 'x' },
      'patch /videos/{id}': { name: 'x' },
      'post /videos/{id}/uploads': { filename: 'a.mp4', size: 1 },
      'post /videos/{id}/upload-url': { filename: 'a.mp4', size: 1 },
      'post /videos/{id}/uploads/complete': { upload_id: 'u', parts: [{ part: 1, etag: 'e' }] },
      'post /videos/{id}/import': { url: 'https://media.example.com/a.mp4' },
      'put /videos/{id}/captions/{locale}': {
        label: 'x',
        content: 'WEBVTT\n\n00:01.000 --> 00:02.000\nx',
      },
    };
    // A template of its own: what is missing is the video.
    const mine = await other.post('/api/v2/t/beta/videoTemplates', { name: 'Mine' });
    bodies['post /videos/{id}/apply-template'] = { template_id: mine.body['id'] };
    let tried = 0;
    for (const { method, path } of operations().filter((operation) =>
      operation.path.includes('{id}'),
    )) {
      const name = `${method} ${path}`;
      const real = path.replace('{id}', ids[path.split('/')[1]!]!);
      // Raw bytes, not JSON: in sources.test.ts.
      if (path.endsWith('/parts/{part}')) continue;
      for (const base of ['/api/v2/t/beta', BASE]) {
        const res =
          method === 'get' || method === 'delete'
            ? await other.request(method.toUpperCase(), address(real, base))
            : await other.request(method.toUpperCase(), address(real, base), bodies[name] ?? {});
        expect(res.status, `${base} ${name}`).toBe(
          // Checked before anything is looked up: this installation has no importer.
          base !== BASE && name.endsWith('/import') ? 503 : 404,
        );
        tried += 1;
      }
    }
    expect(tried).toBeGreaterThan(40);
    const beta = '/api/v2/t/beta';
    for (const body of [
      { name: 'x', folder_id: folder },
      { name: 'x', template_id: template },
    ]) {
      expect([404, 422]).toContain((await other.post(`${beta}/videos`, body)).status);
    }
    const stolen = await other.post(`${beta}/videoGalleries`, {
      name: 'x',
      items: [{ video_id: video.id }],
    });
    expect(stolen.status).toBe(422);
    expect(
      (await other.patch(`${beta}/videoSettings`, { default_template_id: template })).status,
    ).toBe(404);
    expect((await other.get(`${beta}/videos`)).body).toMatchObject({ total: 0, data: [] });
    // Nothing moved here.
    expect((await owner.get(`${BASE}/videos/${video.id}`)).body).toEqual(snapshot);
  });
});
