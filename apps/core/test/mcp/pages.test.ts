import { generateApiKey } from '@amable/auth';
import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import { expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { handleEdgeGateway } from '../../src/public/gateway';
import { compactPageWriteResult } from '../../src/mcp/tools/pages';
import { fakeTenantDbNamespace, outbox } from '../crm/helpers';
import { collectWaits, inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { mcpClient } from './helpers';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

async function pageFlow(
  run: (fixture: Awaited<ReturnType<typeof pageFlowFixture>>) => Promise<void>,
) {
  const fixture = await pageFlowFixture();
  try {
    await fixture.connection.connect();
    await run(fixture);
  } finally {
    await fixture.connection.client.close();
  }
}

async function pageFlowFixture() {
  const h = await createHarness();
  const sessions = fakeEditSessions();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.EDIT_SESSION = sessions.namespace;
  h.env.EDGE_ORIGIN = 'https://edge.example.test';
  h.env.EDGE_GATEWAY_SECRET = 'fixture-local-edge-gateway';
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'page-flow@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: creator.id,
    name: 'Page workflow fixture',
    hash,
    prefix,
    scopes: ['pages:read', 'pages:write', 'pages:publish', 'forms:read', 'forms:write'],
    kind: 'agent',
    policy: '{"publish":"allow","outbound":"allow"}',
    now: h.clock.now,
  });
  const connection = mcpClient(h, key, '2026');
  const waits = collectWaits();
  const env = {
    EDGE_GATEWAY_SECRET: h.env.EDGE_GATEWAY_SECRET,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
    } as unknown as Fetcher,
  } as EdgeEnv;
  return {
    connection,
    sessions,
    tenant,
    creator,
    edge: (url: string) => edgeApp.request(url, {}, env, waits.ctx),
    call: async (name: string, args: Record<string, unknown>, isError = false) => {
      const result = await connection.client.callTool({ name, arguments: args });
      expect(result.isError, name).toBe(isError);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected tool output: ' + name);
      return JSON.parse(content.text) as Record<string, unknown>;
    },
  };
}

it('authors a canvas page with a form and serves the published SEO and embed', async () => {
  await pageFlow(async ({ call, edge }) => {
    expect(await call('describe_page_builder', { widget: 'form' })).toMatchObject({ type: 'form' });
    const form = await call('call_operation', {
      id: 'publishing.post_forms',
      body: { name: 'Newsletter fixture', status: 'active' },
    });
    const formId = String(form['id']);
    const document = {
      body: [
        { id: 'title', type: 'heading', settings: { title: 'Join the newsletter', htmlTag: 'h1' } },
        { id: 'form', type: 'form', settings: { formId } },
      ],
    };
    expect(await call('validate_page', { document })).toMatchObject({ valid: true, warnings: [] });
    const created = await call('create_page', {
      title: 'Newsletter',
      path: '/newsletter',
      document,
    });
    const id = created['id'];
    const seo = { title: 'Newsletter signup', description: 'Get the latest news' };
    const updated = await call('update_page', { id, seo });
    expect(updated['draft_revision']).toBe(2);
    const marker = 'data-amable-form="' + formId + '"';
    const preview = await call('preview_page', { id });
    expect(preview['html']).toEqual(expect.stringContaining(marker));
    const published = await call('publish_page', { id, base_revision: updated['draft_revision'] });
    expect(published).toMatchObject({ page: { status: 'published' }, warnings: [] });
    const url = (published['page'] as { public_url: string }).public_url;
    const response = await edge(url);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(marker);
    expect(html).toContain('<title>Newsletter signup</title>');
    expect(html).toContain('content="Get the latest news"');
  });
});

