import { getAuthServices } from '../auth/services';
import type { CrmContext } from '../crm/context';
import type { SqlDb } from '../crm/db/sql';
import { CrmError } from '../crm/errors';
import { readOutboundHold } from '../crm/outbound-hold';
import type { Env } from '../env';
import { bookingContext, calendarWriteAllowed, type BookingOutcome } from './bookings';
import {
  bookingChangeMessage,
  calendarEventFor,
  calendarStub,
  doRef,
  hashToken,
  hostNames,
  manageUrl,
  messagesFor,
} from './flow';
import { bookingDeliveryId, bookingEpoch } from './revision';
import type { BookingCalendarVersion } from './calendar-core';

export const BOOKING_EFFECT_PREFIX = 'booking.pending-effects:';
export const BOOKING_EFFECT_RETRY_MS = 60_000;

export interface BookingEffectInput {
  tenantId: string;
  tenantSlug: string;
  notify: boolean;
  encryptedToken: string | null;
}

interface BookingEffect extends BookingEffectInput {
  kind: BookingOutcome['kind'];
  version: BookingCalendarVersion;
  calendarIds: string[];
  retryAt?: number;
  emailQueued?: boolean;
  emailDeliveryId?: string;
  emailTerminal?: true;
  waitingForEmail?: true;
}

interface PendingEffect {
  key: string;
  value: string;
}

export function bookingTokenContext(tenantId: string): string {
  return `booking-effects:${tenantId}`;
}

export function recordBookingEffect(
  ctx: CrmContext,
  outcome: BookingOutcome,
  input: BookingEffectInput,
): void {
  if (!outcome.changed) return;
  if (ctx.actor.suppressOutbound === true) {
    throw new CrmError('forbidden', 'Booking changes require outbound authorization.');
  }
  if (readOutboundHold(ctx).restoring !== undefined) {
    throw new CrmError('conflict', 'Booking changes are unavailable during workspace restore.');
  }
  const key = BOOKING_EFFECT_PREFIX + outcome.booking.id;
  const previous = ctx.db.all<{ value: string }>(
    'SELECT value FROM tenant_meta WHERE key = ?',
    key,
  )[0];
  const affected =
    previous === undefined ? [] : (JSON.parse(previous.value) as BookingEffect).calendarIds;
  const intent: BookingEffect = {
    ...input,
    kind: outcome.kind,
    version: outcome.version,
    calendarIds: [...new Set([...affected, ...outcome.notifyCalendarIds])],
    ...(input.notify ? { emailDeliveryId: bookingDeliveryId(bookingChangeMessage(outcome).id, outcome.version.epoch) } : {}),
  };
  ctx.db.run(
    'INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    JSON.stringify(intent),
  );
}

const RUNNABLE_EFFECT = `(
  (json_extract(value, '$.version.epoch') = ? AND COALESCE(json_extract(value, '$.waitingForEmail'), 0) = 0)
  OR (json_extract(value, '$.version.epoch') <> ? AND ? = 0)
)`;

function runnableEffectParams(db: SqlDb): [string, number, number, number] | null {
  const hold = readOutboundHold({ db });
  if (hold.restoring !== undefined) return null;
  const epoch = bookingEpoch(db);
  return [BOOKING_EFFECT_PREFIX + '*', epoch, epoch, Number(hold.held)];
}

export function nextBookingEffectDue(db: SqlDb): number | null {
  const params = runnableEffectParams(db);
  if (params === null) return null;
  return (
    db.all<{ due: number | null }>(
      `SELECT MIN(COALESCE(json_extract(value, '$.retryAt'), 0)) AS due
       FROM tenant_meta WHERE key GLOB ? AND ${RUNNABLE_EFFECT}`,
      ...params,
    )[0]?.due ?? null
  );
}

function readEffect(db: SqlDb, bookingId: string): PendingEffect | undefined {
  return db.all<PendingEffect>(
    'SELECT key, value FROM tenant_meta WHERE key = ?',
    BOOKING_EFFECT_PREFIX + bookingId,
  )[0];
}

