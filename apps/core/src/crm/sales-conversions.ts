import type { CrmContext } from './context';
import { emit } from './events';

interface FirstPaymentRow {
  payment_id: string;
  paid_at: number;
}

interface Attribution {
  sellerId: string | null;
  groupId: string | null;
}

/** Record first conversion for the canonical contact after a positive confirmed payment. */
export function recordFirstSalesPayment(
  ctx: CrmContext,
  input: {
    contactId: string;
    paymentId: string;
    orderId: string;
    amountMinor: number;
    currency: string;
    paidAt: number;
  },
): void {
  if (input.amountMinor <= 0) return;
  const canonicalContactId = canonicalId(ctx, input.contactId);
  if (canonicalContactId === null) return;
  const attribution = ownerAt(ctx, input.contactId, canonicalContactId, input.paidAt);
  const existing = ctx.db.all<FirstPaymentRow>(
    `SELECT payment_id, paid_at FROM crm_sales_first_payments WHERE contact_id = ?`,
    canonicalContactId,
  )[0];
  if (existing === undefined) {
    ctx.db.run(
      `INSERT OR IGNORE INTO crm_sales_first_payments
        (contact_id, payment_id, order_id, amount_minor, currency, paid_at, seller_id, group_id, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      canonicalContactId,
      input.paymentId,
      input.orderId,
      input.amountMinor,
      input.currency,
      input.paidAt,
      attribution.sellerId,
      attribution.groupId,
      ctx.now(),
    );
    const saved = ctx.db.all<FirstPaymentRow>(
      `SELECT payment_id, paid_at FROM crm_sales_first_payments WHERE contact_id = ?`,
      canonicalContactId,
    )[0];
    if (saved?.payment_id === input.paymentId) {
      emit(ctx, 'sales.customer.converted', {
        contactId: canonicalContactId,
        paymentId: input.paymentId,
        orderId: input.orderId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        paidAt: input.paidAt,
        sellerId: attribution.sellerId,
        groupId: attribution.groupId,
      });
    }
    return;
  }
  if (input.paidAt >= existing.paid_at) return;

  ctx.db.run(
    `UPDATE crm_sales_first_payments
        SET payment_id = ?, order_id = ?, amount_minor = ?, currency = ?, paid_at = ?,
            seller_id = ?, group_id = ?, recorded_at = ?
      WHERE contact_id = ? AND paid_at = ?`,
    input.paymentId,
    input.orderId,
    input.amountMinor,
    input.currency,
    input.paidAt,
    attribution.sellerId,
    attribution.groupId,
    ctx.now(),
    canonicalContactId,
    existing.paid_at,
  );
  emit(ctx, 'sales.customer.conversion_corrected', {
    contactId: canonicalContactId,
    previousPaymentId: existing.payment_id,
    paymentId: input.paymentId,
    paidAt: input.paidAt,
    sellerId: attribution.sellerId,
    groupId: attribution.groupId,
  });
}

function canonicalId(ctx: CrmContext, initialId: string): string | null {
  let id = initialId;
  const seen = new Set<string>();
  for (let depth = 0; depth < 10; depth += 1) {
    if (seen.has(id)) return null;
    seen.add(id);
    const row = ctx.db.all<{ merged_into_id: string | null }>(
      `SELECT merged_into_id FROM crm_contacts WHERE id = ?`,
      id,
    )[0];
    if (row === undefined) return null;
    if (row.merged_into_id === null) return id;
    id = row.merged_into_id;
  }
  return null;
}

function ownerAt(
  ctx: CrmContext,
  sourceContactId: string,
  canonicalContactId: string,
  paidAt: number,
): Attribution {
  const history = ctx.db.all<{ user_id: string; group_id: string | null }>(
    `SELECT user_id, group_id FROM crm_sales_assignment_history
      WHERE contact_id = ? AND started_at <= ? AND (ended_at IS NULL OR ended_at > ?)
      ORDER BY started_at DESC, id DESC LIMIT 1`,
    sourceContactId,
    paidAt,
    paidAt,
  )[0];
  if (history !== undefined) return { sellerId: history.user_id, groupId: history.group_id };
  const owner =
    ctx.db.all<{ owner_id: string | null }>(
      `SELECT owner_id FROM crm_contacts WHERE id = ?`,
      canonicalContactId,
    )[0]?.owner_id ?? null;
  return { sellerId: owner, groupId: null };
}
