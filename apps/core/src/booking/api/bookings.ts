import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  bookingParamSchema,
  bookingSchema,
  cancelBookingSchema,
  createBookingSchema,
  listBookingsQuerySchema,
  pageOf,
  rescheduleBookingSchema,
} from '@amable/api-types';
import { DEFAULT_LOCALE, resolveLocale } from '@amable/i18n/locale';
import type { Context } from 'hono';
import { callAuditedCrm, callCrm, crmRoute, json, jsonBody } from '../../crm/api/core';
import { invalid } from '../../crm/errors';
import type { CrmOpInput } from '../../crm/ops';
import { getTenant, tenantDb, type AppEnv } from '../../middleware';
import { bookingTokenContext } from '../effects';
import { newManageToken } from '../flow';
import { bookingsTag, busyFor, startOf } from './shared';

type AuditedBookingOp = 'booking.book' | 'booking.cancel' | 'booking.reschedule';

async function writeBooking<K extends AuditedBookingOp>(
  c: Context<AppEnv>,
  op: K,
  input: CrmOpInput<K>,
  options: {
    token: string | null;
    notify: boolean;
    action: string;
    status: 200 | 201;
    details?: { event_type_id: string };
  },
) {
  const tenant = getTenant(c).tenant;
  const encryptedToken =
    options.token === null || !options.notify
      ? null
      : await c.get('services').secretBox.encrypt(options.token, bookingTokenContext(tenant.id));
  const result = await callAuditedCrm(c, op, input, {
    action: options.action,
    status: options.status,
    ...(options.details === undefined ? {} : { details: options.details }),
    bookingEffect: {
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      notify: options.notify,
      encryptedToken,
    },
  });
  await tenantDb(c)
    .flushBookingEffect(result.booking.id)
    .catch(() => undefined);
  return result.booking;
}

export function registerBookingsRoutes(router: OpenAPIHono<AppEnv>): void {
  router.openapi(
    crmRoute('booking:read', {
      method: 'get',
      path: '/bookings',
      tags: bookingsTag,
      summary: 'List bookings (filters: status, event type, calendar, contact, start range)',
      request: { query: listBookingsQuerySchema },
      responses: { 200: json(pageOf(bookingSchema), 'Bookings') },
    }),
    async (c) => c.json(await callCrm(c, 'booking.listBookings', c.req.valid('query')), 200),
  );
  router.openapi(
    crmRoute('booking:manage_bookings', {
      method: 'post',
      path: '/bookings',
      tags: bookingsTag,
      summary:
        'Book on behalf of a contact (same availability checks; confirmation email unless notify=false)',
      request: { body: jsonBody(createBookingSchema) },
      responses: { 201: json(bookingSchema, 'The booking') },
    }),
    async (c) => {
      const body = c.req.valid('json');
      const eventType = await callCrm(c, 'booking.getEventType', { id: body.event_type_id });
      const start = startOf(body.start_at, 'start_at');
      const busy = await busyFor(c, eventType.id, [], start, eventType.duration_minutes);
      const { token, hash } = await newManageToken();
      const booking = await writeBooking(
        c,
        'booking.book',
        {
          eventTypeId: eventType.id,
          start,
          timeZone: body.time_zone,
          locale:
            body.locale ??
            (c.get('mcpDispatch') === true ? resolveLocale(eventType.locale) : DEFAULT_LOCALE),
          invitee: {
            given_name: body.given_name,
            family_name: body.family_name ?? '',
            email: body.email,
            phone: body.phone ?? '',
          },
          answers: body.answers ?? {},
          source: {
            utm_source: null,
            utm_medium: null,
            utm_campaign: null,
            utm_term: null,
            utm_content: null,
            referrer: null,
            page_url: null,
            page_id: null,
          },
          visitorId: null,
          manageTokenHash: hash,
          externalBusy: busy,
          channel: 'staff',
          ...(body.calendar_id === undefined ? {} : { calendarId: body.calendar_id }),
        },
        {
          token,
          notify: body.notify !== false,
          action: 'booking.booking_created',
          status: 201,
          details: { event_type_id: eventType.id },
        },
      );
      return c.json(booking, 201);
    },
  );
  router.openapi(
    crmRoute('booking:read', {
      method: 'get',
      path: '/bookings/{bookingId}',
      tags: bookingsTag,
      summary: 'Get a booking',
      request: { params: bookingParamSchema },
      responses: { 200: json(bookingSchema, 'The booking') },
    }),
    async (c) =>
      c.json(await callCrm(c, 'booking.getBooking', { id: c.req.valid('param').bookingId }), 200),
  );
  router.openapi(
    crmRoute('booking:manage_bookings', {
      method: 'post',
      path: '/bookings/{bookingId}/cancel',
      tags: bookingsTag,
      summary:
        'Cancel a booking (its CRM appointment is cancelled; the invitee is notified unless notify=false)',
      request: {
        params: bookingParamSchema,
        body: { required: false, content: { 'application/json': { schema: cancelBookingSchema } } },
      },
      responses: { 200: json(bookingSchema, 'The booking') },
    }),
    async (c) => {
      const { bookingId } = c.req.valid('param');
      const raw: unknown = await c.req.json().catch(() => ({}));
      const parsed = cancelBookingSchema.safeParse(raw ?? {});
      if (!parsed.success)
        throw invalid(
          parsed.error.issues[0]?.path.join('.') ?? 'body',
          parsed.error.issues[0]?.message ?? 'invalid',
        );
      const booking = await writeBooking(
        c,
        'booking.cancel',
        {
          id: bookingId,
          by: 'staff',
          ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
        },
        {
          token: null,
          notify: parsed.data.notify !== false,
          action: 'booking.booking_cancelled',
          status: 200,
        },
      );
      return c.json(booking, 200);
    },
  );
  router.openapi(
    crmRoute('booking:manage_bookings', {
      method: 'post',
      path: '/bookings/{bookingId}/reschedule',
      tags: bookingsTag,
      summary: 'Move a booking to another available time (the invitee gets a fresh manage link)',
      request: { params: bookingParamSchema, body: jsonBody(rescheduleBookingSchema) },
      responses: { 200: json(bookingSchema, 'The booking') },
    }),
    async (c) => {
      const { bookingId } = c.req.valid('param');
      const body = c.req.valid('json');
      const current = await callCrm(c, 'booking.bookingContext', { id: bookingId });
      const start = startOf(body.start_at, 'start_at');
      const busy = await busyFor(
        c,
        current.eventType.id,
        current.calendars,
        start,
        current.eventType.duration_minutes,
      );
      const { token, hash } = await newManageToken();
      const booking = await writeBooking(
        c,
        'booking.reschedule',
        {
          id: bookingId,
          start,
          externalBusy: busy,
          by: 'staff',
          newTokenHash: hash,
        },
        {
          token,
          notify: body.notify !== false,
          action: 'booking.booking_rescheduled',
          status: 200,
        },
      );
      return c.json(booking, 200);
    },
  );
}
