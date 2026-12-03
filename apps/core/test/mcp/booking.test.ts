import { expect, it, vi } from 'vitest';
import { bookingBase, setupBookingMcp } from './booking-fixture';
import { mcpClient } from './helpers';

it.each([
  { label: 'empty policy', policy: '{}', create: 'outbound', active: 'publish', patch: 'outbound' },
  {
    label: 'publish only',
    policy: '{"publish":"allow"}',
    create: 'outbound',
    active: 'outbound',
    patch: 'outbound',
  },
  {
    label: 'outbound only',
    policy: '{"outbound":"allow"}',
    create: null,
    active: 'publish',
    patch: null,
  },
  {
    label: 'publish and outbound',
    policy: '{"publish":"allow","outbound":"allow"}',
    create: null,
    active: null,
    patch: null,
  },
  {
    label: 'outbound confirmation',
    policy: '{"outbound":"confirm"}',
    create: 'outbound',
    active: 'publish',
    patch: 'outbound',
  },
] as const)('checks event-type classes before dispatch with $label', async (expected) => {
  const { call, h, owner, createCalendar, calendars, emails } = await setupBookingMcp(
    ['booking:write'],
    expected.policy,
  );
  const calendarId = await createCalendar();
  const base = {
    slug: 'fixture-draft',
    title: 'Booking fixture',
    duration_minutes: 30,
    host_calendar_ids: [calendarId],
  };
  const getTenantDb = vi.spyOn(h.env.TENANT_DB, 'get');
  const getCalendar = vi.spyOn(calendars.namespace, 'get');

  for (const curated of [true, false]) {
    const channel = curated ? 'tool' : 'operation';
    const redirect_url = `${curated ? 'http' : 'https'}://booking-redirect.example.test/confirmed`;
    const created = await owner.post(`${bookingBase}/bookingEventTypes`, {
      ...base,
      slug: `fixture-draft-${channel}`,
      active: false,
    });
    expect(created.status).toBe(201);
    const eventTypeId = String(created.body.id);
    const create = (suffix: string, fields: Record<string, unknown> = {}) => {
      const body = {
        ...base,
        slug: `fixture-${channel}-${suffix}`,
        ...fields,
      };
      return curated
        ? call('create_booking_event_type', body)
        : call('call_operation', {
            id: 'publishing.post_booking_event_types',
            body: { active: false, ...body },
          });
    };
    const patch = (body: Record<string, unknown>) =>
      curated
        ? call('update_booking_event_type', { eventTypeId, ...body })
        : call('call_operation', {
            id: 'publishing.patch_booking_event_types_event_type_id',
            path_params: { eventTypeId },
            body,
          });
    const assertCall = async (run: () => ReturnType<typeof call>, riskClass: string | null) => {
      getTenantDb.mockClear();
      getCalendar.mockClear();
      const result = await run();
      if (riskClass === null) {
        expect(result).toMatchObject({ isError: false });
        expect(getTenantDb).toHaveBeenCalled();
      } else {
        const error =
          riskClass === 'outbound' && expected.label === 'outbound confirmation'
            ? 'confirmation_required'
            : 'risk_class_disabled';
        expect(result).toMatchObject({
          isError: true,
          data: { status: 403, error, class: riskClass },
        });
        expect(getTenantDb).not.toHaveBeenCalled();
        expect(getCalendar).not.toHaveBeenCalled();
      }
      return result;
    };
    expect(await assertCall(() => create('default'), null)).toMatchObject({
      data: { active: false, redirect_url: '' },
    });
    expect(await assertCall(() => create('empty', { redirect_url: '' }), null)).toMatchObject({
      data: { active: false, redirect_url: '' },
    });
    await assertCall(
      () => patch({ if_active: false, title: 'Draft fixture edited', redirect_url: '' }),
      expected.patch,
    );
    if (expected.patch === null) expect(getCalendar).toHaveBeenCalledTimes(1);
    await assertCall(() => patch({ if_active: false, active: true }), expected.active);
    const redirect = await assertCall(() => create('redirect', { redirect_url }), expected.create);
    if (expected.create === null)
      expect(redirect.data).toMatchObject({ active: false, redirect_url });
    await assertCall(
      () => create('public-empty', { active: true, redirect_url: '' }),
      expected.active === 'publish' ? 'publish' : null,
    );
    await assertCall(
      () => create('public-redirect', { active: true, redirect_url }),
      expected.active,
    );
  }
  expect(emails.messages).toEqual([]);
  expect(calendars.sent).toEqual([]);
});

