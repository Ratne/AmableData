import { expect, it } from 'vitest';
import { configureSender, createMailWorld, sampleDoc } from './helpers';

function barrier() {
  let release!: () => void;
  const proceed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  return { release, proceed, enter, entered };
}

async function setup(count: number) {
  const world = createMailWorld();
  await configureSender(world);
  for (let i = 0; i < count; i++) {
    world.contact({ email: `recipient-${i}@example.test`, tags: ['News'] });
  }
  const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News')!;
  const draft = await world.op('broadcasts.create', {
    name: 'Newsletter',
    subject: 'News',
    body: { ...sampleDoc(), type: 'doc' },
    segment: { type: 'tags', match: 'any', tag_ids: [tag.id] },
    createdBy: 'user_owner',
  });
  await world.op('broadcasts.schedule', { id: draft.id, schedule: { mode: 'now' } });
  world.clock.now += 1_000;
  return { world, id: draft.id };
}

it.each(['pause', 'cancel'] as const)(
  'starts no due tranche when %s finishes during the hold check',
  async (stop) => {
    const { world, id } = await setup(1);
    const hold = barrier();
    world.deps.crm.outboundHold = async () => {
      hold.enter();
      await hold.proceed;
      return world.hold.current;
    };
    const tick = world.op('broadcasts.tick', {});
    await hold.entered;
    const stopped = await world.op(`broadcasts.${stop}`, { id });
    hold.release();
    expect(await tick).toEqual({ enqueued: 0, nextAt: null });
    expect(await world.op('broadcasts.get', { id })).toEqual(stopped);
    expect(world.queue).toEqual([]);
    expect(world.provider.sent).toEqual([]);
    expect(world.alarms).toHaveLength(1);
  },
);

it('preserves cancellation and skips the next tranche after an in-flight batch', async () => {
  const { world, id } = await setup(101);
  const inFlight = barrier();
  const send = world.deps.queue.send.bind(world.deps.queue);
  world.deps.queue.send = async (requests) => {
    inFlight.enter();
    await inFlight.proceed;
    await send(requests);
  };
  const tick = world.op('broadcasts.tick', {});
  await inFlight.entered;
  const cancelled = await world.op('broadcasts.cancel', { id });
  inFlight.release();
  expect(await tick).toEqual({ enqueued: 100, nextAt: null });
  expect(world.queue).toHaveLength(100);
  expect(cancelled.progress).toMatchObject({ recipients: 101, cancelled: 101, enqueued: 0 });
  expect(await world.op('broadcasts.get', { id })).toEqual(cancelled);
  expect(world.provider.sent).toEqual([]);
  expect(world.alarms).toHaveLength(1);
});