it('previews and publishes an HTML page with the expected public CSP', async () => {
  await pageFlow(async ({ call, edge }) => {
    const form = await call('call_operation', {
      id: 'publishing.post_forms',
      body: { name: 'HTML fixture', status: 'active' },
    });
    const embeds = await call('describe_page_builder', { topic: 'embeds' });
    const template = (embeds['form'] as { snippet: string }).snippet;
    const html =
      '<!doctype html><html lang="en"><head><title>Join us</title></head><body>' +
      template.replace('<formId>', String(form['id'])).replace('<pageId>', 'fixture') +
      '</body></html>';
    const document = { editorKind: 'html', html };
    expect(await call('validate_page', { document })).toMatchObject({ valid: true, warnings: [] });
    const created = await call('create_page', {
      title: 'HTML signup',
      path: '/html-signup',
      document,
    });
    const id = created['id'];
    expect(await call('preview_page', { id })).toEqual({ html });
    const published = await call('publish_page', { id, base_revision: created['draft_revision'] });
    const response = await edge((published['page'] as { public_url: string }).public_url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toEqual(
      expect.stringContaining("script-src 'self' 'unsafe-inline' https:"),
    );
    expect(response.headers.get('content-security-policy')).toEqual(
      expect.stringContaining("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"),
    );
    expect(await response.text()).toBe(html);
  });
});

it('re-reads a stale draft and stops on a lock held by the agent key creator', async () => {
  await pageFlow(async ({ call, sessions, tenant, creator }) => {
    const document = { body: [{ id: 'title', type: 'heading', settings: { title: 'First' } }] };
    const created = await call('create_page', {
      title: 'Edit fixture',
      path: '/edit-fixture',
      document,
    });
    const id = String(created['id']);
    const outline = await call('get_page', { id, draft: 'outline' });
    expect(outline).toMatchObject({
      draft_revision: 1,
      draft: { body: [{ id: 'title', label: 'First' }] },
    });
    const edit = (title: string, revision: unknown) => ({
      id,
      base_revision: revision,
      ops: [{ kind: 'update_node', node_id: 'title', settings: { title } }],
    });
    expect(
      await call('update_page_draft', edit('Second', outline['draft_revision'])),
    ).toMatchObject({ draft_revision: 2 });
    expect(
      await call('update_page_draft', edit('Third', outline['draft_revision']), true),
    ).toMatchObject({
      error: 'stale_draft',
      status: 409,
      draft_revision: 2,
    });
    const fresh = await call('get_page', { id, node_id: 'title' });
    expect(fresh).toMatchObject({ draft: { settings: { title: 'Second' } } });
    expect(await call('update_page_draft', edit('Third', fresh['draft_revision']))).toMatchObject({
      draft_revision: 3,
    });
    sessions.hold(`${tenant.id}:${id}`, creator.id, 'Page fixture editor');
    expect(await call('update_page_draft', edit('Fourth', 3), true)).toMatchObject({
      error: 'locked',
      status: 423,
      holder: { user_name: 'Page fixture editor' },
    });
    expect(await call('get_page', { id, node_id: 'title' })).toMatchObject({
      draft_revision: 3,
      draft: { settings: { title: 'Third' } },
    });
  });
});

it('persists workspace-only preview restrictions after a restricted agent edits a page', async () => {
  const h = await createHarness();
  h.env.EDGE_ORIGIN = 'https://edge.example.test';
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'preview-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const local = 'https://edge.example.test/m/acme/01TEST.png';
  const external = 'https://images.example.test/photo.png';
  const page = await owner.post('/api/v2/t/acme/pages', { title: 'Preview fixture', path: '/preview-fixture' });
  expect(page.status).toBe(201);
  const id = String(page.body['id']);
  const path = `/api/v2/t/acme/pages/${id}`;
  const metadata = await owner.patch(path, { settings: { favicon: external } });
  expect(metadata).toMatchObject({ status: 200, body: { draft_revision: 2 } });
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: creator.id,
    name: 'Restricted preview fixture',
    hash,
    prefix,
    scopes: ['pages:read', 'pages:write'],
    kind: 'agent',
    policy: '{"outbound":"deny"}',
    now: h.clock.now,
  });
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const save = await client.callTool({
      name: 'save_page_draft',
      arguments: {
        id,
        base_revision: 2,
        document: {
          body: [
            { id: 'outside', type: 'image', settings: { image: { url: external } } },
            { id: 'workspace', type: 'image', settings: { image: { url: local } } },
          ],
        },
      },
    });
    expect(save.isError).toBe(false);
    const [content] = save.content;
    if (content?.type !== 'text') throw new Error('Expected the save receipt');
    expect(JSON.parse(content.text)).toMatchObject({
      draft_revision: 3,
      warnings: expect.arrayContaining([expect.objectContaining({ path: 'document.body.0.settings.image' })]),
    });
  } finally {
    await client.close();
  }
  expect(await owner.get(path)).toMatchObject({ status: 200, body: { restrict_preview_assets: true } });
  const preview = await owner.get(`${path}/preview`);
  expect(preview.status).toBe(200);
  expect(preview.body['html']).toContain(local);
  expect(preview.body['html']).not.toContain(external);
  expect(preview.body['html']).not.toContain('rel="icon"');
  expect(preview.body['html']).toContain('Content-Security-Policy');

  const saved = await owner.request('PUT', `${path}/draft`, {
    base_revision: 3,
    document: {
      editorKind: 'html',
      html: '<h1>Raw fixture</h1><img src="' + local + '"><iframe src="' + external + '"></iframe>',
    },
  });
  expect(saved).toMatchObject({ status: 200, body: { draft_revision: 4 } });
  const copied = await owner.post(`${path}/duplicate`, {});
  expect(copied).toMatchObject({ status: 201, body: { restrict_preview_assets: true } });
  const copiedPreview = await owner.get(`/api/v2/t/acme/pages/${String(copied.body['id'])}/preview`);
  expect(copiedPreview.status).toBe(200);
  expect(copiedPreview.body['html']).toContain('Raw fixture');
  expect(copiedPreview.body['html']).toContain(local);
  expect(copiedPreview.body['html']).not.toContain(external);
});

