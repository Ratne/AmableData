import type { CrmContext } from '../crm/context';
import type { Env } from '../env';
import { readOutboundHold } from '../crm/outbound-hold';
import { StripeApiError } from '../commerce/stripe/client';
import { commerceRuntime, openStripe, type OpenStripe } from '../commerce/stripe/runtime';
import { hostedFacts, paymentFacts, setupFacts } from './intent-facts';
import type { TenantCall } from './renewals';
import type { IntentFacts } from './sessions';

/**
 * Seats reserved by purchases that were never completed. When a reservation
 * runs out, the payment is closed at Stripe first and only then the seats go
 * back on sale: nobody can pay later for a seat sold to someone else.
 */

const LOCK_MS = 2 * 60_000;
/** Stripe not answering: the seats stay reserved and the close is tried again. */
const RETRY_MS = 5 * 60_000;
/** Delayed payment (bank debit): checked again at this pace until it ends. */
const PROCESSING_MS = 60 * 60_000;

export interface DueHold {
  orderId: string;
  seatsUntil: number;
  sessionId: string | null;
  /** Null: the main purchase. */
  offerKey: string | null;
  kind: 'payment' | 'setup' | 'checkout' | null;
  intentId: string | null;
}

/**
 * Reservations that ran out. The attempt lock of the session is taken, so a
 * buyer retrying right now cannot get the payment that is about to be closed.
 */
export function dueSeatHolds(ctx: CrmContext, input: { limit?: number } = {}): DueHold[] {
  if (readOutboundHold(ctx).restoring !== undefined) return [];
  const now = ctx.now();
  const rows = ctx.db.all<{
    order_id: string;
    seats_until: number;
    parent_order_id: string | null;
    session_id: string | null;
    intent_kind: DueHold['kind'];
    intent_id: string | null;
    pending_offer: string | null;
    pending_intent_id: string | null;
  }>(
    `SELECT o.id AS order_id, o.seats_until, o.parent_order_id, s.id AS session_id, s.intent_kind, s.intent_id,
       s.pending_offer, s.pending_intent_id
     FROM crm_orders o LEFT JOIN crm_checkout_sessions s ON s.id = o.checkout_session_id
     WHERE o.status = 'draft' AND o.deleted_at IS NULL AND o.seats_until <= ?
       AND IFNULL(s.payment_attempt_lock_until, 0) <= ?
     ORDER BY o.seats_until LIMIT ?`,
    now,
    now,
    input.limit ?? 50,
  );
  return rows.map((row) => {
    const offer = row.parent_order_id !== null;
    if (row.session_id !== null && !offer) {
      ctx.db.run(
        `UPDATE crm_checkout_sessions SET payment_attempt_lock = 'seats', payment_attempt_lock_until = ? WHERE id = ?`,
        now + LOCK_MS,
        row.session_id,
      );
    }
    return {
      orderId: row.order_id,
      seatsUntil: row.seats_until,
      sessionId: row.session_id,
      offerKey: offer ? row.pending_offer : null,
      kind: offer
        ? row.pending_intent_id?.startsWith('cs_') === true
          ? 'checkout'
          : 'payment'
        : row.intent_kind,
      intentId: offer ? row.pending_intent_id : row.intent_id,
    };
  });
}

