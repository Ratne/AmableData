import type { Permission, Role } from '@amable/core';
import { ROLES } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { SYSTEM_ACTOR } from '../../src/crm/context';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { leadDefinition } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { mcpClient } from '../mcp/helpers';
import { fakeR2 } from './helpers';

const BASE = '/api/v2/t/acme';
const HOST = 'diari.example';

/** Two analytics sites: none accepts the folder domain; one rule counts visits to the old address. */
const SITES: Record<string, { hostnames: string[]; rules: object[] }> = {
  st_main: {
    hostnames: ['t.example'],
    rules: [
      {
        id: 'r1',
        name: 'Grazie',
        enabled: true,
        trigger: 'pageview',
        match: 'exact',
        value: '/p/acme/online',
      },
      {
        id: 'r2',
        name: 'Spenta',
        enabled: false,
        trigger: 'pageview',
        match: 'exact',
        value: '/p/acme/online',
      },
      {
        id: 'r3',
        name: 'Contiene',
        enabled: true,
        trigger: 'pageview',
        match: 'contains',
        value: 'online',
      },
    ],
  },
  st_other: { hostnames: ['altro.example'], rules: [] },
};

let h: Harness;
let tenantId: string;
const clients = {} as Record<Role, TestClient>;

const withKey = async (kind: 'api' | 'agent', scopes: Permission[], policy?: object) => {
  const created = await clients.owner.post('/api/t/acme/api-keys', {
    kind,
    name: `${kind} ${scopes.join()}`,
    scopes,
    ...(policy === undefined ? {} : { policy }),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return async (method: string, path: string, body?: object) => {
    const res = await app.request(
      `${ORIGIN}${BASE}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${String(created.body['key'])}`,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      h.env,
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
};

const addFolder = async (name: string, parent_id: string | null = null) =>
  String((await clients.owner.post(`${BASE}/pageFolders`, { name, parent_id })).body['id']);
const publishPage = async (path: string, folder_id: string | null) => {
  const id = String(
    (await clients.owner.post(`${BASE}/pages`, { title: path, path, folder_id })).body['id'],
  );
  expect((await clients.owner.post(`${BASE}/pages/${id}/publish`)).status).toBe(200);
  return id;
};

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.FILES = fakeR2();
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  h.env.ANALYTICS = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      const site = SITES[name.replace(/^site:/, '')];
      return {
        indexList: () => Promise.resolve(Object.keys(SITES)),
        getSite: () =>
          Promise.resolve({
            deleted: false,
            site: { id: name.replace(/^site:/, ''), name: 'Sito', hostnames: site?.hostnames },
          }),
        listConversionRules: () => Promise.resolve(site?.rules),
        refreshPublicCache: () => Promise.resolve(true),
      };
    },
  } as unknown as typeof h.env.ANALYTICS;
  const acme = await seedTenant(h, 'acme');
  tenantId = acme.id;
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test` });
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
  for (const [host, status, paths] of [
    [HOST, 'verified', '[]'],
    ['attesa.example', 'pending', '[]'],
    ['limitato.example', 'verified', '["/offerte"]'],
  ] as const) {
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, paths, created_at) VALUES (?, ?, ?, 'app', ?, ?, 0)`,
    )
      .bind(`dom_${host}`, acme.id, host, status, paths)
      .run();
  }
  await stepUp(h, clients.owner);
});

