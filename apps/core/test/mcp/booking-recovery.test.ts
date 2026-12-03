import { expect, it, vi } from 'vitest';
import { hashToken } from '../../src/booking/flow';
import { BOOKING_EFFECT_PREFIX, recoverBookingEffect } from '../../src/booking/effects';
import { createCrmContext, SYSTEM_ACTOR } from '../../src/crm/context';
import { holdOutbound } from '../../src/crm/outbound-hold';
import { processSends } from '../../src/email/pipeline';
import { nextMonday, ROME } from '../booking/helpers';
import { configureSender, createMailWorld } from '../email/helpers';
import { addMember, seedUser } from '../helpers/harness';
import { bookingBase, setupBookingMcp } from './booking-fixture';

it('keeps the Booking receipt while D1 is unavailable and recovers a delivery with the same identity', async () => {
  const { h, owner, call, tenant, createCalendar, emails, db, bookTenant } = await setupBookingMcp(
    ['booking:manage_bookings'],
    '{"outbound":"allow"}',
  );
  const event = await owner.post(`${bookingBase}/bookingEventTypes`, {
    slug: 'fixture-durable-recovery',
    title: 'Recovery fixture',
    duration_minutes: 30,
    host_calendar_ids: [await createCalendar()],
    allow_reschedule: true,
    locale: 'it',
  });
  expect(event.status).toBe(201);
  const request = {
    event_type_id: event.body.id,
    start_at: new Date(nextMonday(Date.now(), 9)).toISOString(),
    time_zone: ROME,
    given_name: 'Guest',
    email: 'booking-recovery@example.test',
    idempotency_key: 'fixture-durable-recovery',
  };
  const prepare = h.shim.prepare.bind(h.shim);
  const d1 = vi.spyOn(h.shim, 'prepare').mockImplementation((sql) => {
    if (sql.includes('SELECT id, name, email FROM users WHERE id IN'))
      throw new Error('test D1 lookup failure');
    return prepare(sql);
  });
  const first = await call('create_booking', request).finally(() => d1.mockRestore());
  expect(first).toMatchObject({ isError: false, data: { status: 'confirmed', locale: 'it' } });
  expect(await call('create_booking', request)).toEqual(first);
  expect(await call('create_booking', { ...request, given_name: 'Changed fixture' })).toMatchObject(
    { isError: true, data: { error: 'idempotency_conflict' } },
  );
  expect(db.all('SELECT id FROM booking_bookings')).toEqual([{ id: first.data.id }]);
  expect(emails.messages).toEqual([]);

  const key = BOOKING_EFFECT_PREFIX + first.data.id;
  const effect = () =>
    db.all<{ value: string }>('SELECT value FROM tenant_meta WHERE key = ?', key)[0];
  const saved = JSON.parse(effect()!.value);
  expect(typeof saved.encryptedToken).toBe('string');
  const ctx = createCrmContext(db, SYSTEM_ACTOR, bookTenant.mode, { now: () => saved.retryAt + 1 });
  const send = emails.queue.send.bind(emails.queue);
  const queue = vi.spyOn(emails.queue, 'send').mockImplementationOnce(async (input, options) => {
    await send(input, options);
    throw new Error('test failure after queue acceptance');
  });
  await expect(recoverBookingEffect(ctx, h.env, first.data.id)).rejects.toThrow(
    'after queue acceptance',
  );
  queue.mockRestore();
  const nextRetry = JSON.parse(effect()!.value).retryAt;
  const retry = createCrmContext(db, SYSTEM_ACTOR, bookTenant.mode, { now: () => nextRetry + 1 });
  await recoverBookingEffect(retry, h.env, first.data.id);
  expect(JSON.parse(effect()!.value)).toMatchObject({ waitingForEmail: true });
  expect(emails.messages).toHaveLength(2);
  expect(emails.messages[1]?.id).toBe(emails.messages[0]?.id);
  const rendered = JSON.stringify(emails.messages[0]?.content.body);
  const token = /\/manage\/([\w-]+)/.exec(rendered)?.[1];
  expect(Boolean(token)).toBe(true);
  expect(!saved.encryptedToken.includes(token!)).toBe(true);
  expect(!JSON.stringify(first.data).includes(token!)).toBe(true);
  expect(
    bookTenant.op('booking.manageContext', { tokenHash: await hashToken(token!) }).booking.id,
  ).toBe(first.data.id);

  const mail = createMailWorld({ crm: bookTenant, tenantId: tenant.id });
  await configureSender(mail);
  vi.spyOn(mail.deps.crm, 'bookingEmailFinished').mockRejectedValueOnce(new Error('fixture completion unavailable'));
  expect(await processSends(mail.deps, [{ request: emails.messages[0]!, queueAttempts: 1 }])).toMatchObject([
    { action: 'retry', reason: 'booking_completion_unavailable' },
  ]);
  expect(effect()).toBeDefined();
  expect(await processSends(mail.deps, [{ request: emails.messages[1]!, queueAttempts: 2 }])).toMatchObject([
    { action: 'ack', status: 'duplicate' },
  ]);
  expect(mail.provider.sent).toHaveLength(1);
  expect(effect()).toBeUndefined();
});

