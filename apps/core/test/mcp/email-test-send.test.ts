import { generateApiKey } from '@amable/auth';
import { expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { sampleDoc } from '../email/helpers';
import { login } from '../helpers/harness';
import { createEmailMcpHarness } from './email-helpers';
import { mcpClient } from './helpers';

const workspaceAsset = 'https://assets.example.test/m/acme/01TESTIMAGEAAAAAAAAAAAAAAA.png';
const externalAsset = 'https://images.example.test/test.png';

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

async function setup() {
  const fixture = await createEmailMcpHarness();
  const { world, creator, h } = fixture;
  h.env.EDGE_ORIGIN = 'https://assets.example.test';
  const content = {
    subject: 'Hi {{ contact.first_name }} {{ contact.custom.reference }}',
    body: {
      type: 'doc' as const,
      content: [
        ...(sampleDoc().content as unknown[]),
        { type: 'image', attrs: { src: workspaceAsset, alt: 'Logo' } },
        { type: 'image', attrs: { src: externalAsset, alt: 'Outside' } },
      ],
    },
    createdBy: creator.id,
  };
  const template = await world.op('templates.create', { name: 'Test template', ...content });
  const broadcast = await world.op('broadcasts.create', {
    name: 'Test broadcast',
    track_opens: true,
    ...content,
  });
  const owner = await login(h, creator.email);
  const field = await owner.post('/api/v2/t/acme/customFields/contacts', {
    key: 'reference',
    label: 'Sensitive fixture',
    type: 'TEXT',
    sensitive: true,
  });
  expect(field.status).toBe(201);
  const contact = await owner.post('/api/v2/t/acme/contacts', {
    given_name: 'Ada',
    custom_fields: { reference: 'SYNTHETIC-PRIVATE-1234' },
  });
  expect(contact.status).toBe(201);
  return {
    ...fixture,
    contactId: contact.body.id,
    templateId: template.id,
    broadcastId: broadcast.id,
  };
}

it.each([
  ['email.post_email_templates_id_test', 'templates:write', 'templateId'],
  ['email.post_broadcasts_id_test', 'broadcasts:write', 'broadcastId'],
] as const)(
  'requires contacts:read in %s before attempting delivery',
  async (id, scope, idField) => {
    const fixture = await setup();
    const call = await fixture.connect([scope]);
    const result = await call('call_operation', {
      id,
      path_params: { id: fixture[idField] },
      body: { contact_id: fixture.contactId },
    });
    expect(result).toMatchObject({
      isError: true,
      data: { status: 403, error: 'forbidden', missing: ['contacts:read'] },
    });
    expect(fixture.world.provider.sent).toEqual([]);
    expect(fixture.world.queue).toEqual([]);
  },
);

it('sends a protected test only to the key creator and audits it', async () => {
  const { h, connect, creator, world, templateId, contactId } = await setup();
  const call = await connect(['templates:write', 'contacts:read']);
  const denied = await call('send_test_email', { template_id: templateId, user_ids: [creator.id] });
  expect(denied).toMatchObject({
    isError: true,
    data: { status: 403, error: 'risk_class_disabled', class: 'outbound' },
  });
  expect(world.provider.sent).toEqual([]);

  const sent = await call('send_test_email', { template_id: templateId, contact_id: contactId });
  expect(sent).toMatchObject({
    isError: false,
    data: { sent: [{ email: creator.email, message_id: expect.any(String) }] },
  });
  expect(world.provider.sent).toHaveLength(1);
  expect(world.provider.sent[0]).toMatchObject({
    to: creator.email,
    subject: expect.stringMatching(/^\[Test\] Hi Ada \*+1234$/),
    html: expect.stringContaining(workspaceAsset),
  });
  expect(world.provider.sent[0]?.html).not.toContain(externalAsset);
  expect(JSON.stringify(world.provider.sent)).not.toContain('SYNTHETIC-PRIVATE');
  expect(world.queue).toEqual([]);
  expect(
    (
      await h.env.DB.prepare(
        "SELECT action, target, actor_key_id FROM audit_log WHERE action = 'email.test_sent'",
      ).all()
    ).results,
  ).toEqual([{ action: 'email.test_sent', target: templateId, actor_key_id: expect.any(String) }]);
});

it('applies one dedicated recipient-test limit across template and broadcast routes', async () => {
  const { connect, creator, h, world, templateId, broadcastId } = await setup();
  h.clock.advance(60_000 - (h.clock.now % 60_000));
  const call = await connect(['templates:write', 'broadcasts:write']);
  for (let i = 0; i < 10; i += 1) {
    const args = i % 2 === 0 ? { template_id: templateId } : { broadcast_id: broadcastId };
    expect((await call('send_test_email', args)).isError).toBe(false);
  }
  expect(await call('send_test_email', { broadcast_id: broadcastId })).toMatchObject({
    isError: true,
    data: { status: 429, error: 'rate_limited', retry_after: 60 },
  });
  expect(world.provider.sent.map(({ to }) => to)).toEqual(Array<string>(10).fill(creator.email));
  expect(world.queue).toEqual([]);
});

it('reconstructs the accepted receipt and audit after the first audit write fails', async () => {
  const { connect, h, world, templateId } = await setup();
  const call = await connect(['templates:write']);
  const args = { template_id: templateId, idempotency_key: 'audit-recovery-fixture' };
  h.shim.sqlite.exec(`CREATE TRIGGER reject_test_audit BEFORE INSERT ON audit_log
    WHEN NEW.action = 'email.test_sent' BEGIN SELECT RAISE(FAIL, 'fixture audit unavailable'); END`);
  expect(await call('send_test_email', args)).toMatchObject({
    isError: true,
    data: { status: 500, error: 'internal_error' },
  });
  expect(world.provider.sent).toHaveLength(1);
  world.deps.db.run("UPDATE mail_messages SET status = 'delivered' WHERE source_type = 'test'");
  h.shim.sqlite.exec('DROP TRIGGER reject_test_audit');
  const retry = await call('send_test_email', args);
  expect(retry).toMatchObject({
    isError: false,
    data: { sent: [{ message_id: world.provider.sent[0]?.metadata?.message_id }] },
  });
  expect(await call('send_test_email', args)).toEqual(retry);
  expect(world.provider.sent).toHaveLength(1);
  const { results } = await h.env.DB.prepare(
    "SELECT target, details FROM audit_log WHERE action = 'email.test_sent'",
  ).all();
  expect(results).toEqual([{ target: templateId, details: '{"recipients":1}' }]);
});

it('records confirmed deliveries and reports uncertainty without retrying a partially accepted batch', async () => {
  const { connect, h, world, creator, templateId } = await setup();
  const call = await connect(['templates:write'], true);
  const original = world.provider.sendEmail.bind(world.provider);
  const provider = vi.spyOn(world.provider, 'sendEmail').mockImplementation(async (email) => {
    const receipt = await original(email);
    if (email.to === creator.email) throw new Error('fixture has no provider receipt');
    return receipt;
  });
  const args = {
    template_id: templateId,
    user_ids: ['user_mkt', creator.id],
    idempotency_key: 'partial-fixture',
  };
  const partial = await call('send_test_email', args);
  expect(partial).toMatchObject({
    isError: true,
    data: { status: 409, error: 'test_delivery_uncertain', confirmed_count: 1 },
  });
  expect(await call('send_test_email', args)).toMatchObject({
    isError: true,
    data: { status: 409, error: 'idempotency_in_progress' },
  });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  try {
    expect(await call('send_test_email', args)).toEqual(partial);
    expect(provider).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
  const { results } = await h.env.DB.prepare(
    "SELECT target, details FROM audit_log WHERE action = 'email.test_sent'",
  ).all();
  expect(results).toEqual([{ target: templateId, details: '{"recipients":1}' }]);
});

it('reuses the receipt when a retry takes over before the first provider claim', async () => {
  const { connect, h, world, templateId } = await setup();
  const call = await connect(['templates:write']);
  const args = { template_id: templateId, idempotency_key: 'overlapping-fixture' };
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => h.clock.now);
  const reached = latch();
  const release = latch();
  const original = world.deps.users.members.bind(world.deps.users);
  const members = vi.spyOn(world.deps.users, 'members').mockImplementationOnce(async (ids) => {
    reached.resolve();
    await release.promise;
    return original(ids);
  });
  const first = call('send_test_email', args);
  try {
    await reached.promise;
    h.clock.advance(61_000);
    world.clock.now += 61_000;
    const retry = await call('send_test_email', args);
    expect(retry.isError).toBe(false);
    release.resolve();
    expect(await first).toEqual(retry);
    expect(world.provider.sent).toHaveLength(1);
    const audit = await h.env.DB.prepare(
      "SELECT target, details FROM audit_log WHERE action = 'email.test_sent'",
    ).all();
    expect(audit.results).toEqual([{ target: templateId, details: '{"recipients":1}' }]);
  } finally {
    release.resolve();
    await first;
    members.mockRestore();
    clock.mockRestore();
  }
});

it('does not cache an uncertain response while another attempt is waiting for the provider', async () => {
  const { connect, h, world, templateId } = await setup();
  const call = await connect(['templates:write']);
  const args = { template_id: templateId, idempotency_key: 'provider-pending-fixture' };
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => h.clock.now);
  const reached = latch();
  const release = latch();
  const original = world.provider.sendEmail.bind(world.provider);
  const provider = vi.spyOn(world.provider, 'sendEmail').mockImplementationOnce(async (email) => {
    reached.resolve();
    await release.promise;
    return original(email);
  });
  const first = call('send_test_email', args);
  try {
    await reached.promise;
    h.clock.advance(61_000);
    world.clock.now += 61_000;
    const interim = await call('send_test_email', args);
    expect(interim).toMatchObject({
      isError: true,
      data: { status: 409, error: 'test_delivery_uncertain', confirmed_count: 0 },
    });
    const cached = world.crm.db.all(
      'SELECT status, response FROM crm_idempotency_keys WHERE key LIKE ?',
      '%:provider-pending-fixture',
    );
    expect(cached).toEqual([{ status: null, response: null }]);
    expect(
      await call('send_test_email', { ...args, contact_id: 'different-fixture-contact' }),
    ).toMatchObject({ isError: true, data: { status: 422, error: 'idempotency_conflict' } });
    release.resolve();
    const confirmed = await first;
    expect(confirmed.isError).toBe(false);
    expect(await call('send_test_email', args)).toEqual(confirmed);
    expect(provider).toHaveBeenCalledTimes(1);
    const { results } = await h.env.DB.prepare(
      "SELECT target, details FROM audit_log WHERE action = 'email.test_sent'",
    ).all();
    expect(results).toEqual([{ target: templateId, details: '{"recipients":1}' }]);
  } finally {
    release.resolve();
    await first;
    provider.mockRestore();
    clock.mockRestore();
  }
});