export function finishBookingEmail(
  ctx: CrmContext,
  input: { bookingId: string; deliveryId: string },
): void {
  if (ctx.actor.type !== 'system') throw new CrmError('forbidden', 'Booking email disposition is internal.');
  const entry = readEffect(ctx.db, input.bookingId);
  if (entry === undefined) return;
  const intent = JSON.parse(entry.value) as BookingEffect;
  if (intent.emailDeliveryId !== input.deliveryId || intent.version.epoch !== bookingEpoch(ctx.db)) return;
  if (intent.waitingForEmail) {
    ctx.db.run('DELETE FROM tenant_meta WHERE key = ?', entry.key);
  } else if (!intent.emailTerminal) {
    updateEffect(ctx, entry, { ...intent, emailTerminal: true });
  }
}

function currentBooking(ctx: CrmContext, id: string): BookingOutcome | null {
  try {
    return bookingContext(ctx, { id });
  } catch (error) {
    if (error instanceof CrmError && error.code === 'not_found') return null;
    throw error;
  }
}

function sameVersion(first: BookingCalendarVersion, second: BookingCalendarVersion): boolean {
  return first.epoch === second.epoch && first.revision === second.revision;
}

function updateEffect(ctx: CrmContext, entry: PendingEffect, intent: BookingEffect): void {
  ctx.db.run(
    'UPDATE tenant_meta SET value = ? WHERE key = ? AND value = ?',
    JSON.stringify(intent),
    entry.key,
    entry.value,
  );
}

function deferEffect(ctx: CrmContext, entry: PendingEffect, intent: BookingEffect): void {
  updateEffect(ctx, entry, { ...intent, retryAt: ctx.now() + BOOKING_EFFECT_RETRY_MS });
}

export async function recoverBookingEffect(
  ctx: CrmContext,
  env: Env,
  bookingId: string,
): Promise<void> {
  const entry = readEffect(ctx.db, bookingId);
  if (entry === undefined) return;
  const intent = JSON.parse(entry.value) as BookingEffect;
  if (intent.retryAt !== undefined && intent.retryAt > ctx.now()) return;
  try {
    await applyBookingEffect(ctx, env, bookingId, entry, intent);
  } catch (error) {
    deferEffect(ctx, entry, intent);
    throw error;
  }
}

