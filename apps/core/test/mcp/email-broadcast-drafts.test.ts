import { expect, it } from 'vitest';
import { createEmailMcpHarness } from './email-helpers';

it('authors and updates drafts for every documented broadcast segment', async () => {
  const { connect, world } = await createEmailMcpHarness();
  const call = await connect(['broadcasts:write', 'broadcasts:read']);
  const overview = await call('describe_email_builder');
  const { minimal_example: template } = overview.data.reference as {
    minimal_example: { subject: string; body: Record<string, unknown> };
  };
  const segment = await call('describe_email_builder', { item: 'segment' });
  const { variants } = segment.data.reference as { variants: Record<string, { input: unknown }> };
  expect(Object.keys(variants)).toEqual(['saved_search', 'tags', 'audience']);
  const ids = [];
  for (const [type, variant] of Object.entries(variants)) {
    const created = await call('create_broadcast', {
      body: { ...template, name: `Fixture ${type}`, segment: variant.input },
    });
    expect(created).toMatchObject({
      isError: false,
      data: { id: expect.any(String), status: 'draft', segment: variant.input },
    });
    expect(created.data).not.toHaveProperty('body');
    const id = created.data.id;
    ids.push(id);
    expect(await call('get_broadcast', { id })).toMatchObject({
      isError: false,
      data: { id, status: 'draft', body: template.body, segment: variant.input },
    });
    const updated = await call('update_broadcast', { id, body: { subject: 'Updated fixture' } });
    expect(updated).toMatchObject({
      isError: false,
      data: { id, status: 'draft', subject: 'Updated fixture' },
    });
    expect(updated.data).not.toHaveProperty('body');
  }
  expect(await call('list_broadcasts', { status: 'draft' })).toMatchObject({
    isError: false,
    data: {
      data: ids.map((id) => expect.objectContaining({ id, status: 'draft' })).reverse(),
      next_cursor: null,
    },
  });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});