it('retains the write permission check when both risk classes are enabled', async () => {
  const { call, h, calendars } = await setupBookingMcp(
    ['booking:read'],
    '{"publish":"allow","outbound":"allow"}',
  );
  const getTenantDb = vi.spyOn(h.env.TENANT_DB, 'get');
  const getCalendar = vi.spyOn(calendars.namespace, 'get');
  for (const [name, args] of [
    [
      'create_booking_event_type',
      { active: true, redirect_url: 'https://booking-redirect.example.test/confirmed' },
    ],
    ['update_booking_event_type', { eventTypeId: 'fixture', if_active: false }],
    [
      'call_operation',
      {
        id: 'publishing.post_booking_event_types',
        body: { active: true, redirect_url: 'https://booking-redirect.example.test/confirmed' },
      },
    ],
    [
      'call_operation',
      {
        id: 'publishing.patch_booking_event_types_event_type_id',
        path_params: { eventTypeId: 'fixture' },
        body: { if_active: false },
      },
    ],
  ] as const) {
    expect(await call(name, args)).toMatchObject({
      isError: true,
      data: { status: 403, error: 'forbidden', missing: ['booking:write'] },
    });
  }
  expect(getTenantDb).not.toHaveBeenCalled();
  expect(getCalendar).not.toHaveBeenCalled();
});

it('authors inactive event types with compact schemas and a guarded PATCH', async () => {
  const { call, rpc, owner, createCalendar } = await setupBookingMcp(
    ['booking:read', 'booking:write'],
    '{"outbound":"allow"}',
  );
  const calendarId = await createCalendar();
  const { tools } = (await rpc('tools/list')) as {
    tools: { name: string; inputSchema: unknown; outputSchema: unknown }[];
  };
  const schema = tools.find(({ name }) => name === 'create_booking_event_type')!;
  expect(schema.outputSchema).toBeUndefined();
  expect(new TextEncoder().encode(JSON.stringify(schema.inputSchema)).length).toBeLessThanOrEqual(
    6000,
  );
  const base = {
    slug: 'fixture-event',
    title: 'Booking fixture',
    duration_minutes: 30,
    host_calendar_ids: [calendarId],
  };
  const draft = await call('create_booking_event_type', {
    ...base,
    messages: { confirmation_body: 'Preserve this fixture body' },
  });
  expect(draft).toMatchObject({ isError: false, data: { active: false } });
  const eventTypeId = String(draft.data.id);
  expect(
    await call('update_booking_event_type', {
      eventTypeId,
      if_active: false,
      messages: { confirmation_subject: 'Updated fixture subject' },
    }),
  ).toMatchObject({
    isError: false,
    data: {
      messages: {
        confirmation_subject: 'Updated fixture subject',
        confirmation_body: 'Preserve this fixture body',
      },
    },
  });
  expect(
    await call('create_booking_event_type', { ...base, slug: 'forbidden-active', active: true }),
  ).toMatchObject({ isError: true, data: { class: 'publish' } });
  expect(
    await call('update_booking_event_type', { eventTypeId, if_active: false, active: true }),
  ).toMatchObject({ isError: true, data: { class: 'publish' } });
  expect(
    (await owner.patch(`${bookingBase}/bookingEventTypes/${eventTypeId}`, { active: true })).status,
  ).toBe(200);
  expect(
    await call('update_booking_event_type', {
      eventTypeId,
      if_active: false,
      title: 'Forbidden change',
    }),
  ).toMatchObject({ isError: true, data: { status: 409 } });
  expect(
    await call('update_booking_event_type', { eventTypeId, title: 'Forbidden change' }),
  ).toMatchObject({ isError: true, data: { class: 'publish' } });
  expect(await call('list_booking_event_types')).toMatchObject({
    isError: false,
    data: { data: [{ id: eventTypeId, active: true, title: 'Booking fixture' }] },
  });
});

