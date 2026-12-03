import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { compactPageWriteResult } from '../../src/mcp/tools/pages';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { mcpClient } from './helpers';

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
  expect((await owner.patch(path, { settings: { favicon: external } })).status).toBe(200);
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
        base_revision: 1,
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
      draft_revision: 2,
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
    base_revision: 2,
    document: {
      editorKind: 'html',
      html: '<h1>Raw fixture</h1><img src="' + local + '"><iframe src="' + external + '"></iframe>',
    },
  });
  expect(saved).toMatchObject({ status: 200, body: { draft_revision: 3 } });
  const copied = await owner.post(`${path}/duplicate`, {});
  expect(copied).toMatchObject({ status: 201, body: { restrict_preview_assets: true } });
  const copiedPreview = await owner.get(`/api/v2/t/acme/pages/${String(copied.body['id'])}/preview`);
  expect(copiedPreview.status).toBe(200);
  expect(copiedPreview.body['html']).toContain('Raw fixture');
  expect(copiedPreview.body['html']).toContain(local);
  expect(copiedPreview.body['html']).not.toContain(external);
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
    expect(listed.tools.map(({ name }) => name)).toContain('validate_page');
    expect(listed.tools.map(({ name }) => name)).not.toContain('save_page_draft');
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