it('omits a pending confirmation after moving the booking to the other host', async () => {
  const { h, owner, call, tenant, createCalendar, calendars, emails, db, bookTenant } = await setupBookingMcp(
    ['booking:manage_bookings'],
    '{"outbound":"allow"}',
  );
  const other = await seedUser(h, { email: 'other-booking-host@example.test' });
  await addMember(h, other.id, tenant.id, 'sales');
  const hosts = [await createCalendar(), await createCalendar(other.id)];
  const event = await owner.post(`${bookingBase}/bookingEventTypes`, {
    slug: 'fixture-durable-host',
    title: 'Current host fixture',
    duration_minutes: 30,
    host_calendar_ids: hosts,
    notifications: [{ when: 'before', offset_minutes: 60 }],
  });
  expect(event.status).toBe(201);
  const day = new Date(nextMonday(Date.now(), 9));
  const prepare = h.shim.prepare.bind(h.shim);
  const d1 = vi.spyOn(h.shim, 'prepare').mockImplementation((sql) => {
    if (sql.includes('SELECT id, name, email FROM users WHERE id IN'))
      throw new Error('test D1 lookup failure');
    return prepare(sql);
  });
  const booked = await call('create_booking', {
    event_type_id: event.body.id,
    start_at: day.toISOString(),
    time_zone: ROME,
    given_name: 'Guest',
    email: 'booking-change@example.test',
    idempotency_key: 'fixture-durable-host',
  }).finally(() => d1.mockRestore());
  expect(booked.isError).toBe(false);
  const firstHost = booked.data.calendar_id as string;
  const nextHost = hosts.find((id) => id !== firstHost);
  expect(
    (
      await owner.request('PUT', `${bookingBase}/bookingCalendars/${firstHost}/availability`, {
        weekly_rules: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '17:00' })),
        date_overrides: [{ date: day.toISOString().slice(0, 10), intervals: [] }],
      })
    ).status,
  ).toBe(200);
  const moved = await call('reschedule_booking', {
    bookingId: booked.data.id,
    idempotency_key: 'fixture-current-host',
    start_at: new Date(day.getTime() + 3_600_000).toISOString(),
  });
  expect(moved).toMatchObject({ isError: false, data: { calendar_id: nextHost } });
  expect(emails.messages.map(({ id }) => id)).toEqual([
    expect.stringMatching(/^booking:.*:rescheduled:/),
  ]);
  expect(calendars.cores.get(`${tenant.id}:${firstHost}`)?.pendingReminders()).toEqual([]);
  expect(calendars.cores.get(`${tenant.id}:${nextHost}`)?.pendingReminders()).toMatchObject([
    { bookingId: booked.data.id },
  ]);
  const mail = createMailWorld({ crm: bookTenant, tenantId: tenant.id });
  await configureSender(mail);
  expect(await processSends(mail.deps, [{ request: emails.messages[0]!, queueAttempts: 1 }])).toMatchObject([
    { action: 'ack', status: 'sent' },
  ]);
  expect(
    db.all('SELECT key FROM tenant_meta WHERE key GLOB ?', BOOKING_EFFECT_PREFIX + '*'),
  ).toEqual([]);
});

it.each(['revision', 'hold'])('rechecks Booking email %s after mail provider preparation', async (fence) => {
  const { owner, call, tenant, createCalendar, emails, bookTenant } = await setupBookingMcp(
    ['booking:manage_bookings'],
    '{"outbound":"allow"}',
  );
  const event = await owner.post(`${bookingBase}/bookingEventTypes`, {
    slug: 'fixture-email-fence',
    title: 'Email fence fixture',
    duration_minutes: 30,
    host_calendar_ids: [await createCalendar()],
  });
  expect(event.status).toBe(201);
  const booked = await call('create_booking', {
    event_type_id: event.body.id,
    start_at: new Date(nextMonday(Date.now(), 9)).toISOString(),
    time_zone: ROME,
    given_name: 'Guest',
    email: 'booking-email-fence@example.test',
    idempotency_key: 'fixture-email-fence',
  });
  expect(booked.isError).toBe(false);
  expect(emails.messages).toHaveLength(1);
  const request = emails.messages[0]!;
  const mail = createMailWorld({ crm: bookTenant, tenantId: tenant.id });
  mail.deps.crm.outboundHold = async () => bookTenant.op('workspace.outboundHold.status', {});
  await configureSender(mail);
  let entered!: () => void;
  let resume!: () => void;
  const preparing = new Promise<void>((resolve) => { entered = resolve; });
  const proceed = new Promise<void>((resolve) => { resume = resolve; });
  const original = mail.deps.secretBox.bind(mail.deps);
  vi.spyOn(mail.deps, 'secretBox').mockImplementationOnce(async () => {
    entered();
    await proceed;
    return original();
  });
  const confirmation = processSends(mail.deps, [{ request, queueAttempts: 1 }]);
  await preparing;
  if (fence === 'hold') {
    try {
      holdOutbound(createCrmContext(bookTenant.db, SYSTEM_ACTOR, bookTenant.mode));
    } finally {
      resume();
    }
    expect(await confirmation).toMatchObject([{ action: 'ack', status: 'parked' }]);
    expect(mail.provider.sent).toEqual([]);
    return;
  }
  const cancelled = await call('cancel_booking', {
    bookingId: booked.data.id, idempotency_key: 'fixture-email-fence-cancel',
  }).finally(resume);
  expect(cancelled).toMatchObject({ isError: false, data: { status: 'cancelled' } });
  expect(await confirmation).toMatchObject([{ action: 'ack', status: 'skipped' }]);
  expect(mail.provider.sent).toEqual([]);
  expect(emails.messages).toHaveLength(2);
  const cancellation = emails.messages[1]!;
  expect(await processSends(mail.deps, [{ request: cancellation, queueAttempts: 1 }])).toMatchObject([
    { action: 'ack', status: 'sent' },
  ]);
  expect(mail.provider.sent).toMatchObject([{ to: 'booking-email-fence@example.test' }]);
});