it('allows draft authoring and preview while denying publishing and URL changes', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'draft-only@example.test' });
  await addMember(h, creator.id, tenant.id, 'marketer');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: creator.id,
    name: 'Restricted page author',
    hash,
    prefix,
    scopes: ['pages:read', 'pages:write', 'pages:publish'],
    kind: 'agent',
    policy: '{"outbound":"deny","publish":"deny"}',
    now: h.clock.now,
  });
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const listed = (await client.listTools()).tools.map(({ name }) => name);
    expect(listed).toContain('create_page');
    expect(listed).not.toContain('publish_page');
    expect(listed).not.toContain('unpublish_page');
    const created = await client.callTool({
      name: 'create_page',
      arguments: { path: '/draft-only', title: 'Draft only' },
    });
    expect(created.isError).toBe(false);
    const [content] = created.content;
    if (content?.type !== 'text') throw new Error('Expected the new page');
    const { id } = JSON.parse(content.text) as { id: string };
    expect((await client.callTool({ name: 'preview_page', arguments: { id } })).isError).toBe(
      false,
    );
    expect(
      (
        await client.callTool({
          name: 'update_page',
          arguments: { id, seo: { title: 'Draft SEO' } },
        })
      ).isError,
    ).toBe(false);
    for (const change of [{ path: '/different' }, { host: 'different.example.test' }]) {
      const denied = await client.callTool({ name: 'update_page', arguments: { id, ...change } });
      expect(denied.isError).toBe(true);
      const [denial] = denied.content;
      if (denial?.type !== 'text') throw new Error('Expected the denied operation');
      expect(JSON.parse(denial.text)).toMatchObject({
        error: 'risk_class_disabled',
        class: 'publish',
        hint: expect.stringContaining('disabled'),
      });
    }
  } finally {
    await client.close();
  }
});

it('requires both publish and outbound to publish a draft that loads external resources', async () => {
  const h = await createHarness();
  h.env.EDGE_ORIGIN = 'https://edge.example.test';
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'publisher-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const clients = [];
  for (const outbound of ['deny', 'allow']) {
    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      createdBy: creator.id,
      name: 'Page publisher fixture ' + outbound,
      hash,
      prefix,
      scopes: ['pages:read', 'pages:publish'],
      kind: 'agent',
      policy: JSON.stringify({ publish: 'allow', outbound }),
      now: h.clock.now,
    });
    clients.push(mcpClient(h, key, '2026'));
  }
  const [restricted, allowed] = clients;
  if (!restricted || !allowed) throw new Error('Expected both synthetic keys');
  const tokens = { fontHeading: '', fontBody: '' };
  const page = await owner.post('/api/v2/t/acme/pages', {
    title: 'Workspace asset',
    path: '/workspace-asset',
    document: {
      tokens,
      body: [{ id: 'hero', type: 'image', settings: { image: { url: '/m/acme/01TEST.png' } } }],
    },
  });
  const external = await owner.post('/api/v2/t/acme/pages', {
    title: 'External resource',
    path: '/external-resource',
    document: {
      tokens,
      body: [{ id: 'hero', type: 'image', settings: { image: { url: 'https://fixture.example.test/image.png' } } }],
    },
  });
  expect(page.status).toBe(201);
  expect(external.status).toBe(201);
  const metadataPage = await owner.post('/api/v2/t/acme/pages', {
    title: 'External favicon',
    path: '/external-favicon',
    document: { tokens, body: [] },
  });
  expect(metadataPage.status).toBe(201);
  const pagePath = `/api/v2/t/acme/pages/${String(metadataPage.body['id'])}`;
  expect((await owner.patch(pagePath, { settings: { favicon: 'https://fixture.example.test/icon.png' } })).status).toBe(200);
  const publish = async ({ client }: typeof restricted, id: unknown, baseRevision = 1) =>
    client.callTool({ name: 'publish_page', arguments: { id, base_revision: baseRevision } });
  try {
    await restricted.connect();
    await allowed.connect();
    const denied = await publish(restricted, external.body['id']);
    expect(denied.isError).toBe(true);
    const [content] = denied.content;
    if (content?.type !== 'text') throw new Error('Expected a denial receipt');
    expect(JSON.parse(content.text)).toMatchObject({
      status: 403,
      error: 'forbidden',
      message: expect.stringContaining('outbound'),
    });
    expect(await owner.get(`/api/v2/t/acme/pages/${String(external.body['id'])}/versions`))
      .toMatchObject({ status: 200, body: { data: [] } });
    const stale = await publish(restricted, metadataPage.body['id']);
    expect(stale.isError).toBe(true);
    expect(stale.content[0]).toMatchObject({ text: expect.stringContaining('stale_draft') });
    const blockedFavicon = await publish(restricted, metadataPage.body['id'], 2);
    expect(blockedFavicon.isError).toBe(true);
    expect(blockedFavicon.content[0]).toMatchObject({ text: expect.stringContaining('requires outbound') });
    expect(await owner.get(`${pagePath}/versions`)).toMatchObject({ status: 200, body: { data: [] } });
    expect((await publish(restricted, page.body['id'])).isError).toBe(false);
    expect((await publish(allowed, external.body['id'])).isError).toBe(false);
  } finally {
    await restricted.client.close();
    await allowed.client.close();
  }
});

