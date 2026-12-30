import type {
  CreatePaymentInput,
  CreateRefundInput,
  ListPaymentsQuery,
  ListRefundsQuery,
  Page,
  Payment,
  Refund,
} from '@amable/api-types';
import type { CrmContext } from '../crm/context';
import { CrmError, invalid, notFound } from '../crm/errors';
import { emit } from '../crm/events';
import { decodeCursor, encodeCursor, parseIsoMs, toIso } from '../crm/util';
import { applyStatus } from './orders';
import { enqueueFattureInCloudCreditNotes, enqueueFattureInCloudInvoice } from './fattureincloud';
import { getOrderRow, orderFacts } from './rows';
import { isRenewalOrder, onSubscriptionPaymentFailed } from './sub-hooks';
import { recordFirstSalesPayment } from '../crm/sales-conversions';
import { onCheckoutOrderRefunded } from '../checkout/paid-hooks';

interface PaymentRow {
  id: string;
  order_id: string;
  contact_id: string;
  status: Payment['status'];
  method: Payment['method'];
  amount_minor: number;
  currency: string;
  refunded_minor: number;
  transaction_id: string | null;
  idempotency_key: string | null;
  idempotency_paid_at_provided: number;
  failure_reason: string | null;
  notes: string | null;
  paid_at: number;
  created_at: number;
}

interface RefundRow {
  id: string;
  order_id: string;
  payment_id: string | null;
  contact_id: string;
  amount_minor: number;
  currency: string;
  reason: string | null;
  transaction_id: string | null;
  idempotency_key: string | null;
  idempotency_requested_amount_minor: number | null;
  idempotency_requested_payment_id: string | null;
  idempotency_requested_reason: string | null;
  idempotency_expected_refundable_minor: number | null;
  idempotency_refunded_at_provided: number;
  refunded_at: number;
  created_at: number;
}

function paymentToApi(row: PaymentRow): Payment {
  return {
    id: row.id,
    order_id: row.order_id,
    contact_id: row.contact_id,
    status: row.status,
    method: row.method,
    amount_minor: row.amount_minor,
    currency: row.currency,
    refunded_minor: row.refunded_minor,
    transaction_id: row.transaction_id,
    failure_reason: row.failure_reason,
    notes: row.notes,
    paid_at: toIso(row.paid_at),
    created_at: toIso(row.created_at),
  };
}

function refundToApi(row: RefundRow): Refund {
  return {
    id: row.id,
    order_id: row.order_id,
    payment_id: row.payment_id,
    contact_id: row.contact_id,
    amount_minor: row.amount_minor,
    currency: row.currency,
    reason: row.reason,
    transaction_id: row.transaction_id,
    refunded_at: toIso(row.refunded_at),
    created_at: toIso(row.created_at),
  };
}

const ACTIVE_STRIPE_REFUND_PARTS = new Set(['planned', 'started', 'pending', 'uncertain']);

function stripeRefundReservations(
  ctx: CrmContext,
  orderId: string,
  exclude?: { idempotencyKey: string; paymentId: string; refundId: string },
): { total: number; byPayment: Map<string, number> } {
  const rows = ctx.db.all<{ idempotency_key: string; parts_json: string }>(
    `SELECT idempotency_key, parts_json FROM crm_stripe_refund_requests WHERE order_id = ?`,
    orderId,
  );
  const recordedStripeRefunds = new Set(
    ctx.db
      .all<{ transaction_id: string }>(
        `SELECT transaction_id FROM crm_refunds WHERE order_id = ? AND transaction_id LIKE 'stripe:%'`,
        orderId,
      )
      .map((row) => row.transaction_id),
  );
  const byPayment = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.parts_json) as unknown;
    } catch {
      throw new CrmError('conflict', 'saved Stripe refund reservations are invalid');
    }
    if (!Array.isArray(parsed)) {
      throw new CrmError('conflict', 'saved Stripe refund reservations are invalid');
    }
    for (const raw of parsed) {
      if (typeof raw !== 'object' || raw === null) {
        throw new CrmError('conflict', 'saved Stripe refund reservations are invalid');
      }
      const part = raw as Record<string, unknown>;
      const state = part['status'] ?? 'planned';
      const paymentId = part['paymentId'];
      const amountMinor = part['amountMinor'];
      const refundId = part['refundId'] ?? null;
      if (
        typeof state !== 'string' ||
        typeof paymentId !== 'string' ||
        typeof amountMinor !== 'number' ||
        !Number.isSafeInteger(amountMinor) ||
        amountMinor <= 0 ||
        (refundId !== null && typeof refundId !== 'string')
      ) {
        throw new CrmError('conflict', 'saved Stripe refund reservations are invalid');
      }
      if (
        state === 'succeeded' &&
        exclude !== undefined &&
        row.idempotency_key === exclude.idempotencyKey &&
        paymentId === exclude.paymentId &&
        refundId === exclude.refundId
      ) {
        continue;
      }
      const orphanedSuccess =
        state === 'succeeded' &&
        typeof refundId === 'string' &&
        !recordedStripeRefunds.has(`stripe:${refundId}`);
      if (!ACTIVE_STRIPE_REFUND_PARTS.has(state) && !orphanedSuccess) continue;
      if (state === 'succeeded' && typeof refundId !== 'string') {
        throw new CrmError('conflict', 'completed Stripe refund has no remote id');
      }
      total += amountMinor;
      byPayment.set(paymentId, (byPayment.get(paymentId) ?? 0) + amountMinor);
    }
  }
  return { total, byPayment };
}

