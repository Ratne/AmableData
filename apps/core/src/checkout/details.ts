import type { OrderAnswer, OrderCheckoutDetails } from '@amable/api-types';
import {
  CHECKOUT_STRINGS,
  type CheckoutDefinition,
  type CheckoutLocale,
  type PurchaseAnswer,
  type PurchaseSummary,
} from '@amable/checkout';
import { displayValue, type FormField, type SubmissionValues } from '@amable/forms';
import { classifySubmissionFields } from '../forms/forms';
import { resolveLocale } from '@amable/i18n/locale';
import type { CrmContext } from '../crm/context';
import { CrmError } from '../crm/errors';
import { getOrderRow, itemsOf, type OrderRow } from '../commerce/rows';
import { orderDetailsOf } from '../commerce/serialize';
import { bankTransferDetails } from './bank-transfer';
import type { Cart, ResolvedCatalog } from './pricing';
import { DAY_MS } from './seats';
import { sessionById, type SessionRow } from './sessions';

/** The thank-you page can show the purchase for this long. */
const SUMMARY_TTL_MS = 30 * DAY_MS;

function answersOf(
  ctx: CrmContext,
  fields: FormField[],
  values: SubmissionValues,
  locale: CheckoutLocale,
): OrderAnswer[] {
  // Also what is saved in a sensitive custom field of the contact.
  const sensitive = new Set(classifySubmissionFields(ctx, fields).sensitive);
  return fields.flatMap((field) => {
    const value = values[field.key];
    if (value === undefined || value === null) return [];
    return {
      key: field.key,
      kind: field.kind,
      label: field.label !== '' ? field.label : field.key,
      value: value === true ? CHECKOUT_STRINGS[locale].yes : displayValue(field, value),
      sensitive: sensitive.has(field.key),
    };
  });
}

/** Answers and participants kept on the order: later edits of the checkout do not change them. */
export function checkoutDetails(
  ctx: CrmContext,
  d: CheckoutDefinition,
  built: { cart: Pick<Cart, 'items'>; catalog: ResolvedCatalog },
  values: SubmissionValues,
  people: ReadonlyArray<{ itemId: string; values: SubmissionValues }>,
  locale: CheckoutLocale,
): OrderCheckoutDetails | null {
  const answers = answersOf(ctx, d.fields, values, locale);
  if (answers.length === 0 && people.length === 0) return null;
  return {
    answers,
    participants_title: d.participants.title,
    participants: people.map((person) => ({
      item: built.catalog.items.find((i) => i.id === person.itemId)?.name ?? '',
      answers: answersOf(ctx, d.participants.fields, person.values, locale),
    })),
  };
}

const PRIVATE_KINDS: ReadonlySet<string> = new Set(['hidden', 'consent']);
const CONTACT_KINDS: ReadonlySet<string> = new Set(['email', 'phone']);

/** What leaves the CRM for the buyer: no sensitive answers, tracking values or consents. */
export function shareableAnswers(
  answers: readonly OrderAnswer[],
  contacts: boolean,
): PurchaseAnswer[] {
  return answers
    .filter(
      (a) => !a.sensitive && !PRIVATE_KINDS.has(a.kind) && (contacts || !CONTACT_KINDS.has(a.kind)),
    )
    .map((a) => ({ label: a.label, value: a.value }));
}

/** Items of some orders, the price tiers of one product together. */
export function purchasedItems(
  ctx: CrmContext,
  orderIds: readonly string[],
): Array<{ name: string; quantity: number }> {
  const out = new Map<string, { name: string; quantity: number }>();
  for (const item of orderIds.flatMap((id) => itemsOf(ctx, id))) {
    const key = `${item.product_id ?? ''}\n${item.name}`;
    const entry = out.get(key);
    if (entry === undefined) out.set(key, { name: item.name, quantity: item.quantity });
    else entry.quantity += item.quantity;
  }
  return [...out.values()];
}

