import type {
  RecordSalesBookingOutcomeInput,
  SalesBookingOutcomeResult,
  SalesHostBooking,
  SalesHostBookingsPage,
} from '@amable/api-types';
import type { CrmContext } from './context';
import * as calendar from './calendar';
import { CrmError, notFound } from './errors';
import { emit } from './events';
import { assertSalesEnabled } from './sales-groups';
import { decodeCursor, encodeCursor, toIso } from './util';

interface HostBookingRow {
  id: string;
  event_title: string;
  starts_at: number;
  ends_at: number;
  invitee_name: string;
  invitee_email: string;
  outcome: SalesHostBooking['outcome'];
  outcome_version: number | null;
}

interface OutcomeRow {
  booking_id: string;
  contact_id: string;
  host_id: string;
  owner_id: string | null;
  outcome: SalesBookingOutcomeResult['outcome'];
  note: string | null;
  version: number;
  owner_task_id: string | null;
  reported_at: number;
}

function actorId(ctx: CrmContext): string {
  if (ctx.actor.id === null)
    throw new CrmError('forbidden', 'a signed-in booking host is required');
  return ctx.actor.id;
}

function toHostBooking(row: HostBookingRow): SalesHostBooking {
  return {
    id: row.id,
    event_title: row.event_title,
    starts_at: toIso(row.starts_at),
    ends_at: toIso(row.ends_at),
    invitee_name: row.invitee_name,
    invitee_email: row.invitee_email,
    outcome: row.outcome,
    outcome_version: row.outcome_version,
  };
}

function toOutcome(row: OutcomeRow, replayed: boolean): SalesBookingOutcomeResult {
  return {
    booking_id: row.booking_id,
    outcome: row.outcome,
    version: row.version,
    reported_at: toIso(row.reported_at),
    owner_task_id: row.owner_task_id,
    notified_owner: row.owner_task_id !== null,
    replayed,
  };
}

export function listSalesHostBookings(
  ctx: CrmContext,
  input: { limit: number; cursor?: string },
): SalesHostBookingsPage {
  assertSalesEnabled(ctx);
  const hostId = actorId(ctx);
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const after = typeof cursor?.v === 'number' ? cursor.v : null;
  const total =
    ctx.db.all<{ total: number }>(
      `SELECT COUNT(*) AS total FROM booking_bookings WHERE host_user_id = ? AND status = 'confirmed'`,
      hostId,
    )[0]?.total ?? 0;
  const rows = ctx.db.all<HostBookingRow>(
    `SELECT b.id, e.title AS event_title, b.starts_at, b.ends_at, b.invitee_name, b.invitee_email,
            o.outcome, o.version AS outcome_version
       FROM booking_bookings b
       JOIN booking_event_types e ON e.id = b.event_type_id
       LEFT JOIN crm_sales_booking_outcomes o ON o.booking_id = b.id
      WHERE b.host_user_id = ? AND b.status = 'confirmed'
        AND (? IS NULL OR b.starts_at > ? OR (b.starts_at = ? AND b.id > ?))
      ORDER BY b.starts_at, b.id LIMIT ?`,
    hostId,
    after,
    after,
    after,
    cursor?.id ?? '',
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    data: page.map(toHostBooking),
    total,
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.starts_at, id: last.id })
        : null,
  };
}

function getBookingForHost(
  ctx: CrmContext,
  bookingId: string,
): HostBookingRow & { contact_id: string } {
  const row = ctx.db.all<
    HostBookingRow & { host_user_id: string | null; contact_id: string | null }
  >(
    `SELECT b.id, b.host_user_id, b.contact_id, e.title AS event_title, b.starts_at, b.ends_at,
            b.invitee_name, b.invitee_email, o.outcome, o.version AS outcome_version
       FROM booking_bookings b
       JOIN booking_event_types e ON e.id = b.event_type_id
       LEFT JOIN crm_sales_booking_outcomes o ON o.booking_id = b.id
      WHERE b.id = ? AND b.status = 'confirmed'`,
    bookingId,
  )[0];
  if (row === undefined || row.host_user_id !== actorId(ctx))
    throw notFound('sales booking', bookingId);
  if (row.contact_id === null) throw new CrmError('conflict', 'the booking has no linked contact');
  if (row.ends_at > ctx.now()) throw new CrmError('conflict', 'the appointment has not ended yet');
  return { ...row, contact_id: row.contact_id };
}

