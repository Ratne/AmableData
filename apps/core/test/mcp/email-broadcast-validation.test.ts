import { expect, it } from 'vitest';
import { sampleDoc } from '../email/helpers';
import { createEmailMcpHarness } from './email-helpers';

it('reports all blocking conditions and content checks in one estimate', async () => {
  const { connect, creator, world } = await createEmailMcpHarness();
  world.sending.current = { ...world.sending.current, state: 'unverified', domains: [] };
  const draft = await world.op('broadcasts.create', {
    name: 'Missing sender and subject',
    subject: '',
    createdBy: creator.id,
    track_opens: true,
    body: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'liquidVariable', attrs: { path: 'contact.typo' } }],
        },
      ],
    },
  });
  const call = await connect(['broadcasts:read']);
  const result = await call('validate_broadcast', { id: draft.id });
  expect(result).toMatchObject({
    isError: false,
    data: {
      can_send: false,
      block_reason: 'domain_not_verified',
      blockers: expect.arrayContaining([
        expect.objectContaining({ code: 'domain_not_verified' }),
        expect.objectContaining({ code: 'no_segment' }),
      ]),
      checks: expect.arrayContaining([
        expect.objectContaining({ code: 'missing_subject' }),
        expect.objectContaining({
          code: 'unknown_variable',
          message: expect.stringContaining('contact.typo'),
        }),
      ]),
    },
  });
  expect(world.queue).toEqual([]);
  expect(world.provider.sent).toEqual([]);
});

it('flags an effective subject that renders empty', async () => {
  const { connect, creator, world } = await createEmailMcpHarness();
  const draft = await world.op('broadcasts.create', {
    name: 'Blank subject',
    subject: '{{ contact.typo }}',
    body: { ...sampleDoc(), type: 'doc' },
    track_opens: true,
    createdBy: creator.id,
  });
  const call = await connect(['broadcasts:read']);
  const result = await call('validate_broadcast', { id: draft.id });
  expect(result).toMatchObject({
    isError: false,
    data: {
      checks: expect.arrayContaining([
        {
          code: 'missing_subject',
          severity: 'warning',
          message: 'The subject renders empty.',
        },
      ]),
    },
  });
});

it('validates a private exclude search even when the include set has no members', async () => {
  const { connect, creator, world } = await createEmailMcpHarness();
  const tag = world.crm.op('tags.create', { name: 'Empty group' });
  const search = world.crm.op(
    'savedSearches.create',
    { name: 'Private fixture', query: { entity: 'contact' }, shared: false },
    { type: 'user', id: 'fixture-search-owner', canReadSensitive: true },
  );
  const draft = await world.op('broadcasts.create', {
    name: 'Empty audience',
    subject: 'Newsletter',
    body: { ...sampleDoc(), type: 'doc' },
    track_opens: true,
    createdBy: creator.id,
    segment: {
      type: 'audience',
      include_tag_ids: [tag.id],
      tag_match: 'any',
      include_saved_search_ids: [],
      exclude_tag_ids: [],
      exclude_saved_search_ids: [search.id],
    },
  });
  const call = await connect(['broadcasts:read']);
  expect(await call('validate_broadcast', { id: draft.id })).toMatchObject({
    isError: false,
    data: {
      block_reason: 'invalid_segment',
      blockers: [expect.objectContaining({ code: 'invalid_segment', saved_search_id: search.id })],
    },
  });
});

it.each(['private', 'deleted'] as const)(
  'reports an invalid segment for a %s saved search',
  async (state) => {
    const { connect, world, creator } = await createEmailMcpHarness();
    const search = world.crm.op(
      'savedSearches.create',
      {
        name: 'Fixture search',
        query: { entity: 'contact' },
        shared: state === 'deleted',
      },
      { type: 'user', id: 'fixture-search-owner', canReadSensitive: true },
    );
    if (state === 'deleted') {
      world.crm.op(
        'savedSearches.delete',
        { id: search.id },
        {
          type: 'user',
          id: 'fixture-search-owner',
          canReadSensitive: true,
        },
      );
    }
    const draft = await world.op('broadcasts.create', {
      name: 'Fixture',
      subject: 'Hello',
      body: { ...sampleDoc(), type: 'doc' },
      createdBy: creator.id,
      track_opens: true,
      segment: { type: 'saved_search', saved_search_id: search.id },
    });
    const call = await connect(['broadcasts:read', 'broadcasts:send'], true);
    expect(
      await call('call_operation', {
        id: 'email.get_broadcasts_id_estimate',
        path_params: { id: draft.id },
      }),
    ).toMatchObject({
      isError: false,
      data: {
        eligible: 0,
        can_send: false,
        block_reason: 'invalid_segment',
        blockers: [
          expect.objectContaining({ code: 'invalid_segment', saved_search_id: search.id }),
        ],
      },
    });
    expect(
      await call('call_operation', {
        id: 'email.post_broadcasts_id_schedule',
        path_params: { id: draft.id },
        body: { mode: 'now' },
      }),
    ).toMatchObject({
      isError: true,
      data: { status: 409, error: 'invalid_segment', details: { saved_search_id: search.id } },
    });
    expect(world.queue).toEqual([]);
    expect(world.provider.sent).toEqual([]);
  },
);
