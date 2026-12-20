import { describe, expect, it } from 'vitest';
import { createTestTenant } from './helpers';
import { nextMonday, seedBooking, SOURCE } from '../booking/helpers';
import type { BookInput } from '../../src/booking/bookings';

const host = {
  type: 'user' as const,
  id: 'user_alice',
  role: 'sales' as const,
  canReadSensitive: false,
};

function book(t: ReturnType<typeof createTestTenant>) {
  t.op('pipelines.create', { name: 'Vendite' });
  const { eventType } = seedBooking(t, { assignment: 'round_robin', bothHosts: false });
  const start = nextMonday(t.clock.now, 9);
  const input: BookInput = {
    eventTypeId: eventType.id,
    start,
    timeZone: 'Europe/Rome',
    locale: 'it',
    invitee: { given_name: 'Ada', family_name: 'Lovelace', email: 'ada@example.test', phone: '' },
    answers: { topic: 'Sales' },
    source: SOURCE,
    visitorId: null,
    manageTokenHash: `book-${String(start)}`,
    externalBusy: {},
    channel: 'staff',
  };
  const outcome = t.op('booking.book', input);
  return { booking: outcome.booking, contactId: outcome.booking.contact_id ?? '', start };
}

describe('sales booking outcomes', () => {
  it('lets only the booking host report once and creates one task for the contact owner', () => {
    const t = createTestTenant();
    const group = t.op('sales.groups.create', {
      name: 'Marco',
      mode: 'round_robin',
      members: [
        {
          user_id: 'user_marco',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    t.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const booked = book(t);
    const owner = t.op('contacts.get', { id: booked.contactId }).owner_id;
    expect(owner).toBe('user_marco');
    t.clock.now = booked.start + 60 * 60_000;

    const hostPage = t.op('sales.bookings.hosted.list', { limit: 10 }, host);
    expect(hostPage).toMatchObject({
      total: 1,
      data: [{ id: booked.booking.id, invitee_name: 'Ada Lovelace', outcome: null }],
    });
    expect('contact_id' in hostPage.data[0]!).toBe(false);

    const input = {
      expected_version: 0,
      outcome: 'attended' as const,
      note: 'Richiamare con il preventivo',
    };
    const result = t.op(
      'sales.bookings.outcome.record',
      { booking_id: booked.booking.id, ...input },
      host,
    );
    const linkedHostTaskId = t.db.all<{ task_id: string }>(
      `SELECT task_id FROM crm_sales_booking_tasks WHERE booking_id = ?`,
      booked.booking.id,
    )[0]?.task_id;
    expect(linkedHostTaskId).toBeTruthy();
    expect(t.op('tasks.get', { id: linkedHostTaskId ?? '' }).status).toBe('completed');
    expect(result).toMatchObject({
      version: 1,
      outcome: 'attended',
      notified_owner: true,
      replayed: false,
    });
    const replay = t.op(
      'sales.bookings.outcome.record',
      { booking_id: booked.booking.id, ...input },
      host,
    );
    expect(replay).toMatchObject({ owner_task_id: result.owner_task_id, replayed: true });
    expect(t.op('contacts.get', { id: booked.contactId }).owner_id).toBe(owner);
    expect(
      t.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_sales_booking_outcomes WHERE booking_id = ?',
        booked.booking.id,
      )[0]?.count,
    ).toBe(1);
    expect(
      t.db.all<{ count: number }>(
        `SELECT COUNT(*) AS count FROM crm_tasks WHERE contact_id = ? AND assigned_to = 'user_marco' AND title = 'Riferire esito appuntamento'`,
        booked.contactId,
      )[0]?.count,
    ).toBe(1);
  });

  it('hides another host’s booking and refuses an outcome before the meeting ends', () => {
    const t = createTestTenant();
    t.op('sales.settings.update', { version: 0, enabled: true, default_group_id: null });
    const booked = book(t);
    const outsider = { ...host, id: 'user_other' };
    expect(t.op('sales.bookings.hosted.list', { limit: 10 }, outsider).total).toBe(0);
    expect(() =>
      t.op(
        'sales.bookings.outcome.record',
        { booking_id: booked.booking.id, expected_version: 0, outcome: 'no_show' },
        outsider,
      ),
    ).toThrow(/not_found/);
    expect(() =>
      t.op(
        'sales.bookings.outcome.record',
        { booking_id: booked.booking.id, expected_version: 0, outcome: 'no_show' },
        host,
      ),
    ).toThrow(/not ended yet/);
  });
});
