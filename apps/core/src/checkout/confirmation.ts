import { CHECKOUT_STRINGS, fill, formatMoney } from '@amable/checkout';
import type { EmailSendRequest } from '@amable/core';
import { resolveLocale } from '@amable/i18n/locale';
import { textToDoc } from '../booking/messages';
import type { CrmContext } from '../crm/context';
import { readOutboundHold } from '../crm/outbound-hold';
import { inlineEmailTooLarge } from '../email/inline-limit';
import { getOrderRow } from '../commerce/rows';
import { orderDetailsOf } from '../commerce/serialize';
import { checkoutDefinitionById } from './checkouts';
import { purchasedItems, purchaseOrders, shareableAnswers } from './details';
import { sessionById, type SessionRow } from './sessions';

/** Without an answer on the offer page, the confirmation goes out this long after the last action. */
const IDLE_MS = 15 * 60_000;
const RETRY_MS = 60_000;

/**
 * Confirmation email of a paid purchase (`settings.confirmation_email`): one
 * per purchase, at the end of the offer chain or after `IDLE_MS`. A bank
 * transfer purchase gets it once the transfer is recorded.
 */
export function scheduleConfirmation(
  ctx: CrmContext,
  sessionId: string,
  when: 'now' | 'idle',
): void {
  const session = ctx.db.all<SessionRow>(
    `SELECT * FROM crm_checkout_sessions WHERE id = ?`,
    sessionId,
  )[0];
  if (session === undefined || session.tenant_id === null || session.order_id === null) return;
  if (session.confirmation_sent_at !== null) return;
  if (
    session.payment_method === 'bank_transfer' &&
    getOrderRow(ctx, session.order_id).status !== 'paid'
  )
    return;
  const d = checkoutDefinitionById(ctx, session.checkout_id);
  if (d?.settings.confirmation_email.enabled !== true) return;
  const now = ctx.now();
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET confirmation_due_at = ? WHERE id = ?`,
    when === 'now' ? now : now + IDLE_MS,
    session.id,
  );
}

/** Buyer answers must not open Liquid tags. */
const inert = (value: string): string => value.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

function confirmationEmail(ctx: CrmContext, session: SessionRow): EmailSendRequest | null {
  const orders = purchaseOrders(ctx, session);
  const main = orders[0];
  if (
    main === undefined ||
    main.status !== 'paid' ||
    session.contact_id === null ||
    session.tenant_id === null
  )
    return null;
  const locale = resolveLocale(session.locale);
  const s = CHECKOUT_STRINGS[locale];
  const { subject = '', intro = '' } =
    checkoutDefinitionById(ctx, session.checkout_id)?.settings.confirmation_email ?? {};
  const reference = orders.map((o) => o.number).join(', ');
  const details = orderDetailsOf(main);
  const total = orders.reduce((sum, order) => sum + order.total_minor, 0);
  const list = (answers: ReturnType<typeof shareableAnswers>): string[] =>
    answers.map((a) => `${inert(a.label)}: ${inert(a.value)}`);
  const title = details?.participants_title ?? '';
  const blocks = [
    intro !== '' ? intro : s.confirmationIntro,
    [
      fill(s.orderNumber, { number: reference }),
      ...purchasedItems(
        ctx,
        orders.map((o) => o.id),
      ).map((i) => `${String(i.quantity)} × ${inert(i.name)}`),
      `${s.total}: ${formatMoney(total, main.currency, locale)}`,
    ].join('\n'),
    list(shareableAnswers(details?.answers ?? [], true)).join('\n'),
    ...(details?.participants ?? []).map((person, i) =>
      [
        ...(i === 0 ? [title !== '' ? inert(title) : s.participantsTitle] : []),
        `${fill(s.participantNumber, { n: String(i + 1) })}${person.item === '' ? '' : ` · ${inert(person.item)}`}`,
        ...list(shareableAnswers(person.answers, true)),
      ].join('\n'),
    ),
  ];
  const now = ctx.now();
  let body = textToDoc(blocks.filter((b) => b !== '').join('\n\n'));
  // Too long for the mail queue: the last people are cut (they are all on the order).
  while (inlineEmailTooLarge(body) && blocks.length > 1) {
    blocks.length = Math.ceil(blocks.length * 0.9) - 1;
    body = textToDoc([...blocks.filter((b) => b !== ''), '…'].join('\n\n'));
  }
  return {
    kind: 'email.send',
    version: 1,
    id: `checkout-confirmation-${session.id}`,
    tenantId: session.tenant_id,
    contactId: session.contact_id,
    content: {
      templateId: null,
      subject: subject !== '' ? subject : fill(s.confirmationSubject, { reference }),
      preheader: null,
      body,
      lang: locale,
      fromName: null,
      replyTo: null,
    },
    source: { type: 'transactional', purpose: 'checkout', referenceId: session.id, userId: null },
    requestedAt: new Date(now).toISOString(),
    notAfter: null,
  };
}

/** Confirmations due, claimed once each and sent by the TenantDb alarm. */
export function dueConfirmations(
  ctx: CrmContext,
  input: { limit?: number } = {},
): { emails: EmailSendRequest[] } {
  if (readOutboundHold(ctx).held) return { emails: [] };
  const now = ctx.now();
  const due = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_checkout_sessions WHERE confirmation_due_at IS NOT NULL AND confirmation_due_at <= ?
     ORDER BY confirmation_due_at LIMIT ?`,
    now,
    input.limit ?? 50,
  );
  const emails: EmailSendRequest[] = [];
  for (const { id } of due) {
    const email = confirmationEmail(ctx, sessionById(ctx, id));
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET confirmation_due_at = NULL, confirmation_sent_at = ? WHERE id = ?`,
      now,
      id,
    );
    if (email !== null) emails.push(email);
  }
  return { emails };
}

/** Not queued: tried again later (the request keeps its id, so the buyer gets one). */
export function confirmationFailed(ctx: CrmContext, input: { sessionIds: string[] }): { ok: true } {
  for (const id of input.sessionIds) {
    ctx.db.run(
      `UPDATE crm_checkout_sessions SET confirmation_due_at = ?, confirmation_sent_at = NULL WHERE id = ?`,
      ctx.now() + RETRY_MS,
      id,
    );
  }
  return { ok: true };
}

export function nextConfirmationDue(db: CrmContext['db'], now: number): number | null {
  const due =
    db.all<{ due: number | null }>(
      `SELECT MIN(confirmation_due_at) AS due FROM crm_checkout_sessions WHERE confirmation_due_at IS NOT NULL`,
    )[0]?.due ?? null;
  if (due === null) return null;
  try {
    if (!readOutboundHold({ db }).held) return due;
  } catch {
    // Kept pending until the hold can be read again.
  }
  return Math.max(due, now + RETRY_MS);
}