async function applyBookingEffect(
  ctx: CrmContext,
  env: Env,
  bookingId: string,
  entry: PendingEffect,
  intent: BookingEffect,
): Promise<void> {
  const { db } = ctx;
  const hold = readOutboundHold(ctx);
  const epoch = bookingEpoch(db);
  const restored = epoch !== intent.version.epoch;
  if (hold.restoring !== undefined || (restored && hold.held) || (!restored && intent.waitingForEmail)) return;

  const outcome = currentBooking(ctx, bookingId);
  const version = outcome?.version ?? { epoch, revision: intent.version.revision };
  const stillCurrent = () => {
    const currentHold = readOutboundHold(ctx);
    return (
      readEffect(db, bookingId)?.value === entry.value &&
      currentHold.restoring === undefined &&
      (!restored || !currentHold.held) &&
      calendarWriteAllowed(ctx, { id: bookingId, version, removing: outcome === null })
    );
  };
  const currentIntent = outcome !== null && sameVersion(outcome.version, intent.version);
  const confirmed = outcome !== null && outcome.booking.status !== 'cancelled';
  const event = confirmed ? calendarEventFor(outcome) : null;
  const primary = outcome?.booking.calendar_id;

  let jobs: ReturnType<typeof messagesFor> | undefined;
  if (outcome !== null && intent.notify && (currentIntent || restored)) {
    const token =
      intent.encryptedToken === null
        ? null
        : await (
            await getAuthServices(env)
          ).secretBox.decrypt(intent.encryptedToken, bookingTokenContext(intent.tenantId));
    const linkMatches =
      token !== null &&
      (await hashToken(token)) ===
        db.all<{ manage_token_hash: string | null }>(
          'SELECT manage_token_hash FROM booking_bookings WHERE id = ?',
          bookingId,
        )[0]?.manage_token_hash;
    if (currentIntent && token !== null && !linkMatches) {
      throw new Error('Booking management link changed before delivery');
    }
    // A restore may not recover the management link of an older revision.
    if (currentIntent || (confirmed && linkMatches)) {
      const host = outcome.booking.host_user_id;
      const names = await hostNames(env, host === null ? [] : [host]);
      jobs = messagesFor({
        tenantId: intent.tenantId,
        outcome: { ...outcome, kind: currentIntent ? intent.kind : 'booked' },
        manageUrl: linkMatches ? manageUrl(env, intent.tenantSlug, token) : '',
        hostName: names.get(host ?? '') ?? '',
        now: ctx.now(),
      });
      // These envelopes are accepted only while the recorded revision and restore generation match.
      for (const reminder of jobs.reminders) {
        reminder.id = bookingDeliveryId(reminder.id, epoch);
        reminder.request = { ...reminder.request, id: reminder.id };
      }
    }
  }

  const affected = new Set([...intent.calendarIds, ...(outcome?.notifyCalendarIds ?? [])]);
  let calendarPending = false;
  for (const calendarId of affected) {
    if (!stillCurrent()) return;
    // For a same-epoch mutation outside the durable staff path, the current host
    // receives that mutation's reminders from its normal worker.
    if (calendarId === primary && !currentIntent && !restored && confirmed) continue;
    const stub = calendarStub(env, intent.tenantId, calendarId);
    if (stub === null) continue;
    const ref =
      calendarId === primary
        ? outcome?.calendars.find((item) => item.calendarId === calendarId)
        : undefined;
    await stub.bookingChanged(bookingId, ref === undefined ? [] : (jobs?.reminders ?? []), {
      tenantId: intent.tenantId,
      ref: ref === undefined ? null : doRef(intent.tenantId, ref),
      event: ref === undefined ? null : event,
      version,
    });
    if ((await stub.eventState(bookingId))?.pending === true) calendarPending = true;
  }
  if (!stillCurrent()) return;
  let emailQueued = intent.emailQueued === true;
  const emailDeliveryId = currentIntent && jobs?.email ? bookingDeliveryId(jobs.email.id, epoch) : undefined;
  if (jobs?.email && emailDeliveryId !== undefined && !emailQueued && !intent.emailTerminal) {
    await env.EMAIL_SEND.send({ ...jobs.email, id: emailDeliveryId });
    emailQueued = true;
  }
  if (calendarPending) {
    // Calendar accepted the job, but a restore can still invalidate its local retry.
    deferEffect(ctx, entry, { ...intent, emailQueued, ...(emailDeliveryId === undefined ? {} : { emailDeliveryId }) });
    return;
  }
  if (emailDeliveryId !== undefined && !intent.emailTerminal) {
    // The mail consumer closes this intent. A restore wakes it while delivery is unsettled.
    updateEffect(ctx, entry, { ...intent, emailDeliveryId, emailQueued, waitingForEmail: true });
    return;
  }
  db.run('DELETE FROM tenant_meta WHERE key = ? AND value = ?', entry.key, entry.value);
}

export function pendingBookingIds(db: SqlDb, now: number): string[] {
  const params = runnableEffectParams(db);
  if (params === null) return [];
  return db
    .all<{ key: string }>(
      `SELECT key FROM tenant_meta WHERE key GLOB ? AND ${RUNNABLE_EFFECT}
       AND COALESCE(json_extract(value, '$.retryAt'), 0) <= ? ORDER BY key LIMIT 25`,
      ...params,
      now,
    )
    .map(({ key }) => key.slice(BOOKING_EFFECT_PREFIX.length));
}
