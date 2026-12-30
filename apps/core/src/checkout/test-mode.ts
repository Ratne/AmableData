import {
  CHECKOUT_STRINGS,
  type CompleteResult,
  type NextStep,
  type PurchaseSummary,
  type Quote,
  type SessionPayload,
  type SessionResult,
  type StripePaymentMethodType,
} from '@amable/checkout';
import { randomToken, sha256Hex } from '@amable/auth';
import { resolveLocale } from '@amable/i18n/locale';
import type { CrmContext } from '../crm/context';
import { CrmError, RollBack } from '../crm/errors';
import { parseJson } from '../crm/util';
import { commerceRuntime, openStripe } from '../commerce/stripe/runtime';
import { GatewayError, type GatewayContext } from '../public/context';
import { getCheckoutRow, storedCheckoutDefinition } from './checkouts';
import { completionSummary } from './details';
import {
  nextStepOf,
  prepareCheckoutSession,
  sessionById,
  settleBankTransfer,
  type PrepareResult,
} from './sessions';
import { DAY_MS } from './seats';

/**
 * Private test link of a checkout: a draft (or a live checkout) is tried with
 * the Stripe test keys. The purchase runs through the real code and is rolled
 * back: no contact, order, seat, email or automation. Only its outcome is kept,
 * for a day, so the thank-you page can be tried too.
 */

const TEST_TTL_MS = DAY_MS;
const TOKEN_PREFIX = 'test_';
/** Shown instead of an order number, which a real purchase will get. */
const TEST_REFERENCE = 'TEST';

export function isTestToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX);
}

/** Read-only token of the purchase summary: derived from the session token, which it does not reveal. */
export async function summaryTokenOf(token: string): Promise<string> {
  const derived = await sha256Hex(`summary:${token}`);
  return isTestToken(token) ? `${TOKEN_PREFIX}${derived}` : derived;
}

// ------------------------------------------------------------ private link

/** A new link replaces the previous one; null turns it off. */
export function setTestLink(
  ctx: CrmContext,
  input: { id: string; tokenHash: string | null },
): { ok: true } {
  const row = getCheckoutRow(ctx, input.id);
  if (input.tokenHash !== null && row.status === 'archived')
    throw new CrmError('conflict', 'restore the checkout before testing it');
  ctx.db.run(`UPDATE crm_checkouts SET test_token_hash = ? WHERE id = ?`, input.tokenHash, row.id);
  if (input.tokenHash === null)
    ctx.db.run(`DELETE FROM crm_checkout_tests WHERE checkout_id = ?`, row.id);
  return { ok: true };
}

// ----------------------------------------------------------- test purchases

/** What the buyer sees once the test purchase is over (`crm_checkout_tests.result`). */
interface TestOutcome {
  summary: PurchaseSummary | null;
  /** Purchase details on the built-in confirmation (`thank_you_details`). */
  details: boolean;
  successMessage: string;
  next: NextStep;
}

type Settled = 'paid' | 'pending' | 'processing';

export interface TestPurchase {
  prepared: Pick<
    PrepareResult,
    'intentKind' | 'amountMinor' | 'currency' | 'save' | 'description' | 'methodTypes' | 'quote'
  >;
  outcome: TestOutcome;
}

function relabelled(summary: PurchaseSummary): PurchaseSummary {
  const bank = summary.bank_transfer;
  return {
    ...summary,
    order_number: TEST_REFERENCE,
    bank_transfer:
      bank === null
        ? null
        : {
            ...bank,
            reference: TEST_REFERENCE,
            orders: bank.orders.map((order) => ({ ...order, number: TEST_REFERENCE })),
          },
  };
}