describe('PATCH /pageFolders/{id}/address', () => {
  it('needs the permission to publish, also for the preview', async () => {
    const id = await addFolder('Permessi');
    const statuses = await Promise.all(
      ROLES.map(async (role) => [
        role,
        (
          await clients[role].patch(`${BASE}/pageFolders/${id}/address`, {
            host: HOST,
            dry_run: true,
          })
        ).status,
      ]),
    );
    expect(Object.fromEntries(statuses)).toEqual(
      Object.fromEntries(
        ROLES.map((role) => [role, ['owner', 'admin', 'marketer'].includes(role) ? 200 : 403]),
      ),
    );
  });

  it('takes only connected domains of the workspace, within the paths they serve', async () => {
    const id = await addFolder('Domini');
    const url = `${BASE}/pageFolders/${id}/address`;
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('dom_clicks', ?, 'click.example', 'tracking', 'verified', 0)`,
    )
      .bind(tenantId)
      .run();
    for (const host of ['attesa.example', 'mai-visto.example', 'click.example']) {
      const refused = await clients.owner.patch(url, { host });
      expect(refused.status, host).toBe(422);
      expect(refused.body['details']).toMatchObject([{ path: 'host' }]);
    }
    expect((await clients.owner.patch(url, { host: 'https://diari.example' })).status).toBe(422);
    expect((await clients.owner.patch(url, { slug: 'a/b' })).status).toBe(422);
    await clients.owner.post(`${BASE}/pages`, { title: 'Fuori', path: '/fuori', folder_id: id });
    const limited = await clients.owner.patch(url, { host: 'limitato.example', dry_run: true });
    expect(limited.body['addresses']).toMatchObject({ conflicts: [{ reason: 'outside_paths' }] });
  });

  it('shows what changes and what analytics would lose, then applies it and logs it', async () => {
    const id = await addFolder('Diari');
    await publishPage('/online', id);
    const url = `${BASE}/pageFolders/${id}/address`;
    const preview = await clients.owner.patch(url, { host: HOST, dry_run: true });
    expect(preview.body).toMatchObject({
      applied: false,
      addresses: {
        total: 1,
        live: 1,
        warnings: [
          { kind: 'analytics_domains', id: 'st_main', host: HOST },
          { kind: 'conversion_rule', id: 'r1', name: 'Grazie', host: HOST },
        ],
      },
    });
    const refused = await clients.owner.patch(url, { host: HOST });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      error: 'address_change',
      addresses: preview.body['addresses'],
    });

    const { confirm } = preview.body['addresses'] as { confirm: string };
    const saved = await clients.owner.patch(url, { host: HOST, confirm_address_change: confirm });
    expect(saved.body).toMatchObject({ applied: true, folder: { host: HOST } });
    const { results } = await h.env.DB.prepare(
      `SELECT action, details FROM audit_log WHERE tenant_id = ? AND target = ? ORDER BY rowid`,
    )
      .bind(tenantId, id)
      .all<{ action: string; details: string }>();
    expect(results.map(({ action, details }) => [action, JSON.parse(details) as unknown])).toEqual([
      ['pages.folder_address_updated', { host: HOST, slug: '' }],
      ['pages.addresses_changed', { pages: 1, published: 1, changes: `/online > ${HOST}/online` }],
    ]);
  });
});

describe('what a change would stop', () => {
  it('is named only to who may read it, in every answer', async () => {
    const host = 'avvisi.example';
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at) VALUES ('dom_warnings', ?, ?, 'app', 'verified', 0)`,
    )
      .bind(tenantId, host)
      .run();
    const create = async (path: string, body: object) => {
      const created = await clients.owner.post(`${BASE}${path}`, body);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      return String(created.body['id']);
    };
    const settings = { allowed_domains: ['t.example'] };
    const formId = await create('/forms', {
      name: 'Modulo',
      definition: leadDefinition({ settings: { ...settings, turnstile_enabled: true } } as never),
    });
    const product = await create('/products', { name: 'Corso', price_minor: 1000 });
    const checkoutId = await create('/checkouts', {
      name: 'Cassa',
      status: 'active',
      definition: { items: [{ id: 'item', kind: 'product', ref_id: product }], settings },
    });
    const folder_id = await addFolder('Avvisi');
    const page = await create('/pages', {
      title: 'Vendita',
      path: '/vendita',
      folder_id,
      document: {
        editorKind: 'canvas',
        body: [
          { id: 'f', type: 'form', settings: { formId } },
          { id: 'c', type: 'checkout', settings: { checkoutId } },
        ],
      },
    });
    expect((await clients.owner.post(`${BASE}/pages/${page}/publish`)).status).toBe(200);
    const taken = await create('/pages', { title: 'Occupata', path: '/vendita', host });

    const url = `/pageFolders/${folder_id}/address`;
    const pages: Permission[] = ['pages:read', 'pages:write', 'pages:publish'];
    const readers = await Promise.all(
      (
        [
          [[], []],
          [['forms:read'], ['form_domains', 'form_turnstile']],
          [['checkouts:read'], ['checkout_domains']],
          [['analytics:read'], ['analytics_domains']],
        ] as [Permission[], string[]][]
      ).map(async ([also, kinds]) => ({ key: await withKey('api', [...pages, ...also]), kinds })),
    );
    const kindsOf = ({ body }: { body: Record<string, unknown> }) =>
      (body['addresses'] as { warnings: { kind: string }[] }).warnings.map(({ kind }) => kind);
    const answers = async (status: number, error: string | undefined, data: object) => {
      for (const { key, kinds } of readers) {
        const answer = await key('PATCH', url, data);
        expect([answer.status, answer.body['error']]).toEqual([status, error]);
        expect(kindsOf(answer)).toEqual(kinds);
      }
    };
    await answers(409, 'conflict', { host });
    expect((await clients.owner.delete(`${BASE}/pages/${taken}`)).status).toBe(200);
    await answers(200, undefined, { host, dry_run: true });
    await answers(409, 'address_change', { host });

    const preview = await clients.owner.patch(`${BASE}${url}`, { host, dry_run: true });
    expect(kindsOf(preview)).toHaveLength(4);
    const { confirm } = preview.body['addresses'] as { confirm: string };
    const saved = await readers[0]!.key('PATCH', url, { host, confirm_address_change: confirm });
    expect(saved).toMatchObject({ status: 200, body: { applied: true } });
    expect(kindsOf(saved)).toEqual([]);
  });
});

