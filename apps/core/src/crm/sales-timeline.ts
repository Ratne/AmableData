import type { CreateSalesNoteInput, SalesTimelineItem, SalesTimelinePage } from '@amable/api-types';
import type { CrmContext } from './context';
import { invalid } from './errors';
import * as notes from './notes';
import * as sales from './sales';
import { decodeCursor, encodeCursor, toIso } from './util';

interface TimelineRow {
  id: string;
  sort_key: string;
  kind: SalesTimelineItem['kind'];
  type: string;
  occurred_at: number;
  actor_user_id: string | null;
  title: string | null;
  body_text: string | null;
}

export function listSalesTimeline(
  ctx: CrmContext,
  input: { contact_id: string; limit: number; cursor?: string },
): SalesTimelinePage {
  sales.getSalesContact(ctx, { id: input.contact_id });
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  if (
    cursor !== null &&
    (typeof cursor.v !== 'number' ||
      typeof cursor.id !== 'string' ||
      !/^(?:activity|note|booking):.+$/.test(cursor.id))
  ) {
    throw invalid('cursor', 'invalid sales timeline cursor');
  }
  const rows = ctx.db.all<TimelineRow>(
    `SELECT id, sort_key, kind, type, occurred_at, actor_user_id, title, body_text FROM (
       SELECT id, 'activity:' || id AS sort_key, 'activity' AS kind, type, occurred_at,
              actor_id AS actor_user_id, NULL AS title, NULL AS body_text
         FROM crm_activities
        WHERE contact_id = ? AND type NOT LIKE 'note.%'
       UNION ALL
       SELECT id, 'note:' || id AS sort_key, 'note' AS kind, 'note' AS type, created_at AS occurred_at,
              created_by AS actor_user_id, title, body_text
         FROM crm_notes WHERE contact_id = ? AND deleted_at IS NULL
       UNION ALL
       SELECT booking.booking_id AS id, 'booking:' || booking.booking_id AS sort_key,
              'activity' AS kind, 'sales.booking.outcome.' || booking.outcome AS type,
              booking.reported_at AS occurred_at,
              booking.host_id AS actor_user_id,
              event.title AS title, booking.note AS body_text
         FROM crm_sales_booking_outcomes booking
         JOIN booking_bookings linked ON linked.id = booking.booking_id
         JOIN booking_event_types event ON event.id = linked.event_type_id
        WHERE booking.contact_id = ?
     )
     WHERE (? IS NULL OR occurred_at < ? OR (occurred_at = ? AND sort_key < ?))
     ORDER BY occurred_at DESC, sort_key DESC LIMIT ?`,
    input.contact_id,
    input.contact_id,
    input.contact_id,
    cursor?.v ?? null,
    cursor?.v ?? null,
    cursor?.v ?? null,
    cursor?.id ?? null,
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    data: page.map((row) => ({
      id: row.id,
      kind: row.kind,
      type: row.type,
      occurred_at: toIso(row.occurred_at) ?? '',
      actor_user_id: row.actor_user_id,
      actor_name: null,
      title: row.title,
      body_text: row.body_text,
    })),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.occurred_at, id: last.sort_key })
        : null,
  };
}

export function createSalesNote(
  ctx: CrmContext,
  input: CreateSalesNoteInput & { contact_id: string },
) {
  sales.getSalesContact(ctx, { id: input.contact_id });
  const body = {
    type: 'doc' as const,
    content: [
      {
        type: 'paragraph' as const,
        content: [{ type: 'text' as const, text: input.body_text.trim() }],
      },
    ],
  };
  return notes.createNote(ctx, {
    contact_id: input.contact_id,
    title: input.title?.trim() || null,
    type: 'note',
    body,
  });
}