/** Runs the purchase and rolls it back: only the returned facts survive. */
export function prepareTestPurchase(
  ctx: CrmContext,
  input: { checkoutId: string; testHash: string; tenantId: string; payload: SessionPayload },
): TestPurchase {
  const d = storedCheckoutDefinition(getCheckoutRow(ctx, input.checkoutId));
  const tokenHash = `${TOKEN_PREFIX}${ctx.newId()}`;
  const prepared = prepareCheckoutSession(ctx, {
    checkoutId: input.checkoutId,
    testHash: input.testHash,
    tenantId: input.tenantId,
    payload: { ...input.payload, session_token: '' },
    tokenHash,
    fallbackTokenHash: tokenHash,
    existingTokenHash: null,
    billingPrivateData: d.settings.billing_enabled ? { adKey: tokenHash, ciphertext: '' } : null,
  });
  if (prepared.intentKind === 'bank_transfer') {
    settleBankTransfer(ctx, {
      sessionId: prepared.sessionId,
      attemptId: prepared.attemptId,
      tenantId: input.tenantId,
    });
  }
  const session = sessionById(ctx, prepared.sessionId);
  const summary = completionSummary(ctx, session);
  const { intentKind, amountMinor, currency, save, description, methodTypes, quote } = prepared;
  throw new RollBack({
    prepared: { intentKind, amountMinor, currency, save, description, methodTypes, quote },
    outcome: {
      summary: summary === null ? null : relabelled(summary),
      details: d.settings.thank_you_details,
      successMessage:
        d.settings.success_message !== ''
          ? d.settings.success_message
          : CHECKOUT_STRINGS[resolveLocale(session.locale)].success,
      next: nextStepOf(d, { current_offer: null }),
    },
  } satisfies TestPurchase);
}

export function openTest(
  ctx: CrmContext,
  input: {
    checkoutId: string;
    tokenHash: string;
    summaryHash: string;
    intentId: string | null;
    status: 'open' | Settled;
    outcome: TestOutcome;
  },
): { ok: true } {
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_checkout_tests (token_hash, summary_hash, checkout_id, intent_id, status, result, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.tokenHash,
    input.summaryHash,
    input.checkoutId,
    input.intentId,
    input.status,
    JSON.stringify(input.outcome),
    now + TEST_TTL_MS,
    now,
  );
  return { ok: true };
}

interface TestRow {
  token_hash: string;
  intent_id: string | null;
  status: 'open' | Settled;
  result: string;
}

function testRow(ctx: CrmContext, column: 'token_hash' | 'summary_hash', hash: string): TestRow {
  const row = ctx.db.all<TestRow>(
    `SELECT token_hash, intent_id, status, result FROM crm_checkout_tests WHERE ${column} = ? AND expires_at > ?`,
    hash,
    ctx.now(),
  )[0];
  if (row === undefined) throw new CrmError('not_found', 'test purchase not found');
  return row;
}

function outcomeOf(row: TestRow): TestOutcome {
  const outcome = parseJson<TestOutcome | null>(row.result, null);
  if (outcome === null) throw new CrmError('not_found', 'test purchase not found');
  return outcome;
}

function summaryOf(row: TestRow): PurchaseSummary | null {
  const { summary } = outcomeOf(row);
  return summary === null || row.status === 'open' ? null : { ...summary, status: row.status };
}

export function testCompletion(
  ctx: CrmContext,
  input: { tokenHash: string },
): { intentId: string | null; result: CompleteResult } {
  const row = testRow(ctx, 'token_hash', input.tokenHash);
  const { details, successMessage, next } = outcomeOf(row);
  const summary = summaryOf(row);
  return {
    intentId: row.intent_id,
    result: {
      status: row.status === 'open' ? 'failed' : row.status,
      message: null,
      next: row.status === 'open' ? null : next,
      order_number: TEST_REFERENCE,
      success_message: successMessage,
      bank_transfer: summary?.bank_transfer ?? null,
      summary: details ? summary : null,
    },
  };
}

export function settleTest(
  ctx: CrmContext,
  input: { tokenHash: string; status: Settled },
): { ok: true } {
  ctx.db.run(
    `UPDATE crm_checkout_tests SET status = ? WHERE token_hash = ? AND status IN ('open', 'processing')`,
    input.status,
    input.tokenHash,
  );
  return { ok: true };
}

export function testSummary(ctx: CrmContext, input: { summaryHash: string }): PurchaseSummary {
  const summary = summaryOf(testRow(ctx, 'summary_hash', input.summaryHash));
  if (summary === null) throw new CrmError('not_found', 'test purchase not found');
  return summary;
}

