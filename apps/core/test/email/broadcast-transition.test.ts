import { expect, it, vi } from 'vitest';
import { configureSender, createMailWorld, sampleDoc } from './helpers';

async function setup() {
  const world = createMailWorld();
  await configureSender(world);
  world.contact({ email: 'recipient@example.test', tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News')!;
  const draft = await world.op('broadcasts.create', {
    name: 'Newsletter',
    subject: 'News',
    body: { ...sampleDoc(), type: 'doc' },
    segment: { type: 'tags', match: 'any', tag_ids: [tag.id] },
    createdBy: 'user_owner',
  });
  return { world, id: draft.id };
}

it.each(['schedule', 'resume'] as const)(
  'rejects %s if cancellation completes while it awaits readiness',
  async (operation) => {
    const { world, id } = await setup();
    if (operation === 'resume') {
      await world.op('broadcasts.schedule', { id, schedule: { mode: 'now' } });
      await world.op('broadcasts.pause', { id });
    }
    let release!: () => void;
    const proceed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    vi.spyOn(world.deps, 'sending').mockImplementation(async () => {
      entered();
      await proceed;
      return world.sending.current;
    });
    const before = [...world.alarms];
    const pending =
      operation === 'schedule'
        ? world.fail('broadcasts.schedule', { id, schedule: { mode: 'now' } })
        : world.fail('broadcasts.resume', { id });
    await started;
    const cancelled = await world.op('broadcasts.cancel', { id });
    release();
    expect(await pending).toMatchObject({ status: 409, code: 'conflict' });
    expect(await world.op('broadcasts.get', { id })).toEqual(cancelled);
    expect(cancelled.progress).toMatchObject({
      pending: 0,
      cancelled: operation === 'resume' ? 1 : 0,
    });
    expect(world.alarms).toEqual(before);
    expect(world.queue).toEqual([]);
    expect(world.provider.sent).toEqual([]);
  },
);

it.each(['segment', 'body'] as const)(
  'requires scheduling again after the draft %s changes during readiness',
  async (field) => {
    const { world, id } = await setup();
    world.contact({ email: 'new-recipient@example.test', tags: ['Different news'] });
    const newTag = world.crm
      .op('tags.list', { limit: 10 })
      .data.find(({ name }) => name === 'Different news')!;
    let release!: () => void;
    const proceed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    world.quota.current = {
      async check() {
        entered();
        await proceed;
        return { action: 'allow' };
      },
    };
    const pending = world.fail('broadcasts.schedule', { id, schedule: { mode: 'now' } });
    await started;
    const updated = await world.op('broadcasts.update', {
      id,
      data:
        field === 'segment'
          ? { segment: { type: 'tags', match: 'any', tag_ids: [newTag.id] } }
          : {
              body: {
                type: 'doc',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'Updated content' }] },
                ],
              },
            },
    });
    release();
    expect(await pending).toMatchObject({ status: 409, code: 'conflict' });
    expect(await world.op('broadcasts.get', { id })).toEqual(updated);
    expect(
      world.deps.db.all(
        'SELECT contact_id FROM mail_broadcast_recipients WHERE broadcast_id = ?',
        id,
      ),
    ).toEqual([]);
    expect(world.alarms).toEqual([]);
    expect(world.queue).toEqual([]);
    expect(world.provider.sent).toEqual([]);
  },
);
