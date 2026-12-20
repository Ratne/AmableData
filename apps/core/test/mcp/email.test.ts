import { expect, it } from 'vitest';
import { catalog } from '../../src/mcp/catalog';
import { riskClassFor, riskOf } from '../../src/mcp/risk';
import { sampleDoc } from '../email/helpers';
import { createEmailMcpHarness } from './email-helpers';

it('classifies every email operation and limits the test-send exception to the default recipient', () => {
  const operations = catalog().operations.filter(({ id }) => id.startsWith('email.'));
  expect(operations.length).toBeGreaterThanOrEqual(40);
  expect(
    operations
      .filter(({ transport }) => transport === 'websocket')
      .map(({ id }) => id)
      .sort(),
  ).toEqual(['email.get_broadcasts_id_lock', 'email.get_email_templates_id_lock']);
  expect(
    operations.filter(({ transport, id }) => transport !== 'websocket' && riskOf(id) === undefined),
  ).toEqual([]);
  expect(riskOf('email.post_sales_contacts_id_emails')?.class).toBe('outbound');
  for (const id of ['email.post_email_templates_id_test', 'email.post_broadcasts_id_test']) {
    const risk = riskOf(id);
    expect(risk).toBeDefined();
    expect(riskClassFor(risk!, {})).toBe('write');
    expect(riskClassFor(risk!, { user_ids: ['fixture-member'] })).toBe('outbound');
  }
});

it('reports the quota decision and eligible count when scheduling fails', async () => {
  const { connect, world } = await createEmailMcpHarness();
  const call = await connect(
    ['broadcasts:write', 'broadcasts:send', 'broadcasts:read', 'contacts:write'],
    true,
  );
  const tag = world.crm.op('tags.create', { name: 'Newsletter' });
  const contact = await call('create_contact', {
    given_name: 'Ada',
    emails: [{ email: 'ada@example.test' }],
    tag_ids: [tag.id],
  });
  expect(contact.isError).toBe(false);
  const draft = await call('call_operation', {
    id: 'email.post_broadcasts',
    body: {
      name: 'Newsletter',
      subject: 'Hello',
      body: sampleDoc(),
      segment: { type: 'tags', match: 'any', tag_ids: [tag.id] },
    },
  });
  expect(draft.isError).toBe(false);
  world.quota.current = {
    check: () => Promise.resolve({ action: 'deny', reason: 'insufficient_balance' }),
  };
  const schedule = await call('call_operation', {
    id: 'email.post_broadcasts_id_schedule',
    path_params: { id: draft.data.id },
    body: { mode: 'now' },
  });
  expect(schedule).toEqual({
    isError: true,
    data: {
      status: 402,
      error: 'quota_denied',
      message: 'Sending quota check failed: insufficient_balance',
      details: { quota: { action: 'deny', reason: 'insufficient_balance' }, eligible: 1 },
      info: { quota: { action: 'deny', reason: 'insufficient_balance' }, eligible: 1 },
    },
  });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
  expect((await world.op('broadcasts.get', { id: String(draft.data.id) })).status).toBe('draft');
});

it('preserves the email edit lock code, message and holder details', async () => {
  const { connect, creator, sessions, tenant, world } = await createEmailMcpHarness();
  const call = await connect(['templates:write'], true);
  const template = await call('call_operation', {
    id: 'email.post_email_templates',
    body: { name: 'Welcome', body: sampleDoc() },
  });
  expect(template.isError).toBe(false);
  const id = String(template.data.id);
  const socket = await call('call_operation', {
    id: 'email.get_email_templates_id_lock',
    path_params: { id },
  });
  expect(socket).toMatchObject({ isError: true, data: { error: 'websocket_only' } });
  sessions.hold(`${tenant.id}:templates:${id}`, creator.id, 'Key creator');
  const update = await call('call_operation', {
    id: 'email.patch_email_templates_id',
    path_params: { id },
    body: { name: 'Changed' },
  });
  expect(update).toMatchObject({
    isError: true,
    data: {
      status: 423,
      error: 'locked',
      message: 'another user is editing this template. Stop and try again later.',
      holder: { user_name: 'Key creator', since: expect.any(Number) },
    },
  });
  expect((await world.op('templates.get', { id })).name).toBe('Welcome');
});