export function purgeTests(ctx: CrmContext): void {
  ctx.db.run(`DELETE FROM crm_checkout_tests WHERE expires_at <= ?`, ctx.now());
}

export function nextTestPurge(db: CrmContext['db']): number | null {
  return (
    db.all<{ due: number | null }>(`SELECT MIN(expires_at) AS due FROM crm_checkout_tests`)[0]
      ?.due ?? null
  );
}

// ------------------------------------------------------------------ worker

interface TestIntent {
  kind: SessionResult['intent']['kind'];
  id: string | null;
  clientSecret: string | null;
  status: 'open' | Settled;
}

async function stripeIntent(
  ctx: GatewayContext,
  prepared: TestPurchase['prepared'],
  methodTypes: StripePaymentMethodType[] | null,
): Promise<TestIntent> {
  const account = await ctx.crm('stripe.testAccount', {});
  if (account === null) {
    throw new GatewayError(409, 'stripe_not_configured', 'the Stripe test keys are not configured');
  }
  const { client } = await openStripe(await commerceRuntime(ctx.env), account);
  // The webhook of the account ignores this kind: the outcome is read when the page asks for it.
  const metadata = { amable_kind: 'checkout_test' };
  const key = randomToken(12);
  if (prepared.intentKind === 'setup') {
    const intent = await client.createSetupIntent(
      { customer: null, metadata, methodTypes },
      `checkout-test-setup:${key}`,
    );
    return { kind: 'setup', id: intent.id, clientSecret: intent.client_secret, status: 'open' };
  }
  const intent = await client.createPaymentIntent(
    {
      amount: prepared.amountMinor,
      currency: prepared.currency,
      customer: null,
      save: prepared.save,
      receiptEmail: null,
      description: `TEST ${prepared.description}`,
      metadata,
      methodTypes,
    },
    `checkout-test:${key}`,
  );
  return { kind: 'payment', id: intent.id, clientSecret: intent.client_secret, status: 'open' };
}

export async function openTestPurchase(
  ctx: GatewayContext,
  input: { checkoutId: string; testHash: string; payload: SessionPayload },
): Promise<SessionResult> {
  const { prepared, outcome } = await ctx.crm('checkout.testPrepare', {
    ...input,
    tenantId: ctx.tenant.id,
  });
  const intent: TestIntent =
    prepared.intentKind === 'payment' || prepared.intentKind === 'setup'
      ? await stripeIntent(ctx, prepared, prepared.methodTypes)
      : prepared.intentKind === 'bank_transfer'
        ? { kind: 'bank_transfer', id: null, clientSecret: null, status: 'pending' }
        : { kind: 'none', id: null, clientSecret: null, status: 'paid' };
  const token = `${TOKEN_PREFIX}${randomToken(32)}`;
  await ctx.crm('checkout.testOpen', {
    checkoutId: input.checkoutId,
    tokenHash: await sha256Hex(token),
    summaryHash: await sha256Hex(await summaryTokenOf(token)),
    intentId: intent.id,
    status: intent.status,
    outcome,
  });
  const quote: Quote = prepared.quote;
  return {
    session_token: token,
    intent: { kind: intent.kind, client_secret: intent.clientSecret, redirect_url: null },
    quote,
  };
}

export async function completeTestPurchase(
  ctx: GatewayContext,
  token: string,
): Promise<CompleteResult> {
  const tokenHash = await sha256Hex(token);
  const { intentId, result } = await ctx.crm('checkout.testCompletion', { tokenHash });
  if (intentId === null || result.status === 'paid') return result;
  const account = await ctx.crm('stripe.testAccount', {});
  if (account === null) return result;
  const { client } = await openStripe(await commerceRuntime(ctx.env), account);
  const intent = intentId.startsWith('seti_')
    ? await client.retrieveSetupIntent(intentId)
    : await client.retrievePaymentIntent(intentId);
  if (intent.status !== 'succeeded' && intent.status !== 'processing') return result;
  await ctx.crm('checkout.testSettle', {
    tokenHash,
    status: intent.status === 'succeeded' ? 'paid' : 'processing',
  });
  return (await ctx.crm('checkout.testCompletion', { tokenHash })).result;
}