it('keeps the original request reserved when auditing a partial retry also fails', async () => {
  const { connect, h, world, creator, templateId } = await setup();
  const call = await connect(['templates:write'], true);
  const args = {
    template_id: templateId,
    user_ids: ['user_mkt', creator.id],
    idempotency_key: 'partial-pending-audit-fixture',
  };
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => h.clock.now);
  const reached = latch();
  const release = latch();
  const original = world.provider.sendEmail.bind(world.provider);
  const provider = vi.spyOn(world.provider, 'sendEmail').mockImplementation(async (email) => {
    if (email.to === creator.email) {
      reached.resolve();
      await release.promise;
    }
    return original(email);
  });
  const first = call('send_test_email', args);
  try {
    await reached.promise;
    h.clock.advance(61_000);
    world.clock.now += 61_000;
    h.shim.sqlite.exec(`CREATE TRIGGER reject_test_audit BEFORE INSERT ON audit_log
      WHEN NEW.action = 'email.test_sent' BEGIN SELECT RAISE(FAIL, 'fixture audit unavailable'); END`);
    const interim = await call('send_test_email', args);
    expect(interim).toMatchObject({
      isError: true,
      data: { status: 500, error: 'internal_error' },
    });
    expect(
      world.crm.db.all(
        'SELECT status, response FROM crm_idempotency_keys WHERE key LIKE ?',
        '%:partial-pending-audit-fixture',
      ),
    ).toEqual([{ status: null, response: null }]);
    h.shim.sqlite.exec('DROP TRIGGER reject_test_audit');
    release.resolve();
    const confirmed = await first;
    expect(confirmed).toMatchObject({
      isError: false,
      data: { sent: [{ email: 'marketer@acme.test' }, { email: creator.email }] },
    });
    expect(await call('send_test_email', args)).toEqual(confirmed);
    expect(provider).toHaveBeenCalledTimes(2);
    const audit = await h.env.DB.prepare(
      "SELECT target, details FROM audit_log WHERE action = 'email.test_sent'",
    ).all();
    expect(audit.results).toEqual(
      Array(2).fill({ target: templateId, details: '{"recipients":1}' }),
    );
  } finally {
    h.shim.sqlite.exec('DROP TRIGGER IF EXISTS reject_test_audit');
    release.resolve();
    await first;
    provider.mockRestore();
    clock.mockRestore();
  }
});

it('returns only text JSON from a successful test send in the SDK', async () => {
  const { h, tenant, creator, world, templateId } = await setup();
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Test send SDK fixture',
    prefix,
    hash,
    scopes: ['templates:write'],
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
    policy: JSON.stringify({ outbound: 'deny' }),
  });
  const sdk = mcpClient(h, key, '2026');
  await sdk.connect();
  try {
    const listed = (await sdk.client.listTools()).tools.find(({ name }) => name === 'send_test_email');
    const sent = await sdk.client.callTool({
      name: 'send_test_email',
      arguments: { template_id: templateId, idempotency_key: 'sdk-test-send-fixture' },
    });
    expect(sent.isError).toBe(false);
    expect(listed).toBeDefined();
    expect(sent.structuredContent).toBeUndefined();
    expect(listed?.outputSchema).toBeUndefined();
    const first = sent.content[0];
    if (first?.type !== 'text') throw new Error('Expected the JSON test-send receipt');
    expect(JSON.parse(first.text)).toMatchObject({
      sent: [{ email: creator.email, message_id: expect.any(String) }],
    });
    expect(world.provider.sent).toHaveLength(1);
  } finally {
    await sdk.client.close();
  }
});