describe('moving published pages between folders', () => {
  it('asks who may publish: a key that may only file pages cannot confirm', async () => {
    const tree = await clients.owner.get(`${BASE}/pageFolders`);
    const site = (tree.body['data'] as { id: string; host: string | null }[]).find(
      ({ host }) => host === HOST,
    )!.id;
    const page = await publishPage('/sposta', null);
    const body = { ids: [page], folder_id: site };
    const writer = await withKey('api', ['pages:read', 'pages:write']);
    const refused = await writer('POST', '/pageFolders/moveItems', body);
    expect(refused.status).toBe(409);
    const { confirm, warnings } = refused.body['addresses'] as {
      confirm: string;
      warnings: object[];
    };
    // What the key may not read is not named here either.
    expect(warnings).toEqual([]);
    const analyst = await withKey('api', ['pages:read', 'pages:write', 'analytics:read']);
    expect((await analyst('POST', '/pageFolders/moveItems', body)).body['addresses']).toMatchObject(
      { confirm, warnings: [{ kind: 'analytics_domains', name: 'Sito' }] },
    );
    const confirmed = { ...body, confirm_address_change: confirm };
    expect(await writer('POST', '/pageFolders/moveItems', confirmed)).toMatchObject({
      status: 403,
      body: { error: 'forbidden', missing: ['pages:publish'] },
    });
    const publisher = await withKey('api', ['pages:read', 'pages:write', 'pages:publish']);
    // The answer is the one of every folder: the new addresses are in the log.
    expect(await publisher('POST', '/pageFolders/moveItems', confirmed)).toEqual({
      status: 200,
      body: { folder_id: site, moved: 1, missing: [] },
    });
    expect((await clients.owner.get(`${BASE}/pages/${page}?draft=none`)).body).toMatchObject({
      host: HOST,
      path: '/sposta',
      public_url: `https://${HOST}/sposta`,
    });
    const { details } = (await h.env.DB.prepare(
      `SELECT details FROM audit_log WHERE tenant_id = ? AND target = ? AND action = 'pages.addresses_changed' ORDER BY rowid DESC LIMIT 1`,
    )
      .bind(tenantId, site)
      .first<{ details: string }>())!;
    expect(JSON.parse(details)).toEqual({
      pages: 1,
      published: 1,
      changes: `/sposta > ${HOST}/sposta`,
    });

    // The same for a whole folder moved under another one.
    const elsewhere = await addFolder('Da spostare');
    await publishPage('/con-la-cartella', elsewhere);
    const url = `/pageFolders/${elsewhere}`;
    const asked = await writer('PATCH', url, { parent_id: site });
    expect(asked.status).toBe(409);
    const accepted = {
      parent_id: site,
      confirm_address_change: (asked.body['addresses'] as { confirm: string }).confirm,
    };
    expect((await writer('PATCH', url, accepted)).status).toBe(403);
    expect((await publisher('PATCH', url, accepted)).body).toMatchObject({ parent_id: site });
  });

  it('keeps every way in within the paths a domain is limited to', async () => {
    const site = await addFolder('Limitata');
    const url = `${BASE}/pageFolders/${site}/address`;
    expect((await clients.owner.patch(url, { host: 'limitato.example' })).status).toBe(200);
    const create = (path: string, folder_id: string | null) =>
      clients.owner.post(`${BASE}/pages`, { title: path, path, folder_id });
    const outside = {
      status: 422,
      body: { details: [{ path: 'path', message: 'limitato.example serves only /offerte' }] },
    };
    expect(await create('/spring', site)).toMatchObject(outside);
    const fine = await create('/offerte/spring', site);
    expect(fine.body).toMatchObject({ public_url: 'https://limitato.example/offerte/spring' });
    const page = `${BASE}/pages/${String(fine.body['id'])}`;
    expect(await clients.owner.patch(page, { path: '/spring' })).toMatchObject(outside);
    expect(await clients.owner.post(`${page}/duplicate`, { path: '/spring' })).toMatchObject(
      outside,
    );

    // Thrown away in a folder without a domain, restored once that folder is under this one.
    const binned = await addFolder('Cestinata');
    const thrown = String((await create('/cestinata', binned)).body['id']);
    expect((await clients.owner.delete(`${BASE}/pages/${thrown}`)).status).toBe(200);
    expect(
      (await clients.owner.patch(`${BASE}/pageFolders/${binned}`, { parent_id: site })).status,
    ).toBe(200);
    expect(await clients.owner.post(`${BASE}/pages/${thrown}/restore`)).toMatchObject({
      status: 422,
      body: { details: [{ path: 'path' }] },
    });

    const inside = await addFolder('Dentro', site);
    expect(
      (await clients.owner.patch(`${BASE}/pageFolders/${inside}/address`, { slug: 'offerte' }))
        .status,
    ).toBe(200);
    await create('/estate', inside);
    const elsewhere = await addFolder('Fuori dai percorsi');
    const id = String((await create('/fuori-dai-percorsi', elsewhere)).body['id']);
    for (const refused of [
      await clients.owner.post(`${BASE}/pageFolders/moveItems`, { ids: [id], folder_id: site }),
      await clients.owner.patch(`${BASE}/pageFolders/${elsewhere}`, { parent_id: site }),
      await clients.owner.delete(`${BASE}/pageFolders/${inside}?mode=move_to_parent`),
    ]) {
      expect(refused).toMatchObject({
        status: 409,
        body: { error: 'conflict', addresses: { conflicts: [{ reason: 'outside_paths' }] } },
      });
    }
  });
});

