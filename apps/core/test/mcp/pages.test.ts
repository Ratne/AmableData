import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { fakeTenantDbNamespace } from '../crm/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { mcpClient } from './helpers';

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
