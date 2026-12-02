import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { inspectableTenantDb } from '../forms/helpers';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';

it.each([
  ['agent', null, true],
  ['agent', '{"outbound":"confirm"}', true],
  ['agent', '{"outbound":"allow"}', false],
  ['api', null, false],
] as const)(
  'stores outbound suppression for a verified %s key with policy %s',
  async (kind, policy, blocked) => {
    const h = await createHarness();
    const tenants = inspectableTenantDb();
    h.env.TENANT_DB = tenants.namespace;
    const tenant = await seedTenant(h, 'acme');
    const creator = await seedUser(h, { email: 'outbound-fixture@example.test' });
    await addMember(h, creator.id, tenant.id, 'owner');
    const { key, hash, prefix } = await generateApiKey(kind);
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      createdBy: creator.id,
      name: 'Outbound policy fixture',
      hash,
      prefix,
      scopes: ['contacts:write'],
      kind,
      policy,
      now: h.clock.now,
    });
    const result = await h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'call_operation',
          arguments: { id: 'crm.post_contacts', body: { given_name: 'Local fixture' } },
        },
      },
      { authorization: `Bearer ${key}` },
    );
    expect(result.status).toBe(200);
    expect(result.body.result).toMatchObject({ isError: false });
    const workspace = tenants.tenant(tenant.id);
    const events = workspace.op('events.pending', {});
    expect(events).toHaveLength(1);
    const event = events.find((item) => item.type === 'contact.created');
    expect(event).toBeDefined();
    if (blocked) {
      expect(event).toMatchObject({ suppressOutbound: true });
    } else {
      expect(event).not.toHaveProperty('suppressOutbound');
    }
    expect(
      workspace.op('timeline', {
        subject: 'contact',
        id: event?.payload.contactId ?? '',
        limit: 10,
      }).data,
    ).toMatchObject([{ type: 'contact.created' }]);
    const content = (result.body.result as { content: { text: string }[] }).content;
    expect(content.slice(1).map((part) => part.text)).toEqual(
      blocked ? ['Automation starts and external webhooks are disabled for this key.'] : [],
    );
  },
);

it('retains the verified origin for bulk tags, opportunities and orders', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'outbound-domains@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    createdBy: creator.id,
    name: 'Outbound provenance across CRM domains',
    hash,
    prefix,
    scopes: ['contacts:write', 'opportunities:write', 'orders:write'],
    kind: 'agent',
    policy: '{"irreversible":"allow","outbound":"deny"}',
    now: h.clock.now,
  });
  const workspace = tenants.tenant(tenant.id);
  const first = workspace.op('contacts.create', { given_name: 'First fixture' });
  const second = workspace.op('contacts.create', { given_name: 'Second fixture' });
  const tag = workspace.op('tags.create', { name: 'Fixture tag' });
  const pipeline = workspace.op('pipelines.create', { name: 'Fixture pipeline' });
  const product = workspace.op('products.create', { name: 'Fixture product', price_minor: 1000 });
  for (const [id, input] of [
    [
      'crm.post_tags_id_apply',
      { path_params: { id: tag.id }, body: { contact_ids: [first.id, second.id] } },
    ],
    [
      'crm.post_opportunities',
      { body: { title: 'Fixture opportunity', contact_id: first.id, pipeline_id: pipeline.id } },
    ],
    [
      'crm.post_orders',
      {
        body: {
          contact_id: first.id,
          items: [{ product_id: product.id, quantity: 1 }],
          status: 'unpaid',
        },
      },
    ],
  ] as const) {
    const response = await h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'call_operation', arguments: { id, ...input } },
      },
      { authorization: `Bearer ${key}` },
    );
    expect(response.status, id).toBe(200);
    expect(response.body.result, id).toMatchObject({ isError: false });
  }
  const events = workspace
    .op('events.pending', {})
    .filter((event) => event.actor.type === 'api_key' && event.actor.id === creator.id);
  expect(events.map((event) => event.type)).toEqual([
    'contact.tag_applied',
    'contact.tag_applied',
    'opportunity.created',
    'order.created',
  ]);
  expect(events.every((event) => event.suppressOutbound === true)).toBe(true);
});
