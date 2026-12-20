import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { mergedOpenApiDocument } from '../../src/developers/openapi';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { fakeEngineNamespace } from '../automation/helpers';
import { fakeMailDbNamespace } from '../email/helpers';
import { fakeR2 } from '../pages/helpers';
import {
  addMember,
  createHarness,
  enableSalesWorkspace,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  type Harness,
  type TestClient,
} from '../helpers/harness';

const BASE = '/api/v2/t/acme';
const WRITERS: readonly Role[] = ['owner', 'admin', 'marketer'];

let h: Harness;
const clients = {} as Record<Role, TestClient>;

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
  h.env.MAIL_DB = fakeMailDbNamespace().namespace;
  h.env.FILES = fakeR2();
  const acme = await seedTenant(h, 'acme');
  let ownerId = '';
  let salesId = '';
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test` });
    if (role === 'owner') ownerId = user.id;
    if (role === 'sales') salesId = user.id;
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
  await enableSalesWorkspace(h, acme.id, ownerId, [salesId]);
});

async function byRole(
  fn: (client: TestClient, role: Role) => Promise<number>,
): Promise<Record<Role, number>> {
  const out = {} as Record<Role, number>;
  for (const role of ROLES) out[role] = await fn(clients[role], role);
  return out;
}

const expected = (allowed: readonly Role[], ok: number) =>
  Object.fromEntries(ROLES.map((role) => [role, allowed.includes(role) ? ok : 403]));

const KINDS = [
  {
    path: 'automationFolders',
    readers: ['owner', 'admin', 'marketer', 'analyst', 'viewer'] as readonly Role[],
    item: async (client: TestClient, name: string) =>
      String((await client.post(`${BASE}/automations`, { name })).body['id']),
    list: (query: string) => `${BASE}/automations?${query}`,
  },
  {
    path: 'pageFolders',
    readers: ['owner', 'admin', 'marketer', 'analyst', 'viewer'] as readonly Role[],
    item: async (client: TestClient, name: string) =>
      String((await client.post(`${BASE}/pages`, { title: name, path: `/${name}` })).body['id']),
    list: (query: string) => `${BASE}/pages?${query}`,
  },
  {
    path: 'emailTemplateFolders',
    readers: ['owner', 'admin', 'marketer', 'analyst', 'viewer'] as readonly Role[],
    item: async (client: TestClient, name: string) =>
      String(
        (
          await client.post(`${BASE}/emailTemplates`, {
            name,
            subject: 'Hi',
            body: { type: 'doc' },
          })
        ).body['id'],
      ),
    list: (query: string) => `${BASE}/emailTemplates?${query}`,
  },
  {
    path: 'mediaFolders',
    readers: ['owner', 'admin', 'marketer', 'analyst', 'viewer'] as readonly Role[],
    // A one-byte text file of the Files section, sent in one part.
    item: async (client: TestClient, name: string) => {
      const started = await client.post(`${BASE}/media/uploads`, {
        filename: `${name}.txt`,
        size: 1,
      });
      const upload = started.body as { file: string; upload_id: string };
      const cookie = [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      const part = await app.request(
        `${ORIGIN}${BASE}/media/uploads/${upload.file}/parts/1?upload_id=${upload.upload_id}`,
        { method: 'PUT', headers: { cookie, origin: ORIGIN, 'x-amable-csrf': '1' }, body: 'x' },
        h.env,
      );
      const done = await client.post(`${BASE}/media/uploads/${upload.file}/complete`, {
        upload_id: upload.upload_id,
        filename: `${name}.txt`,
        parts: [await part.json()],
      });
      return String(done.body['id']);
    },
    list: (query: string) => `${BASE}/media?${query}`,
  },
] as const;

describe.each(KINDS)('REST v2 /$path', ({ path, readers, item, list }) => {
  it('checks read and write permissions for all six roles', async () => {
    expect(await byRole(async (c) => (await c.get(`${BASE}/${path}`)).status)).toEqual(
      expected(readers, 200),
    );
    const created = await byRole(
      async (c, role) => (await c.post(`${BASE}/${path}`, { name: `By ${role}` })).status,
    );
    expect(created).toEqual(expected(WRITERS, 201));

    const folder = await clients.owner.post(`${BASE}/${path}`, { name: 'Perms' });
    const id = String(folder.body['id']);
    expect(
      await byRole(
        async (c, role) =>
          (await c.patch(`${BASE}/${path}/${id}`, { name: `Perms ${role}` })).status,
      ),
    ).toEqual(expected(WRITERS, 200));
    const itemId = await item(clients.owner, `perm-${path.toLowerCase()}`);
    expect(
      await byRole(
        async (c) =>
          (await c.post(`${BASE}/${path}/moveItems`, { ids: [itemId], folder_id: id })).status,
      ),
    ).toEqual(expected(WRITERS, 200));
    const deletions = await byRole(async (c, role) => {
      const own = await clients.owner.post(`${BASE}/${path}`, { name: `Delete ${role}` });
      return (await c.delete(`${BASE}/${path}/${String(own.body['id'])}`)).status;
    });
    expect(deletions).toEqual(expected(WRITERS, 200));
  });

  it('builds a tree, moves items in bulk, filters the list and applies the delete rules', async () => {
    const owner = clients.owner;
    const root = await owner.post(`${BASE}/${path}`, { name: 'Tree root' });
    const rootId = String(root.body['id']);
    const child = await owner.post(`${BASE}/${path}`, { name: 'Child', parent_id: rootId });
    expect(child.body).toMatchObject({ depth: 2, parent_id: rootId, item_count: 0 });
    const childId = String(child.body['id']);
    expect((await owner.post(`${BASE}/${path}`, { name: 'child', parent_id: rootId })).status).toBe(
      409,
    );
    expect((await owner.patch(`${BASE}/${path}/${rootId}`, { parent_id: childId })).status).toBe(
      422,
    );
    expect((await owner.post(`${BASE}/${path}`, { name: '' })).status).toBe(422);

    const ids = [
      await item(owner, `tree-a-${path.toLowerCase()}`),
      await item(owner, `tree-b-${path.toLowerCase()}`),
    ];
    const moved = await owner.post(`${BASE}/${path}/moveItems`, {
      ids: [...ids, 'ghost'],
      folder_id: childId,
    });
    expect(moved.body).toEqual({ folder_id: childId, moved: 2, missing: ['ghost'] });
    expect(
      (await owner.post(`${BASE}/${path}/moveItems`, { ids: [], folder_id: null })).status,
    ).toBe(422);
    expect((await owner.post(`${BASE}/${path}/moveItems`, { ids, folder_id: 'nope' })).status).toBe(
      404,
    );

    const tree = await owner.get(`${BASE}/${path}`);
    const folders = tree.body['data'] as Array<Record<string, unknown>>;
    expect(folders.find((f) => f['id'] === rootId)).toMatchObject({
      item_count: 0,
      total_count: 2,
    });
    expect(tree.body['max_depth']).toBe(5);

    const direct = await owner.get(list(`folder_id=${rootId}`));
    expect(direct.body['data']).toHaveLength(0);
    const deep = await owner.get(list(`folder_id=${rootId}&include_subfolders=true`));
    expect(
      (deep.body['data'] as Array<{ id: string; folder_id: string }>).map((r) => r.folder_id),
    ).toEqual([childId, childId]);

    expect((await owner.delete(`${BASE}/${path}/${rootId}`)).status).toBe(409);
    const removed = await owner.delete(`${BASE}/${path}/${rootId}?mode=move_to_parent`);
    expect(removed.body).toEqual({ id: rootId, deleted: true, moved_folders: 1, moved_items: 0 });
    expect((await owner.get(`${BASE}/${path}/${childId}`)).body).toMatchObject({
      parent_id: null,
      depth: 1,
      item_count: 2,
    });
  });
});

describe('REST v2 /pageFolders/{id}/code', () => {
  it('is readable by page readers and changed only by who can publish', async () => {
    const root = await clients.owner.post(`${BASE}/pageFolders`, { name: 'Coded' });
    const id = String(root.body['id']);
    const url = `${BASE}/pageFolders/${id}/code`;
    expect(await byRole(async (c) => (await c.get(url)).status)).toEqual(
      expected(['owner', 'admin', 'marketer', 'analyst', 'viewer'], 200),
    );
    expect(
      await byRole(async (c, role) => (await c.patch(url, { css: `.${role}{}` })).status),
    ).toEqual(expected(WRITERS, 200));

    const sub = await clients.owner.post(`${BASE}/pageFolders`, { name: 'Sub', parent_id: id });
    const saved = await clients.owner.patch(url, { css: '.a{}', head: '<script>a()</script>' });
    expect(saved.body).toMatchObject({
      css: '.a{}',
      head: '<script>a()</script>',
      footer: '',
      inherited: [],
    });
    // Omitted fields stay, blank ones are cleared.
    expect((await clients.owner.patch(url, { css: '  ' })).body).toMatchObject({
      css: '',
      head: '<script>a()</script>',
    });
    const inherited = await clients.owner.get(`${BASE}/pageFolders/${String(sub.body['id'])}/code`);
    expect(inherited.body).toMatchObject({
      css: '',
      inherited: [{ folder_id: id, name: 'Coded', head: '<script>a()</script>' }],
    });
    const tree = await clients.owner.get(`${BASE}/pageFolders`);
    const flags = (tree.body['data'] as Array<{ id: string; has_code: boolean }>)
      .filter((f) => f.id === id || f.id === sub.body['id'])
      .map((f) => f.has_code);
    expect(flags).toEqual([true, false]);

    expect((await clients.owner.get(`${BASE}/pageFolders/nope/code`)).status).toBe(404);
    expect((await clients.owner.patch(url, { css: 'x'.repeat(100_001) })).status).toBe(422);
    expect((await clients.owner.patch(url, { js: 'x' })).status).toBe(422);
  });
});

describe('folder routes in the OpenAPI document', () => {
  it('documents every folder route with its permission', () => {
    const doc = mergedOpenApiDocument() as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    const folderPaths = Object.entries(doc.paths).filter(([p]) =>
      /\/(automation|page|emailTemplate|media)Folders/.test(p),
    );
    expect(folderPaths.map(([p]) => p).sort()).toEqual([
      '/automationFolders',
      '/automationFolders/moveItems',
      '/automationFolders/{id}',
      '/emailTemplateFolders',
      '/emailTemplateFolders/moveItems',
      '/emailTemplateFolders/{id}',
      '/mediaFolders',
      '/mediaFolders/moveItems',
      '/mediaFolders/{id}',
      '/pageFolders',
      '/pageFolders/moveItems',
      '/pageFolders/{id}',
      '/pageFolders/{id}/address',
      '/pageFolders/{id}/code',
    ]);
    for (const [p, operations] of folderPaths) {
      for (const [method, operation] of Object.entries(operations)) {
        if (typeof operation !== 'object' || operation === null || !('responses' in operation))
          continue;
        if (p.startsWith('/emailTemplate')) {
          expect(operation['x-amable-permission']).toBe(
            method === 'get' ? 'broadcasts:read' : 'templates:write',
          );
          continue;
        }
        const kind = p.includes('automation') ? 'automations' : 'pages';
        // Folder code and addresses change live pages at once, like publishing.
        const access =
          method === 'get' ? 'read' : /\/(code|address)$/.test(p) ? 'publish' : 'write';
        expect(operation['x-amable-permission']).toBe(`${kind}:${access}`);
      }
    }
  });
});
