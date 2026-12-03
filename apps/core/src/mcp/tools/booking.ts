import { bookingEventTypeSchema } from '@amable/api-types';
import { z } from 'zod';
import { maskCredentialText } from '../result';
import { MAX_RESULT_CHARS, type CuratedSpec } from '../tools';
import type { DispatchInput } from '../dispatch';

function withKey(input: DispatchInput): DispatchInput {
  return { ...input, idempotencyKey: input.idempotencyKey ?? crypto.randomUUID() };
}

export const createBookingSpec: CuratedSpec = {
  name: 'create_booking',
  operation: 'POST /bookings',
  title: 'Book on behalf of a contact',
  hint: 'Creates a CRM appointment and may create or update a contact, notify the invitee and write an external calendar event. The event type language is used unless locale is provided (auto uses English). With notify: false the invitee receives neither reminders nor a manage link. The tool generates a key for this call if omitted. Pass and reuse an explicit idempotency_key for client retries.',
  prepare: withKey,
};

export const bookingStatusSpecs = [
  {
    name: 'reschedule_booking',
    operation: 'POST /bookings/{bookingId}/reschedule',
    title: 'Reschedule a booking',
    hint: 'Checks availability again. With notify: false the invitee will not receive the new manage link or reminders.',
    prepare: withKey,
  },
  {
    name: 'cancel_booking',
    operation: 'POST /bookings/{bookingId}/cancel',
    title: 'Cancel a booking',
    hint: 'Cancels the linked CRM appointment and may notify the invitee and remove the external calendar event.',
    prepare: withKey,
  },
] satisfies readonly CuratedSpec[];

const eventTypeIdentity = bookingEventTypeSchema.pick({
  id: true,
  slug: true,
  title: true,
  active: true,
  updated_at: true,
});

const eventTypeListIdentity = z.object({ data: z.array(eventTypeIdentity) });
const eventTypeDetail =
  'GET /api/v2/t/{slug}/bookingEventTypes/{eventTypeId} with a standard API key for the complete event type.';

function outputLength(data: unknown): number {
  return maskCredentialText(JSON.stringify(data)).length;
}

function fitEventType(data: unknown) {
  if (outputLength(data) <= MAX_RESULT_CHARS) return data;
  const identity = eventTypeIdentity.safeParse(data);
  return identity.success
    ? { ...identity.data, details_omitted: true, note: eventTypeDetail }
    : data;
}

function fitEventTypeList(data: unknown) {
  if (outputLength(data) <= MAX_RESULT_CHARS) return data;
  const identities = eventTypeListIdentity.parse(data).data;
  const result = {
    data: [] as typeof identities,
    details_omitted: true,
    omitted_events: identities.length,
    note: `${eventTypeDetail} If some event types are omitted, filter by active or calendar_id, or read the full list at GET /api/v2/t/{slug}/bookingEventTypes.`,
  };
  let length = outputLength(result);
  for (const identity of identities) {
    const digits = String(result.omitted_events - 1).length - String(result.omitted_events).length;
    const chars = outputLength(identity) + Number(result.data.length > 0) + digits;
    if (length + chars > MAX_RESULT_CHARS) break;
    result.data.push(identity);
    result.omitted_events--;
    length += chars;
  }
  return result;
}

export const bookingEventTypeSpecs = [
  {
    name: 'list_booking_event_types',
    operation: 'GET /bookingEventTypes',
    title: 'List booking event types',
    mapOutput: fitEventTypeList,
  },
  {
    name: 'create_booking_event_type',
    operation: 'POST /bookingEventTypes',
    title: 'Create a booking event type',
    hint: 'Starts inactive by default. Set active to true to publish with a key that has publish. A non-empty redirect_url also requires outbound.',
    prepare(input) {
      const body = input.body as Record<string, unknown> | undefined;
      return { ...input, body: { active: false, ...body } };
    },
    mapOutput: fitEventType,
  },
  {
    name: 'update_booking_event_type',
    operation: 'PATCH /bookingEventTypes/{eventTypeId}',
    title: 'Update a booking event type',
    hint: 'Requires outbound for every update. Use if_active: false for a draft. Publishing or editing an already active type also requires publish. Send all list entries when replacing a list. Send only the confirmation messages you want to change.',
    mapOutput: fitEventType,
  },
] satisfies readonly CuratedSpec[];