/** `seatsUntil` guards a reservation renewed in the meantime: it is left alone. */
export function finishSeatHold(
  ctx: CrmContext,
  input: {
    orderId: string;
    seatsUntil: number;
    sessionId: string | null;
    outcome: 'released' | 'processing' | 'retry';
  },
): { ok: true } {
  const now = ctx.now();
  ctx.db.run(
    `UPDATE crm_orders SET seats_until = ? WHERE id = ? AND status = 'draft' AND seats_until = ?`,
    input.outcome === 'released'
      ? null
      : now + (input.outcome === 'retry' ? RETRY_MS : PROCESSING_MS),
    input.orderId,
    input.seatsUntil,
  );
  if (input.sessionId !== null) {
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET payment_attempt_lock = NULL, payment_attempt_lock_until = NULL
       WHERE id = ? AND payment_attempt_lock = 'seats'`,
      input.sessionId,
    );
  }
  return { ok: true };
}

/** A backup being restored touches nothing at Stripe: looked at again in a while. */
export function nextSeatHoldDue(db: CrmContext['db'], now: number): number | null {
  const due =
    db.all<{ due: number | null }>(
      `SELECT MIN(MAX(o.seats_until, IFNULL(s.payment_attempt_lock_until, 0))) AS due
       FROM crm_orders o LEFT JOIN crm_checkout_sessions s ON s.id = o.checkout_session_id
       WHERE o.status = 'draft' AND o.deleted_at IS NULL AND o.seats_until IS NOT NULL`,
    )[0]?.due ?? null;
  if (due === null) return null;
  return readOutboundHold({ db }).restoring === undefined ? due : Math.max(due, now + 60_000);
}

/** Closes the payment at Stripe; the facts say how it ended. */
async function closePayment(
  stripe: OpenStripe['client'],
  kind: NonNullable<DueHold['kind']>,
  id: string,
): Promise<IntentFacts> {
  // A refused cancel means the state moved on: read it instead of guessing.
  if (kind === 'checkout') {
    const closed = await stripe.expireCheckoutSession(id).catch(() => null);
    return hostedFacts(closed ?? (await stripe.retrieveCheckoutSession(id)), stripe);
  }
  if (kind === 'setup') {
    const closed = await stripe.cancelSetupIntent(id).catch(() => null);
    return setupFacts(closed ?? (await stripe.retrieveSetupIntent(id)));
  }
  const closed = await stripe.cancelPaymentIntent(id).catch(() => null);
  return paymentFacts(closed ?? (await stripe.retrievePaymentIntent(id)), stripe);
}

/** Run by the TenantDb alarm. `settledTenant`: some purchase turned out to be paid (automations to run). */
export async function releaseSeatHolds(
  env: Env,
  call: TenantCall,
): Promise<{ settledTenant: string | null }> {
  const due = call('checkout.dueSeatHolds', {});
  let settledTenant: string | null = null;
  if (due.length === 0) return { settledTenant };
  const account = call('stripe.account', {});
  let stripe: OpenStripe | null = null;
  for (const hold of due) {
    let outcome: 'released' | 'processing' | 'retry' = 'released';
    try {
      // Without keys, or without a payment, nothing can be collected any more.
      if (
        hold.intentId !== null &&
        hold.kind !== null &&
        hold.sessionId !== null &&
        account !== null
      ) {
        stripe ??= await openStripe(await commerceRuntime(env), account);
        const facts = await closePayment(stripe.client, hold.kind, hold.intentId);
        const paid = facts.status === 'succeeded';
        if (paid || facts.status === 'canceled' || facts.status === 'processing') {
          settle(call, hold, hold.sessionId, facts);
          if (paid) settledTenant = account.tenant_id;
          outcome = facts.status === 'processing' ? 'processing' : 'released';
        } else {
          outcome = 'retry';
        }
      }
    } catch (error) {
      // A payment this account cannot see was made with other keys: it cannot be closed here.
      const unknown = error instanceof StripeApiError && error.status === 404;
      if (!unknown) {
        console.error('[checkout] seat reservation not closed', error);
        outcome = 'retry';
      }
    }
    call('checkout.finishSeatHold', {
      orderId: hold.orderId,
      seatsUntil: hold.seatsUntil,
      sessionId: hold.sessionId,
      outcome,
    });
  }
  return { settledTenant };
}

function settle(call: TenantCall, hold: DueHold, sessionId: string, facts: IntentFacts): void {
  if (hold.offerKey === null) {
    call('checkout.settleIntent', facts);
    return;
  }
  if (facts.status === 'processing') return;
  call('checkout.offerSettle', {
    sessionId,
    offerKey: hold.offerKey,
    orderId: hold.orderId,
    intentId: facts.paymentIntentId ?? facts.intentId,
    status: facts.status === 'succeeded' ? 'succeeded' : 'failed',
    amountReceived: facts.amountReceived,
    message: facts.failureMessage,
    ...(facts.paymentMethod === undefined ? {} : { paymentMethod: facts.paymentMethod }),
    ...(facts.paidAt === undefined ? {} : { paidAt: facts.paidAt }),
  });
}