function resultTaskDescription(eventTitle: string, outcome: string, note: string | null) {
  const lines = [`Esito: ${outcome}.`, ...(note === null ? [] : [note])];
  return {
    type: 'doc' as const,
    content: [
      {
        type: 'paragraph' as const,
        content: [{ type: 'text' as const, text: `${eventTitle}. ${lines.join(' ')}` }],
      },
    ],
  };
}

export function recordSalesBookingOutcome(
  ctx: CrmContext,
  input: RecordSalesBookingOutcomeInput & { booking_id: string },
): SalesBookingOutcomeResult {
  assertSalesEnabled(ctx);
  const hostId = actorId(ctx);
  const booking = getBookingForHost(ctx, input.booking_id);
  const outcome = input.outcome;
  const note = input.note?.trim() || null;
  const existing = ctx.db.all<OutcomeRow>(
    `SELECT * FROM crm_sales_booking_outcomes WHERE booking_id = ?`,
    input.booking_id,
  )[0];
  if (existing !== undefined) {
    if (existing.host_id !== hostId) throw notFound('sales booking', input.booking_id);
    if (
      input.expected_version + 1 === existing.version &&
      existing.outcome === outcome &&
      existing.note === note
    ) {
      return toOutcome(existing, true);
    }
    if (input.expected_version !== existing.version) {
      throw new CrmError('conflict', 'appointment outcome changed; reload it');
    }
    if (existing.outcome === outcome && existing.note === note) return toOutcome(existing, true);
    throw new CrmError('conflict', 'a reported appointment outcome cannot be changed');
  }
  if (input.expected_version !== 0) {
    throw new CrmError('conflict', 'appointment outcome changed; reload it');
  }

  const contact = ctx.db.all<{ owner_id: string | null; deleted_at: number | null }>(
    `SELECT owner_id, deleted_at FROM crm_contacts WHERE id = ?`,
    booking.contact_id,
  )[0];
  if (contact === undefined || contact.deleted_at !== null)
    throw notFound('contact', booking.contact_id);
  const ownerId = contact.owner_id;
  const hostTask = ctx.db.all<{
    id: string;
    opportunity_id: string | null;
    deleted_at: number | null;
  }>(
    `SELECT task.id, task.opportunity_id, task.deleted_at FROM crm_sales_booking_tasks link
     JOIN crm_tasks task ON task.id = link.task_id WHERE link.booking_id = ?`,
    input.booking_id,
  )[0];
  const opportunityId = hostTask?.opportunity_id ?? null;
  let ownerTaskId: string | null = null;
  if (ownerId !== null && ownerId !== hostId) {
    ownerTaskId = calendar.createTask(ctx, {
      title: 'Riferire esito appuntamento',
      description: resultTaskDescription(booking.event_title, outcome, note),
      type: 'todo',
      assigned_to: ownerId,
      contact_id: booking.contact_id,
      ...(opportunityId === null ? {} : { opportunity_id: opportunityId }),
      due_at: toIso(ctx.now()),
    }).id;
  }
  const now = ctx.now();
  const row: OutcomeRow = {
    booking_id: input.booking_id,
    contact_id: booking.contact_id,
    host_id: hostId,
    owner_id: ownerId,
    outcome,
    note,
    version: 1,
    owner_task_id: ownerTaskId,
    reported_at: now,
  };
  ctx.db.run(
    `INSERT INTO crm_sales_booking_outcomes
       (booking_id, contact_id, host_id, owner_id, outcome, note, version, owner_task_id, reported_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    row.booking_id,
    row.contact_id,
    row.host_id,
    row.owner_id,
    row.outcome,
    row.note,
    row.owner_task_id,
    now,
    now,
    now,
  );
  if (hostTask !== undefined && hostTask.deleted_at === null) {
    calendar.completeSalesTask(ctx, { id: hostTask.id });
  }
  emit(ctx, 'sales.booking.outcome', {
    bookingId: row.booking_id,
    contactId: row.contact_id,
    hostId,
    ownerId,
    outcome,
  });
  return toOutcome(row, false);
}
