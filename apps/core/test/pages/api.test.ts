import { ROLES, type Role } from '@amable/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as analyticsRuntime from '../../src/analytics/runtime';
import { fakeEngineNamespace } from '../automation/helpers';
import { app } from '../../src/app';
import { EditLock } from '../../src/edit-lock/lock';
import { fakeEditSessions } from '../helpers/edit-lock';
import { fakeTenantDbNamespace } from '../crm/helpers';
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
import { fakeR2, installFixedLengthStream } from './helpers';

const BASE = '/api/v2/t/acme';
const READERS: readonly Role[] = ['owner', 'admin', 'marketer', 'analyst', 'viewer'];
const WRITERS: readonly Role[] = ['owner', 'admin', 'marketer'];

installFixedLengthStream();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

let h: Harness;
const clients = {} as Record<Role, TestClient>;
const users = {} as Record<Role, string>;
const sessions = fakeEditSessions();
const locks = sessions.locks;
const forwarded = sessions.forwarded;
let pageId = '';
let tenantId = '';

async function forEachRole(fn: (client: TestClient, role: Role) => Promise<number>): Promise<Record<Role, number>> {
  const out = {} as Record<Role, number>;
  for (const role of ROLES) out[role] = await fn(clients[role], role);
  return out;
}

function expectByRole(results: Record<Role, number>, allowed: readonly Role[], ok: number) {
  expect(results).toEqual(Object.fromEntries(ROLES.map((role) => [role, allowed.includes(role) ? ok : 403])));
}

