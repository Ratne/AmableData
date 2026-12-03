import { expect, it } from 'vitest';
import { nextMonday, ROME } from '../booking/helpers';
import { setupBookingMcp } from './booking-fixture';

it('authors a calendar and event, books, reschedules and closes availability without cancelling', async () => {
  const { call, creator, emails, db } = await setupBookingMcp(
    ['booking:read', 'booking:write', 'booking:manage_bookings'],
    '{"publish":"allow","outbound":"allow"}',
  );
  const calendar = await call('call_operation', {
    id: 'publishing.post_booking_calendars',
    body: { name: 'Holiday fixture', host_user_id: creator.id, time_zone: ROME },
  });
  expect(calendar).toMatchObject({ isError: false, data: { id: expect.any(String) } });
  const calendarId = String(calendar.data.id);
  const week = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '12:00' }));
  const availability = (closedDate?: string) =>
    call('call_operation', {
      id: 'publishing.put_booking_calendars_calendar_id_availability',
      path_params: { calendarId },
      body: {
        weekly_rules: week,
        date_overrides: closedDate === undefined ? [] : [{ date: closedDate, intervals: [] }],
      },
    });
  expect(await availability()).toMatchObject({ isError: false, data: { weekly_rules: week } });
  const event = await call('create_booking_event_type', {
    slug: 'fixture-holiday',
    title: 'Holiday fixture',
    host_calendar_ids: [calendarId],
    duration_minutes: 30,
  });
  expect(event).toMatchObject({ isError: false, data: { active: false } });
  const eventTypeId = String(event.data.id);
  const monday = new Date(nextMonday(Date.now(), 9));
  const date = monday.toISOString().slice(0, 10);
  const preview = () => call('check_availability', { eventTypeId, from: date, to: date });
  expect(await preview()).toMatchObject({
    isError: false,
    data: {
      slots: expect.arrayContaining([expect.objectContaining({ start: monday.toISOString() })]),
    },
  });
  expect(
    await call('update_booking_event_type', { eventTypeId, if_active: false, active: true }),
  ).toMatchObject({ isError: false, data: { active: true } });
  const booking = await call('create_booking', {
    event_type_id: eventTypeId,
    email: 'booking-flow@example.test',
    given_name: 'Fixture guest',
    time_zone: ROME,
    start_at: monday.toISOString(),
  });
  expect(booking).toMatchObject({ isError: false, data: { status: 'confirmed' } });
  const bookingId = String(booking.data.id);
  const newTime = new Date(monday.getTime() + 30 * 60_000).toISOString();
  expect(await call('reschedule_booking', { bookingId, start_at: newTime })).toMatchObject({
    isError: false,
    data: { id: bookingId, starts_at: newTime, status: 'confirmed' },
  });
  expect(await availability(date)).toMatchObject({
    isError: false,
    data: { existing_bookings_cancelled: false, date_overrides: [{ date, intervals: [] }] },
  });
  expect(await preview()).toMatchObject({ isError: false, data: { slots: [] } });
  expect(await call('list_bookings', { event_type_id: eventTypeId })).toMatchObject({
    isError: false,
    data: { data: [{ id: bookingId, starts_at: newTime, status: 'confirmed' }] },
  });
  expect(
    await call('cancel_booking', { bookingId, reason: 'Synthetic cancellation' }),
  ).toMatchObject({ isError: false, data: { status: 'cancelled' } });
  expect(db.all('SELECT key, status FROM crm_idempotency_keys ORDER BY status')).toEqual([
    { key: expect.stringMatching(/:[\da-f-]{36}$/), status: 200 },
    { key: expect.stringMatching(/:[\da-f-]{36}$/), status: 200 },
    { key: expect.stringMatching(/:[\da-f-]{36}$/), status: 201 },
  ]);
  expect(emails.messages).toHaveLength(3);
  for (const message of emails.messages) {
    expect(message).toMatchObject({
      contactId: booking.data.contact_id,
      source: { type: 'transactional', purpose: 'booking', referenceId: bookingId },
    });
  }
});
