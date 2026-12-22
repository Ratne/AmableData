import type { Refund } from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { CrmError, invalid } from '../crm/errors';
import { first } from '../crm/db/sql';
import { readOutboundHold } from '../crm/outbound-hold';
import { reconcileFattureInCloudStripeRefundFailure } from '../commerce/fattureincloud';
import { getRefund, recordPayment, recordRefund } from '../commerce/payments';
import { getOrderRow } from '../commerce/rows';
import { settleOfferCharge } from './offers';
import { settleCheckoutIntent, type IntentFacts } from './sessions';

/** Automatic charges of a renewal order: the first try plus these retries. */
const RETRY_DELAYS_MS = [3 * 86_400_000, 5 * 86_400_000] as const;
const MAX_CHARGE_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** A charge picked up by the alarm is not picked up again for this long (crash safety). */
const LEASE_MS = 15 * 60_000;
const PROCESSING_RECHECK_MS = 86_400_000;
/** Stripe v1 may prune a key after 24 hours, after which a POST is a fresh charge. */
const STRIPE_REPLAY_MS = 86_400_000;

interface RenewalAttempt {
  request_hash: string;
  receipt_email_enc: string | null;
  started_at: number;
  stripe_intent_id: string | null;
  reconcile_at: number | null;
}

function renewalAttempt(ctx: CrmContext, orderId: string, attempt: number): RenewalAttempt | null {
  return (
    first<RenewalAttempt>(
      ctx.db,
      `SELECT request_hash, receipt_email_enc, started_at, stripe_intent_id, reconcile_at
     FROM stripe_renewal_attempts WHERE order_id = ? AND attempt = ?`,
      orderId,
      attempt,
    ) ?? null
  );
}

function renewalAttemptFailed(ctx: CrmContext, orderId: string, attempt: number): boolean {
  return (
    first(
      ctx.db,
      `SELECT 1 FROM stripe_renewal_attempts a JOIN crm_payments p ON p.transaction_id = a.stripe_intent_id
     WHERE a.order_id = ? AND a.attempt = ? AND p.order_id = a.order_id AND p.status = 'failed'`,
      orderId,
      attempt,
    ) !== undefined
  );
}

export interface DueCharge {
  orderId: string;
  number: string;
  contactId: string;
  amountMinor: number;
  currency: string;
  customerId: string;
  paymentMethodId: string;
  attempt: number;
  leaseUntil: number;
  pending: RenewalAttempt | null;
  /** Stripe sends its receipt here. */
  receiptEmail: string | null;
}

/** Renewal orders to charge now on the saved payment method (leased while the worker charges them). */
export function chargesDue(ctx: CrmContext, input: { limit?: number } = {}): DueCharge[] {
  if (readOutboundHold(ctx).restoring !== undefined) return [];
  const now = ctx.now();
  const rows = ctx.db.all<{
    id: string;
    number: string;
    contact_id: string;
    total_minor: number;
    paid_minor: number;
    currency: string;
    status: string;
    auto_charge_attempts: number;
    customer: string | null;
    method: string | null;
    subscription_status: string | null;
    email: string | null;
  }>(
    `SELECT o.id, o.number, o.contact_id, o.total_minor, o.paid_minor, o.currency, o.status, o.auto_charge_attempts,
       s.stripe_customer_id AS customer, s.stripe_payment_method_id AS method, s.status AS subscription_status,
       c.primary_email AS email
     FROM crm_orders o LEFT JOIN crm_subscriptions s ON s.id = o.subscription_id
       LEFT JOIN crm_contacts c ON c.id = o.contact_id
     WHERE o.next_charge_at IS NOT NULL AND o.next_charge_at <= ? AND o.deleted_at IS NULL
     ORDER BY o.next_charge_at LIMIT ?`,
    now,
    input.limit ?? 25,
  );
  const out: DueCharge[] = [];
  for (const row of rows) {
    const balance = row.total_minor - row.paid_minor;
    const chargeable =
      (row.status === 'unpaid' || row.status === 'partially_paid') &&
      balance > 0 &&
      row.subscription_status !== 'paused' &&
      row.customer !== null &&
      row.method !== null &&
      row.auto_charge_attempts < MAX_CHARGE_ATTEMPTS;
    if (!chargeable || row.customer === null || row.method === null) {
      ctx.db.run(`UPDATE crm_orders SET next_charge_at = NULL WHERE id = ?`, row.id);
      continue;
    }
    const leaseUntil = now + LEASE_MS;
    const attempt = row.auto_charge_attempts + 1;
    ctx.db.run(`UPDATE crm_orders SET next_charge_at = ? WHERE id = ?`, leaseUntil, row.id);
    out.push({
      orderId: row.id,
      number: row.number,
      contactId: row.contact_id,
      amountMinor: balance,
      currency: row.currency,
      customerId: row.customer,
      paymentMethodId: row.method,
      attempt,
      leaseUntil,
      pending: renewalAttempt(ctx, row.id, attempt),
      receiptEmail: row.email,
    });
  }
  return out;
}

/**
 * Saves the immutable request before sending it. The caller has finished all asynchronous
 * preparation and starts the provider request immediately after this transaction.
 */