function getPaymentRow(ctx: CrmContext, id: string): PaymentRow {
  const row = ctx.db.all<PaymentRow>(`SELECT * FROM crm_payments WHERE id = ?`, id)[0];
  if (row === undefined) throw notFound('payment', id);
  return row;
}

export function getPayment(ctx: CrmContext, input: { id: string }): Payment {
  return paymentToApi(getPaymentRow(ctx, input.id));
}

export function getRefund(ctx: CrmContext, input: { id: string }): Refund {
  const row = ctx.db.all<RefundRow>(`SELECT * FROM crm_refunds WHERE id = ?`, input.id)[0];
  if (row === undefined) throw notFound('refund', input.id);
  return refundToApi(row);
}

/**
 * Records a payment (manual or API — there is no gateway). Idempotent by
 * `transaction_id` and `idempotency_key`: the same request returns the first
 * payment without side effects; a key reused with different data is a 409.
 * Manual succeeded payments cannot exceed the open balance. Trusted provider
 * settlements can preserve an overpayment exactly; failed ones move no money.
 */
export function recordPayment(
  ctx: CrmContext,
  input: { orderId: string; data: CreatePaymentInput },
  options: { allowProviderOverpayment?: boolean } = {},
): Payment {
  const order = getOrderRow(ctx, input.orderId);
  const d = input.data;
  const status = d.status ?? 'succeeded';
  const transactionId = d.transaction_id ?? null;
  const idempotencyKey = d.idempotency_key ?? null;
  const paidAt = d.paid_at === undefined ? null : parseIsoMs(d.paid_at, 'paid_at');
  const paidAtProvided = d.paid_at !== undefined;

  if (idempotencyKey !== null) {
    const existing = ctx.db.all<PaymentRow>(
      `SELECT * FROM crm_payments WHERE idempotency_key = ?`,
      idempotencyKey,
    )[0];
    if (existing !== undefined) {
      const matches =
        existing.order_id === order.id &&
        existing.amount_minor === d.amount_minor &&
        existing.status === status &&
        existing.method === d.method &&
        existing.currency === order.currency &&
        existing.transaction_id === transactionId &&
        existing.notes === (d.notes ?? null) &&
        existing.failure_reason === (status === 'failed' ? (d.failure_reason ?? null) : null) &&
        existing.idempotency_paid_at_provided === Number(paidAtProvided) &&
        (!paidAtProvided || existing.paid_at === paidAt);
      if (matches) return paymentToApi(existing);
      throw new CrmError(
        'conflict',
        `idempotency key ${idempotencyKey} is already used by another payment request`,
      );
    }
  }

  if (transactionId !== null) {
    const existing = ctx.db.all<PaymentRow>(
      `SELECT * FROM crm_payments WHERE transaction_id = ?`,
      transactionId,
    )[0];
    if (existing !== undefined) {
      if (
        existing.order_id === order.id &&
        existing.amount_minor === d.amount_minor &&
        existing.status === status &&
        existing.method === d.method &&
        (idempotencyKey === null || existing.idempotency_key === idempotencyKey)
      ) {
        return paymentToApi(existing);
      }
      throw new CrmError(
        'conflict',
        `transaction ${transactionId} is already recorded on another payment`,
      );
    }
  }
  const billingEnabled =
    ctx.db.all(`SELECT 1 FROM crm_fic_order_profiles WHERE order_id = ?`, order.id).length > 0;
  if (
    billingEnabled &&
    status === 'succeeded' &&
    transactionId === null &&
    idempotencyKey === null
  ) {
    throw invalid(
      'idempotency_key',
      'a stable idempotency key is required for Fatture in Cloud payments',
    );
  }
  if (order.status === 'draft')
    throw new CrmError('conflict', `order ${order.number} is a draft; finalize it first`);
  if (order.status === 'cancelled' || order.status === 'refunded') {
    throw new CrmError('conflict', `order ${order.number} is ${order.status}`);
  }
  const balance = order.total_minor - order.paid_minor;
  if (status === 'succeeded') {
    if (balance <= 0 && options.allowProviderOverpayment !== true) {
      throw new CrmError('conflict', `order ${order.number} is already paid`);
    }
    if (d.amount_minor > balance && options.allowProviderOverpayment !== true) {
      throw invalid('amount_minor', `amount exceeds the open balance of ${balance}`);
    }
    if (billingEnabled && d.method === 'bank_transfer' && d.paid_at === undefined) {
      throw invalid('paid_at', 'the bank transfer date is required for Fatture in Cloud billing');
    }
  }
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_payments (id, order_id, contact_id, status, method, amount_minor, currency, refunded_minor,
       transaction_id, idempotency_key, idempotency_paid_at_provided, failure_reason, notes, paid_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    order.id,
    order.contact_id,
    status,
    d.method,
    d.amount_minor,
    order.currency,
    transactionId,
    idempotencyKey,
    Number(paidAtProvided),
    status === 'failed' ? (d.failure_reason ?? null) : null,
    d.notes ?? null,
    paidAt ?? now,
    ctx.actor.id,
    now,
  );
  const facts = orderFacts(ctx, order);
  const money = {
    contactId: order.contact_id,
    amountMinor: d.amount_minor,
    currency: order.currency,
    visitorId: order.analytics_visitor_id,
    paymentId: id,
    orderId: order.id,
    method: d.method,
    transactionId,
    subscriptionId: facts.subscriptionId,
  };
  if (status === 'failed') {
    emit(ctx, 'payment.failed', money, { number: order.number });
    onSubscriptionPaymentFailed(ctx, order);
    return getPayment(ctx, { id });
  }
  ctx.db.run(
    `UPDATE crm_orders SET paid_minor = paid_minor + ?, updated_at = ? WHERE id = ?`,
    d.amount_minor,
    now,
    order.id,
  );
  enqueueFattureInCloudInvoice(ctx, {
    orderId: order.id,
    paymentId: id,
    amountMinor: d.amount_minor,
    currency: order.currency,
  });
  emit(
    ctx,
    'payment.recorded',
    { ...money, renewal: isRenewalOrder(ctx, order) },
    {
      number: order.number,
    },
  );
  applyStatus(ctx, order.id);
  if (order.contact_id !== null) {
    recordFirstSalesPayment(ctx, {
      contactId: order.contact_id,
      paymentId: id,
      orderId: order.id,
      amountMinor: d.amount_minor,
      currency: order.currency,
      paidAt: d.paid_at === undefined ? now : parseIsoMs(d.paid_at, 'paid_at'),
    });
  }
  return getPayment(ctx, { id });
}

