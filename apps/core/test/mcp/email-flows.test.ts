import { expect, it } from 'vitest';
import { sampleDoc } from '../email/helpers';
import { createEmailMcpHarness } from './email-helpers';

it('authors, previews and tests a template through MCP before its update', async () => {
  const { connect, creator, world } = await createEmailMcpHarness();
  const scopes = ['templates:write', 'broadcasts:read'] as const;
  const drafter = await connect(scopes);
  const reference = await drafter('describe_email_builder');
  const { minimal_example: example } = reference.data.reference as {
    minimal_example: { name: string; subject: string; body: Record<string, unknown> };
  };
  expect(
    await drafter('preview_email', { body: { subject: example.subject, body: example.body } }),
  ).toMatchObject({ isError: false, data: { ok: true, text: expect.any(String) } });
  expect(world.provider.sent).toEqual([]);
  const created = await drafter('create_email_template', { body: example });
  expect(created.isError).toBe(false);
  const id = created.data.id;
  expect(
    await drafter('send_test_email', { template_id: id, idempotency_key: 'template-test' }),
  ).toMatchObject({
    isError: false,
    data: { sent: [{ email: creator.email, message_id: expect.any(String) }] },
  });
  expect(world.provider.sent).toMatchObject([
    {
      to: creator.email,
      subject: expect.stringMatching(/^\[Test\] Hello /),
      metadata: { test: 'true' },
    },
  ]);
  const sender = await connect(scopes, true);
  expect(
    await sender('update_email_template', { id, body: { subject: 'Updated fixture' } }),
  ).toMatchObject({ isError: false, data: { id, subject: 'Updated fixture' } });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toHaveLength(1);
});

it('prepares, tests, schedules, monitors, pauses and cancels a throttled broadcast', async () => {
  const { connect, creator, world } = await createEmailMcpHarness();
  const lead = world.contact({ email: 'first@example.test', tags: ['News'] });
  world.contact({ email: 'second@example.test', tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News');
  expect(tag).toBeDefined();
  const scopes = ['broadcasts:read', 'broadcasts:write', 'broadcasts:send'] as const;
  const drafter = await connect(scopes);
  const draft = await drafter('create_broadcast', {
    body: {
      name: 'Newsletter fixture',
      subject: 'Newsletter',
      body: sampleDoc(),
      segment: { type: 'tags', match: 'any', tag_ids: [tag!.id] },
      throttle_per_hour: 60,
    },
  });
  expect(draft.isError).toBe(false);
  const id = draft.data.id;
  expect(await drafter('validate_broadcast', { id })).toMatchObject({
    isError: false,
    data: { eligible: 2, can_send: true, blockers: [] },
  });
  expect((await drafter('send_test_email', { broadcast_id: id })).isError).toBe(false);
  expect(world.provider.sent.map(({ to }) => to)).toEqual([creator.email]);
  const schedule = { id, body: { mode: 'now' }, idempotency_key: 'newsletter-fixture' };
  expect(await drafter('schedule_broadcast', schedule)).toMatchObject({
    isError: true,
    data: { error: 'risk_class_disabled', class: 'outbound' },
  });
  const sender = await connect(scopes, { outbound: 'allow', irreversible: 'allow' });
  expect(await sender('schedule_broadcast', schedule)).toMatchObject({
    isError: false,
    data: { broadcast: { id, status: 'scheduled' }, buckets: [{ count: 2 }] },
  });
  await world.op('broadcasts.tick', {});
  expect(world.queue).toMatchObject([
    {
      id: `bc:${String(id)}:${lead}`,
      contactId: lead,
      source: { type: 'broadcast', broadcastId: id },
    },
  ]);
  await world.drain();
  expect(await sender('get_broadcast_stats', { id })).toMatchObject({
    isError: false,
    data: { totals: { recipients: 2, sent: 1 }, progress: { pending: 1 } },
  });
  expect(await drafter('pause_broadcast', { id })).toMatchObject({
    isError: false,
    data: { status: 'paused' },
  });
  world.clock.now += 60_000;
  await world.op('broadcasts.tick', {});
  expect(await sender('cancel_broadcast', { id })).toMatchObject({
    isError: false,
    data: { status: 'cancelled', progress: { cancelled: 1 } },
  });
  expect(world.provider.sent.map(({ to }) => to)).toEqual([creator.email, 'first@example.test']);
  expect(world.queue).toEqual([]);
});

it('deduplicates single sends and returns the message state without its rendered subject', async () => {
  const { connect, tenant, world } = await createEmailMcpHarness();
  const contactId = world.contact({ email: 'single@example.test' });
  const scopes = ['emails:send_single', 'contacts:read'] as const;
  const args = {
    id: contactId,
    body: { subject: 'Single fixture', body: sampleDoc() },
    idempotency_key: 'single-fixture',
  };
  const drafter = await connect(scopes);
  expect(await drafter('send_email', args)).toMatchObject({
    isError: true,
    data: { error: 'risk_class_disabled', class: 'outbound' },
  });
  expect(world.queue).toEqual([]);
  const sender = await connect(scopes, true);
  const created = await sender('send_email', args);
  expect(created).toMatchObject({
    isError: false,
    data: { request_id: expect.any(String), queued: true },
  });
  expect(await sender('send_email', args)).toEqual(created);
  expect(world.queue).toMatchObject([
    {
      id: created.data.request_id,
      tenantId: tenant.id,
      contactId,
      source: { type: 'single' },
      content: { subject: 'Single fixture' },
    },
  ]);
  await world.drain();
  expect(world.provider.sent).toMatchObject([
    { to: 'single@example.test', subject: 'Single fixture' },
  ]);
  expect(
    await sender('call_operation', {
      id: 'email.get_contacts_id_emails',
      path_params: { id: contactId },
    }),
  ).toMatchObject({
    isError: false,
    data: { data: [{ source_type: 'single', status: 'sent', subject: null }] },
  });
  expect(world.queue).toEqual([]);
});

it('counts suppressions and protects workspace settings for a restricted key', async () => {
  const { connect, world } = await createEmailMcpHarness();
  world.contact({ email: 'excluded@example.test', tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News');
  expect(tag).toBeDefined();
  const call = await connect([
    'suppressions:write',
    'broadcasts:read',
    'broadcasts:write',
    'settings:manage',
  ]);
  const draft = await call('create_broadcast', {
    body: {
      name: 'Excluded fixtures',
      subject: 'Newsletter',
      body: sampleDoc(),
      segment: { type: 'tags', match: 'all', tag_ids: [tag!.id] },
    },
  });
  expect(await call('validate_broadcast', { id: draft.data.id })).toMatchObject({
    isError: false,
    data: { eligible: 1, excluded: { suppressed: 0 } },
  });
  expect(
    await call('call_operation', {
      id: 'email.post_suppressions',
      body: { email: 'excluded@example.test' },
    }),
  ).toMatchObject({ isError: false, data: { email: 'excluded@example.test', reason: 'manual' } });
  expect(await call('validate_broadcast', { id: draft.data.id })).toMatchObject({
    isError: false,
    data: { eligible: 0, excluded: { suppressed: 1 } },
  });
  expect(
    await call('call_operation', {
      id: 'email.patch_email_settings',
      body: { from_name: 'Unexpected change' },
    }),
  ).toMatchObject({ isError: true, data: { error: 'risk_class_disabled', class: 'admin' } });
  expect((await world.op('settings.get', {})).from_name).toBe('Acme');
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