async function raw(client: TestClient, method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) {
  return app.request(
    `${ORIGIN}${path}`,
    {
      method,
      headers: {
        origin: ORIGIN,
        'x-amable-csrf': '1',
        cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    },
    h.env,
  );
}

beforeAll(async () => {
  h = await createHarness();
  h.env.EDGE_ORIGIN = 'https://t.acme.example';
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.FILES = fakeR2();
  h.env.EDIT_SESSION = sessions.namespace;
  const acme = await seedTenant(h, 'acme');
  tenantId = acme.id;
  for (const role of ROLES) {
    const user = await seedUser(h, { email: `${role}@acme.test` });
    users[role] = user.id;
    await addMember(h, user.id, acme.id, role);
    clients[role] = await login(h, user.email);
  }
  const created = await clients.owner.post(`${BASE}/pages`, { title: 'Home', path: '/' });
  expect(created.status).toBe(201);
  pageId = String(created.body['id']);
});

describe('pages REST v2', () => {
  it('returns pages with their public URL and draft', async () => {
    const page = await clients.viewer.get(`${BASE}/pages/${pageId}`);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ path: '/', host: null, draft_revision: 1, public_url: 'https://t.acme.example/p/acme' });
    const list = await clients.viewer.get(`${BASE}/pages?limit=10`);
    expect(list.body['data']).toHaveLength(1);
  });

  it('enforces pages:read / pages:write / pages:publish for all six roles', async () => {
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/pages`)).status), READERS, 200);
    expectByRole(
      await forEachRole(async (c, role) => (await c.post(`${BASE}/pages`, { title: role, path: `/${role}` })).status),
      WRITERS,
      201,
    );
    expectByRole(
      await forEachRole(async (c) => (await c.patch(`${BASE}/pages/${pageId}`, { seo: { title: 'Home' } })).status),
      WRITERS,
      200,
    );
    expectByRole(
      await forEachRole(async (c) => (await c.post(`${BASE}/pages/${pageId}/publish`, { note: 'go' })).status),
      WRITERS,
      200,
    );
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/pages/${pageId}/versions`)).status), READERS, 200);
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/pages/${pageId}/preview`)).status), READERS, 200);
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/pages/${pageId}/lock/status`)).status), READERS, 200);
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/savedSections`)).status), READERS, 200);
    expectByRole(
      await forEachRole(
        async (c, role) =>
          (await c.post(`${BASE}/savedSections`, { name: role, node: { id: 'n', type: 'spacer' } })).status,
      ),
      WRITERS,
      201,
    );
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/builderClipboard`)).status), READERS, 200);
    expectByRole(
      await forEachRole(
        async (c, role) =>
          (await c.post(`${BASE}/builderClipboard`, { label: role, nodes: [{ id: 'n', type: 'spacer' }] })).status,
      ),
      WRITERS,
      201,
    );
    expectByRole(await forEachRole(async (c) => (await c.get(`${BASE}/media`)).status), READERS, 200);
    expectByRole(
      await forEachRole(async (c) => (await raw(c, 'PUT', `${BASE}/media?filename=a.png`, PNG)).status),
      WRITERS,
      201,
    );
    expectByRole(await forEachRole(async (c) => (await c.post(`${BASE}/pages/${pageId}/unpublish`)).status), WRITERS, 200);
  });

  it('saves drafts with revisions, 409 stale_draft and 423 while someone else holds the lock', async () => {
    const page = await clients.marketer.get(`${BASE}/pages/${pageId}`);
    const base = Number(page.body['draft_revision']);
    const document = { editorKind: 'canvas', body: [{ id: 'h', type: 'heading', settings: { title: 'Hi' } }] };
    const saved = await clients.marketer.request('PUT', `${BASE}/pages/${pageId}/draft`, { document, base_revision: base });
    expect(saved).toMatchObject({ status: 200, body: { draft_revision: base + 1 } });
    const stale = await clients.marketer.request('PUT', `${BASE}/pages/${pageId}/draft`, { document, base_revision: base });
    expect(stale).toMatchObject({ status: 409, body: { error: 'stale_draft', draft_revision: base + 1 } });

    const tenantId = [...locks.keys()][0]?.split(':')[0] ?? '';
    const lock = new EditLock();
    lock.join({ connId: 'c', userId: users.admin, userName: 'Admin' }, Date.now());
    locks.set(`${tenantId}:${pageId}`, lock);
    const locked = await clients.marketer.request('PUT', `${BASE}/pages/${pageId}/draft`, { document, base_revision: base + 1 });
    expect(locked).toMatchObject({ status: 423, body: { error: 'locked' } });
    expect((await clients.marketer.patch(`${BASE}/pages/${pageId}`, { seo: { title: 'X' } })).status).toBe(423);
    expect((await clients.marketer.post(`${BASE}/pages/${pageId}/publish`, {})).status).toBe(423);
    expect((await clients.marketer.post(`${BASE}/pages/${pageId}/unpublish`)).status).toBe(423);
    expect((await clients.marketer.request('DELETE', `${BASE}/pages/${pageId}`)).status).toBe(423);
    const holder = await clients.admin.request('PUT', `${BASE}/pages/${pageId}/draft`, { document, base_revision: base + 1 });
    expect(holder.status).toBe(200);
    const status = await clients.viewer.get(`${BASE}/pages/${pageId}/lock/status`);
    expect(status.body).toMatchObject({ type: 'state', holder: { user_id: users.admin, user_name: 'Admin' }, role: 'waiting' });
  });

  it('forwards the lock WebSocket with the verified identity only', async () => {
    expect((await clients.marketer.get(`${BASE}/pages/${pageId}/lock`)).status).toBe(426);
    const res = await raw(clients.marketer, 'GET', `${BASE}/pages/${pageId}/lock`, undefined, {
      upgrade: 'websocket',
      'x-amable-user-id': 'forged',
    });
    expect(res.status).toBe(200);
    const headers = forwarded.at(-1);
    expect(headers?.get('x-amable-user-id')).toBe(users.marketer);
    expect(headers?.get('x-amable-can-takeover')).toBe('1');
    expect(headers?.get('x-amable-lock-kind')).toBe('pages');
    expect(headers?.get('x-amable-lock-resource-id')).toBe(pageId);
    expect(headers?.get('x-amable-lock-takeover-permission')).toBe('pages:publish');
    const evil = await raw(clients.marketer, 'GET', `${BASE}/pages/${pageId}/lock`, undefined, {
      upgrade: 'websocket',
      origin: 'https://evil.example',
    });
    expect(evil.status).toBe(403);
  });

  it('rejects all six guarded writes from a key belonging to the lock holder', async () => {
    const owner = clients.owner;
    const created = await owner.post(`${BASE}/pages`, { title: 'Locked page', path: '/locked-page' });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const path = `${BASE}/pages/${id}`;
    const published = await owner.post(`${path}/publish`, {});
    expect(published.status).toBe(200);
    const versionId = String((published.body['version'] as { id: string }).id);
    const before = await owner.get(path);
    const draft = { document: { editorKind: 'canvas', body: [] }, base_revision: before.body['draft_revision'] };
    await stepUp(h, owner);
    const issued = await owner.post('/api/t/acme/api-keys', {
      name: 'Page lock fixture',
      scopes: ['pages:read', 'pages:write', 'pages:publish'],
    });
    expect(issued.status).toBe(201);
    const headers = { authorization: `Bearer ${String(issued.body['key'])}` };
    const lockName = `${tenantId}:${id}`;
    sessions.hold(lockName, users.owner, 'Page editor');
    try {
      for (const [method, target, body] of [
        ['PUT', `${path}/draft`, draft],
        ['PATCH', path, { title: 'Changed' }],
        ['DELETE', path, undefined],
        ['POST', `${path}/publish`, {}],
        ['POST', `${path}/unpublish`, undefined],
        ['POST', `${path}/versions/${versionId}/restore`, {}],
      ] as const) {
        expect(await h.client().request(method, target, body, headers), `${method} ${target}`).toMatchObject({
          status: 423,
          body: { error: 'locked', holder: { user_name: 'Page editor' } },
        });
      }
      const after = await owner.get(path);
      expect(after.body).toEqual(before.body);
      expect(await owner.request('PUT', `${path}/draft`, draft)).toMatchObject({ status: 200 });
    } finally {
      sessions.release(lockName);
    }
  });

  it('renders the preview as the public page', async () => {
    const preview = await clients.viewer.get(`${BASE}/pages/${pageId}/preview`);
    expect(String(preview.body['html'])).toContain('<h2 class="b-heading">Hi</h2>');
    expect(String(preview.body['html'])).toContain('<meta name="robots" content="noindex,nofollow"/>');
  });

  it('rejects ambiguous raw HTML and returns draft authoring and sanitization diagnostics', async () => {
    const owner = clients.owner;
    const invalid = await owner.post(`${BASE}/pages`, {
      title: 'HTML shape',
      path: '/html-shape',
      document: { html: '<p>Draft</p>' },
    });
    expect(invalid).toMatchObject({
      status: 422,
      body: { details: [{ path: 'document.editorKind' }] },
    });
    const document = {
      extra: 'Discarded',
      body: [
        {
          id: 'hero',
          type: 'container',
          settings: { _direction: 'row' },
          children: [
            {
              id: 'text',
              type: 'text',
              settings: {
                editor: '<p>Fixture copy.</p><script type="text/plain">Sample text</script>',
              },
            },
          ],
        },
      ],
    };
    const warnings = expect.arrayContaining([
      expect.objectContaining({ path: 'document.extra' }),
      expect.objectContaining({ path: 'document.body.0.settings._direction' }),
    ]);
    const created = await owner.post(`${BASE}/pages`, {
      title: 'Page diagnostics',
      path: '/page-diagnostics',
      document,
    });
    expect(created).toMatchObject({
      status: 201,
      body: { draft_revision: 1, sanitized: 1, warnings },
    });
    expect(created.body['draft']).not.toHaveProperty('extra');
    const id = created.body['id'];
    const badUpdate = await owner.request('PUT', `${BASE}/pages/${String(id)}/draft`, {
      document: { html: '<p>Ambiguous</p>' },
      base_revision: 1,
    });
    expect(badUpdate).toMatchObject({
      status: 422,
      body: { details: [{ path: 'document.editorKind' }] },
    });
    await stepUp(h, owner);
    const issued = await owner.post('/api/t/acme/api-keys', {
      name: 'Diagnostics fixture',
      scopes: ['pages:write'],
    });
    expect(issued.status).toBe(201);
    const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
    try {
      await connect();
      const saved = await client.callTool({
        name: 'save_page_draft',
        arguments: { id, document, base_revision: 1 },
      });
      expect(saved.isError).toBe(false);
      const [content] = saved.content;
      if (content?.type !== 'text') throw new Error('Expected save diagnostics');
      expect(JSON.parse(content.text)).toMatchObject({ draft_revision: 2, sanitized: 1, warnings });
    } finally {
      await client.close();
    }
  });

  it('warns about a non-scalar font weight during validation and keeps it in a saved draft', async () => {
    const owner = clients.owner;
    const created = await owner.post(`${BASE}/pages`, {
      title: 'Typography fixture',
      path: '/typography-fixture',
      seo: { title: 'Typography fixture', description: 'Typography validation fixture' },
    });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const path = `${BASE}/pages/${id}`;
    const document = {
      body: [
        {
          id: 'hero',
          type: 'heading',
          styles: [{ props: { typography: { fontWeight: ['700'] } } }],
        },
        {
          id: 'subheading',
          type: 'heading',
          styles: [{ props: { typography: { fontWeight: 700 } } }],
        },
      ],
    };
    const warnings = [
      {
        path: 'document.body.0.styles.0.props.typography.fontWeight',
        message: expect.any(String),
        hint: expect.any(String),
      },
    ];
    expect(await clients.viewer.post(`${BASE}/pages/validate`, { document })).toMatchObject({
      status: 200,
      body: { valid: true, errors: [], warnings },
    });
    expect((await owner.get(path)).body).toMatchObject({ draft_revision: 1 });
    expect(
      await owner.request('PUT', `${path}/draft`, { document, base_revision: 1 }),
    ).toMatchObject({
      status: 200,
      body: { draft_revision: 2, warnings },
    });
    expect(await owner.get(path)).toMatchObject({
      status: 200,
      body: { draft_revision: 2, draft: { body: document.body } },
    });
    expect(await clients.viewer.post(`${BASE}/pages/validate`, { page_id: id })).toMatchObject({
      status: 200,
      body: { valid: true, errors: [], warnings },
    });
  });

  it('validates input or stored drafts without changing the saved revision', async () => {
    const owner = clients.owner;
    const created = await owner.post(`${BASE}/pages`, {
      title: 'Validate draft',
      path: '/validate-draft',
    });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const path = `${BASE}/pages/${id}`;
    const validate = `${BASE}/pages/validate`;
    const document = { body: [{ id: 'hero', type: 'container', settings: { _direction: 'row' } }] };
    const checked = await clients.viewer.post(validate, { document });
    expect(checked).toMatchObject({
      status: 200,
      body: {
        valid: true,
        errors: [],
        warnings: [
          {
            path: 'document.body.0.settings._direction',
            hint: 'Move "_direction" to styles[].props.',
          },
        ],
        stats: { nodes: 1, depth: 1, has_raw_html: false },
      },
    });
    expect(await clients.viewer.post(validate, { page_id: id })).toMatchObject({
      status: 200,
      body: { valid: true },
    });
    const invalid = { body: [{ id: 'x', type: 'unknown-widget' }] };
    const save = await owner.request('PUT', `${path}/draft`, {
      document: invalid,
      base_revision: 1,
    });
    expect(save.status).toBe(422);
    expect(await clients.viewer.post(validate, { document: invalid })).toMatchObject({
      status: 200,
      body: { valid: false, errors: save.body['details'], warnings: [] },
    });
    expect(await owner.get(path)).toMatchObject({ status: 200, body: { draft_revision: 1 } });
    expect((await clients.viewer.post(validate, { page_id: id, document })).status).toBe(422);
    expect((await clients.viewer.post(validate, {})).status).toBe(422);
    expect((await clients.viewer.post(validate, { page_id: 'missing' })).status).toBe(404);
  });

  it('does not store idempotency results or start background jobs for page validation', async () => {
    const owner = clients.owner;
    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Page validation fixture',
      scopes: ['pages:read'],
    });
    expect(key.status).toBe(201);

    const sync = vi.spyOn(analyticsRuntime, 'runTenantSync').mockResolvedValue(null);
    const engine = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
    const kick = vi.fn().mockResolvedValue(undefined);
    const getEngine = engine.get.bind(engine);
    const lookup = vi.spyOn(engine, 'get').mockImplementation(
      (id, options) => Object.assign(getEngine(id, options), { kick }),
    );
    const env = { ...h.env, ENGINE: engine, ANALYTICS: {} as Harness['env']['ANALYTICS'] };
    const pending: Promise<unknown>[] = [];
    const executionCtx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) };
    const validate = (body: object) => app.request(`${ORIGIN}${BASE}/pages/validate`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${String(key.body['key'])}`,
        'content-type': 'application/json',
        'idempotency-key': 'page-validation-fixture',
      },
      body: JSON.stringify(body),
    }, env, executionCtx as unknown as ExecutionContext);
    try {
      const saved = await validate({ page_id: pageId });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ valid: true });
      const inline = await validate({ document: { body: [{ id: 'hero', type: 'container' }] } });
      expect(inline.status).toBe(200);
      expect(await inline.json()).toMatchObject({ valid: true, stats: { nodes: 1 } });
      expect(sync).not.toHaveBeenCalled();
      expect(kick).not.toHaveBeenCalled();
    } finally {
      await Promise.all(pending);
      lookup.mockRestore();
      sync.mockRestore();
    }
  });

  it('reports the videos and galleries of a page that are not in the workspace', async () => {
    const owner = clients.owner;
    const video = await owner.post(`${BASE}/videos`, { name: 'Intro' });
    const gallery = await owner.post(`${BASE}/videoGalleries`, { name: 'Lessons' });
    expect([video.status, gallery.status]).toEqual([201, 201]);
    const widget = (id: string, type: string, embedId: unknown) => ({ id, type, settings: { embedId } });
    const created = await owner.post(`${BASE}/pages`, {
      title: 'Videos',
      path: '/with-videos',
      seo: { title: 'Videos', description: 'Videos of the workspace' },
      document: {
        body: [
          widget('a', 'video-embed', video.body['embed_id']),
          widget('b', 'video-gallery', gallery.body['embed_id']),
          // The id of the video is not the public one pages use.
          widget('c', 'video-embed', video.body['id']),
          widget('d', 'video-gallery', video.body['embed_id']),
          { id: 'e', type: 'html', settings: { html: '<div data-amable-video="gone"></div>' } },
        ],
      },
    });
    expect(created.status).toBe(201);
    const report = await owner.post(`${BASE}/pages/validate`, { page_id: created.body['id'] });
    expect(report.status).toBe(200);
    expect(
      (report.body['warnings'] as Array<{ path: string; message: string }>).map(
        ({ path, message }) => `${path} ${message}`,
      ),
    ).toEqual([
      'document.body.2.settings.embedId The linked video is missing or inactive.',
      'document.body.4.settings.html The linked video is missing or inactive.',
      'document.body.3.settings.embedId The linked video-gallery is missing or inactive.',
    ]);
  });

  it('lists workspace page hosts with pages:read and reports inactive form references', async () => {
    const owner = clients.owner;
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, paths, created_at) VALUES
        ('fixture-site', ?, 'pages.example.test', 'app', 'verified', '["/campaign/*"]', 1),
        ('fixture-pending', ?, 'pending.example.test', 'app', 'pending', '[]', 2),
        ('fixture-sender', ?, 'mailer.example.test', 'sending', 'verified', '[]', 3)`,
    )
      .bind(tenantId, tenantId, tenantId)
      .run();
    const form = await owner.post(`${BASE}/forms`, {
      name: 'Inactive fixture',
      status: 'inactive',
    });
    expect(form).toMatchObject({ status: 201, body: { status: 'inactive' } });
    const formId = String(form.body['id']);
    const created = await owner.post(`${BASE}/pages`, {
      title: 'References',
      path: '/references',
      host: 'pending.example.test',
      seo: { title: 'Reference title' },
      settings: { lang: 'it', analytics_site_id: 'missing' },
      document: {
        body: [
          { id: 'form', type: 'form', settings: { formId } },
          { id: 'booking', type: 'booking', settings: { eventSlug: 'missing' } },
          { id: 'checkout', type: 'checkout', settings: { checkoutId: 'missing' } },
          { id: 'seats', type: 'checkout-seats', settings: { checkoutId: 'missing-seats' } },
        ],
      },
    });
    expect(created).toMatchObject({
      status: 201,
      body: {
        host: 'pending.example.test',
        seo: { title: 'Reference title' },
        settings: { lang: 'it' },
      },
    });
    const id = String(created.body['id']);
    const paths = [
      'document.body.0.settings.formId',
      'document.body.1.settings.eventSlug',
      'document.body.2.settings.checkoutId',
      'document.body.3.settings.checkoutId',
      'host',
      'settings.analytics_site_id',
      'seo.description',
    ];
    const warnings = expect.arrayContaining(paths.map((path) => expect.objectContaining({ path })));
    const hosts = {
      default_base_url: 'https://t.acme.example/p/acme',
      data: [
        { hostname: 'pages.example.test', status: 'verified', paths: ['/campaign/*'] },
        { hostname: 'pending.example.test', status: 'pending', paths: [] },
      ],
    };
    expect(await clients.viewer.get(`${BASE}/pageHosts`)).toMatchObject({
      status: 200,
      body: hosts,
    });
    await stepUp(h, owner);
    const readKey = await owner.post('/api/t/acme/api-keys', {
      name: 'Page hosts fixture',
      scopes: ['pages:read'],
    });
    const publishKey = await owner.post('/api/t/acme/api-keys', {
      name: 'Page publish fixture',
      scopes: ['pages:publish'],
    });
    expect(readKey.status).toBe(201);
    expect(publishKey.status).toBe(201);
    const read = mcpClient(h, String(readKey.body['key']), '2026');
    const publish = mcpClient(h, String(publishKey.body['key']), '2026');
    const call = async (
      connection: ReturnType<typeof mcpClient>,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const result = await connection.client.callTool({ name, arguments: args });
      expect(result.isError).toBe(false);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected tool output: ' + name);
      return JSON.parse(content.text) as Record<string, unknown>;
    };
    try {
      await read.connect();
      await publish.connect();
      expect(await call(read, 'call_operation', { id: 'publishing.get_page_hosts' })).toEqual(
        hosts,
      );
      expect(await call(read, 'validate_page', { page_id: id })).toMatchObject({
        valid: true,
        warnings,
      });
      expect(await call(publish, 'publish_page', { id, base_revision: 1 })).toMatchObject({
        page: { status: 'published' },
        warnings,
      });
    } finally {
      await read.client.close();
      await publish.client.close();
    }
    expect((await owner.patch(`${BASE}/forms/${formId}`, { status: 'active' })).status).toBe(200);
    const checked = await owner.post(`${BASE}/pages/validate`, { page_id: id });
    expect(checked.body['warnings']).not.toContainEqual(
      expect.objectContaining({ path: paths[0] }),
    );
  });

  it('only reads the analytics index when validating page settings', async () => {
    const activeId = 'st_aaaaaaaaaaaaaaaaaaaa';
    const unlistedId = 'st_cccccccccccccccccccc';
    const indexList = vi.fn(async () => [activeId]);
    const get = vi.fn((name: string) => {
      if (name !== `tenant:${tenantId}`) throw new Error('Unexpected non-index stub');
      return { indexList };
    });
    const previousAnalytics = h.env.ANALYTICS;
    h.env.ANALYTICS = {
      idFromName: (name: string) => name,
      get,
    } as unknown as typeof h.env.ANALYTICS;
    const warning = expect.objectContaining({ path: 'settings.analytics_site_id' });

    try {
      for (const [siteId, hasWarning] of [
        [unlistedId, true],
        [activeId, false],
      ] as const) {
        const created = await clients.owner.post(`${BASE}/pages`, {
          title: 'Analytics fixture',
          path: `/analytics-${siteId}`,
          settings: { analytics_site_id: siteId },
        });
        expect(created.status).toBe(201);
        const checked = await clients.viewer.post(`${BASE}/pages/validate`, {
          page_id: created.body['id'],
        });
        expect(checked).toMatchObject({ status: 200, body: { valid: true } });
        if (hasWarning) {
          expect(checked.body['warnings']).toContainEqual(warning);
        } else {
          expect(checked.body['warnings']).not.toContainEqual(warning);
        }
      }
      expect(get.mock.calls).toEqual([[`tenant:${tenantId}`], [`tenant:${tenantId}`]]);
      expect(indexList).toHaveBeenCalledTimes(2);
    } finally {
      h.env.ANALYTICS = previousAnalytics;
    }
  });

  it('rejects invalid publish and restore bodies and accepts an omitted body', async () => {
    const owner = clients.owner;
    const created = await owner.post(`${BASE}/pages`, { title: 'Body check', path: '/body-check' });
    expect(created.status).toBe(201);
    const path = `${BASE}/pages/${String(created.body['id'])}`;
    const publishPath = `${path}/publish`;
    const invalidJson = { 'content-type': 'application/json' };
    expect((await raw(owner, 'POST', publishPath, '{', invalidJson)).status).toBe(422);
    expect((await raw(owner, 'POST', publishPath, '{')).status).toBe(422);
    expect((await raw(owner, 'POST', publishPath, '{}')).status).toBe(415);
    expect((await owner.post(publishPath, { note: 123 })).status).toBe(422);
    expect((await owner.post(publishPath, null)).status).toBe(422);
    expect((await owner.get(`${path}/versions`)).body['data']).toEqual([]);

    const published = await owner.request('POST', publishPath);
    expect(published).toMatchObject({ status: 200, body: { version: { version: 1 } } });
    expect(
      await owner.post(
        publishPath,
        { note: 'vendor JSON' },
        { 'content-type': 'application/vnd.amable+json; charset=utf-8' },
      ),
    ).toMatchObject({ status: 200, body: { version: { version: 2, note: 'vendor JSON' } } });
    const version = published.body['version'] as { id: string };
    const restorePath = `${path}/versions/${version.id}/restore`;
    expect((await raw(owner, 'POST', restorePath, '{', invalidJson)).status).toBe(422);
    expect((await raw(owner, 'POST', restorePath, '{')).status).toBe(422);
    expect((await owner.post(restorePath, { base_revision: '1' })).status).toBe(422);
    expect((await owner.post(restorePath, { note: 'unexpected' })).status).toBe(422);
    expect((await owner.get(path)).body['draft_revision']).toBe(1);
    expect(await owner.request('POST', restorePath)).toMatchObject({
      status: 200,
      body: { draft_revision: 2 },
    });
  });

  it('applies node operations atomically and guards the revision and the edit lock', async () => {
    const owner = clients.owner;
    const created = await owner.post(`${BASE}/pages`, {
      title: 'Draft edits',
      path: '/draft-edits',
      document: {
        body: [
          {
            id: 'hero',
            type: 'container',
            children: [
              { id: 'title', type: 'heading', settings: { title: 'First', htmlTag: 'h1' } },
            ],
            styles: [
              { props: { _direction: 'column' } },
              { breakpoint: 'mobile', props: { _direction: 'column' } },
            ],
          },
        ],
      },
    });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const path = `${BASE}/pages/${id}`;
    const target = `${path}/draft/ops`;
    const original = await owner.get(path);
    const update = { kind: 'update_node', node_id: 'title', settings: { title: 'Updated' } };
    const missing = await owner.post(target, {
      base_revision: 1,
      ops: [{ ...update, node_id: 'missing' }],
    });
    expect(missing).toMatchObject({
      status: 422,
      body: { error: 'validation_failed', details: [{ path: 'ops.0.node_id' }] },
    });
    const batch = [update, { kind: 'move_node', node_id: 'hero', parent_id: 'hero', index: 0 }];
    expect(await owner.post(target, { base_revision: 1, ops: batch })).toMatchObject({
      status: 422,
      body: { details: [{ path: 'ops.1.parent_id' }] },
    });
    expect(
      await owner.post(target, {
        base_revision: 1,
        ops: [
          {
            kind: 'insert_node',
            parent_id: null,
            index: 1,
            node: {
              id: 'outside',
              type: 'container',
              children: [{ id: 'title', type: 'heading' }],
            },
          },
        ],
      }),
    ).toMatchObject({
      status: 422,
      body: { details: [{ path: 'ops.0.node', message: expect.stringContaining('title') }] },
    });
    expect((await owner.get(path)).body).toEqual(original.body);
    const lockName = `${tenantId}:${id}`;
    sessions.hold(lockName, users.admin, 'Editor');
    try {
      expect(await owner.post(target, { base_revision: 1, ops: [update] })).toMatchObject({
        status: 423,
        body: { error: 'locked', holder: { user_name: 'Editor' } },
      });
    } finally {
      sessions.release(lockName);
    }
    const ops = [
      update,
      { kind: 'update_node', node_id: 'hero', styles: [{ props: { _direction: 'row' } }] },
      { kind: 'insert_node', parent_id: 'hero', index: 1, node: { id: 'next', type: 'spacer' } },
      { kind: 'move_node', node_id: 'next', parent_id: null, index: 1 },
      { kind: 'replace_node', node_id: 'next', node: { id: 'new', type: 'spacer' } },
      { kind: 'insert_node', parent_id: 'hero', index: 1, node: { id: 'temporary', type: 'spacer' } },
      { kind: 'remove_node', node_id: 'temporary' },
      { kind: 'patch_tokens', patch: { primary: '#123456' } },
    ];
    expect(await owner.post(target, { base_revision: 1, ops })).toMatchObject({
      status: 200,
      body: { draft_revision: 2, warnings: [] },
    });
    expect(await owner.get(path)).toMatchObject({
      status: 200,
      body: {
        draft_revision: 2,
        draft: {
          tokens: { primary: '#123456' },
          body: [
          {
              children: [{ settings: { title: 'Updated', htmlTag: 'h1' } }],
              styles: [
                { breakpoint: 'mobile', props: { _direction: 'column' } },
                { breakpoint: 'desktop', props: { _direction: 'row' } },
              ],
          },
          { id: 'new', type: 'spacer' },
          ],
        },
      },
    });
    expect(await owner.post(target, { base_revision: 1, ops: [update] })).toMatchObject({
      status: 409,
      body: { error: 'stale_draft', draft_revision: 2 },
    });
  });

  it('reports the current revision when publish or restore sees a stale draft', async () => {
    const owner = clients.owner;
    const created = await owner.post(`${BASE}/pages`, {
      title: 'Revision check',
      path: '/revision-check',
    });
    expect(created.status).toBe(201);
    const id = String(created.body['id']);
    const path = `${BASE}/pages/${id}`;
    const publishPath = `${path}/publish`;
    const document = { editorKind: 'canvas', body: [] };
    expect(
      await owner.request('PUT', `${path}/draft`, { document, base_revision: 1 }),
    ).toMatchObject({
      status: 200,
      body: { draft_revision: 2 },
    });
    expect(await owner.post(publishPath, { base_revision: 1 })).toMatchObject({
      status: 409,
      body: { error: 'stale_draft', draft_revision: 2 },
    });

    await stepUp(h, owner);
    const issued = await owner.post('/api/t/acme/api-keys', {
      name: 'Page revision fixture',
      scopes: ['pages:read', 'pages:write', 'pages:publish'],
    });
    expect(issued.status).toBe(201);
    const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
    try {
      await connect();
      const result = await client.callTool({
        name: 'publish_page',
        arguments: { id, base_revision: 1 },
      });
      expect(result.isError).toBe(true);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected a text tool error');
      expect(JSON.parse(content.text)).toMatchObject({
        status: 409,
        error: 'stale_draft',
        draft_revision: 2,
      });
    } finally {
      await client.close();
    }

    expect((await owner.get(`${path}/versions`)).body['data']).toEqual([]);
    const published = await owner.post(publishPath, { base_revision: 2, note: 'reviewed' });
    expect(published).toMatchObject({
      status: 200,
      body: { version: { version: 1, note: 'reviewed' } },
    });
    const version = published.body['version'] as { id: string };
    const restorePath = `${path}/versions/${version.id}/restore`;
    expect(await owner.post(restorePath, { base_revision: 1 })).toMatchObject({
      status: 409,
      body: { error: 'stale_draft', draft_revision: 2 },
    });
    expect(await owner.post(restorePath, { base_revision: 2 })).toMatchObject({
      status: 200,
      body: { draft_revision: 3 },
    });
  }, 15_000);

  it('stores raw HTML pages untouched and previews them as written', async () => {
    const html = '<!doctype html><html><head><title>Raw</title></head><body><p onclick="x()">Raw</p><script>x=1</script></body></html>';
    const created = await clients.marketer.post(`${BASE}/pages`, { title: 'Raw', path: '/raw', document: { editorKind: 'html', html } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ editor_kind: 'html', draft: { editorKind: 'html', html } });
    const id = String(created.body['id']);
    const listed = await clients.viewer.get(`${BASE}/pages?q=raw`);
    expect(listed.body['data']).toEqual([expect.objectContaining({ id, editor_kind: 'html' })]);
    const preview = await clients.viewer.get(`${BASE}/pages/${id}/preview`);
    expect(preview.body['html']).toBe(html);
    const back = await clients.marketer.request('PUT', `${BASE}/pages/${id}/draft`, {
      document: { editorKind: 'canvas', body: [] },
      base_revision: Number(created.body['draft_revision']),
    });
    expect(back.status).toBe(200);
    expect((await clients.viewer.get(`${BASE}/pages/${id}`)).body['editor_kind']).toBe('canvas');
    const bad = await clients.marketer.post(`${BASE}/pages`, { title: 'Bad', path: '/bad', document: { editorKind: 'html' } });
    expect(bad.status).toBe(422);
    // 700k "è" are 700k characters but 1.4 MB: fine. 800k are 1.6 MB, over the HTML limit.
    const heavy = await clients.marketer.post(`${BASE}/pages`, { title: 'Heavy', path: '/heavy', document: { editorKind: 'html', html: 'è'.repeat(700_000) } });
    expect(heavy.status).toBe(201);
    const tooHeavy = await clients.marketer.post(`${BASE}/pages`, { title: 'Too heavy', path: '/too-heavy', document: { editorKind: 'html', html: 'è'.repeat(800_000) } });
    expect(tooHeavy.status).toBe(422);
  });

  it('rejects canvas documents over the stored byte limit instead of failing the row write', async () => {
    const text = '😀'.repeat(250_000);
    const body = Array.from({ length: 2 }, (_, i) => ({
      id: `h${i}`,
      type: 'heading',
      settings: { title: text },
      styles: [],
      children: [],
    }));
    const res = await clients.marketer.post(`${BASE}/pages`, { title: 'Emoji', path: '/emoji', document: { editorKind: 'canvas', body } });
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ error: 'payload_too_large' });
  });

  it('accepts only real images by magic bytes, up to 10 MB, and streams them back', async () => {
    const svg = await raw(clients.owner, 'PUT', `${BASE}/media?filename=x.png`, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', {
      'content-type': 'image/png',
    });
    // An SVG is kept without its script, and opened on its own it runs nothing.
    expect(svg.status).toBe(201);
    const drawing = (await svg.json()) as { content_type: string; url: string; preview_url: string; size: number };
    expect(drawing).toMatchObject({ content_type: 'image/svg+xml' });
    expect(drawing.url).toMatch(/\.svg$/);
    const served = await raw(clients.viewer, 'GET', drawing.preview_url);
    expect(served.headers.get('content-type')).toBe('image/svg+xml');
    expect(served.headers.get('content-disposition')).toBe('inline; filename="x.png"');
    expect(served.headers.get('content-security-policy')).toMatch(/^default-src 'none'/);
    expect(await served.text()).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"></svg>');
    const fake = await raw(clients.owner, 'PUT', `${BASE}/media?filename=x.svg`, '<html><svg/></html>', { 'content-type': 'image/svg+xml' });
    expect(fake.status).toBe(415);
    const html = await raw(clients.owner, 'PUT', `${BASE}/media?filename=x.gif`, '<html>GIF89a</html>', { 'content-type': 'image/gif' });
    expect(html.status).toBe(415);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PNG);
    expect((await raw(clients.owner, 'PUT', `${BASE}/media?filename=big.png`, big)).status).toBe(413);

    const jpeg = await raw(clients.owner, 'PUT', `${BASE}/media?filename=../../photo.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), {
      'content-type': 'text/html',
    });
    expect(jpeg.status).toBe(201);
    const media = (await jpeg.json()) as { id: string; filename: string; content_type: string; url: string; preview_url: string };
    expect(media).toMatchObject({ filename: 'photo.jpg', content_type: 'image/jpeg' });
    expect(media.url).toMatch(/^https:\/\/t\.acme\.example\/m\/acme\/[0-9A-Z]{26}\.jpg$/);
    const content = await raw(clients.viewer, 'GET', media.preview_url);
    expect(content.status).toBe(200);
    expect(content.headers.get('x-content-type-options')).toBe('nosniff');
    expect(content.headers.get('content-disposition')).toBe('inline; filename="photo.jpg"');
    expect(new Uint8Array(await content.arrayBuffer())[0]).toBe(0xff);
    expect((await clients.viewer.delete(`${BASE}/media/${media.id}`)).status).toBe(403);
    expect((await clients.owner.delete(`${BASE}/media/${media.id}`)).status).toBe(200);
  });

  it('copies a public image into the library once, and refuses anything else', async () => {
    const image = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7]);
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      if (url.endsWith('/hop.jpg')) return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
      if (url.endsWith('/gone.jpg')) return new Response('gone', { status: 404 });
      if (url.endsWith('/page.jpg')) return new Response('<html></html>', { headers: { 'content-type': 'image/jpeg' } });
      if (url.endsWith('/big.jpg')) return new Response(new Uint8Array(10 * 1024 * 1024 + 1));
      return new Response(image);
    });
    try {
      const copy = (url: string, client = clients.owner) => client.post(`${BASE}/media/import`, { url });
      const first = await copy('https://cdn.example.com/a/hero.jpg?x=1');
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ filename: 'hero.jpg', content_type: 'image/jpeg', size: 7 });
      expect(first.body.url).toMatch(/^https:\/\/t\.acme\.example\/m\/acme\/[0-9A-Z]{26}\.jpg$/);
      const again = await copy('https://cdn.example.com/b/same.jpg');
      expect([again.status, again.body.id]).toEqual([200, first.body.id]);

      for (const [url, status] of [
        ['https://cdn.example.com/gone.jpg', 422],
        ['https://cdn.example.com/page.jpg', 415],
        ['https://cdn.example.com/big.jpg', 413],
        ['https://cdn.example.com/hop.jpg', 422],
        ['http://127.0.0.1/x.jpg', 422],
        ['file:///etc/passwd', 422],
      ] as const) {
        expect((await copy(url)).status, url).toBe(status);
      }
      expect(fetched.some((url) => url.includes('169.254') || url.includes('127.0.0.1') || url.startsWith('file'))).toBe(false);

      const before = fetched.length;
      expect((await copy('https://cdn.example.com/a/hero.jpg', clients.viewer)).status).toBe(403);
      await stepUp(h, clients.owner);
      const issued = await clients.owner.post('/api/t/acme/api-keys', { name: 'Pages only', scopes: ['pages:write'] });
      const denied = await clients.owner.post(
        `${BASE}/media/import`,
        { url: 'https://cdn.example.com/a/hero.jpg' },
        { authorization: `Bearer ${String(issued.body['key'])}` },
      );
      expect([denied.status, JSON.stringify(denied.body)]).toEqual([403, expect.stringContaining('templates:write')]);
      expect(fetched).toHaveLength(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts MP4/WebM videos up to 50 MB, streamed to storage with the declared length', async () => {
    const mp4 = new Uint8Array(64);
    mp4.set([0, 0, 0, 0x20, ...new TextEncoder().encode('ftypisom')]);
    const len = (b: Uint8Array) => ({ 'content-length': String(b.byteLength), 'content-type': 'video/mp4' });

    const ok = await raw(clients.owner, 'PUT', `${BASE}/media?filename=clip.mp4`, mp4, len(mp4));
    expect(ok.status).toBe(201);
    const video = (await ok.json()) as { id: string; content_type: string; size: number; url: string };
    expect(video).toMatchObject({ content_type: 'video/mp4', size: 64 });
    expect(video.url).toMatch(/\/m\/acme\/[0-9A-Z]{26}\.mp4$/);
    const stored = [...(h.env.FILES as unknown as { objects: Map<string, Uint8Array> }).objects.entries()].find(([k]) =>
      k.endsWith(video.url.split('/').pop()!),
    );
    expect(stored?.[1]).toEqual(mp4);

    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
    const okWebm = await raw(clients.owner, 'PUT', `${BASE}/media?filename=clip.webm`, webm, len(webm));
    expect(((await okWebm.json()) as { content_type: string }).content_type).toBe('video/webm');

    // AVIF shares the ftyp box: still an image, not a video.
    const avif = new Uint8Array([0, 0, 0, 0x1c, ...new TextEncoder().encode('ftypavif'), 0, 0, 0, 0]);
    const okAvif = await raw(clients.owner, 'PUT', `${BASE}/media?filename=a.avif`, avif, { 'content-length': String(avif.byteLength) });
    expect(((await okAvif.json()) as { content_type: string }).content_type).toBe('image/avif');

    const noLength = await raw(clients.owner, 'PUT', `${BASE}/media?filename=clip.mp4`, mp4, { 'content-type': 'video/mp4' });
    expect(noLength.status).toBe(411);
    const tooBig = await raw(clients.owner, 'PUT', `${BASE}/media?filename=big.mp4`, mp4, { 'content-length': String(50 * 1024 * 1024 + 1) });
    expect(tooBig.status).toBe(413);
    // An image over 10 MB is still refused even though videos may be larger.
    const bigPng = new Uint8Array(10 * 1024 * 1024 + 1);
    bigPng.set(PNG);
    expect((await raw(clients.owner, 'PUT', `${BASE}/media?filename=big.png`, bigPng, { 'content-length': String(bigPng.byteLength) })).status).toBe(413);
    const fake = await raw(clients.owner, 'PUT', `${BASE}/media?filename=fake.mp4`, new TextEncoder().encode('<html>ftypisom</html>'), {
      'content-type': 'video/mp4',
    });
    expect(fake.status).toBe(415);
    // No body at all: refused right away (it used to hang waiting for bytes).
    expect((await raw(clients.owner, 'PUT', `${BASE}/media?filename=x.png`)).status).toBe(415);
    // Fewer bytes than declared: the streamed put fails, nothing is stored.
    const before = (h.env.FILES as unknown as { objects: Map<string, Uint8Array> }).objects.size;
    const cut = await raw(clients.owner, 'PUT', `${BASE}/media?filename=cut.mp4`, mp4, {
      'content-length': String(mp4.byteLength + 100),
    });
    expect(cut.status).toBe(400);
    expect((h.env.FILES as unknown as { objects: Map<string, Uint8Array> }).objects.size).toBe(before);
  });
});