/**
 * Records a full or partial refund (default: everything still refundable).
 * Against a payment it is bounded by that payment's unrefunded amount;
 * otherwise it is spread over the order's payments, newest first. Idempotent
 * by `transaction_id` or `idempotency_key` like payments.
 */
export function recordRefund(
  ctx: CrmContext,
  input: { orderId: string; data: CreateRefundInput },
  stripeReservation?: { idempotencyKey: string; paymentId: string; refundId: string },
  source: 'manual' | 'stripe' = 'manual',
): Refund {
  const order = getOrderRow(ctx, input.orderId);
  const d = input.data;
  const transactionId = d.transaction_id ?? null;
  const idempotencyKey = d.idempotency_key ?? null;
  const refundedAt = d.refunded_at === undefined ? null : parseIsoMs(d.refunded_at, 'refunded_at');
  const refundedAtProvided = d.refunded_at !== undefined;

  if (idempotencyKey !== null) {
    const existing = ctx.db.all<RefundRow>(
      `SELECT * FROM crm_refunds WHERE idempotency_key = ?`,
      idempotencyKey,
    )[0];
    if (existing !== undefined) {
      const matches =
        existing.order_id === order.id &&
        existing.idempotency_requested_amount_minor === (d.amount_minor ?? null) &&
        existing.idempotency_requested_payment_id === (d.payment_id ?? null) &&
        existing.idempotency_requested_reason === (d.reason ?? null) &&
        existing.idempotency_expected_refundable_minor === (d.expected_refundable_minor ?? null) &&
        existing.transaction_id === transactionId &&
        existing.idempotency_refunded_at_provided === Number(refundedAtProvided) &&
        (!refundedAtProvided || existing.refunded_at === refundedAt);
      if (matches) return refundToApi(existing);
      throw new CrmError(
        'conflict',
        `idempotency key ${idempotencyKey} is already used by another refund request`,
      );
    }
  }

  if (transactionId !== null) {
    const existing = ctx.db.all<RefundRow>(
      `SELECT * FROM crm_refunds WHERE transaction_id = ?`,
      transactionId,
    )[0];
    if (existing !== undefined) {
      if (
        existing.order_id === order.id &&
        (d.amount_minor === undefined || existing.amount_minor === d.amount_minor) &&
        (idempotencyKey === null || existing.idempotency_key === idempotencyKey)
      ) {
        return refundToApi(existing);
      }
      throw new CrmError(
        'conflict',
        `transaction ${transactionId} is already recorded on another refund`,
      );
    }
  }
  const billingEnabled =
    ctx.db.all(`SELECT 1 FROM crm_fic_order_profiles WHERE order_id = ?`, order.id).length > 0;
  if (billingEnabled && transactionId === null && idempotencyKey === null) {
    throw invalid(
      'idempotency_key',
      'a stable idempotency key is required for Fatture in Cloud refunds',
    );
  }
  const refundable = order.paid_minor - order.refunded_minor;
  const reservations = stripeRefundReservations(ctx, order.id, stripeReservation);
  const unreservedOrderBalance = Math.max(0, refundable - reservations.total);
  if (d.expected_refundable_minor !== undefined && d.expected_refundable_minor !== refundable) {
    throw new CrmError('conflict', 'the refundable balance changed; review it and confirm again');
  }
  if (unreservedOrderBalance <= 0)
    throw new CrmError('conflict', `order ${order.number} has nothing to refund`);
  const allPayments = ctx.db.all<PaymentRow>(
    `SELECT * FROM crm_payments WHERE order_id = ? AND status = 'succeeded' AND amount_minor > refunded_minor
     ORDER BY paid_at DESC, id DESC`,
    order.id,
  );
  const isStripePayment = (payment: PaymentRow) =>
    payment.transaction_id?.startsWith('pi_') ?? false;
  let targets =
    billingEnabled && source === 'manual'
      ? allPayments.filter((payment) => !isStripePayment(payment))
      : allPayments;
  let limit = unreservedOrderBalance;
  if (d.payment_id !== undefined && d.payment_id !== null) {
    const payment = allPayments.find((p) => p.id === d.payment_id);
    if (payment === undefined) {
      throw invalid('payment_id', `payment ${d.payment_id} has nothing refundable on this order`);
    }
    if (billingEnabled && source === 'manual' && isStripePayment(payment)) {
      throw new CrmError('conflict', 'Stripe payments must be refunded through Stripe');
    }
    targets = [payment];
    limit = Math.min(
      unreservedOrderBalance,
      payment.amount_minor - payment.refunded_minor - (reservations.byPayment.get(payment.id) ?? 0),
    );
  } else {
    limit = Math.min(
      unreservedOrderBalance,
      targets.reduce(
        (sum, payment) =>
          sum +
          Math.max(
            0,
            payment.amount_minor -
              payment.refunded_minor -
              (reservations.byPayment.get(payment.id) ?? 0),
          ),
        0,
      ),
    );
  }
  if (limit <= 0)
    throw new CrmError('conflict', `order ${order.number} has nothing unreserved to refund`);
  const amount = d.amount_minor ?? limit;
  if (amount > limit) throw invalid('amount_minor', `amount exceeds the refundable ${limit}`);

  let left = amount;
  const allocations: Array<{ paymentId: string; amountMinor: number }> = [];
  for (const payment of targets) {
    if (left === 0) break;
    const remaining =
      payment.amount_minor - payment.refunded_minor - (reservations.byPayment.get(payment.id) ?? 0);
    const share = Math.min(left, Math.max(0, remaining));
    if (share <= 0) continue;
    ctx.db.run(
      `UPDATE crm_payments SET refunded_minor = refunded_minor + ? WHERE id = ?`,
      share,
      payment.id,
    );
    allocations.push({ paymentId: payment.id, amountMinor: share });
    left -= share;
  }
  if (left > 0)
    throw new CrmError('conflict', 'Stripe refund reservations changed while recording refund');
  const id = ctx.newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_refunds (id, order_id, payment_id, contact_id, amount_minor, currency, reason, transaction_id,
       idempotency_key, idempotency_requested_amount_minor, idempotency_requested_payment_id,
       idempotency_requested_reason, idempotency_expected_refundable_minor,
       idempotency_refunded_at_provided, refunded_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    order.id,
    d.payment_id ?? null,
    order.contact_id,
    amount,
    order.currency,
    d.reason ?? null,
    transactionId,
    idempotencyKey,
    d.amount_minor ?? null,
    d.payment_id ?? null,
    d.reason ?? null,
    d.expected_refundable_minor ?? null,
    Number(refundedAtProvided),
    refundedAt ?? now,
    ctx.actor.id,
    now,
  );
  enqueueFattureInCloudCreditNotes(ctx, { refundId: id, orderId: order.id, allocations });
  ctx.db.run(
    `UPDATE crm_orders SET refunded_minor = refunded_minor + ?, updated_at = ? WHERE id = ?`,
    amount,
    now,
    order.id,
  );
  emit(
    ctx,
    'refund.recorded',
    {
      contactId: order.contact_id,
      amountMinor: amount,
      currency: order.currency,
      visitorId: order.analytics_visitor_id,
      refundId: id,
      orderId: order.id,
      paymentId: d.payment_id ?? null,
      transactionId,
      full: refundable - amount === 0,
    },
    { number: order.number },
  );
  onCheckoutOrderRefunded(ctx, applyStatus(ctx, order.id));
  return getRefund(ctx, { id });
}