describe('CSS and scripts of the folders', () => {
  it('reach a published page moved to another folder only from who may publish', async () => {
    const code = async (name: string, css: string, parent: string | null = null) => {
      const id = await addFolder(name, parent);
      expect(
        (await clients.owner.patch(`${BASE}/pageFolders/${id}/code`, { css })).status,
      ).toBe(200);
      return id;
    };
    const from = await code('Codice A', '.a{}');
    const inside = await addFolder('Dentro A', from);
    const same = await code('Codice uguale', '.a{}');
    const other = await code('Codice B', '.b{}');
    const page = await publishPage('/codice', inside);
    const draft = String(
      (await clients.owner.post(`${BASE}/pages`, { title: 'B', path: '/cod-bozza', folder_id: inside }))
        .body['id'],
    );
    /** What visitors get: read like the edge does. */
    const css = async () => {
      const stub = h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(tenantId));
      const reply = (await stub.crm('pages.resolve', SYSTEM_ACTOR, {
        host: null,
        path: '/codice',
      })) as unknown as { value: { folder_code: { css: string }[] } };
      return reply.value.folder_code.map((folder) => folder.css);
    };
    expect(await css()).toEqual(['.a{}']);
    const log = async () => {
      const { results } = await h.env.DB.prepare(
        `SELECT target, details FROM audit_log WHERE tenant_id = ? AND action = 'pages.live_code_changed' ORDER BY rowid`,
      )
        .bind(tenantId)
        .all<{ target: string | null; details: string }>();
      return results.map(({ target, details }) => [target, JSON.parse(details) as unknown]);
    };

    const writer = await withKey('api', ['pages:read', 'pages:write']);
    const needsPublish = { status: 403, body: { error: 'forbidden', missing: ['pages:publish'] } };
    type Call = [method: string, path: string, body?: object];
    const move = (ids: string[], folder_id: string | null): Call => [
      'POST',
      '/pageFolders/moveItems',
      { ids, folder_id },
    ];
    const refused: Call[] = [
      move([draft, page], other),
      move([page], null),
      ['PATCH', `/pageFolders/${inside}`, { parent_id: other }],
      ['PATCH', `/pageFolders/${from}`, { parent_id: other }],
      ['DELETE', `/pageFolders/${from}?mode=move_to_parent`],
    ];
    for (const attempt of refused) {
      expect(await writer(...attempt), attempt[1]).toMatchObject(needsPublish);
    }
    expect(await css()).toEqual(['.a{}']);
    expect((await clients.owner.get(`${BASE}/pages/${draft}?draft=none`)).body).toMatchObject({
      folder_id: inside,
    });
    // Filing stays theirs where visitors see no difference: drafts, and folders with the same code.
    expect((await writer(...move([draft], other))).status).toBe(200);
    expect((await writer(...move([page], same))).status).toBe(200);
    expect((await writer('PATCH', `/pageFolders/${from}`, { name: 'Codice A2' })).status).toBe(200);
    expect(await log()).toEqual([]);

    const agent = await clients.owner.post('/api/t/acme/api-keys', {
      kind: 'agent',
      name: 'Solo cartelle',
      scopes: ['pages:read', 'pages:write', 'pages:publish'],
      policy: { irreversible: 'allow', publish: 'deny' },
    });
    const { client, connect } = mcpClient(h, String(agent.body['key']), '2026');
    await connect();
    for (const args of [
      { id: 'publishing.post_page_folders_move_items', body: { ids: [page], folder_id: other } },
      {
        id: 'publishing.delete_page_folders_id',
        path_params: { id: same },
        query: { mode: 'move_to_parent' },
      },
    ]) {
      const answer = (await client.callTool({ name: 'call_operation', arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      expect(answer.isError, answer.content[0]!.text).toBe(true);
      expect(answer.content[0]!.text).toContain('pages:publish');
      // The key has that permission: what an admin has to change is its policy.
      expect(answer.content[0]!.text).toContain('The publish class is disabled');
    }
    await client.close();
    expect(await css()).toEqual(['.a{}']);

    const publisher = await withKey('api', ['pages:read', 'pages:write', 'pages:publish']);
    expect(await publisher(...move([page], other))).toEqual({
      status: 200,
      body: { folder_id: other, moved: 1, missing: [] },
    });
    expect(await css()).toEqual(['.b{}']);
    expect(await publisher('DELETE', `/pageFolders/${other}?mode=move_to_parent`)).toEqual({
      status: 200,
      body: { id: other, deleted: true, moved_folders: 0, moved_items: 2 },
    });
    expect(await css()).toEqual([]);
    const entry = { published: 1, pages: '/codice' };
    expect(await log()).toEqual([
      [other, entry],
      [other, entry],
    ]);
  });
});

describe('PATCH /pages/{id}', () => {
  const logged = async (page: string) => {
    const { results } = await h.env.DB.prepare(
      `SELECT details FROM audit_log WHERE tenant_id = ? AND target = ? AND action = 'pages.addresses_changed' ORDER BY rowid`,
    )
      .bind(tenantId, page)
      .all<{ details: string }>();
    return results.map(({ details }) => JSON.parse(details) as unknown);
  };
  const saved = async (page: string) =>
    (await clients.owner.get(`${BASE}/pages/${page}?draft=none`)).body;
  /** An agent allowed to publish by its policy, with a key that cannot. */
  const refusedToAgent = async (name: string, args: Record<string, unknown>) => {
    const agent = await clients.owner.post('/api/t/acme/api-keys', {
      kind: 'agent',
      name: 'Solo bozze',
      scopes: ['pages:read', 'pages:write'],
      policy: { publish: 'allow' },
    });
    const { client, connect } = mcpClient(h, String(agent.body['key']), '2026');
    await connect();
    const refused = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    await client.close();
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain('lacks the permission pages:publish');
  };

  it('changes the address of a published page only for who may publish, and logs it', async () => {
    const page = await publishPage('/listino', null);
    const url = `/pages/${page}`;
    const writer = await withKey('api', ['pages:read', 'pages:write']);
    const before = await saved(page);
    expect(before).toMatchObject({ title: '/listino', host: null, path: '/listino' });
    for (const data of [
      { path: '/prezzi' },
      { host: 'altro.example' },
      { title: 'Nuovo', path: '/prezzi' },
    ]) {
      expect(await writer('PATCH', url, data)).toMatchObject({
        status: 403,
        body: { error: 'forbidden', missing: ['pages:publish'] },
      });
    }
    await refusedToAgent('update_page', { id: page, path: '/prezzi' });
    expect(await saved(page)).toEqual(before);
    // The rest of the page stays theirs, also when the address is sent back as it is.
    const same = { title: 'Listino', path: '/Listino/', host: null };
    expect(await writer('PATCH', url, same)).toMatchObject({
      status: 200,
      body: { title: 'Listino', path: '/listino' },
    });
    expect(await logged(page)).toEqual([]);

    const publisher = await withKey('api', ['pages:read', 'pages:write', 'pages:publish']);
    const moved = await publisher('PATCH', url, { path: '/prezzi' });
    expect(moved).toMatchObject({ status: 200, body: { path: '/prezzi' } });
    expect(moved.body).not.toHaveProperty('old_address');
    expect((await clients.owner.patch(`${BASE}${url}`, { host: 'altro.example' })).status).toBe(
      200,
    );
    expect(await logged(page)).toEqual([
      { pages: 1, published: 1, changes: '/listino > /prezzi' },
      { pages: 1, published: 1, changes: '/prezzi > altro.example/prezzi' },
    ]);
  });

  it('leaves the address of pages that are not online to who may edit them', async () => {
    const writer = await withKey('api', ['pages:read', 'pages:write']);
    const draft = String(
      (await writer('POST', '/pages', { title: 'Bozza', path: '/bozza' })).body['id'],
    );
    expect((await writer('PATCH', `/pages/${draft}`, { path: '/bozza-2' })).status).toBe(200);
    expect(await logged(draft)).toEqual([{ pages: 1, published: 0, changes: '/bozza > /bozza-2' }]);
    const offline = await publishPage('/spenta', null);
    expect((await clients.owner.post(`${BASE}/pages/${offline}/unpublish`)).status).toBe(200);
    expect((await writer('PATCH', `/pages/${offline}`, { path: '/spenta-2' })).status).toBe(200);
    expect(await saved(offline)).toMatchObject({ host: null, path: '/spenta-2' });
  });

  it('takes a published page offline by deleting it only for who may publish', async () => {
    const page = await publishPage('/da-eliminare', null);
    const writer = await withKey('api', ['pages:read', 'pages:write']);
    const before = await saved(page);
    expect(await writer('DELETE', `/pages/${page}`)).toMatchObject({
      status: 403,
      body: { error: 'forbidden', missing: ['pages:publish'] },
    });
    await refusedToAgent('call_operation', {
      id: 'publishing.delete_pages_id',
      path_params: { id: page },
    });
    expect(await saved(page)).toEqual(before);
    expect(before).toMatchObject({ status: 'published', deleted_at: null });

    const publisher = await withKey('api', ['pages:read', 'pages:write', 'pages:publish']);
    expect((await publisher('DELETE', `/pages/${page}`)).status).toBe(200);
    // Back from the trash it is a draft: nobody sees it, so who edits it may delete it.
    expect((await writer('POST', `/pages/${page}/restore`)).status).toBe(200);
    expect(await writer('DELETE', `/pages/${page}`)).toEqual({
      status: 200,
      body: { id: page, deleted: true },
    });

    // A template is shown by no address of its own; while pages use it, nobody can delete it.
    const template = String(
      (await writer('POST', '/pageTemplates', { title: 'Piede' })).body['id'],
    );
    expect((await clients.owner.post(`${BASE}/pages/${template}/publish`)).status).toBe(200);
    expect((await writer('DELETE', `/pages/${template}`)).status).toBe(200);
  });

  it('logs the address a page gets when it comes back from the trash', async () => {
    const folder_id = await addFolder('Cestino');
    const [moved, still] = [
      await publishPage('/torna', folder_id),
      await publishPage('/ferma', null),
    ];
    for (const id of [moved, still]) {
      expect((await clients.owner.delete(`${BASE}/pages/${id}`)).status).toBe(200);
    }
    const folders = (await clients.owner.get(`${BASE}/pageFolders`)).body['data'] as {
      id: string;
      host: string | null;
    }[];
    const site = folders.find(({ host }) => host === HOST)!.id;
    expect(
      (await clients.owner.patch(`${BASE}/pageFolders/${folder_id}`, { parent_id: site })).status,
    ).toBe(200);
    expect(
      (await clients.owner.patch(`${BASE}/pageFolders/${folder_id}/address`, { slug: 'cestino' }))
        .status,
    ).toBe(200);
    const writer = await withKey('api', ['pages:read', 'pages:write']);
    const back = await writer('POST', `/pages/${moved}/restore`);
    expect(back).toMatchObject({ status: 200, body: { host: HOST, path: '/cestino/torna' } });
    expect(back.body).not.toHaveProperty('old_address');
    expect(await logged(moved)).toEqual([
      { pages: 1, published: 0, changes: `/torna > ${HOST}/cestino/torna` },
    ]);
    expect((await writer('POST', `/pages/${still}/restore`)).status).toBe(200);
    expect(await logged(still)).toEqual([]);
  });
});

describe('agents', () => {
  it('cannot change live addresses by deleting a folder, unless their key may publish', async () => {
    const site = await addFolder('Agenti');
    const inside = await addFolder('Corsi agenti', site);
    await publishPage('/per-agenti', inside);
    const host = 'agenti.example';
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, paths, created_at) VALUES ('dom_agents', ?, ?, 'app', 'verified', '[]', 0)`,
    )
      .bind(tenantId, host)
      .run();
    const set = async (id: string, data: object) => {
      const url = `${BASE}/pageFolders/${id}/address`;
      const { confirm } = (await clients.owner.patch(url, data)).body['addresses'] as {
        confirm: string;
      };
      expect(
        (await clients.owner.patch(url, { ...data, confirm_address_change: confirm })).status,
      ).toBe(200);
    };
    await set(site, { host });
    await set(inside, { slug: 'corsi' });

    const remove = async (policy: object, confirm?: string) => {
      const created = await clients.owner.post('/api/t/acme/api-keys', {
        kind: 'agent',
        name: JSON.stringify(policy),
        scopes: ['pages:read', 'pages:write', 'pages:publish'],
        policy,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const { client, connect } = mcpClient(h, String(created.body['key']), '2026');
      await connect();
      const result = (await client.callTool({
        name: 'call_operation',
        arguments: {
          id: 'publishing.delete_page_folders_id',
          path_params: { id: inside },
          query: {
            mode: 'move_to_parent',
            ...(confirm === undefined ? {} : { confirm_address_change: confirm }),
          },
        },
      })) as { isError?: boolean; content: { text: string }[] };
      await client.close();
      return { refused: result.isError === true, text: result.content[0]!.text };
    };
    const asked = await remove({ irreversible: 'allow' });
    expect(asked.refused).toBe(true);
    expect(asked.text).toContain('confirm_address_change set to addresses.confirm');
    expect(asked.text).not.toContain('reapply your changes');
    const confirm = /"confirm":\s*"([^"]+)"/.exec(asked.text)?.[1];
    expect(confirm, asked.text).toBeDefined();
    for (const publish of [undefined, 'confirm', 'deny']) {
      const answer = await remove(
        { irreversible: 'allow', ...(publish === undefined ? {} : { publish }) },
        confirm,
      );
      expect(answer, String(publish)).toMatchObject({ refused: true });
      expect(answer.text).toContain('pages:publish');
    }
    expect(await remove({ irreversible: 'allow', publish: 'allow' }, confirm)).toMatchObject({
      refused: false,
    });
  });
});

describe('an object still on the previous release', () => {
  it('lists its folders without a domain', async () => {
    const { TENANT_DB } = h.env;
    h.env.TENANT_DB = {
      idFromName: (name: string) => name,
      get: () => ({
        crm: () =>
          Promise.resolve({
            ok: true,
            value: { data: [{ id: 'f1', name: 'A', parent_id: null }], unfiled_count: 0 },
          }),
      }),
    } as unknown as typeof TENANT_DB;
    const tree = await clients.owner.get(`${BASE}/pageFolders`);
    h.env.TENANT_DB = TENANT_DB;
    expect(tree.body['data']).toMatchObject([{ id: 'f1', host: null, slug: '' }]);
  });
});

describe('public_url', () => {
  it('is the domain only while it is connected and covers the path', async () => {
    const tree = await clients.owner.get(`${BASE}/pageFolders`);
    const site = (tree.body['data'] as { id: string; host: string | null }[]).find(
      ({ host }) => host === HOST,
    )!.id;
    const id = await publishPage('/collegata', site);
    const url = async () => {
      const list = (await clients.owner.get(`${BASE}/pages?q=collegata`)).body['data'] as {
        public_url: string;
      }[];
      const one = (await clients.owner.get(`${BASE}/pages/${id}?draft=none`)).body;
      expect(one).toMatchObject({ host: HOST, path: '/collegata' });
      expect(list.map((page) => page.public_url)).toEqual([one['public_url']]);
      return String(one['public_url']);
    };
    const domain = (set: string) =>
      h.env.DB.prepare(`UPDATE domains SET ${set} WHERE hostname = ?`).bind(HOST).run();
    expect(await url()).toBe(`https://${HOST}/collegata`);
    await domain(`status = 'failed'`);
    expect(await url()).toMatch(/\/p\/acme\/collegata$/);
    await domain(`status = 'verified', paths = '["/altro"]'`);
    expect(await url()).toMatch(/\/p\/acme\/collegata$/);
    await domain(`paths = '[]'`);
    expect(await url()).toBe(`https://${HOST}/collegata`);
  });
});