it('denies publishing native Form, Booking and Checkout without outbound and emits no versions or events', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'native-embeds@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: creator.id,
    name: 'Restricted publisher fixture',
    hash,
    prefix,
    scopes: ['pages:publish'],
    kind: 'agent',
    policy: '{"publish":"allow","outbound":"deny"}',
    now: h.clock.now,
  });
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    for (const [type, settings] of [
      ['form', { formId: 'fixture' }],
      ['booking', { eventSlug: 'fixture' }],
      ['checkout', { checkoutId: 'fixture' }],
      ['video-embed', { embedId: 'fixture' }],
    ] as const) {
      const created = await owner.post('/api/v2/t/acme/pages', {
        title: 'Native embed fixture',
        path: '/native-' + type,
        document: {
          tokens: { fontHeading: '', fontBody: '' },
          body: [{ id: 'widget', type, settings }],
        },
      });
      expect(created.status).toBe(201);
      const id = created.body['id'];
      const denied = await client.callTool({ name: 'publish_page', arguments: { id, base_revision: 1 } });
      expect(denied.isError).toBe(true);
      const [content] = denied.content;
      if (content?.type !== 'text') throw new Error('Expected publication denial');
      expect(JSON.parse(content.text)).toMatchObject({
        status: 403,
        error: 'forbidden',
        message: expect.stringContaining('Form, Booking, Checkout or Video'),
      });
      const path = `/api/v2/t/acme/pages/${String(id)}`;
      expect(await owner.get(path)).toMatchObject({ status: 200, body: { status: 'draft' } });
      expect(await owner.get(`${path}/versions`)).toMatchObject({ status: 200, body: { data: [] } });
    }
    expect(outbox(tenants.tenant(tenant.id)).filter(({ type }) => type === 'page.published')).toEqual([]);
  } finally {
    await client.close();
  }
});

it('tells the agent who holds the edit lock when it tries to save a draft', async () => {
  const h = await createHarness();
  const sessions = fakeEditSessions();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  h.env.EDIT_SESSION = sessions.namespace;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'pages-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const page = await owner.post('/api/v2/t/acme/pages', { title: 'Locked draft', path: '/locked-draft' });
  expect(page.status).toBe(201);
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', {
    name: 'Page MCP lock fixture',
    scopes: ['pages:read', 'pages:write'],
  });
  expect(issued.status).toBe(201);
  const id = String(page.body['id']);
  sessions.hold(`${tenant.id}:${id}`, creator.id, 'Page editor');
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  try {
    await connect();
    const result = await client.callTool({
      name: 'save_page_draft',
      arguments: { id, document: { editorKind: 'canvas', body: [] }, base_revision: 1 },
    });
    expect(result.isError).toBe(true);
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Expected a text tool error');
    expect(JSON.parse(content.text)).toMatchObject({
      status: 423,
      error: 'locked',
      message: expect.stringContaining('Stop and try again later'),
      holder: { user_name: 'Page editor' },
    });
  } finally {
    await client.close();
  }
});

it('validates good and bad documents through MCP with only pages:read', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'validation-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: creator.id,
    name: 'Page validation fixture',
    hash,
    prefix,
    scopes: ['pages:read'],
    kind: 'agent',
    policy: '{"outbound":"deny","publish":"deny"}',
    now: h.clock.now,
  });
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const listed = await client.listTools();
    const names = listed.tools.map(({ name }) => name);
    expect(names).toContain('validate_page');
    for (const write of [
      'create_page',
      'update_page',
      'save_page_draft',
      'update_page_draft',
      'publish_page',
      'unpublish_page',
      'restore_page_version',
      'duplicate_page',
      'upload_media',
    ]) {
      expect(names).not.toContain(write);
    }
    for (const [type, valid] of [
      ['heading', true],
      ['unknown-widget', false],
    ] as const) {
      const result = await client.callTool({
        name: 'validate_page',
        arguments: { document: { body: [{ id: 'hero', type, settings: { title: 'Fixture' } }] } },
      });
      expect(result.isError).toBe(false);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected a text tool result');
      expect(JSON.parse(content.text)).toMatchObject({
        valid,
        errors: valid
          ? []
          : [{ path: 'document.body.0.type', message: 'unknown widget type "unknown-widget"' }],
        warnings: [],
        stats: { nodes: valid ? 1 : 0 },
      });
    }
  } finally {
    await client.close();
  }
});

