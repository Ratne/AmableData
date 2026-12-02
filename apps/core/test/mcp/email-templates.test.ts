import { expect, it } from 'vitest';
import { createEmailMcpHarness } from './email-helpers';

it('authors templates from the reference, selects fields and omits the body from writes', async () => {
  const { connect, world } = await createEmailMcpHarness();
  const call = await connect(['templates:write', 'broadcasts:read'], true);
  const reference = await call('describe_email_builder');
  expect(reference.isError).toBe(false);
  const envelope = reference.data.reference as { minimal_example: Record<string, unknown> };
  const draft = await call('create_email_template', { body: envelope.minimal_example });
  expect(draft).toMatchObject({
    isError: false,
    data: { id: expect.any(String), name: 'Welcome', compiled: true },
  });
  expect(draft.data).not.toHaveProperty('body');
  const id = draft.data.id;

  const listed = await call('list_email_templates');
  expect(listed).toMatchObject({ isError: false, data: { data: [draft.data], next_cursor: null } });

  const unchanged = await call('get_email_template', { id });
  expect(unchanged).toMatchObject({
    isError: false,
    data: { ...draft.data, body: envelope.minimal_example.body },
  });
  expect(await call('get_email_template', { id, fields: ['id', 'subject'] })).toEqual({
    isError: false,
    data: { id, subject: 'Hello {{ contact.first_name }}' },
  });
  expect(await call('get_email_template', { id, fields: ['none'] })).toMatchObject({
    isError: true,
    data: { error: 'validation_failed' },
  });

  const updated = await call('update_email_template', { id, body: { subject: 'Updated subject' } });
  expect(updated).toMatchObject({ isError: false, data: { id, subject: 'Updated subject' } });
  expect(updated.data).not.toHaveProperty('body');
  expect((await world.op('templates.get', { id: String(id) })).subject).toBe('Updated subject');
  expect(world.provider.sent).toEqual([]);
  expect(world.queue).toEqual([]);
});

it('projects template metadata before clipping a valid large document', async () => {
  const { connect, world } = await createEmailMcpHarness();
  const call = await connect(['templates:write', 'broadcasts:read']);
  const body = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(120_000) }] }],
  };
  const draft = await call('create_email_template', {
    body: { name: 'Large valid fixture', subject: 'Fixture subject', body },
  });
  expect(draft).toMatchObject({ isError: false, data: { id: expect.any(String) } });
  expect(draft.data).not.toHaveProperty('body');
  const id = String(draft.data.id);
  expect((await world.op('templates.get', { id })).body).toEqual(body);
  expect(await call('get_email_template', { id, fields: ['id', 'subject'] })).toEqual({
    isError: false,
    data: { id, subject: 'Fixture subject' },
  });
});

it('reports an oversized template document as a readable 413', async () => {
  const { connect } = await createEmailMcpHarness();
  const call = await connect(['templates:write']);
  const result = await call('create_email_template', {
    body: {
      name: 'Large fixture',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(512 * 1024) }] }],
      },
    },
  });
  expect(result).toMatchObject({
    isError: true,
    data: { status: 413, error: 'payload_too_large', message: expect.stringMatching(/512 KB/) },
  });
});