it.each(['list', 'create', 'update'] as const)(
  'keeps event-type identity when a successful %s exceeds the MCP result limit',
  async (operation) => {
    const { h, key, owner, createCalendar, db } = await setupBookingMcp(
      ['booking:read', 'booking:write'],
      '{"outbound":"allow"}',
    );
    const calendarId = await createCalendar();
    const base = {
      slug: 'fixture-large',
      title: 'Large fixture',
      duration_minutes: 30,
      host_calendar_ids: [calendarId],
      active: false,
    };
    const details = {
      messages: { confirmation_body: 'c'.repeat(20_000) },
      notifications: (['before', 'after'] as const).flatMap((when) =>
        [5, 10, 15].map((offset_minutes) => ({ when, offset_minutes, body: 'b'.repeat(20_000) })),
      ),
    };
    const url = `${bookingBase}/bookingEventTypes`;
    const { client, connect } = mcpClient(h, key, '2026');
    try {
      await connect();
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBe(false);
        const content = result.content[0];
        if (content?.type !== 'text') throw new Error('Expected booking event type JSON');
        expect(content.text.length).toBeLessThanOrEqual(100_000);
        const data = JSON.parse(content.text);
        expect(result.structuredContent).toBeUndefined();
        return data;
      };
      const small = await call('create_booking_event_type', {
        ...base,
        title: 'Small fixture',
        slug: 'fixture-small',
      });
      expect(small).toEqual((await owner.get(`${url}/${small.id}`)).body);
      expect(await call('list_booking_event_types')).toEqual({ data: [small] });
      const smallUpdated = await call('update_booking_event_type', {
        eventTypeId: small.id,
        if_active: false,
        title: 'Small fixture updated',
      });
      expect(smallUpdated).toEqual((await owner.get(`${url}/${small.id}`)).body);

      const created =
        operation === 'create'
          ? undefined
          : await owner.post(url, { ...base, ...(operation === 'list' ? details : {}) });
      if (created !== undefined) expect(created.status).toBe(201);
      const receipt =
        operation === 'create'
          ? await call('create_booking_event_type', { ...base, ...details })
          : operation === 'update'
            ? await call('update_booking_event_type', {
                eventTypeId: created!.body.id,
                if_active: false,
                title: 'Large fixture updated',
                ...details,
              })
            : await call('list_booking_event_types');
      const id = created?.body.id ?? receipt.id;
      const saved = await owner.get(`${url}/${String(id)}`);
      expect(saved.status).toBe(200);
      expect(JSON.stringify(saved.body).length).toBeGreaterThan(100_000);
      expect(saved.body.notifications).toHaveLength(6);
      expect(receipt).toMatchObject({
        details_omitted: true,
        note: expect.stringMatching(/GET .*\/bookingEventTypes\//),
      });
      const identity = {
        id,
        title: saved.body.title,
        slug: base.slug,
        active: false,
        updated_at: saved.body.updated_at,
      };
      if (operation === 'list') {
        expect(receipt.data).toEqual([
          identity,
          expect.objectContaining({ id: small.id, title: smallUpdated.title }),
        ]);
        expect(receipt.omitted_events).toBe(0);
      } else {
        expect(receipt).toMatchObject(identity);
        expect(receipt).not.toHaveProperty('messages');
      }
      expect(db.all('SELECT id FROM booking_event_types')).toHaveLength(2);
    } finally {
      await client.close();
    }
  },
);