it('keeps the creation receipt when a large draft and its diagnostics exceed the MCP result cap', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'receipt-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', {
    name: 'Page receipt fixture',
    scopes: ['pages:read', 'pages:write'],
  });
  expect(issued.status).toBe(201);
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(false);
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Expected tool output: ' + name);
    return JSON.parse(content.text) as Record<string, unknown>;
  };
  try {
    await connect();
    const title = 'Copy for the campaign. '.repeat(4_200).slice(0, 96_000);
    const fakeCredential = 'sk_' + 'test_' + 'a'.repeat(10);
    const document = {
      body: [{ id: 'hero', type: 'heading', settings: { title } }],
      ...Object.fromEntries(
        Array.from({ length: 49 }, (_, i) => [
          `imported_${i}_${i === 0 ? fakeCredential : 'column'}`,
          'Fixture metadata',
        ]),
      ),
    };
    const created = await call('create_page', {
      title: 'Large campaign',
      path: '/large-campaign',
      document,
    });
    expect(created).toMatchObject({
      id: expect.any(String),
      draft_revision: 1,
      truncated: true,
      omitted: { draft: true, warnings: 0 },
      note: expect.stringContaining('get_page'),
    });
    expect(created).not.toHaveProperty('draft');
    expect(created['warnings']).toHaveLength(49);
    expect(JSON.stringify(created)).toContain('[hidden: read it in the web app]');
    expect(JSON.stringify(created)).not.toContain(fakeCredential);
    expect(JSON.stringify(created).length).toBeLessThan(100_000);

    const rest = await owner.post('/api/v2/t/acme/pages', {
      title: 'Large REST campaign',
      path: '/large-rest-campaign',
      document,
    });
    expect(rest).toMatchObject({
      status: 201,
      body: { draft_revision: 1, draft: { body: document.body } },
    });
    expect(rest.body['warnings']).toHaveLength(49);
    const { warnings: _, ...withoutDiagnostics } = rest.body;
    expect(JSON.stringify(withoutDiagnostics).length).toBeLessThan(100_000);
    expect(JSON.stringify(rest.body).length).toBeGreaterThan(100_000);
    const id = String(created['id']);
    const persisted = await owner.get('/api/v2/t/acme/pages/' + id);
    expect(persisted).toMatchObject({
      status: 200,
      body: { id, draft_revision: 1, draft: { body: document.body } },
    });
    expect(persisted.body['draft']).not.toHaveProperty('imported_1_column');
    const saved = await call('save_page_draft', { id, base_revision: 1, document });
    expect(saved).toMatchObject({ draft_revision: 2, warnings: expect.any(Array) });
    expect(saved['warnings']).toHaveLength(49);
    expect(saved).not.toHaveProperty('truncated');
    expect((await owner.get('/api/v2/t/acme/pages/' + id)).body).toMatchObject({
      id,
      draft_revision: 2,
      draft: { body: document.body },
    });
    const viaCatalog = await call('call_operation', {
      id: 'publishing.post_pages',
      body: { title: 'Large catalog campaign', path: '/large-catalog-campaign', document },
    });
    expect(viaCatalog).toMatchObject({
      id: expect.any(String),
      draft_revision: 1,
      omitted: { draft: true, warnings: 0 },
    });
  } finally {
    await client.close();
  }
});

it('retains the saved revision and counts only the diagnostics omitted for size', () => {
  const warning = {
    path: 'document.title',
    message: 'Unknown field.',
    hint: 'Check the document shape.',
  };
  const saved = {
    draft_revision: 7,
    sanitized: 1,
    warnings: [warning, { ...warning, path: 'document.' + 'x'.repeat(1_000) }],
  };
  const compact = compactPageWriteResult(JSON.stringify(saved), 500);
  expect(compact?.length).toBeLessThanOrEqual(500);
  expect(JSON.parse(compact!)).toMatchObject({
    draft_revision: 7,
    sanitized: 1,
    warnings: [warning],
    omitted: { draft: false, warnings: 1 },
    note: expect.stringContaining('validate_page'),
  });
});