/** The main order of a purchase and the offers accepted after it. */
export function purchaseOrders(ctx: CrmContext, session: SessionRow): OrderRow[] {
  if (session.order_id === null) return [];
  const offers = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_orders WHERE checkout_session_id = ? AND parent_order_id IS NOT NULL AND deleted_at IS NULL
       AND status NOT IN ('draft', 'cancelled', 'refunded') ORDER BY created_at, id`,
    session.id,
  );
  const main = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_orders WHERE id = ? AND deleted_at IS NULL`,
    session.order_id,
  );
  return [...main, ...offers].map((row) => getOrderRow(ctx, row.id));
}

function statusOf(order: OrderRow, session: SessionRow): PurchaseSummary['status'] {
  switch (order.status) {
    case 'paid':
    case 'refunded':
    case 'cancelled':
      return order.status;
    case 'draft':
      return 'processing';
    default:
      return session.payment_method === 'bank_transfer' ? 'pending' : 'processing';
  }
}

export function completionSummary(ctx: CrmContext, session: SessionRow): PurchaseSummary | null {
  const orders = purchaseOrders(ctx, session);
  const main = orders[0];
  if (main === undefined) return null;
  const details = orderDetailsOf(main);
  const status = statusOf(main, session);
  return {
    locale: resolveLocale(session.locale),
    status,
    order_number: main.number,
    currency: main.currency,
    total_minor: orders.reduce((sum, order) => sum + order.total_minor, 0),
    items: purchasedItems(
      ctx,
      orders.map((o) => o.id),
    ),
    answers: shareableAnswers(details?.answers ?? [], false),
    participants_title: details?.participants_title ?? '',
    participants: (details?.participants ?? []).map((person) => ({
      item: person.item,
      answers: shareableAnswers(person.answers, false),
    })),
    bank_transfer: status === 'pending' ? bankTransferDetails(ctx, session) : null,
  };
}

/** Purchase of the thank-you page, read with its own token (the session token never leaves the checkout). */
export function purchaseSummary(ctx: CrmContext, input: { summaryHash: string }): PurchaseSummary {
  const row = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_checkout_sessions WHERE summary_hash = ? AND status <> 'expired' AND created_at > ?`,
    input.summaryHash,
    ctx.now() - SUMMARY_TTL_MS,
  )[0];
  const session = row === undefined ? null : sessionById(ctx, row.id);
  const summary =
    session === null || session.status === 'open' ? null : completionSummary(ctx, session);
  if (summary === null) throw new CrmError('not_found', 'purchase not found');
  return summary;
}

/** Texts of an order for automation emails (sensitive answers left out). */
export function orderTexts(
  ctx: CrmContext,
  input: { orderId: string },
): { orderItems: string; orderAnswers: string; orderParticipants: string } {
  const order = ctx.db.all<OrderRow>(
    `SELECT * FROM crm_orders WHERE id = ? AND deleted_at IS NULL`,
    input.orderId,
  )[0];
  if (order === undefined) return { orderItems: '', orderAnswers: '', orderParticipants: '' };
  const details = orderDetailsOf(order);
  const line = (answers: readonly OrderAnswer[], separator: string): string =>
    shareableAnswers(answers, true)
      .map((a) => `${a.label}: ${a.value}`)
      .join(separator);
  // Three texts in the 64 KB an automation keeps of an event, whatever the alphabet.
  const cap = (text: string): string => text.slice(0, 5000);
  return {
    orderItems: cap(
      purchasedItems(ctx, [order.id])
        .map((i) => `${String(i.quantity)} × ${i.name}`)
        .join('\n'),
    ),
    orderAnswers: cap(line(details?.answers ?? [], '\n')),
    orderParticipants: cap(
      (details?.participants ?? [])
        .map((p, i) => `${String(i + 1)}. ${line(p.answers, ', ')}`)
        .join('\n'),
    ),
  };
}