export function prepareRenewalAttempt(
  ctx: CrmContext,
  input: {
    orderId: string;
    attempt: number;
    leaseUntil: number;
    amountMinor: number;
    currency: string;
    customerId: string;
    paymentMethodId: string;
    requestHash: string;
    receiptGeneration: number | null;
    receiptEmailEnc: string | null;
  },
):
  | { kind: 'charge'; useReceipt: boolean }
  | { kind: 'retrieve'; intentId: string }
  | { kind: 'wait' } {
  const state = readOutboundHold(ctx);
  if (state.restoring !== undefined) return { kind: 'wait' };
  const order = getOrderRow(ctx, input.orderId);
  const now = ctx.now();
  if (
    order.next_charge_at !== input.leaseUntil ||
    input.leaseUntil <= now ||
    order.auto_charge_attempts + 1 !== input.attempt ||
    (order.status !== 'unpaid' && order.status !== 'partially_paid') ||
    order.total_minor - order.paid_minor !== input.amountMinor ||
    order.currency !== input.currency
  ) {
    return { kind: 'wait' };
  }
  if (order.subscription_id === null || order.billing_period_start === null)
    return { kind: 'wait' };
  const original = first<{ order_id: string }>(
    ctx.db,
    `SELECT order_id FROM stripe_renewal_attempts
     WHERE subscription_id = ? AND billing_period_start = ? AND order_id <> ? LIMIT 1`,
    order.subscription_id,
    order.billing_period_start,
    order.id,
  );
  if (original !== undefined) {
    // A JSON restore can recreate the order. Reconcile the original attempt before any new charge.
    ctx.db.run('UPDATE crm_orders SET next_charge_at = NULL WHERE id = ?', order.id);
    return { kind: 'wait' };
  }
  const subscription = first<{ eligible: number }>(
    ctx.db,
    `SELECT 1 AS eligible FROM crm_subscriptions
     WHERE id = ? AND status <> 'paused'
       AND stripe_customer_id = ? AND stripe_payment_method_id = ?`,
    order.subscription_id,
    input.customerId,
    input.paymentMethodId,
  );
  if (subscription === undefined) return { kind: 'wait' };
  const pending = renewalAttempt(ctx, input.orderId, input.attempt);
  if (
    pending === null &&
    input.attempt > 1 &&
    !renewalAttemptFailed(ctx, input.orderId, input.attempt - 1)
  ) {
    // A release without the ledger counts attempts still processing (rollback): that charge may still succeed.
    ctx.db.run('UPDATE crm_orders SET next_charge_at = NULL WHERE id = ?', order.id);
    return { kind: 'wait' };
  }
  if (
    pending !== null &&
    (pending.reconcile_at !== null ||
      (pending.stripe_intent_id === null && now - pending.started_at >= STRIPE_REPLAY_MS))
  ) {
    // Stripe could already have charged. A webhook or verified reconciliation can still settle it.
    markRenewalForReconciliation(ctx, order.id, input.attempt, now);
    return { kind: 'wait' };
  }
  if (pending === null || pending.receipt_email_enc !== null) {
    const approved =
      input.receiptGeneration !== null &&
      !state.held &&
      state.generation === input.receiptGeneration;
    if (pending === null) {
      const receipt = approved ? input.receiptEmailEnc : null;
      ctx.db.run(
        `INSERT INTO stripe_renewal_attempts
         (order_id, attempt, subscription_id, billing_period_start, request_hash, receipt_email_enc, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        order.id,
        input.attempt,
        order.subscription_id,
        order.billing_period_start,
        input.requestHash,
        receipt,
        now,
      );
      return { kind: 'charge', useReceipt: receipt !== null };
    }
    if (!approved && pending.stripe_intent_id === null) return { kind: 'wait' };
  }
  if (pending.request_hash !== input.requestHash) {
    markRenewalForReconciliation(ctx, order.id, input.attempt, now);
    return { kind: 'wait' };
  }
  if (pending.stripe_intent_id !== null) {
    return { kind: 'retrieve', intentId: pending.stripe_intent_id };
  }
  return { kind: 'charge', useReceipt: pending.receipt_email_enc !== null };
}

function markRenewalForReconciliation(
  ctx: CrmContext,
  orderId: string,
  attempt: number,
  now: number,
): void {
  ctx.db.run(
    `UPDATE stripe_renewal_attempts
     SET reconcile_at = COALESCE(reconcile_at, ?), receipt_email_enc = NULL
     WHERE order_id = ? AND attempt = ?`,
    now,
    orderId,
    attempt,
  );
  ctx.db.run(`UPDATE crm_orders SET next_charge_at = NULL WHERE id = ?`, orderId);
}

/**
 * Outcome of an automatic charge. A failure is recorded as a failed payment
 * (the subscription becomes past_due) and retried later; idempotent by the
 * intent id. `skipped`: nothing was charged (Stripe not connected), so the
 * attempt is not consumed and the charge is tried again the next day.
 */
export function chargeResult(
  ctx: CrmContext,
  input: {
    orderId: string;
    attempt: number;
    intentId: string | null;
    status: 'succeeded' | 'processing' | 'failed' | 'skipped' | 'reconcile';
    amountReceived: number;
    failureMessage: string | null;
    paymentMethod?: 'card' | 'paypal' | 'direct_debit' | 'other';
    paidAt?: string;
  },
): { recorded: boolean } {
  const order = getOrderRow(ctx, input.orderId);
  const now = ctx.now();
  if (
    (order.status === 'paid' || order.status === 'cancelled' || order.status === 'refunded') &&
    input.status !== 'succeeded'
  ) {
    ctx.db.run(`UPDATE crm_orders SET next_charge_at = NULL WHERE id = ?`, order.id);
    return { recorded: false };
  }
  if (input.status === 'skipped') {
    ctx.db.run(
      `UPDATE crm_orders SET next_charge_at = ? WHERE id = ?`,
      now + PROCESSING_RECHECK_MS,
      order.id,
    );
    return { recorded: false };
  }
  if (input.attempt <= order.auto_charge_attempts && input.status !== 'succeeded') {
    return { recorded: false };
  }
  if (input.intentId !== null) {
    // Keep the durable provider reference across restores even when the order state rolls back.
    // Once the intent is known, retries read it and no longer need the receipt address.
    ctx.db.run(
      `UPDATE stripe_renewal_attempts SET stripe_intent_id = ?, receipt_email_enc = NULL
       WHERE order_id = ? AND attempt = ? AND stripe_intent_id IS NULL`,
      input.intentId,
      order.id,
      input.attempt,
    );
  }
  if (input.status === 'reconcile') {
    markRenewalForReconciliation(ctx, order.id, input.attempt, now);
    return { recorded: false };
  }
  if (input.status === 'processing') {
    ctx.db.run(
      `UPDATE crm_orders SET next_charge_at = ? WHERE id = ?`,
      now + PROCESSING_RECHECK_MS,
      order.id,
    );
    return { recorded: false };
  }
  if (input.status === 'succeeded') {
    recordPayment(
      ctx,
      {
        orderId: order.id,
        data: {
          amount_minor: input.amountReceived,
          method: input.paymentMethod ?? 'card',
          status: 'succeeded',
          ...(input.intentId === null
            ? { idempotency_key: `renewal:${order.id}:${input.attempt}` }
            : { transaction_id: input.intentId }),
          ...(input.paidAt === undefined ? {} : { paid_at: input.paidAt }),
        },
      },
      { allowProviderOverpayment: true },
    );
    ctx.db.run(
      `UPDATE crm_orders SET auto_charge_attempts = ?, next_charge_at = NULL WHERE id = ?`,
      input.attempt,
      order.id,
    );
    return { recorded: true };
  }
  recordPayment(ctx, {
    orderId: order.id,
    data: {
      amount_minor: order.total_minor - order.paid_minor,
      method: 'card',
      status: 'failed',
      failure_reason: (input.failureMessage ?? 'card declined').slice(0, 500),
      ...(input.intentId === null ? {} : { transaction_id: input.intentId }),
    },
  });
  const delay = RETRY_DELAYS_MS[input.attempt - 1];
  ctx.db.run(
    `UPDATE crm_orders SET auto_charge_attempts = ?, next_charge_at = ? WHERE id = ?`,
    input.attempt,
    delay === undefined ? null : now + delay,
    order.id,
  );
  return { recorded: true };
}

// ------------------------------------------------------------------- webhooks

export type StripeEventInput =
  | {
      type: 'intent';
      intent: IntentFacts;
      metadata: Record<string, string>;
    }
  | {
      type: 'refund';
      refundId: string;
      paymentIntentId: string | null;
      currency?: string;
      amountMinor: number;
      status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
      reason: string | null;
      requestKey?: string | null;
    }
  | {
      type: 'refund_history';
      chargeId: string;
      paymentIntentId: string | null;
      currency: string;
      refunds: Array<{
        refundId: string;
        chargeId: string | null;
        paymentIntentId: string | null;
        currency: string;
        amountMinor: number;
        status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
        reason: string | null;
        requestKey: string | null;
      }>;
    };

/** A verified Stripe event, dispatched by the `amable_kind` metadata the intents carry. */
export function applyStripeEvent(ctx: CrmContext, input: StripeEventInput): { handled: boolean } {
  if (input.type === 'refund') return syncRefund(ctx, input);
  if (input.type === 'refund_history') return syncStripeRefundHistory(ctx, input);
  const { intent, metadata } = input;
  const succeeded = intent.status === 'succeeded';
  const failed = intent.status === 'requires_payment_method' || intent.status === 'canceled';
  switch (metadata['amable_kind']) {
    case 'checkout':
      settleCheckoutIntent(ctx, intent);
      return { handled: true };
    case 'offer': {
      const sessionId = metadata['amable_session'];
      const offerKey = metadata['amable_offer'];
      if (sessionId === undefined || offerKey === undefined || (!succeeded && !failed))
        return { handled: false };
      settleOfferCharge(ctx, {
        sessionId,
        offerKey,
        orderId: metadata['amable_order'] ?? null,
        intentId: intent.paymentIntentId ?? intent.intentId,
        status: succeeded ? 'succeeded' : 'failed',
        amountReceived: intent.amountReceived,
        message: intent.failureMessage,
        ...(intent.paymentMethod === undefined ? {} : { paymentMethod: intent.paymentMethod }),
        ...(intent.paidAt === undefined ? {} : { paidAt: intent.paidAt }),
      });
      return { handled: true };
    }
    case 'renewal': {
      const orderId = metadata['amable_order'];
      const attempt = Number(metadata['amable_attempt'] ?? '1');
      if (orderId === undefined || (!succeeded && !failed)) return { handled: false };
      chargeResult(ctx, {
        orderId,
        attempt: Number.isFinite(attempt) ? attempt : 1,
        intentId: intent.intentId,
        status: succeeded ? 'succeeded' : 'failed',
        amountReceived: intent.amountReceived,
        failureMessage: intent.failureMessage,
        ...(intent.paymentMethod === undefined ? {} : { paymentMethod: intent.paymentMethod }),
        ...(intent.paidAt === undefined ? {} : { paidAt: intent.paidAt }),
      });
      return { handled: true };
    }
    default:
      return { handled: false };
  }
}

function syncRefund(
  ctx: CrmContext,
  input: {
    refundId: string;
    paymentIntentId: string | null;
    currency?: string;
    amountMinor: number;
    status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
    reason: string | null;
    requestKey?: string | null;
  },
): { handled: boolean } {
  if (input.paymentIntentId === null) return { handled: input.status !== 'succeeded' };
  const { refund } = syncStripeRefund(ctx, {
    ...input,
    paymentIntentId: input.paymentIntentId,
    reason: input.reason ?? 'Refunded in Stripe',
    idempotencyKey: input.requestKey ?? null,
  });
  return {
    handled:
      refund !== null ||
      input.status !== 'succeeded' ||
      stripePayment(ctx, input.paymentIntentId) !== undefined,
  };
}

// -------------------------------------------------------------------- refunds

interface StripePaymentRow {
  id: string;
  order_id: string;
  amount_minor: number;
  refunded_minor: number;
  transaction_id: string;
  currency: string;
}

const STRIPE_REFUND_PREFIX = 'stripe:';

/** Payments settled by a Stripe PaymentIntent (checkouts, offers, renewals). */
const STRIPE_PAYMENT_SQL = `status = 'succeeded' AND transaction_id LIKE 'pi\\_%' ESCAPE '\\'`;

function stripePayment(ctx: CrmContext, intentId: string): StripePaymentRow | undefined {
  return ctx.db.all<StripePaymentRow>(
    `SELECT id, order_id, amount_minor, refunded_minor, transaction_id, currency FROM crm_payments
     WHERE transaction_id = ? AND ${STRIPE_PAYMENT_SQL}`,
    intentId,
  )[0];
}

/**
 * Records one Stripe refund only after Stripe reports it succeeded. Both the
 * CRM refund action and webhook use the Stripe refund ID as an idempotency key.
 */
export function syncStripeRefund(
  ctx: CrmContext,
  input: {
    refundId: string | null;
    paymentIntentId: string;
    currency?: string;
    chargeId?: string | null;
    cumulativeAmountMinor?: number;
    providerTotalAmountMinor?: number;
    amountMinor: number;
    status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
    reason: string | null;
    idempotencyKey?: string | null;
  },
): { refund: Refund | null } {
  const payment = stripePayment(ctx, input.paymentIntentId);
  if (payment === undefined) return { refund: null };
  if (
    input.currency !== undefined &&
    input.currency.toLowerCase() !== payment.currency.toLowerCase()
  ) {
    throw new CrmError('conflict', 'Stripe refund currency does not match the CRM payment');
  }
  if (input.status === 'succeeded' && input.amountMinor > 0 && input.refundId === null) {
    throw new CrmError('conflict', 'Stripe refund id is missing');
  }
  const transactionId = input.refundId === null ? null : `${STRIPE_REFUND_PREFIX}${input.refundId}`;
  const existing =
    transactionId === null
      ? undefined
      : ctx.db.all<{ id: string; order_id: string; payment_id: string; amount_minor: number }>(
          `SELECT id, order_id, payment_id, amount_minor FROM crm_refunds WHERE transaction_id = ?`,
          transactionId,
        )[0];
  if (
    existing !== undefined &&
    (existing.order_id !== payment.order_id ||
      existing.payment_id !== payment.id ||
      existing.amount_minor !== input.amountMinor)
  ) {
    throw new CrmError('conflict', 'Stripe refund id is already attached to another refund');
  }
  const legacyCumulative =
    input.status === 'succeeded' &&
    input.amountMinor > 0 &&
    input.chargeId &&
    input.cumulativeAmountMinor !== undefined
      ? stripeLegacyRefundMarkers(ctx, payment.id, input.chargeId)
      : null;
  if (legacyCumulative !== null && legacyCumulative.length > 0) {
    validateLegacyRefundMarkerAmounts(legacyCumulative);
    const lastLegacyCumulative = legacyCumulative.at(-1)?.cumulativeAmountMinor ?? 0;
    if (
      input.providerTotalAmountMinor === undefined ||
      input.providerTotalAmountMinor < lastLegacyCumulative
    ) {
      throw new CrmError(
        'conflict',
        'legacy Stripe refund marker exceeds the provider refund history',
      );
    }
    if (input.cumulativeAmountMinor! <= lastLegacyCumulative) {
      if (existing !== undefined) {
        throw new CrmError('conflict', 'Stripe refund transaction overlaps a legacy refund marker');
      }
      return { refund: null };
    }
    if (input.cumulativeAmountMinor! - input.amountMinor < lastLegacyCumulative) {
      throw new CrmError(
        'conflict',
        'legacy Stripe refund marker does not align with provider refund history',
      );
    }
  }
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    if (input.status === 'succeeded' && input.refundId === null) {
      throw new CrmError('conflict', 'Stripe refund id is missing');
    }
    const status =
      input.status === 'requires_action' || input.status === 'pending' ? 'pending' : input.status;
    const part = updateStripeRefundPart(ctx, {
      idempotencyKey: input.idempotencyKey,
      paymentId: payment.id,
      status,
      refundId: input.refundId,
      amountMinor: input.amountMinor,
    });
    if (status === 'succeeded' && part.refundId !== input.refundId) {
      throw new CrmError('conflict', 'Stripe refund id does not match the saved request');
    }
  }
  if (input.status === 'failed' && existing !== undefined && input.refundId !== null) {
    reconcileFattureInCloudStripeRefundFailure(ctx, {
      refundId: input.refundId,
      paymentId: payment.id,
      currency: input.currency ?? payment.currency,
      providerReason: input.reason,
    });
  }
  if (input.status !== 'succeeded' || input.amountMinor <= 0) return { refund: null };
  if (input.refundId === null) throw new CrmError('conflict', 'Stripe refund id is missing');
  if (existing !== undefined) return { refund: getRefund(ctx, { id: existing.id }) };
  return {
    refund: recordRefund(
      ctx,
      {
        orderId: payment.order_id,
        data: {
          payment_id: payment.id,
          amount_minor: input.amountMinor,
          ...(input.reason === null ? {} : { reason: input.reason }),
          transaction_id: transactionId,
        },
      },
      input.idempotencyKey === undefined || input.idempotencyKey === null
        ? undefined
        : {
            idempotencyKey: input.idempotencyKey,
            paymentId: payment.id,
            refundId: input.refundId,
          },
      'stripe',
    ),
  };
}

function stripeLegacyRefundMarkers(
  ctx: CrmContext,
  paymentId: string,
  chargeId: string,
): Array<{ cumulativeAmountMinor: number; amountMinor: number }> {
  const prefix = `${STRIPE_REFUND_PREFIX}${chargeId}:`;
  const legacy = ctx.db.all<{ transaction_id: string; amount_minor: number }>(
    `SELECT transaction_id, amount_minor FROM crm_refunds
     WHERE payment_id = ? AND transaction_id LIKE 'stripe:%'`,
    paymentId,
  );
  return legacy
    .filter((row) => row.transaction_id.startsWith(prefix))
    .map((row) => {
      const suffix = row.transaction_id.slice(prefix.length);
      if (!/^\d+$/.test(suffix)) {
        throw new CrmError('conflict', 'legacy Stripe refund marker is invalid');
      }
      const value = Number(suffix);
      if (!Number.isSafeInteger(value)) {
        throw new CrmError('conflict', 'legacy Stripe refund marker is invalid');
      }
      return { cumulativeAmountMinor: value, amountMinor: row.amount_minor };
    })
    .sort((a, b) => a.cumulativeAmountMinor - b.cumulativeAmountMinor);
}

function validateLegacyRefundMarkerAmounts(
  markers: readonly { cumulativeAmountMinor: number; amountMinor: number }[],
): void {
  let previousCumulative = 0;
  for (const marker of markers) {
    if (
      marker.cumulativeAmountMinor <= previousCumulative ||
      !Number.isSafeInteger(marker.amountMinor) ||
      marker.amountMinor !== marker.cumulativeAmountMinor - previousCumulative
    ) {
      throw new CrmError(
        'conflict',
        'legacy Stripe refund marker amount does not match its cumulative total',
      );
    }
    previousCumulative = marker.cumulativeAmountMinor;
  }
}

function syncStripeRefundHistory(
  ctx: CrmContext,
  input: {
    chargeId: string;
    paymentIntentId: string | null;
    currency: string;
    refunds: Array<{
      refundId: string;
      chargeId: string | null;
      paymentIntentId: string | null;
      currency: string;
      amountMinor: number;
      status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
      reason: string | null;
      requestKey: string | null;
    }>;
  },
): { handled: boolean } {
  const successful = input.refunds.filter((refund) => refund.status === 'succeeded');
  const seen = new Set<string>();
  let providerTotalAmountMinor = 0;
  const cumulativeAmountsMinor: number[] = [];
  for (const refund of input.refunds) {
    if (
      refund.refundId === '' ||
      seen.has(refund.refundId) ||
      refund.chargeId !== input.chargeId ||
      refund.paymentIntentId !== input.paymentIntentId ||
      refund.currency.toLowerCase() !== input.currency.toLowerCase() ||
      !Number.isSafeInteger(refund.amountMinor) ||
      refund.amountMinor <= 0
    ) {
      throw new CrmError('conflict', 'Stripe refund history is invalid');
    }
    seen.add(refund.refundId);
    if (refund.status === 'succeeded') {
      providerTotalAmountMinor += refund.amountMinor;
      if (!Number.isSafeInteger(providerTotalAmountMinor)) {
        throw new CrmError('conflict', 'Stripe refund history is invalid');
      }
      cumulativeAmountsMinor.push(providerTotalAmountMinor);
    }
  }
  if (input.refunds.length === 0) return { handled: true };
  if (input.paymentIntentId === null) return { handled: successful.length === 0 };
  if (successful.some((refund) => refund.paymentIntentId === null)) {
    throw new CrmError('conflict', 'Stripe refund history is invalid');
  }
  const payment = stripePayment(ctx, input.paymentIntentId);
  if (payment === undefined) return { handled: successful.length === 0 };
  if (input.currency.toLowerCase() !== payment.currency.toLowerCase()) {
    throw new CrmError('conflict', 'Stripe refund currency does not match the CRM payment');
  }
  const legacyMarkers = stripeLegacyRefundMarkers(ctx, payment.id, input.chargeId);
  validateLegacyRefundMarkerAmounts(legacyMarkers);
  const legacyCumulative = legacyMarkers.at(-1)?.cumulativeAmountMinor ?? null;
  if (
    legacyCumulative !== null &&
    (providerTotalAmountMinor < legacyCumulative ||
      legacyMarkers.some(
        (marker) => !cumulativeAmountsMinor.includes(marker.cumulativeAmountMinor),
      ))
  ) {
    throw new CrmError(
      'conflict',
      'legacy Stripe refund marker does not align with provider refund history',
    );
  }
  let cumulativeAmountMinor = 0;
  for (const refund of successful) {
    cumulativeAmountMinor += refund.amountMinor;
    syncStripeRefund(ctx, {
      refundId: refund.refundId,
      paymentIntentId: input.paymentIntentId,
      currency: input.currency,
      chargeId: input.chargeId,
      cumulativeAmountMinor,
      providerTotalAmountMinor,
      amountMinor: refund.amountMinor,
      status: refund.status,
      reason: refund.reason,
      idempotencyKey: refund.requestKey,
    });
  }
  for (const refund of input.refunds) {
    if (refund.status !== 'failed') continue;
    syncStripeRefund(ctx, {
      refundId: refund.refundId,
      paymentIntentId: input.paymentIntentId,
      currency: input.currency,
      amountMinor: refund.amountMinor,
      status: 'failed',
      reason: refund.reason,
      idempotencyKey: refund.requestKey,
    });
  }
  return { handled: true };
}

export interface StripeRefundPlan {
  orderNumber: string;
  currency: string;
  /** One Stripe refund per payment, newest payment first. */
  parts: StripeRefundPart[];
}

export interface StripeRefundPart {
  paymentId: string;
  paymentIntentId: string;
  amountMinor: number;
  refundedMinor: number;
  status: 'planned' | 'started' | 'pending' | 'succeeded' | 'failed' | 'canceled' | 'uncertain';
  refundId: string | null;
  startedAt: number | null;
}

const STRIPE_REFUND_REPLAY_WINDOW_MS = STRIPE_REPLAY_MS - 60 * 60_000;

function refundPartsFromJson(value: string): StripeRefundPart[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new CrmError('conflict', 'saved Stripe refund plan is invalid');
  }
  if (!Array.isArray(parsed)) throw new CrmError('conflict', 'saved Stripe refund plan is invalid');
  return parsed.map((raw) => {
    if (typeof raw !== 'object' || raw === null) {
      throw new CrmError('conflict', 'saved Stripe refund plan is invalid');
    }
    const part = raw as Record<string, unknown>;
    const states = [
      'planned',
      'started',
      'pending',
      'succeeded',
      'failed',
      'canceled',
      'uncertain',
    ] as const;
    const status = part['status'] ?? 'planned';
    if (
      typeof part['paymentId'] !== 'string' ||
      typeof part['paymentIntentId'] !== 'string' ||
      typeof part['amountMinor'] !== 'number' ||
      !Number.isSafeInteger(part['amountMinor']) ||
      part['amountMinor'] <= 0 ||
      typeof part['refundedMinor'] !== 'number' ||
      !Number.isSafeInteger(part['refundedMinor']) ||
      part['refundedMinor'] < 0 ||
      !states.includes(status as (typeof states)[number])
    ) {
      throw new CrmError('conflict', 'saved Stripe refund plan is invalid');
    }
    const refundId = part['refundId'] ?? null;
    const startedAt = part['startedAt'] ?? null;
    if (
      (refundId !== null && typeof refundId !== 'string') ||
      (startedAt !== null && typeof startedAt !== 'number')
    ) {
      throw new CrmError('conflict', 'saved Stripe refund plan is invalid');
    }
    return {
      paymentId: part['paymentId'],
      paymentIntentId: part['paymentIntentId'],
      amountMinor: part['amountMinor'],
      refundedMinor: part['refundedMinor'],
      status: status as StripeRefundPart['status'],
      refundId,
      startedAt,
    };
  });
}

function stripeRefundReservations(
  ctx: CrmContext,
  orderId: string,
  exclude?: { idempotencyKey: string; paymentId: string },
): { total: number; byPayment: Map<string, number> } {
  const reservations = ctx.db.all<{ idempotency_key: string; parts_json: string }>(
    `SELECT idempotency_key, parts_json FROM crm_stripe_refund_requests WHERE order_id = ?`,
    orderId,
  );
  const byPayment = new Map<string, number>();
  let total = 0;
  for (const reservation of reservations) {
    for (const part of refundPartsFromJson(reservation.parts_json)) {
      if (
        exclude?.idempotencyKey === reservation.idempotency_key &&
        exclude.paymentId === part.paymentId
      ) {
        continue;
      }
      if (
        part.status === 'planned' ||
        part.status === 'started' ||
        part.status === 'pending' ||
        part.status === 'uncertain'
      ) {
        total += part.amountMinor;
        byPayment.set(part.paymentId, (byPayment.get(part.paymentId) ?? 0) + part.amountMinor);
      } else if (part.status === 'succeeded') {
        if (part.refundId === null) {
          throw new CrmError('conflict', 'completed Stripe refund has no remote id');
        }
        const recorded = ctx.db.all<{ present: number }>(
          `SELECT 1 AS present FROM crm_refunds
           WHERE order_id = ? AND payment_id = ? AND transaction_id = ?`,
          orderId,
          part.paymentId,
          `${STRIPE_REFUND_PREFIX}${part.refundId}`,
        )[0];
        if (recorded === undefined) {
          // A workspace restore may roll back crm_refunds but keeps provider requests live.
          total += part.amountMinor;
          byPayment.set(part.paymentId, (byPayment.get(part.paymentId) ?? 0) + part.amountMinor);
        }
      }
    }
  }
  return { total, byPayment };
}

function updateStripeRefundPart(
  ctx: CrmContext,
  input: {
    idempotencyKey: string;
    paymentId: string;
    status: StripeRefundPart['status'];
    amountMinor?: number;
    refundId?: string | null;
    startedAt?: number | null;
  },
): StripeRefundPart {
  const saved = ctx.db.all<{ parts_json: string }>(
    `SELECT parts_json FROM crm_stripe_refund_requests WHERE idempotency_key = ?`,
    input.idempotencyKey,
  )[0];
  if (saved === undefined) throw new CrmError('not_found', 'Stripe refund request not found');
  const parts = refundPartsFromJson(saved.parts_json);
  const index = parts.findIndex((part) => part.paymentId === input.paymentId);
  const current = parts[index];
  if (current === undefined)
    throw new CrmError('conflict', 'Stripe refund payment is not in this request');
  if (
    (input.refundId !== undefined &&
      input.refundId !== null &&
      current.refundId !== null &&
      current.refundId !== input.refundId) ||
    (input.refundId === null && current.refundId !== null) ||
    (input.amountMinor !== undefined && input.amountMinor !== current.amountMinor)
  ) {
    throw new CrmError('conflict', 'Stripe refund does not match the saved request part');
  }
  if (current.status === 'succeeded') return current;
  if (current.status === 'failed' || current.status === 'canceled') {
    if (input.status !== 'succeeded') {
      for (const part of parts) {
        if (part.paymentId !== input.paymentId && part.status === 'planned')
          part.status = 'canceled';
      }
      ctx.db.run(
        `UPDATE crm_stripe_refund_requests SET parts_json = ? WHERE idempotency_key = ?`,
        JSON.stringify(parts),
        input.idempotencyKey,
      );
      return current;
    }
  }
  parts[index] = {
    ...current,
    status: input.status,
    ...(input.refundId === undefined ? {} : { refundId: input.refundId }),
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
  };
  if (input.status === 'failed' || input.status === 'canceled') {
    for (const part of parts) {
      if (part.paymentId !== input.paymentId && part.status === 'planned') {
        part.status = 'canceled';
      }
    }
  }
  ctx.db.run(
    `UPDATE crm_stripe_refund_requests SET parts_json = ? WHERE idempotency_key = ?`,
    JSON.stringify(parts),
    input.idempotencyKey,
  );
  return parts[index]!;
}

export function stripeRefundPartStart(
  ctx: CrmContext,
  input: { idempotencyKey: string; paymentId: string },
): {
  action: 'submit' | 'replay' | 'retrieve' | 'succeeded' | 'failed' | 'uncertain';
  part: StripeRefundPart;
} {
  const saved = ctx.db.all<{ parts_json: string }>(
    `SELECT parts_json FROM crm_stripe_refund_requests WHERE idempotency_key = ?`,
    input.idempotencyKey,
  )[0];
  if (saved === undefined) throw new CrmError('not_found', 'Stripe refund request not found');
  let part = refundPartsFromJson(saved.parts_json).find(
    (candidate) => candidate.paymentId === input.paymentId,
  );
  if (part === undefined)
    throw new CrmError('conflict', 'Stripe refund payment is not in this request');
  const firstSubmission = part.status === 'planned';
  if (part.status === 'planned') {
    part = updateStripeRefundPart(ctx, {
      ...input,
      status: 'started',
      startedAt: ctx.now(),
    });
  }
  if (
    part.status === 'started' &&
    part.startedAt !== null &&
    ctx.now() - part.startedAt >= STRIPE_REFUND_REPLAY_WINDOW_MS
  ) {
    part = updateStripeRefundPart(ctx, { ...input, status: 'uncertain' });
  }
  if (part.status === 'planned' || part.status === 'started') {
    const payment = stripePayment(ctx, part.paymentIntentId);
    if (payment === undefined || payment.id !== part.paymentId) {
      part = updateStripeRefundPart(ctx, {
        ...input,
        status: part.status === 'planned' ? 'canceled' : 'uncertain',
      });
    } else {
      const reservations = stripeRefundReservations(ctx, payment.order_id, input);
      const available =
        payment.amount_minor -
        payment.refunded_minor -
        (reservations.byPayment.get(payment.id) ?? 0);
      if (available < part.amountMinor) {
        part = updateStripeRefundPart(ctx, {
          ...input,
          status: part.status === 'planned' ? 'canceled' : 'uncertain',
        });
      }
    }
  }
  if (part.status === 'planned') return { action: 'submit', part };
  if (part.status === 'started') return { action: firstSubmission ? 'submit' : 'replay', part };
  if (part.status === 'pending') return { action: 'retrieve', part };
  if (part.status === 'succeeded') return { action: 'succeeded', part };
  if (part.status === 'failed' || part.status === 'canceled') return { action: 'failed', part };
  return { action: 'uncertain', part };
}

/**
 * Splits a CRM refund across the order's Stripe payments with the same rules
 * as `refunds.record` (whole refundable amount by default, or one payment).
 * Payments recorded by hand cannot be refunded on Stripe.
 */
export function stripeRefundPlan(
  ctx: CrmContext,
  input: {
    orderId: string;
    paymentId: string | null;
    amountMinor: number | null;
    expectedRefundableMinor?: number | null;
    idempotencyKey?: string | null;
    reason?: string | null;
  },
): StripeRefundPlan {
  const order = getOrderRow(ctx, input.orderId);
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    const saved = ctx.db.all<{
      order_id: string;
      payment_id: string | null;
      requested_amount_minor: number | null;
      expected_refundable_minor: number | null;
      reason: string | null;
      currency: string;
      parts_json: string;
    }>(
      `SELECT order_id, payment_id, requested_amount_minor, expected_refundable_minor,
              reason, currency, parts_json
       FROM crm_stripe_refund_requests WHERE idempotency_key = ?`,
      input.idempotencyKey,
    )[0];
    if (saved !== undefined) {
      if (
        saved.order_id !== order.id ||
        saved.payment_id !== input.paymentId ||
        saved.requested_amount_minor !== input.amountMinor ||
        saved.expected_refundable_minor !== (input.expectedRefundableMinor ?? null) ||
        saved.reason !== (input.reason ?? null)
      ) {
        throw new CrmError(
          'conflict',
          'this Stripe refund idempotency key is already used by another request',
        );
      }
      return {
        orderNumber: order.number,
        currency: saved.currency,
        parts: refundPartsFromJson(saved.parts_json),
      };
    }
  }
  const payments = ctx.db.all<StripePaymentRow>(
    `SELECT id, order_id, amount_minor, refunded_minor, transaction_id FROM crm_payments
     WHERE order_id = ? AND ${STRIPE_PAYMENT_SQL} AND amount_minor > refunded_minor ORDER BY paid_at DESC, id DESC`,
    order.id,
  );
  let targets = payments;
  if (input.paymentId !== null) {
    const payment = payments.find((p) => p.id === input.paymentId);
    if (payment === undefined) {
      throw invalid(
        'payment_id',
        'this payment was not made with Stripe or has nothing left to refund',
      );
    }
    targets = [payment];
  }
  const available = Math.min(
    order.paid_minor - order.refunded_minor,
    targets.reduce((sum, p) => sum + p.amount_minor - p.refunded_minor, 0),
  );
  if (
    input.expectedRefundableMinor !== undefined &&
    input.expectedRefundableMinor !== null &&
    input.expectedRefundableMinor !== order.paid_minor - order.refunded_minor
  ) {
    throw new CrmError('conflict', 'the refundable balance changed; review it and confirm again');
  }
  const reservations = stripeRefundReservations(ctx, order.id);
  if (available <= 0)
    throw new CrmError('conflict', `order ${order.number} has nothing to refund on Stripe`);
  const unreservedOrderBalance = Math.max(
    0,
    order.paid_minor - order.refunded_minor - reservations.total,
  );
  const unreservedTargetBalance = targets.reduce(
    (sum, payment) =>
      sum +
      Math.max(
        0,
        payment.amount_minor -
          payment.refunded_minor -
          (reservations.byPayment.get(payment.id) ?? 0),
      ),
    0,
  );
  const unreserved = Math.min(unreservedOrderBalance, unreservedTargetBalance);
  if (unreserved <= 0)
    throw new CrmError(
      'conflict',
      `order ${order.number} has nothing available to refund on Stripe`,
    );
  const amount = input.amountMinor ?? unreserved;
  if (amount > unreserved)
    throw invalid(
      'amount_minor',
      `amount exceeds the ${String(unreserved)} available after pending Stripe refunds`,
    );
  const parts: StripeRefundPlan['parts'] = [];
  let left = amount;
  for (const p of targets) {
    if (left === 0) break;
    const remaining = p.amount_minor - p.refunded_minor - (reservations.byPayment.get(p.id) ?? 0);
    const share = Math.min(left, Math.max(0, remaining));
    if (share <= 0) continue;
    parts.push({
      paymentId: p.id,
      paymentIntentId: p.transaction_id,
      amountMinor: share,
      refundedMinor: p.refunded_minor,
      status: 'planned',
      refundId: null,
      startedAt: null,
    });
    left -= share;
  }
  if (left > 0) throw new CrmError('conflict', 'Stripe refund reservations changed while planning');
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    ctx.db.run(
      `INSERT INTO crm_stripe_refund_requests
       (idempotency_key, order_id, payment_id, requested_amount_minor, expected_refundable_minor,
        reason, currency, parts_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.idempotencyKey,
      order.id,
      input.paymentId,
      input.amountMinor,
      input.expectedRefundableMinor ?? null,
      input.reason ?? null,
      order.currency,
      JSON.stringify(parts),
      ctx.now(),
    );
  }
  return { orderNumber: order.number, currency: order.currency, parts };
}
