import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import { MEDIA_PART_BYTES, type MediaFile, type MediaUpload } from '@amable/api-types';
import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/app';
import { fileHeaders, resolveFileType } from '../../src/pages/media';
import { handleEdgeGateway } from '../../src/public/gateway';
import { fakeEngineNamespace } from '../automation/helpers';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { collectWaits } from '../forms/helpers';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { fakeR2 } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const DAY = 86_400_000;
const SECRET = 'files-edge-gateway-secret';
const files = fakeR2();
const waits = collectWaits();
const clients = {} as Record<Role, TestClient>;
let other: TestClient;
let h: Harness;
let edgeEnv: EdgeEnv;
const base = (slug = 'acme') => `/api/v2/t/${slug}/media`;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace(() => h.clock.now);
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
  h.env.FILES = files;
  h.env.EDGE_ORIGIN = 'https://t.acme.example';
  h.env.EDGE_GATEWAY_SECRET = SECRET;
  const acme = await seedTenant(h, 'acme');
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test` });
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
  const beta = await seedTenant(h, 'beta');
  const outsider = await seedUser(h, { email: 'owner@beta.test' });
  await addMember(h, outsider.id, beta.id, 'owner');
  other = await login(h, outsider.email);
  edgeEnv = {
    EDGE_GATEWAY_SECRET: SECRET,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
    } as unknown as Fetcher,
  } as EdgeEnv;
});

const cookies = (client: TestClient) => [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
const text = (value: string) => new TextEncoder().encode(value);
const open = (url: string) => edgeApp.request(url, {}, edgeEnv, waits.ctx);

async function sendPart(
  client: TestClient,
  upload: MediaUpload,
  part: number,
  bytes: Uint8Array,
  slug = 'acme',
) {
  const url = `${ORIGIN}${base(slug)}/uploads/${upload.file}/parts/${String(part)}?upload_id=${upload.upload_id}`;
  return app.request(
    url,
    {
      method: 'PUT',
      headers: { cookie: cookies(client), origin: ORIGIN, 'x-amable-csrf': '1' },
      body: bytes as BodyInit,
    },
    h.env,
  );
}

async function upload(filename: string, chunks: Uint8Array[], client = clients.owner, folderId?: string) {
  const size = chunks.reduce((n, chunk) => n + chunk.byteLength, 0);
  const started = (await client.post(`${base()}/uploads`, { filename, size }))
    .body as unknown as MediaUpload;
  const parts: unknown[] = [];
  for (const [i, chunk] of chunks.entries()) {
    const res = await sendPart(client, started, i + 1, chunk);
    expect(res.status).toBe(200);
    parts.push(await res.json());
  }
  const body = { upload_id: started.upload_id, filename, parts, ...(folderId === undefined ? {} : { folder_id: folderId }) };
  const done = await client.post(`${base()}/uploads/${started.file}/complete`, body);
  return { started, body, status: done.status, file: done.body as unknown as MediaFile };
}

describe('library files sent in parts', () => {
  it('joins the parts, lists the file and serves it on its public link', async () => {
    const first = new Uint8Array(MEDIA_PART_BYTES);
    first.set(text('%PDF-1.7'));
    const { started, body, status, file } = await upload('Guida è “pronta”.pdf', [
      first,
      text('end'),
    ]);
    expect(status).toBe(201);
    expect(started.part_size).toBe(MEDIA_PART_BYTES);
    expect(file).toMatchObject({
      content_type: 'application/pdf',
      size: MEDIA_PART_BYTES + 3,
      deleted_at: null,
    });

    const res = await open(file.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    expect(res.headers.get('content-disposition')).toBe(
      `inline; filename="Guida _ _pronta_.pdf"; filename*=UTF-8''Guida%20%C3%A8%20%E2%80%9Cpronta%E2%80%9D.pdf`,
    );
    expect((await res.arrayBuffer()).byteLength).toBe(file.size);

    // The answer to the completion was lost: the retry returns the same file.
    const again = await clients.owner.post(`${base()}/uploads/${started.file}/complete`, body);
    expect(again.body).toMatchObject({ id: file.id });
  });

  it('is limited to who can edit pages and to the tenant that started the upload', async () => {
    const statuses: Record<string, number> = {};
    for (const role of ROLES)
      statuses[role] = (
        await clients[role].post(`${base()}/uploads`, { filename: 'a.zip', size: 1 })
      ).status;
    expect(statuses).toMatchObject({
      owner: 201,
      admin: 201,
      marketer: 201,
      viewer: 403,
      analyst: 403,
    });

    const started = (await clients.owner.post(`${base()}/uploads`, { filename: 'a.zip', size: 1 }))
      .body as unknown as MediaUpload;
    expect((await sendPart(clients.viewer, started, 1, text('x'))).status).toBe(403);
    expect((await sendPart(other, started, 1, text('x'), 'beta')).status).toBe(409);
    expect(
      (await sendPart(clients.owner, { ...started, upload_id: 'nope' }, 1, text('x'))).status,
    ).toBe(409);
  });

  it('refuses oversized files and parts, empty parts and malformed names', async () => {
    const start = (size: number) =>
      clients.owner.post(`${base()}/uploads`, { filename: 'a.zip', size });
    expect((await start(500 * 1024 * 1024 + 1)).status).toBe(422);
    const started = (await start(10)).body as unknown as MediaUpload;
    expect(
      (await sendPart(clients.owner, started, 1, new Uint8Array(MEDIA_PART_BYTES + 1))).status,
    ).toBe(413);
    expect((await sendPart(clients.owner, started, 1, new Uint8Array())).status).toBe(400);
    expect((await sendPart(clients.owner, started, 51, text('x'))).status).toBe(422);
    expect(
      (await sendPart(clients.owner, { ...started, file: '..%2F..%2Fsecret.zip' }, 1, text('x')))
        .status,
    ).toBe(422);
    expect(
      (
        await clients.owner.post(`${base()}/uploads/${started.file}/complete`, {
          upload_id: started.upload_id,
          filename: 'a.zip',
          parts: [{ part: 1, etag: 'made-up' }],
        })
      ).status,
    ).toBe(409);
  });

  it('cancels an upload: its parts can no longer be completed', async () => {
    const started = (await clients.owner.post(`${base()}/uploads`, { filename: 'a.zip', size: 1 }))
      .body as unknown as MediaUpload;
    const part = await (await sendPart(clients.owner, started, 1, text('x'))).json();
    expect(
      (
        await clients.owner.delete(
          `${base()}/uploads/${started.file}?upload_id=${started.upload_id}`,
        )
      ).status,
    ).toBe(200);
    const done = await clients.owner.post(`${base()}/uploads/${started.file}/complete`, {
      upload_id: started.upload_id,
      filename: 'a.zip',
      parts: [part],
    });
    expect(done.status).toBe(409);
  });

  it.each([
    ['page.html', '<script>alert(1)</script>'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['fake.pdf', '<script>alert(1)</script>'],
    ['fake.png', '<script>alert(1)</script>'],
  ])('only ever downloads %s with script inside', async (name, content) => {
    const { file } = await upload(name, [text(content)]);
    for (const res of [
      await open(file.url),
      await app.request(
        `${ORIGIN}${file.preview_url}`,
        { headers: { cookie: cookies(clients.owner) } },
        h.env,
      ),
    ]) {
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment; /);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });
});

describe('library list and trash', () => {
  const names = async (query: string) =>
    ((await clients.viewer.get(`${base()}?${query}`)).body['data'] as MediaFile[]).map(
      (f) => f.filename,
    );

  it('filters by name and type on the server', async () => {
    await upload('promo_2026.mp3', [text('ID3')]);
    await upload('listino.xlsx', [text('PK')]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await upload('foto.png', [png]);
    expect(await names('type=audio')).toEqual(['promo_2026.mp3']);
    expect(await names('type=image')).toEqual(['foto.png']);
    expect(await names('type=document&q=listino')).toEqual(['listino.xlsx']);
    expect(await names('q=promo_')).toEqual(['promo_2026.mp3']);
    expect(await names('q=promo%25')).toEqual([]);
    const long = 'parola '.repeat(20).trim();
    await upload(`${long}.txt`, [text('x')]);
    expect(await names(`q=${encodeURIComponent(long.toUpperCase())}`)).toEqual([`${long}.txt`]);
  });

  it('renames a file without changing its link', async () => {
    const { file } = await upload('bozza.txt', [text('ciao')]);
    expect((await clients.viewer.patch(`${base()}/${file.id}`, { filename: 'x.txt' })).status).toBe(
      403,
    );
    const renamed = await clients.owner.patch(`${base()}/${file.id}`, {
      filename: '../finale.txt',
    });
    expect(renamed.body).toMatchObject({ filename: 'finale.txt', url: file.url });
    const log = await h.env.DB.prepare('SELECT action FROM audit_log WHERE target = ?')
      .bind(file.id)
      .all<{ action: string }>();
    expect(log.results.map((row) => row.action)).toContain('pages.media_renamed');
  });

  it('limits how many uploads a user starts in a minute', async () => {
    const start = () => clients.marketer.post(`${base()}/uploads`, { filename: 'a.txt', size: 1 });
    h.clock.advance(60_000);
    const statuses: number[] = [];
    for (let i = 0; i < 121; i += 1) statuses.push((await start()).status);
    expect([statuses.indexOf(429), statuses.at(-1)]).toEqual([120, 429]);
  });

  /** Days pass; the sessions expire with them. */
  const wait = async (days: number) => {
    h.clock.advance(days * DAY);
    for (const role of ['owner', 'viewer'] as const)
      clients[role] = await login(h, `${role}@acme.test`);
  };

  it('keeps deleted files restorable for 30 days', async () => {
    const { file } = await upload('contratto.zip', [text('PK')]);
    expect((await clients.owner.delete(`${base()}/${file.id}`)).status).toBe(200);
    expect((await open(file.url)).status).toBe(404);
    expect(await names('q=contratto')).toEqual([]);
    expect(await names('q=contratto&status=deleted')).toEqual(['contratto.zip']);

    await wait(29);
    expect((await clients.viewer.post(`${base()}/${file.id}/restore`)).status).toBe(403);
    expect((await clients.owner.post(`${base()}/${file.id}/restore`)).status).toBe(200);
    expect((await open(file.url)).status).toBe(200);

    expect((await clients.owner.delete(`${base()}/${file.id}`)).status).toBe(200);
    await wait(31);
    expect(await names('q=contratto&status=deleted')).toEqual([]);
    expect((await clients.owner.post(`${base()}/${file.id}/restore`)).status).toBe(404);
  });

  it('files land in the open folder, move between folders and keep their link', async () => {
    const folders = `/api/v2/t/acme/mediaFolders`;
    const owner = clients.owner;
    const client = String((await owner.post(folders, { name: 'Cliente Rossi' })).body['id']);
    const logos = String((await owner.post(folders, { name: 'Loghi', parent_id: client })).body['id']);

    const { file, status } = await upload('logo_rossi.txt', [text('R')], owner, logos);
    expect(status).toBe(201);
    expect(file.folder_id).toBe(logos);
    await upload('sciolto.txt', [text('S')]);

    expect(await names(`folder_id=${logos}`)).toEqual(['logo_rossi.txt']);
    expect(await names(`folder_id=${client}`)).toEqual([]);
    expect(await names(`folder_id=${client}&include_subfolders=true`)).toEqual(['logo_rossi.txt']);
    expect(await names('folder_id=none&q=.txt')).not.toContain('logo_rossi.txt');
    expect(await names('folder_id=none&q=sciolto')).toEqual(['sciolto.txt']);
    // The other trees never see these folders, and a page folder is not a file folder.
    expect(((await owner.get('/api/v2/t/acme/pageFolders')).body['data'] as unknown[]).length).toBe(0);
    const pageFolder = String((await owner.post('/api/v2/t/acme/pageFolders', { name: 'Pagine' })).body['id']);
    expect((await owner.post(`${folders}/moveItems`, { ids: [file.id], folder_id: pageFolder })).status).toBe(404);

    const moved = await owner.post(`${folders}/moveItems`, { ids: [file.id], folder_id: client });
    expect(moved.body).toMatchObject({ moved: 1 });
    const after = (await owner.get(`${base()}?folder_id=${client}`)).body['data'] as MediaFile[];
    expect(after.map((f) => [f.filename, f.url])).toEqual([['logo_rossi.txt', file.url]]);
    expect((await open(file.url)).status).toBe(200);

    // A folder deleted while a file was on its way: the file arrives unfiled, not lost.
    const gone = String((await owner.post(folders, { name: 'Temporanea' })).body['id']);
    expect((await owner.delete(`${folders}/${gone}`)).status).toBe(200);
    const late = await upload('in_ritardo.txt', [text('L')], owner, gone);
    expect([late.status, late.file.folder_id]).toEqual([201, null]);

    // Anywhere else a wrong folder is refused, and nothing is stored.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const objects = files.objects.size;
    const refused = await app.request(
      `${ORIGIN}${base()}?filename=x.png&folder_id=${pageFolder}`,
      { method: 'PUT', headers: { cookie: cookies(owner), origin: ORIGIN, 'x-amable-csrf': '1' }, body: png as BodyInit },
      h.env,
    );
    expect([refused.status, files.objects.size]).toEqual([404, objects]);

    // A file in the trash follows its folder when the folder goes, so a restore never points at a missing one.
    const trash = String((await owner.post(folders, { name: 'Cestinata' })).body['id']);
    const binned = await upload('nel_cestino.txt', [text('B')], owner, trash);
    expect((await owner.delete(`${base()}/${binned.file.id}`)).status).toBe(200);
    expect((await owner.delete(`${folders}/${trash}`)).status).toBe(200);
    const restored = await owner.post(`${base()}/${binned.file.id}/restore`);
    expect(restored.body['folder_id']).toBeNull();

    // Deleting a folder puts its files one level up.
    expect((await owner.delete(`${folders}/${client}?mode=move_to_parent`)).status).toBe(200);
    expect(await names('folder_id=none&q=logo_rossi')).toEqual(['logo_rossi.txt']);
    expect((await clients.viewer.post(folders, { name: 'No' })).status).toBe(403);
  });

  it('does not restore a file whose object is gone', async () => {
    const { file } = await upload('vecchio.zip', [text('PK')]);
    await clients.owner.delete(`${base()}/${file.id}`);
    for (const key of files.objects.keys()) if (key.includes(file.id)) files.objects.delete(key);
    expect((await clients.owner.post(`${base()}/${file.id}/restore`)).status).toBe(404);
    expect(await names('q=vecchio&status=deleted')).toEqual(['vecchio.zip']);
  });
});

describe('file types', () => {
  it('trusts the content for images and videos and a closed list for the rest', () => {
    for (const type of ['video/mp4', 'audio/mpeg', 'application/pdf'])
      expect(fileHeaders(type, 'a')).not.toHaveProperty('content-security-policy');
    expect(resolveFileType(text('%PDF-1.4'), 'pdf')).toBe('application/pdf');
    expect(resolveFileType(new Uint8Array([0xff, 0xd8, 0xff]), 'txt')).toBe('image/jpeg');
    for (const ext of ['html', 'svg', 'js', 'xml', 'bin'])
      expect(resolveFileType(text('<a/>'), ext)).toBe('application/octet-stream');
    expect(fileHeaders('text/csv; charset=utf-8', 'a.csv')['content-disposition']).toBe(
      'attachment; filename="a.csv"',
    );
    expect(fileHeaders('image/png', 'a\ud800.png')['content-disposition']).toContain(
      "filename*=UTF-8''a_.png",
    );
  });
});
