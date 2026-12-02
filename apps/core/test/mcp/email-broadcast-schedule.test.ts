import { expect, it } from 'vitest';
import { sampleDoc } from '../email/helpers';
import { createEmailMcpHarness } from './email-helpers';

async function setup() {
  const fixture = await createEmailMcpHarness();
  const { world, creator } = fixture;
  world.contact({ email: 'allowed@example.test', tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News');
  expect(tag).toBeDefined();
  const draft = await world.op('broadcasts.create', {
    name: 'Newsletter',
    subject: 'News',
    createdBy: creator.id,
    track_opens: true,
    body: { ...sampleDoc(), type: 'doc' },
    segment: { type: 'tags', match: 'any', tag_ids: [tag!.id] },
  });
  return { ...fixture, draft };
}

it('keeps schedule denied or awaiting confirmation entirely in draft', async () => {
  const { connect, world, draft } = await setup();
  const scopes = ['broadcasts:read', 'broadcasts:send'] as const;
  const args = { id: draft.id, body: { mode: 'now' } };
  const writer = await connect(scopes);
  expect(await writer('schedule_broadcast', args)).toMatchObject({
    isError: true,
    data: { status: 403, class: 'outbound', error: 'risk_class_disabled' },
  });
  const confirm = await connect(scopes, { outbound: 'confirm' });
  expect(await confirm('schedule_broadcast', args)).toMatchObject({
    isError: true,
    data: { status: 403, class: 'outbound', error: 'confirmation_required' },
  });
  expect((await world.op('broadcasts.get', { id: draft.id })).status).toBe('draft');
  expect(world.alarms).toEqual([]);
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('schedules a real draft and delivers once per eligible recipient on the fake provider', async () => {
  const { connect, world, draft } = await setup();
  const sender = await connect(['broadcasts:read', 'broadcasts:send'], true);
  const schedule = await sender('schedule_broadcast', {
    id: draft.id,
    body: { mode: 'now' },
    idempotency_key: 'fixture-schedule',
  });
  expect(schedule).toMatchObject({
    isError: false,
    data: { broadcast: { id: draft.id, status: 'scheduled' }, buckets: [{ count: 1 }] },
  });
  await world.op('broadcasts.tick', {});
  expect(world.queue).toHaveLength(1);
  expect(world.queue[0]?.source).toMatchObject({ type: 'broadcast', broadcastId: draft.id });
  await world.drain();
  expect(world.provider.sent.map(({ to }) => to)).toEqual(['allowed@example.test']);
  expect(world.queue).toEqual([]);
});

it('lets a restricted key pause, and requires irreversible for final cancellation', async () => {
  const { connect, world, draft } = await setup();
  const sender = await connect(['broadcasts:send'], true);
  const schedule = await sender('schedule_broadcast', {
    id: draft.id,
    body: { mode: 'at', at: '2099-01-01T09:00:00Z' },
  });
  expect(schedule.isError).toBe(false);
  const writer = await connect(['broadcasts:send']);
  expect(await writer('pause_broadcast', { id: draft.id })).toMatchObject({
    isError: false,
    data: { status: 'paused', progress: { pending: 1 } },
  });
  await world.op('broadcasts.tick', {});
  expect(world.queue).toEqual([]);
  expect(await writer('cancel_broadcast', { id: draft.id })).toMatchObject({
    isError: true,
    data: { status: 403, class: 'irreversible', error: 'risk_class_disabled' },
  });
  const canceller = await connect(['broadcasts:send'], { irreversible: 'allow' });
  expect(await canceller('cancel_broadcast', { id: draft.id })).toMatchObject({
    isError: false,
    data: { status: 'cancelled', progress: { cancelled: 1 } },
  });
  expect(
    await sender('call_operation', {
      id: 'email.post_broadcasts_id_resume',
      path_params: { id: draft.id },
    }),
  ).toMatchObject({ isError: true, data: { status: 409, error: 'conflict' } });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