export function listPayments(ctx: CrmContext, input: ListPaymentsQuery): Page<Payment> {
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const at = cursor === null ? null : Number(cursor.v);
  const from = input.from === undefined ? null : parseIsoMs(input.from, 'from');
  const to = input.to === undefined ? null : parseIsoMs(input.to, 'to');
  const rows = ctx.db.all<PaymentRow>(
    `SELECT * FROM crm_payments WHERE (? IS NULL OR order_id = ?) AND (? IS NULL OR contact_id = ?)
       AND (? IS NULL OR status = ?) AND (? IS NULL OR paid_at >= ?) AND (? IS NULL OR paid_at < ?)
       AND (? IS NULL OR paid_at < ? OR (paid_at = ? AND id < ?))
     ORDER BY paid_at DESC, id DESC LIMIT ?`,
    input.order_id ?? null,
    input.order_id ?? null,
    input.contact_id ?? null,
    input.contact_id ?? null,
    input.status ?? null,
    input.status ?? null,
    from,
    from,
    to,
    to,
    at,
    at,
    at,
    cursor?.id ?? null,
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    data: page.map(paymentToApi),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.paid_at, id: last.id })
        : null,
  };
}

export function listRefunds(ctx: CrmContext, input: ListRefundsQuery): Page<Refund> {
  const before = input.cursor === undefined ? null : decodeCursor(input.cursor).id;
  const rows = ctx.db.all<RefundRow>(
    `SELECT * FROM crm_refunds WHERE (? IS NULL OR order_id = ?) AND (? IS NULL OR contact_id = ?)
       AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
    input.order_id ?? null,
    input.order_id ?? null,
    input.contact_id ?? null,
    input.contact_id ?? null,
    before,
    before,
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    data: page.map(refundToApi),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: null, id: last.id })
        : null,
  };
}