it('reads the outline and one node of a 500-node draft through MCP', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'outline-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const body = Array.from({ length: 500 }, (_, i) => ({
    id: 'heading-' + i,
    type: 'heading',
    settings: { title: 'Fixture ' + i + ' ' + 'x'.repeat(600) },
  }));
  const created = await owner.post('/api/v2/t/acme/pages', {
    title: 'Large fixture',
    path: '/large-fixture',
    document: { body },
  });
  expect(created.status).toBe(201);
  expect(new TextEncoder().encode(JSON.stringify(created.body['draft'])).byteLength).toBeGreaterThan(300_000);
  const id = created.body['id'];
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', {
    name: 'Outline fixture',
    scopes: ['pages:read', 'pages:write'],
  });
  expect(issued.status).toBe(201);
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  try {
    await connect();
    const get = async (args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: 'get_page', arguments: { id, ...args } });
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected a text tool result');
      return {
        result,
        content: content.text,
        body: JSON.parse(content.text) as Record<string, unknown>,
      };
    };
    expect((await get()).body).toMatchObject({
      truncated: true, preview: expect.any(String), note: expect.stringContaining('outline_cursor'),
    });
    const outline = await get({ draft: 'outline' });
    expect(outline.result.isError).toBe(false);
    expect(outline.content.length).toBeLessThan(100_000);
    const nodes = (outline.body['draft'] as { body: unknown[] }).body;
    expect(nodes).toHaveLength(500);
    expect(nodes[0]).toEqual({
      id: 'heading-0',
      type: 'heading',
      label: expect.stringMatching(/^Fixture 0/),
      children: [],
    });
    expect((await get({ node_id: 'heading-0' })).body).toMatchObject({
      draft: body[0],
      draft_revision: 1,
    });
    const missing = await get({ node_id: 'missing' });
    expect(missing.result.isError).toBe(true);
    expect(missing.body).toMatchObject({
      status: 404,
      error: 'not_found',
      message: expect.stringContaining('missing'),
    });
    expect((await get({ draft: 'none' })).body).not.toHaveProperty('draft');
    const name = 'update_page_draft';
    const title = 'Edited fixture headline';
    const edit = {
      id,
      base_revision: outline.body['draft_revision'],
      ops: [{ kind: 'update_node', node_id: 'heading-0', settings: { title } }],
    };
    const envelope = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: edit } };
    expect(new TextEncoder().encode(JSON.stringify(envelope)).byteLength).toBeLessThan(2_000);
    const updated = await client.callTool({ name, arguments: edit });
    expect(updated.isError).toBe(false);
    const [content] = updated.content;
    if (content?.type !== 'text') throw new Error('Expected the new revision');
    expect(JSON.parse(content.text)).toEqual({ draft_revision: 2, warnings: [] });
    expect((await get({ node_id: 'heading-0' })).body).toMatchObject({
      draft: { id: 'heading-0', settings: { title } }, draft_revision: 2,
    });
    expect((await get({ node_id: 'heading-499' })).body).toMatchObject({ draft: body[499] });
    const preview = await owner.get(`/api/v2/t/acme/pages/${String(id)}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.body['html']).toContain(title);
  } finally {
    await client.close();
  }
});
it('paginates an oversized outline without changing node IDs or traversing a stale revision', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'outline-pages@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const draft = Array.from({ length: 499 }, (_, index) => ({
    id: '\u000b'.repeat(40) + index,
    type: 'heading',
    settings: { title: 'Heading ' + index + ' ' + 'x'.repeat(600) },
  }));
  const root = { id: 'group', type: 'container', children: draft };
  const page = await owner.post('/api/v2/t/acme/pages', {
    title: 'Paged outline',
    path: '/paged-outline',
    document: { body: [root] },
  });
  const other = await owner.post('/api/v2/t/acme/pages', { title: 'Other', path: '/other-outline' });
  expect(page.status).toBe(201);
  expect(other.status).toBe(201);
  expect(JSON.stringify(page.body['draft']).length).toBeGreaterThan(300_000);
  const id = page.body['id'];
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', { name: 'Outline', scopes: ['pages:read'] });
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  type OutlineReceipt = {
    draft: { body: { id: string; parent_id: string | null }[] };
    outline_page: { offset: number; returned: number; total: number; next_cursor: string | null };
  };
  try {
    await connect();
    const get = async (args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: 'get_page', arguments: { id, ...args } });
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected tool output');
      expect(content.text.length).toBeLessThan(100_000);
      return { isError: result.isError, body: JSON.parse(content.text) as Record<string, unknown> };
    };
    const first = await get({ draft: 'outline' });
    expect(first).toMatchObject({ isError: false, body: { draft_revision: 1 } });
    const firstPage = first.body as unknown as OutlineReceipt;
    expect(firstPage.outline_page).toEqual({
      offset: 0, returned: firstPage.draft.body.length, total: 500, next_cursor: expect.any(String),
    });
    const cursor = firstPage.outline_page.next_cursor;
    const second = await get({ draft: 'outline', outline_cursor: cursor });
    expect(second).toMatchObject({ isError: false, body: { draft_revision: 1 } });
    const secondPage = second.body as unknown as OutlineReceipt;
    expect(secondPage.outline_page).toEqual({
      offset: firstPage.outline_page.returned, returned: secondPage.draft.body.length,
      total: 500, next_cursor: null,
    });
    expect([...firstPage.draft.body, ...secondPage.draft.body]).toEqual([
      expect.objectContaining({ id: root.id, parent_id: null }),
      ...draft.map(({ id: nodeId }) => expect.objectContaining({ id: nodeId, parent_id: root.id })),
    ]);
    const nodeId = secondPage.draft.body.at(-1)?.id;
    expect((await get({ node_id: nodeId })).body).toMatchObject({ draft: draft.at(-1) });
    expect((await get({ draft: 'none' })).body).not.toHaveProperty('draft');
    expect((await get({ draft: 'outline', outline_cursor: cursor, id: other.body['id'] })).isError).toBe(true);
    expect((await get({ draft: 'outline', outline_cursor: 'forged' })).isError).toBe(true);
    expect((await get({ draft: 'full', outline_cursor: cursor })).isError).toBe(true);
    expect((await owner.request('PUT', `/api/v2/t/acme/pages/${String(id)}/draft`, {
      base_revision: 1, document: { body: [root] },
    })).status).toBe(200);
    expect(await get({ draft: 'outline', outline_cursor: cursor })).toMatchObject({
      isError: true, body: { status: 409, error: 'stale_draft', draft_revision: 2 },
    });
  } finally {
    await client.close();
  }
});

it('fits paginated outline receipts after masking synthetic credential-shaped text', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'outline-masking@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const placeholder = 'whsec_' + 'a'.repeat(10);
  const repeated = Array(3).fill(placeholder).join('|') + '|';
  const rootId = repeated + 'root';
  const body = Array.from({ length: 498 }, (_, index) => ({
    id: repeated + index,
    type: 'heading',
    settings: { title: repeated + 'Node ' + index },
  }));
  const exactId = 'Regular final ID';
  const created = await owner.post('/api/v2/t/acme/pages', {
    title: 'Masked fixture',
    path: '/masked-outline-fixture',
    document: {
      body: [{ id: rootId, type: 'container', children: [...body, { id: exactId, type: 'heading' }] }],
    },
  });
  const id = created.body['id'];
  expect(created.status).toBe(201);
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', { name: 'Masked outline', scopes: ['pages:read'] });
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  type Receipt = {
    draft: { body: { id: string; parent_id: string | null }[] };
    outline_page: { offset: number; returned: number; total: number; next_cursor: string | null };
  };
  try {
    await connect();
    const get = async (args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: 'get_page', arguments: { id, ...args } });
      expect(result.isError).toBe(false);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected tool output');
      expect(content.text.length).toBeLessThan(100_000);
      expect(content.text).not.toContain(placeholder);
      return JSON.parse(content.text) as Record<string, unknown>;
    };
    let cursor: string | null = null;
    const entries: Receipt['draft']['body'] = [];
    do {
      const receipt = await get({ draft: 'outline', ...(cursor === null ? {} : { outline_cursor: cursor }) }) as unknown as Receipt;
      expect(receipt.outline_page).toMatchObject({
        offset: entries.length, returned: receipt.draft.body.length, total: 500,
      });
      expect(receipt.outline_page.returned).toBeGreaterThan(0);
      entries.push(...receipt.draft.body);
      cursor = receipt.outline_page.next_cursor;
    } while (cursor !== null && entries.length < 500);
    expect(cursor).toBeNull();
    expect(entries).toHaveLength(500);
    expect(entries[0]?.id).toContain('[hidden: read it in the web app]');
    expect(entries.at(-1)?.id).toBe(exactId);
    expect(await get({ node_id: exactId })).toMatchObject({ draft: { id: exactId } });
  } finally {
    await client.close();
  }
});

it('edits an exact outline node ID through MCP and marks the result for workspace previews', async () => {
  const h = await createHarness();
  h.env.EDGE_ORIGIN = 'https://edge.example.test';
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'outline-edit@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const nodeId = ' heading "a" ';
  const page = await owner.post('/api/v2/t/acme/pages', {
    title: 'Outline edit',
    path: '/outline-edit',
    document: { body: [{ id: nodeId, type: 'heading', settings: { title: 'Before' } }] },
  });
  const id = page.body['id'];
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', {
    kind: 'agent', name: 'Restricted outline editor', scopes: ['pages:read', 'pages:write'],
    policy: { outbound: 'deny' },
  });
  expect(issued.status).toBe(201);
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  const call = async (name: string, args: Record<string, unknown>, error = false) => {
    const result = await client.callTool({ name, arguments: { id, ...args } });
    expect(result.isError).toBe(error);
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Expected tool output');
    return JSON.parse(content.text) as Record<string, unknown>;
  };
  try {
    await connect();
    const outline = await call('get_page', { draft: 'outline' });
    const [node] = (outline['draft'] as { body: { id: string }[] }).body;
    expect(node?.id).toBe(nodeId);
    const settings = { title: 'Updated outline node' };
    const ops = [{ kind: 'update_node', node_id: node?.id, settings }];
    expect(await call('update_page_draft', { base_revision: 1, ops })).toMatchObject({
      draft_revision: 2, warnings: expect.any(Array),
    });
    expect(await call('update_page_draft', { base_revision: 1, ops }, true)).toMatchObject({
      status: 409, error: 'stale_draft', draft_revision: 2,
    });
    expect(await call('get_page', { node_id: node?.id })).toMatchObject({
      restrict_preview_assets: true, draft: { id: nodeId, settings },
    });
    const preview = await owner.get(`/api/v2/t/acme/pages/${String(id)}/preview`);
    expect(preview.body['html']).toContain(settings.title);
    expect(preview.body['html']).toContain('Content-Security-Policy');
    const imported = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => ['Imported label ' + index + ' ' + 'copy '.repeat(600), 'Fixture']),
    );
    expect(await call('update_page_draft', {
      base_revision: 2,
      ops: [{ kind: 'update_node', node_id: nodeId, settings: imported }],
    })).toMatchObject({
      draft_revision: 3,
      warnings: expect.arrayContaining([expect.objectContaining({ message: 'Additional authoring warnings were omitted.' })]),
    });
  } finally {
    await client.close();
  }
});

it('publishes, restores and duplicates a page through MCP', async () => {
  const h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'versions-fixture@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const folder = await owner.post('/api/v2/t/acme/pageFolders', { name: 'Launch folder' });
  expect(folder.status).toBe(201);
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/acme/api-keys', {
    name: 'Page versions fixture',
    scopes: ['pages:read', 'pages:write', 'pages:publish'],
  });
  expect(issued.status).toBe(201);
  const { client, connect } = mcpClient(h, String(issued.body['key']), '2026');
  const run = async (name: string, args: Record<string, unknown>, isError = false) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, name).toBe(isError);
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Expected tool output: ' + name);
    return JSON.parse(content.text) as Record<string, unknown>;
  };
  const document = (title: string) => ({
    body: [{ id: 'hero', type: 'heading', settings: { title } }],
  });
  try {
    await connect();
    const created = await run('create_page', {
      title: 'Launch',
      path: '/versions',
      host: 'pages.example.test',
      folder_id: folder.body['id'],
      document: document('First headline'),
    });
    const id = created['id'];
    const seo = { title: 'Search title' };
    const settings = { lang: 'it' };
    const metadata = await run('update_page', { id, seo, settings });
    expect(metadata['draft_revision']).toBe(2);
    const first = await run('publish_page', { id, base_revision: metadata['draft_revision'] });
    const edited = await run('save_page_draft', {
      id, base_revision: metadata['draft_revision'], document: document('Second headline'),
    });
    expect(edited['draft_revision']).toBe(3);
    await run('publish_page', { id, base_revision: edited['draft_revision'] });
    const versions = await run('list_page_versions', { id });
    expect(versions['data']).toMatchObject([{ version: 2 }, { version: 1 }]);
    const versionId = (first['version'] as { id: string }).id;
    expect(
      await run('restore_page_version', { id, versionId, base_revision: metadata['draft_revision'] }, true),
    ).toMatchObject({
      status: 409,
      error: 'stale_draft',
      draft_revision: 3,
    });
    const restored = await run('restore_page_version', { id, versionId, base_revision: edited['draft_revision'] });
    expect(restored).toMatchObject({ draft_revision: 4, draft: document('First headline') });
    const third = await run('publish_page', { id, base_revision: restored['draft_revision'] });
    expect(third['version']).toMatchObject({ version: 3 });
    expect(await run('duplicate_page', { id, path: '/version-copy' })).toMatchObject({
      status: 'draft',
      path: '/version-copy',
      host: 'pages.example.test',
      folder_id: folder.body['id'],
      seo,
      settings,
      draft: document('First headline'),
    });
    expect(await run('unpublish_page', { id })).toMatchObject({ status: 'draft' });
  } finally {
    await client.close();
  }
});
