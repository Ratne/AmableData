import { fromStripeAmount } from '@amable/api-types/currencies';
import { hostMatches } from '@amable/api-types';
import { randomToken, sha256Hex } from '@amable/auth';
import {
  OFFER_RETURN_PARAM,
  SESSION_PARAM,
  SUMMARY_PARAM,
  selectionSchema,
  leadPayloadSchema,
  sessionPayloadSchema,
  type CheckoutGatewayOps,
  type NextStep,
  type OfferActionResult,
  type PublicCheckoutConfig,
} from '@amable/checkout';
import { z } from 'zod';
import { suggestAddresses } from '../crm/api/address-lookup';
import { GatewayError, type GatewayContext, type GatewayHandlers } from '../public/context';
import { installFor } from '../apps/store';
import type { StoredStripeAccount } from '../commerce/stripe/account';
import {
  StripeApiError,
  sameMethods,
  type StripeCheckoutSession,
  type StripePaymentIntent,
  type StripeRefund,
  type StripeSetupIntent,
} from '../commerce/stripe/client';
import { registerPaymentDomains, walletHost } from '../commerce/stripe/payment-domains';
import { commerceRuntime, openStripe, type OpenStripe } from '../commerce/stripe/runtime';
import {
  asCharge,
  asCheckoutSession,
  asPaymentIntent,
  asRefund,
  asSetupIntent,
  parseStripeEvent,
  verifyStripeSignature,
} from '../commerce/stripe/webhook';
import type { CrmOpOutput } from '../crm/ops';
import { checkoutFacts, hostedFacts, paymentFacts, setupFacts } from './intent-facts';
import type { IntentFacts } from './sessions';
import { completeTestPurchase, isTestToken, openTestPurchase, summaryTokenOf } from './test-mode';

type Output<K extends keyof CheckoutGatewayOps> = CheckoutGatewayOps[K]['output'];

const id = z.string().min(1).max(64);
const token = z.string().min(16).max(128);
/** Token of the private test link. */
const test = token.optional();
const refSchema = z.strictObject({ checkoutId: id, test });
const quoteSchema = z.strictObject({
  checkoutId: id,
  test,
  selection: selectionSchema,
  promoCode: z.string().max(64).default(''),
  paymentMethod: z.enum(['card', 'bank_transfer']).default('card'),
});
const leadSchema = z.strictObject({ checkoutId: id, payload: z.unknown() });
const sessionSchema = leadSchema.extend({ test });
const tokenSchema = z.strictObject({ token });
const availabilitySchema = refSchema.extend({ token: token.optional() });
const offerSchema = z.strictObject({ token, offerKey: z.string().min(1).max(40) });
const offerAcceptSchema = offerSchema.extend({ returnUrl: z.string().max(2000).default('') });
const addressSchema = z.strictObject({
  checkoutId: id,
  q: z.string().trim().min(3).max(200),
  country: z
    .string()
    .regex(/^([A-Za-z]{2})?$/)
    .default(''),
  lang: z.string().max(16).default(''),
  test,
});
const webhookSchema = z.strictObject({
  payload: z.string().max(512 * 1024),
  signature: z.string().max(2048).nullable(),
});

const SESSION_RATE = { name: 'checkout:session:ip', limit: 20, windowMs: 10 * 60_000 } as const;
const LEAD_RATE = { name: 'checkout:lead:ip', limit: 60, windowMs: 10 * 60_000 } as const;
const QUOTE_RATE = { name: 'checkout:quote:ip', limit: 120, windowMs: 10 * 60_000 } as const;
/** The widgets read the seats every half minute. */
const AVAILABILITY_RATE = {
  name: 'checkout:availability:ip',
  limit: 300,
  windowMs: 10 * 60_000,
} as const;
const SUMMARY_RATE = { name: 'checkout:summary:ip', limit: 60, windowMs: 10 * 60_000 } as const;
const ADDRESS_RATE = { name: 'checkout:address:ip', limit: 60, windowMs: 5 * 60_000 } as const;
const OFFER_RATE = { name: 'checkout:offer:ip', limit: 30, windowMs: 10 * 60_000 } as const;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new GatewayError(
      422,
      'validation_failed',
      'invalid input',
      result.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    );
  }
  return result.data;
}

async function limit(
  ctx: GatewayContext,
  rate: { name: string; limit: number; windowMs: number },
): Promise<void> {
  if (ctx.client.ip === null) return;
  const runtime = await commerceRuntime(ctx.env);
  const result = await runtime.limiter.consume(rate, `${ctx.tenant.id}:${ctx.client.ip}`);
  if (!result.allowed)
    throw new GatewayError(429, 'rate_limited', 'too many requests, retry later');
}

async function stripeOf(ctx: GatewayContext): Promise<OpenStripe> {
  const account = await ctx.crm('stripe.account', {});
  if (account === null)
    throw new GatewayError(409, 'stripe_not_configured', 'payments are not configured');
  return openStripe(await commerceRuntime(ctx.env), account);
}

/** Stripe failures shown to the buyer keep Stripe's message (card errors are meant for them). */
function stripeFailure(error: unknown): GatewayError {
  if (error instanceof StripeApiError) {
    const status = error.error.type === 'card_error' ? 402 : 502;
    return new GatewayError(status, error.error.code ?? 'stripe_error', error.message);
  }
  return new GatewayError(502, 'stripe_unreachable', 'the payment provider is not answering');
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(',')}}`;
}

function domainAllowed(
  allowed: readonly string[],
  pageUrl: string,
  referer: string | null,
  hostedPath: string,
): boolean {
  if (allowed.length === 0) return true;
  const source = pageUrl !== '' ? pageUrl : (referer ?? '');
  try {
    if (new URL(source).pathname.startsWith(hostedPath)) return true;
  } catch {
    return false;
  }
  const host = hostOf(source);
  return host !== null && allowed.some((domain) => hostMatches(domain, host));
}

/** Which checkout, and with which test token (none: the live one). */
interface CheckoutRef {
  checkoutId: string;
  testHash?: string;
}

async function refOf(input: { checkoutId: string; test?: string | undefined }): Promise<CheckoutRef> {
  const { checkoutId, test: testToken } = input;
  return testToken === undefined
    ? { checkoutId }
    : { checkoutId, testHash: await sha256Hex(testToken) };
}

async function publicConfig(
  ctx: GatewayContext,
  ref: CheckoutRef,
): Promise<{ config: PublicCheckoutConfig; allowedDomains: string[]; paymentDomains: string[] }> {
  const { config, allowedDomains, paymentDomains } = await ctx.crm('checkout.public', ref);
  if (config.settings.billing_enabled) {
    const install = await installFor(ctx.env.DB, ctx.tenant.id, 'fattureincloud');
    if (
      install?.status !== 'active' ||
      install.source !== 'catalog' ||
      !install.scopes.includes('orders:read')
    ) {
      throw new GatewayError(
        409,
        'billing_app_unavailable',
        'Fatture in Cloud must be active with order access to use this checkout',
      );
    }
  }
  return { config: { ...config, tenant: ctx.tenant.slug }, allowedDomains, paymentDomains };
}

/** First load of an in-page card checkout on a domain: register it for wallets in the background. */
function registerWalletDomain(
  ctx: GatewayContext,
  cfg: PublicCheckoutConfig,
  settled: readonly string[],
): void {
  if (
    cfg.test ||
    cfg.stripe_publishable_key === null ||
    !cfg.payments.card ||
    cfg.payments.card_flow !== 'element'
  )
    return;
  const host = walletHost(ctx.client.referer);
  if (host === null || settled.includes(host)) return;
  const publishableKey = cfg.stripe_publishable_key;
  ctx.executionCtx.waitUntil(
    stripeOf(ctx)
      .then((stripe) =>
        registerPaymentDomains(stripe, [host], (h, ok) =>
          ctx.crm('stripe.paymentDomainResult', { publishableKey, host: h, ok }),
        ),
      )
      .catch((error: unknown) =>
        console.error('[checkout] wallet domain registration failed', error),
      ),
  );
}

async function config(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.config'>> {
  const ref = await refOf(parse(refSchema, input));
  const { config: cfg, paymentDomains } = await publicConfig(ctx, ref);
  registerWalletDomain(ctx, cfg, paymentDomains);
  return cfg;
}

async function hosted(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.hosted'>> {
  const ref = await refOf(parse(refSchema, input));
  const { config: cfg } = await publicConfig(ctx, ref);
  if (!cfg.settings.hosted_enabled && !cfg.test) throw new GatewayError(404, 'not_found', 'checkout not found');
  return { config: cfg, tenantName: ctx.tenant.name };
}

async function availability(
  ctx: GatewayContext,
  input: unknown,
): Promise<Output<'checkout.availability'>> {
  const { token: raw, ...target } = parse(availabilitySchema, input);
  await limit(ctx, AVAILABILITY_RATE);
  return ctx.crm('checkout.availability', {
    ...(await refOf(target)),
    ...(raw === undefined ? {} : { tokenHash: await sha256Hex(raw) }),
  });
}

async function summary(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.summary'>> {
  const { token: raw } = parse(tokenSchema, input);
  await limit(ctx, SUMMARY_RATE);
  const summaryHash = await sha256Hex(raw);
  return isTestToken(raw)
    ? ctx.crm('checkout.testSummary', { summaryHash })
    : ctx.crm('checkout.summary', { summaryHash });
}

async function quote(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.quote'>> {
  const { selection, promoCode, paymentMethod, ...target } = parse(quoteSchema, input);
  await limit(ctx, QUOTE_RATE);
  return ctx.crm('checkout.quote', {
    ...(await refOf(target)),
    selection,
    promoCode,
    paymentMethod,
    locale: ctx.client.acceptLanguage?.split(',')[0]?.trim() ?? null,
  });
}

/** Stripe Checkout Sessions stay payable as long as an open purchase can be resumed. */
const CHECKOUT_SESSION_TTL_S = 2 * 3600;

/** The Stripe page ends with the reservation of the seats, when there is one. */
async function hostedExpiry(ctx: GatewayContext, seatsUntil: number | null): Promise<number> {
  if (seatsUntil !== null) return Math.floor(seatsUntil / 1000);
  return Math.floor((await commerceRuntime(ctx.env)).now() / 1000) + CHECKOUT_SESSION_TTL_S;
}

/** Page Stripe Checkout comes back to: the widget page (http(s) only). */
function returnUrlOf(...candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (candidate === '') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString();
    } catch {
      // try the next one
    }
  }
  return null;
}

function withParams(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function intentMetadata(
  sessionId: string,
  checkoutId: string,
  orderId: string | null,
): Record<string, string> {
  return {
    amable_kind: 'checkout',
    amable_session: sessionId,
    amable_checkout: checkoutId,
    ...(orderId === null ? {} : { amable_order: orderId }),
  };
}

type Prepared = Awaited<CrmOpOutput<'checkout.prepare'>>;

/**
 * The buyer sends the purchase again (back from Stripe Checkout, maybe to pay
 * by bank transfer now): the Stripe Checkout page of the previous attempt is
 * closed before anything is written, so it can never be paid on the side.
 * Paid (or a delayed payment still processing) meanwhile: that payment is
 * recorded and the new attempt refused. Stripe not answering: nothing
 * changes, the buyer tries again. A page this account cannot see (Stripe
 * disconnected or changed) cannot be closed or recorded here: it goes on.
 */
async function closePreviousCheckout(
  ctx: GatewayContext,
  account: Awaited<CrmOpOutput<'stripe.account'>>,
  tokenHash: string,
): Promise<void> {
  if (account === null) return;
  let state: Awaited<CrmOpOutput<'checkout.completion'>>;
  try {
    state = await ctx.crm('checkout.completion', { tokenHash });
  } catch (error) {
    // Unknown token: `checkout.prepare` opens a new purchase.
    if (error instanceof GatewayError && error.code === 'not_found') return;
    throw error;
  }
  // `failed`: not paid (still open, or ended unpaid).
  if (state.intentKind !== 'checkout' || state.intentId === null || state.status !== 'failed')
    return;
  const stripe = await openStripe(await commerceRuntime(ctx.env), account);
  let current: StripeCheckoutSession;
  try {
    const expired = await stripe.client.expireCheckoutSession(state.intentId).catch(() => null);
    if (expired?.status === 'expired') return;
    current = await stripe.client.retrieveCheckoutSession(state.intentId);
  } catch (error) {
    if (error instanceof StripeApiError && error.status === 404) return;
    throw stripeFailure(error);
  }
  if (current.status === 'expired') return;
  if (current.status === 'complete') {
    const paid =
      current.payment_status === 'paid' || current.payment_status === 'no_payment_required';
    // A delayed payment whose failure is recorded already: the purchase can be paid again.
    if (!paid && state.message !== null) return;
    await ctx.crm('checkout.settleIntent', checkoutFacts(current));
    throw new GatewayError(
      409,
      'conflict',
      paid ? 'this purchase is already paid' : 'the payment of this purchase is being processed',
    );
  }
  throw new GatewayError(
    503,
    'stripe_unreachable',
    'the payment provider is not answering, try again',
  );
}

/** A reused card session may change only after its old intent is terminal. */
async function closePreviousPaymentIntent(
  ctx: GatewayContext,
  account: Awaited<CrmOpOutput<'stripe.account'>>,
  tokenHash: string,
  attemptFingerprint: string,
): Promise<void> {
  let state: Awaited<CrmOpOutput<'checkout.completion'>>;
  try {
    state = await ctx.crm('checkout.completion', { tokenHash });
  } catch (error) {
    if (error instanceof GatewayError && error.code === 'not_found') return;
    throw error;
  }
  if (state.intentId === null || (state.intentKind !== 'payment' && state.intentKind !== 'setup')) {
    return;
  }
  if (state.attemptFingerprint === attemptFingerprint) return;
  if (account === null) {
    throw new GatewayError(
      409,
      'stripe_not_configured',
      'reconnect Stripe before changing a purchase with an existing payment attempt',
    );
  }
  const stripe = await openStripe(await commerceRuntime(ctx.env), account);
  const settleSucceeded = async (facts: IntentFacts) => {
    await ctx.crm('checkout.settleIntent', facts);
    throw new GatewayError(
      409,
      'conflict',
      'this purchase already has a successful payment attempt',
    );
  };
  const stillActive = () =>
    new GatewayError(
      409,
      'payment_in_progress',
      'the previous payment is still in progress; wait before retrying',
    );

  if (state.intentKind === 'payment') {
    const intent = await stripe.client.retrievePaymentIntent(state.intentId);
    if (intent.status === 'succeeded')
      await settleSucceeded(await paymentFacts(intent, stripe.client));
    if (intent.status === 'canceled') return;
    if (
      intent.status !== 'requires_payment_method' &&
      intent.status !== 'requires_confirmation' &&
      intent.status !== 'requires_action'
    )
      throw stillActive();
    let canceled: StripePaymentIntent;
    try {
      canceled = await stripe.client.cancelPaymentIntent(intent.id);
    } catch {
      canceled = await stripe.client.retrievePaymentIntent(intent.id);
    }
    if (canceled.status === 'succeeded')
      await settleSucceeded(await paymentFacts(canceled, stripe.client));
    if (canceled.status !== 'canceled') throw stillActive();
    return;
  }

  const intent = await stripe.client.retrieveSetupIntent(state.intentId);
  if (intent.status === 'succeeded') await settleSucceeded(setupFacts(intent));
  if (intent.status === 'canceled') return;
  if (
    intent.status !== 'requires_payment_method' &&
    intent.status !== 'requires_confirmation' &&
    intent.status !== 'requires_action'
  )
    throw stillActive();
  let canceled: StripeSetupIntent;
  try {
    canceled = await stripe.client.cancelSetupIntent(intent.id);
  } catch {
    canceled = await stripe.client.retrieveSetupIntent(intent.id);
  }
  if (canceled.status === 'succeeded') await settleSucceeded(setupFacts(canceled));
  if (canceled.status !== 'canceled') throw stillActive();
}

async function releaseCheckoutAttempt(ctx: GatewayContext, prepared: Prepared): Promise<void> {
  await ctx
    .crm('checkout.releaseIntentLock', {
      sessionId: prepared.sessionId,
      attemptId: prepared.attemptId,
    })
    .catch(() => undefined);
}

async function settleFreeCheckout(
  ctx: GatewayContext,
  prepared: Prepared,
  customerId: string | null,
): Promise<void> {
  try {
    await ctx.crm('checkout.settleFree', {
      sessionId: prepared.sessionId,
      attemptId: prepared.attemptId,
      contactId: prepared.contactId,
      customerId,
    });
  } catch (error) {
    await releaseCheckoutAttempt(ctx, prepared);
    throw error;
  }
}

/** Stripe-hosted page (managed accounts); the previous one is closed already. Returns its URL. */
async function openHostedCheckout(
  ctx: GatewayContext,
  stripe: OpenStripe,
  prepared: Prepared,
  checkoutId: string,
  back: string,
  activeToken: string,
): Promise<string | null> {
  const hosted = await stripe.client.createManagedCheckoutSession(
    {
      lines: prepared.lines,
      currency: prepared.currency,
      email: prepared.email,
      successUrl: withParams(back, { [SESSION_PARAM]: activeToken, redirect_status: 'succeeded' }),
      cancelUrl: back,
      expiresAt: await hostedExpiry(ctx, prepared.seatsUntil),
      metadata: intentMetadata(prepared.sessionId, checkoutId, prepared.orderId),
    },
    `checkout-hosted:${prepared.sessionId}:${String(prepared.amountMinor)}:${randomToken(6)}`,
  );
  await ctx.crm('checkout.attachIntent', {
    sessionId: prepared.sessionId,
    attemptId: prepared.attemptId,
    contactId: prepared.contactId,
    customerId: null,
    intentKind: 'checkout',
    intentId: hosted.id,
  });
  return hosted.url;
}

/** The session's payment intent: the previous one while still confirmable (amount updated), else a new one. */
async function paymentIntentFor(
  ctx: GatewayContext,
  stripe: OpenStripe,
  prepared: Prepared,
  customerId: string,
  metadata: Record<string, string>,
): Promise<StripePaymentIntent> {
  if (prepared.intentId !== null && prepared.previousIntentKind === 'payment') {
    const current = await stripe.client.retrievePaymentIntent(prepared.intentId);
    if (current.status === 'succeeded') {
      await ctx.crm('checkout.settleIntent', await paymentFacts(current, stripe.client));
      throw new GatewayError(
        409,
        'conflict',
        'this purchase already has a successful payment attempt',
      );
    }
    const confirmable =
      current.status === 'requires_payment_method' || current.status === 'requires_confirmation';
    if (
      confirmable &&
      sameMethods(current, prepared.methodTypes) &&
      fromStripeAmount(current.amount, current.currency) === prepared.amountMinor &&
      current.currency.toUpperCase() === prepared.currency.toUpperCase()
    )
      return current;
    if (current.status !== 'canceled') {
      if (!confirmable) {
        throw new GatewayError(
          409,
          'payment_in_progress',
          'the previous payment is still in progress; wait before retrying',
        );
      }
      let canceled: StripePaymentIntent;
      try {
        canceled = await stripe.client.cancelPaymentIntent(current.id);
      } catch {
        canceled = await stripe.client.retrievePaymentIntent(current.id);
      }
      if (canceled.status === 'succeeded') {
        await ctx.crm('checkout.settleIntent', await paymentFacts(canceled, stripe.client));
        throw new GatewayError(
          409,
          'conflict',
          'this purchase already has a successful payment attempt',
        );
      }
      if (canceled.status !== 'canceled') {
        throw new GatewayError(
          409,
          'payment_in_progress',
          'the previous payment is still in progress; wait before retrying',
        );
      }
    }
  }
  return stripe.client.createPaymentIntent(
    {
      amount: prepared.amountMinor,
      currency: prepared.currency,
      customer: customerId,
      save: prepared.save,
      receiptEmail: prepared.email,
      description: prepared.description,
      metadata,
      methodTypes: prepared.methodTypes,
    },
    `checkout:${prepared.sessionId}:${String(prepared.amountMinor)}:${randomToken(6)}`,
  );
}

/** The session's setup intent (card saved for later): the previous one while still confirmable, else a new one. */
async function setupIntentFor(
  ctx: GatewayContext,
  stripe: OpenStripe,
  prepared: Prepared,
  customerId: string,
  metadata: Record<string, string>,
): Promise<StripeSetupIntent> {
  if (prepared.intentId !== null && prepared.previousIntentKind === 'setup') {
    const current = await stripe.client.retrieveSetupIntent(prepared.intentId);
    if (current.status === 'succeeded') {
      await ctx.crm('checkout.settleIntent', setupFacts(current));
      throw new GatewayError(
        409,
        'conflict',
        'this purchase already has a successful payment attempt',
      );
    }
    const confirmable =
      current.status === 'requires_payment_method' || current.status === 'requires_confirmation';
    if (confirmable && sameMethods(current, prepared.methodTypes)) return current;
    if (current.status !== 'canceled') {
      if (!confirmable) {
        throw new GatewayError(
          409,
          'payment_in_progress',
          'the previous payment is still in progress; wait before retrying',
        );
      }
      let canceled: StripeSetupIntent;
      try {
        canceled = await stripe.client.cancelSetupIntent(current.id);
      } catch {
        canceled = await stripe.client.retrieveSetupIntent(current.id);
      }
      if (canceled.status === 'succeeded') {
        await ctx.crm('checkout.settleIntent', setupFacts(canceled));
        throw new GatewayError(
          409,
          'conflict',
          'this purchase already has a successful payment attempt',
        );
      }
      if (canceled.status !== 'canceled') {
        throw new GatewayError(
          409,
          'payment_in_progress',
          'the previous payment is still in progress; wait before retrying',
        );
      }
    }
  }
  return stripe.client.createSetupIntent(
    { customer: customerId, metadata, methodTypes: prepared.methodTypes },
    `checkout-setup:${prepared.sessionId}:${randomToken(6)}`,
  );
}

/**
 * Opens (or refreshes) the purchase: the TenantDb validates and drafts the
 * order, the worker creates the Stripe customer and intent. A re-submit with
 * the same session token keeps the same intent (amount updated).
 */
/** Always answers ok: whether the cart was kept (feature off, honeypot, bad email) is not the page's business. */
async function lead(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.lead'>> {
  const { checkoutId, payload: raw } = parse(leadSchema, input);
  const payload = parse(leadPayloadSchema, raw);
  if (payload.hp !== '') return { ok: true };
  await limit(ctx, LEAD_RATE);
  const { config: cfg, allowedDomains } = await publicConfig(ctx, { checkoutId });
  if (!cfg.settings.abandoned_cart.enabled) return { ok: true };
  if (
    !domainAllowed(
      allowedDomains,
      payload.meta.page_url,
      ctx.client.referer,
      `/c/${ctx.tenant.slug}/${cfg.id}`,
    )
  ) {
    throw new GatewayError(
      403,
      'domain_not_allowed',
      'this checkout cannot be used on this website',
    );
  }
  await ctx.crm('checkout.captureLead', {
    checkoutId,
    payload: {
      ...payload,
      meta: {
        ...payload.meta,
        visitor_id:
          payload.meta.visitor_id !== '' ? payload.meta.visitor_id : (ctx.client.visitorId ?? ''),
      },
    },
    tenant: { id: ctx.tenant.id, slug: ctx.tenant.slug, name: ctx.tenant.name },
  });
  return { ok: true };
}

async function session(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.session'>> {
  const { payload: raw, ...target } = parse(sessionSchema, input);
  const ref = await refOf(target);
  const { checkoutId } = ref;
  const parsedPayload = parse(sessionPayloadSchema, raw);
  const payload =
    parsedPayload.billing === undefined
      ? parsedPayload
      : {
          ...parsedPayload,
          billing: {
            ...parsedPayload.billing,
            vat_country:
              parsedPayload.billing.vat_country || parsedPayload.buyer.address.country,
            ...(parsedPayload.billing.customer_type === 'business' &&
            parsedPayload.buyer.address.country === 'IT'
              ? parsedPayload.billing.delivery_method === 'pec'
                ? { sdi_code: '0000000' }
                : { pec: '' }
              : {}),
          },
        };
  if (payload.hp !== '') throw new GatewayError(422, 'validation_failed', 'invalid input');
  await limit(ctx, SESSION_RATE);
  const { config: cfg, allowedDomains } = await publicConfig(ctx, ref);
  if (
    !domainAllowed(
      allowedDomains,
      payload.meta.page_url,
      ctx.client.referer,
      `/c/${ctx.tenant.slug}/${cfg.id}`,
    )
  ) {
    throw new GatewayError(
      403,
      'domain_not_allowed',
      'this checkout cannot be used on this website',
    );
  }
  if (ref.testHash !== undefined) {
    return openTestPurchase(ctx, { checkoutId, testHash: ref.testHash, payload }).catch(
      (error: unknown) => {
        throw error instanceof GatewayError ? error : stripeFailure(error);
      },
    );
  }
  // A bank transfer purchase never reaches Stripe: the checkout may have no Stripe account.
  const account = await ctx.crm('stripe.account', {});
  if (account === null && payload.payment_method === 'card' && cfg.payments.card) {
    throw new GatewayError(409, 'stripe_not_configured', 'payments are not configured');
  }
  const back =
    payload.payment_method === 'card' && account?.managed === true
      ? returnUrlOf(payload.return_url, payload.meta.page_url)
      : null;
  const reuse = payload.session_token === '' ? null : await sha256Hex(payload.session_token);
  const freshToken = randomToken(32);
  const fallbackTokenHash = await sha256Hex(freshToken);
  const tokenHash = reuse ?? fallbackTokenHash;
  const preparedPayload = {
    ...payload,
    meta: {
      ...payload.meta,
      visitor_id:
        payload.meta.visitor_id !== '' ? payload.meta.visitor_id : (ctx.client.visitorId ?? ''),
      ip: (ctx.client.ip ?? '').slice(0, 64),
      user_agent: (ctx.client.userAgent ?? '').slice(0, 1024),
    },
  };
  const { session_token: _sessionToken, ...fingerprintPayload } = preparedPayload;
  const attemptFingerprint = await sha256Hex(
    `${tokenHash}\n${stableJson({ checkoutId, config: cfg, payload: fingerprintPayload })}`,
  );
  if (reuse !== null) {
    await closePreviousPaymentIntent(ctx, account, reuse, attemptFingerprint);
    await closePreviousCheckout(ctx, account, reuse);
  }
  let protectedBilling: { adKey: string; ciphertext: string } | null = null;
  if (cfg.settings.billing_enabled && payload.billing !== undefined) {
    const adKey = `checkout:${tokenHash}`;
    const runtime = await commerceRuntime(ctx.env);
    protectedBilling = {
      adKey,
      ciphertext: await runtime.secretBox.encrypt(
        JSON.stringify({
          billing: payload.billing,
          buyer: {
            given_name: payload.buyer.given_name,
            family_name: payload.buyer.family_name,
            email: payload.buyer.email,
            company_name: payload.buyer.company_name,
            address: {
              ...payload.buyer.address,
              ...(cfg.contact.address_line2 === 'hidden' ? { line2: '' } : {}),
            },
          },
        }),
        `appdata:${ctx.tenant.id}:fattureincloud:${adKey}`,
      ),
    };
  }
  const prepared = await ctx.crm('checkout.prepare', {
    checkoutId,
    payload: preparedPayload,
    tokenHash,
    fallbackTokenHash,
    existingTokenHash: reuse,
    attemptFingerprint,
    billingPrivateData: protectedBilling,
    tenantId: ctx.tenant.id,
    ...(reuse === null
      ? {}
      : { summaryHash: await sha256Hex(await summaryTokenOf(payload.session_token)) }),
    fallbackSummaryHash: await sha256Hex(await summaryTokenOf(freshToken)),
  });
  const activeToken = prepared.keepProvidedToken ? payload.session_token : freshToken;
  if (prepared.intentKind === 'bank_transfer') {
    try {
      await ctx.crm('checkout.settleBankTransfer', {
        sessionId: prepared.sessionId,
        attemptId: prepared.attemptId,
        tenantId: ctx.tenant.id,
      });
    } catch (error) {
      await releaseCheckoutAttempt(ctx, prepared);
      throw error;
    }
    return {
      session_token: activeToken,
      intent: { kind: 'bank_transfer', client_secret: null, redirect_url: null },
      quote: prepared.quote,
    };
  }
  if (account === null) {
    // Nothing to pay (a free order chosen with bank transfer).
    await settleFreeCheckout(ctx, prepared, prepared.customerId);
    return {
      session_token: activeToken,
      intent: { kind: 'none', client_secret: null, redirect_url: null },
      quote: prepared.quote,
    };
  }
  if (prepared.intentKind === 'none') {
    await settleFreeCheckout(ctx, prepared, prepared.customerId);
    return {
      session_token: activeToken,
      intent: { kind: 'none', client_secret: null, redirect_url: null },
      quote: prepared.quote,
    };
  }
  try {
    const stripe = await openStripe(await commerceRuntime(ctx.env), account);
    if (prepared.intentKind === 'redirect') {
      if (back === null)
        throw new GatewayError(422, 'validation_failed', 'invalid input', [
          { path: 'return_url', message: 'required' },
        ]);
      const url = await openHostedCheckout(ctx, stripe, prepared, checkoutId, back, activeToken);
      return {
        session_token: activeToken,
        intent: { kind: 'redirect', client_secret: null, redirect_url: url },
        quote: prepared.quote,
      };
    }
    let customerId = prepared.customerId;
    if (customerId === null) {
      const customer = await stripe.client.createCustomer(
        {
          email: prepared.email,
          name: prepared.name === '' ? null : prepared.name,
          metadata: { amable_contact: prepared.contactId },
        },
        `customer:${ctx.tenant.id}:${prepared.contactId}`,
      );
      customerId = customer.id;
    }
    const metadata = intentMetadata(prepared.sessionId, checkoutId, prepared.orderId);
    let clientSecret: string | null = null;
    let intentId: string | null = null;
    if (prepared.intentKind === 'payment' || prepared.intentKind === 'setup') {
      const intent =
        prepared.intentKind === 'payment'
          ? await paymentIntentFor(ctx, stripe, prepared, customerId, metadata)
          : await setupIntentFor(ctx, stripe, prepared, customerId, metadata);
      clientSecret = intent.client_secret;
      intentId = intent.id;
    }
    await ctx.crm('checkout.attachIntent', {
      sessionId: prepared.sessionId,
      attemptId: prepared.attemptId,
      contactId: prepared.contactId,
      customerId,
      intentKind: prepared.intentKind,
      intentId,
    });
    return {
      session_token: activeToken,
      intent: { kind: prepared.intentKind, client_secret: clientSecret, redirect_url: null },
      quote: prepared.quote,
    };
  } catch (error) {
    await releaseCheckoutAttempt(ctx, prepared);
    if (error instanceof GatewayError) throw error;
    throw stripeFailure(error);
  }
}

/** The browser says Stripe.js confirmed (or Stripe Checkout came back): read Stripe (never trust the browser) and settle. */
async function complete(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.complete'>> {
  const { token: raw } = parse(tokenSchema, input);
  if (isTestToken(raw)) {
    return withSummary(
      raw,
      await completeTestPurchase(ctx, raw).catch((error: unknown) => {
        throw error instanceof GatewayError ? error : stripeFailure(error);
      }),
    );
  }
  const tokenHash = await sha256Hex(raw);
  const state = await ctx.crm('checkout.completion', { tokenHash });
  if (
    state.status !== 'paid' &&
    state.status !== 'pending' &&
    state.intentId !== null &&
    state.intentKind !== null
  ) {
    const stripe = await stripeOf(ctx);
    try {
      const facts =
        state.intentKind === 'payment'
          ? await paymentFacts(
              await stripe.client.retrievePaymentIntent(state.intentId),
              stripe.client,
            )
          : state.intentKind === 'checkout'
            ? await hostedFacts(
                await stripe.client.retrieveCheckoutSession(state.intentId),
                stripe.client,
              )
            : setupFacts(await stripe.client.retrieveSetupIntent(state.intentId));
      await ctx.crm('checkout.settleIntent', facts);
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw stripeFailure(error);
    }
  }
  const {
    intentId: _id,
    intentKind: _kind,
    attemptFingerprint: _fingerprint,
    ...result
  } = await ctx.crm('checkout.completion', { tokenHash });
  return withSummary(raw, result);
}

/** The thank-you page gets a token that only opens the purchase summary, never the session one. */
async function withSummary<T extends { next: NextStep | null }>(raw: string, result: T): Promise<T> {
  const { next } = result;
  if (next === null || next.url === null || next.details !== true) return result;
  const url = withParams(next.url, { [SUMMARY_PARAM]: await summaryTokenOf(raw) });
  return { ...result, next: { ...next, url } };
}

async function offer(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.offer'>> {
  const { token: raw } = parse(tokenSchema, input);
  const state = await ctx.crm('checkout.offerState', { tokenHash: await sha256Hex(raw) });
  return state.status === 'done' ? withSummary(raw, state) : state;
}

async function offerOutcome(
  ctx: GatewayContext,
  sessionId: string,
  status: OfferActionResult['status'],
  extra: {
    clientSecret?: string | null;
    publishableKey?: string | null;
    message?: string | null;
    redirectUrl?: string | null;
  } = {},
): Promise<OfferActionResult> {
  const done = status === 'paid' || status === 'declined';
  return {
    status,
    client_secret: extra.clientSecret ?? null,
    publishable_key: extra.publishableKey ?? null,
    message: extra.message ?? null,
    next: done ? await ctx.crm('checkout.offerNext', { sessionId }) : null,
    redirect_url: extra.redirectUrl ?? null,
  };
}

/**
 * Offer paid on Stripe Checkout (Managed Payments): still open, the buyer is
 * sent back to it; paid, it is recorded; expired, the attempt failed.
 */
async function settleHostedOffer(
  ctx: GatewayContext,
  stripe: OpenStripe,
  sessionId: string,
  offerKey: string,
  hostedId: string,
): Promise<OfferActionResult> {
  const hosted = await stripe.client.retrieveCheckoutSession(hostedId);
  if (hosted.status === 'open') {
    return offerOutcome(ctx, sessionId, 'redirect', { redirectUrl: hosted.url });
  }
  const facts = await hostedFacts(hosted, stripe.client);
  const result = await ctx.crm('checkout.offerSettle', {
    sessionId,
    offerKey,
    orderId: hosted.metadata['amable_order'] ?? null,
    intentId: hosted.payment_intent ?? hosted.id,
    // Paid later (async methods): the webhook records it on the offer order.
    status: facts.status === 'canceled' ? 'failed' : 'succeeded',
    amountReceived: facts.amountReceived,
    message: facts.failureMessage,
  });
  if (result.state === 'failed')
    return offerOutcome(ctx, sessionId, 'failed', { message: facts.failureMessage });
  return offerOutcome(ctx, sessionId, 'paid');
}

async function settleIntent(
  ctx: GatewayContext,
  stripe: OpenStripe,
  charge: { sessionId: string; orderId: string | null },
  offerKey: string,
  intent: StripePaymentIntent,
): Promise<OfferActionResult> {
  const facts = await paymentFacts(intent, stripe.client);
  const status =
    intent.status === 'succeeded'
      ? ('succeeded' as const)
      : intent.status === 'requires_action' || intent.status === 'processing'
        ? ('requires_action' as const)
        : ('failed' as const);
  const result = await ctx.crm('checkout.offerSettle', {
    sessionId: charge.sessionId,
    offerKey,
    orderId: charge.orderId ?? intent.metadata['amable_order'] ?? null,
    intentId: facts.intentId,
    status,
    amountReceived: facts.amountReceived,
    message: facts.failureMessage,
    ...(facts.paymentMethod === undefined ? {} : { paymentMethod: facts.paymentMethod }),
    ...(facts.paidAt === undefined ? {} : { paidAt: facts.paidAt }),
  });
  if (result.state === 'accepted') return offerOutcome(ctx, charge.sessionId, 'paid');
  if (result.state === 'requires_action') {
    return offerOutcome(ctx, charge.sessionId, 'requires_action', {
      clientSecret: intent.client_secret,
      publishableKey: stripe.publishableKey,
    });
  }
  if (result.state === 'stale') return offerOutcome(ctx, charge.sessionId, 'paid');
  return offerOutcome(ctx, charge.sessionId, 'failed', {
    message: intent.last_payment_error?.message ?? null,
  });
}

/**
 * One click: charge the saved payment method on session (the buyer is
 * present, so 3-D Secure can be asked back). The idempotency key per
 * session, offer and attempt makes double clicks and retries harmless.
 */
async function offerAccept(
  ctx: GatewayContext,
  input: unknown,
): Promise<Output<'checkout.offerAccept'>> {
  const { token: raw, offerKey, returnUrl } = parse(offerAcceptSchema, input);
  await limit(ctx, OFFER_RATE);
  const tokenHash = await sha256Hex(raw);
  const charge = await ctx.crm('checkout.offerPrepare', { tokenHash, offerKey });
  if (charge.action === 'none') {
    return offerOutcome(ctx, charge.sessionId, 'failed', {
      message: 'this offer is no longer available',
    });
  }
  if (charge.action === 'accepted') return offerOutcome(ctx, charge.sessionId, 'paid');
  if (charge.action === 'free') {
    await ctx.crm('checkout.offerSettle', {
      sessionId: charge.sessionId,
      offerKey,
      orderId: charge.orderId,
      intentId: null,
      status: 'succeeded',
      amountReceived: 0,
      message: null,
    });
    return offerOutcome(ctx, charge.sessionId, 'paid');
  }
  const stripe = await stripeOf(ctx);
  try {
    if (charge.action === 'check' && charge.pendingIntentId !== null) {
      if (charge.pendingIntentId.startsWith('cs_')) {
        return await settleHostedOffer(
          ctx,
          stripe,
          charge.sessionId,
          offerKey,
          charge.pendingIntentId,
        );
      }
      const intent = await stripe.client.retrievePaymentIntent(charge.pendingIntentId);
      return await settleIntent(
        ctx,
        stripe,
        { sessionId: charge.sessionId, orderId: null },
        offerKey,
        intent,
      );
    }
    if (charge.action === 'redirect') {
      const back = returnUrlOf(returnUrl);
      if (back === null)
        throw new GatewayError(422, 'validation_failed', 'invalid input', [
          { path: 'returnUrl', message: 'required' },
        ]);
      const metadata = {
        amable_kind: 'offer',
        amable_session: charge.sessionId,
        amable_offer: offerKey,
        ...(charge.orderId === null ? {} : { amable_order: charge.orderId }),
      };
      const hosted = await stripe.client.createManagedCheckoutSession(
        {
          lines: charge.lines,
          currency: charge.currency,
          email: charge.receiptEmail,
          successUrl: withParams(back, { [SESSION_PARAM]: raw, [OFFER_RETURN_PARAM]: offerKey }),
          cancelUrl: withParams(back, { [SESSION_PARAM]: raw }),
          expiresAt: await hostedExpiry(ctx, charge.seatsUntil),
          metadata,
        },
        `offer-hosted:${charge.sessionId}:${offerKey}:${String(charge.attempt)}`,
      );
      await ctx.crm('checkout.offerSettle', {
        sessionId: charge.sessionId,
        offerKey,
        orderId: charge.orderId,
        intentId: hosted.id,
        status: 'requires_action',
        amountReceived: 0,
        message: null,
      });
      return await offerOutcome(ctx, charge.sessionId, 'redirect', { redirectUrl: hosted.url });
    }
    if (charge.customerId === null || charge.paymentMethodId === null) {
      throw new GatewayError(409, 'no_payment_method', 'no saved payment method for this purchase');
    }
    let intent: StripePaymentIntent;
    try {
      intent = await stripe.client.chargeSavedMethod(
        {
          amount: charge.amountMinor,
          currency: charge.currency,
          customer: charge.customerId,
          paymentMethod: charge.paymentMethodId,
          offSession: false,
          receiptEmail: charge.receiptEmail,
          description: charge.description,
          metadata: {
            amable_kind: 'offer',
            amable_session: charge.sessionId,
            amable_offer: offerKey,
            ...(charge.orderId === null ? {} : { amable_order: charge.orderId }),
          },
        },
        `offer:${charge.sessionId}:${offerKey}:${String(charge.attempt)}`,
      );
    } catch (error) {
      if (error instanceof StripeApiError && error.error.payment_intent !== null) {
        intent = error.error.payment_intent;
      } else if (error instanceof StripeApiError && error.error.type === 'card_error') {
        await ctx.crm('checkout.offerSettle', {
          sessionId: charge.sessionId,
          offerKey,
          orderId: charge.orderId,
          intentId: null,
          status: 'failed',
          amountReceived: 0,
          message: error.message,
        });
        return await offerOutcome(ctx, charge.sessionId, 'failed', { message: error.message });
      } else {
        throw error;
      }
    }
    return await settleIntent(
      ctx,
      stripe,
      { sessionId: charge.sessionId, orderId: charge.orderId },
      offerKey,
      intent,
    );
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw stripeFailure(error);
  }
}

/** After `handleNextAction` (3-D Secure) in the browser. */
async function offerConfirm(
  ctx: GatewayContext,
  input: unknown,
): Promise<Output<'checkout.offerConfirm'>> {
  const { token: raw, offerKey } = parse(offerSchema, input);
  const charge = await ctx.crm('checkout.offerPrepare', {
    tokenHash: await sha256Hex(raw),
    offerKey,
  });
  if (charge.action !== 'check' || charge.pendingIntentId === null) {
    return offerOutcome(ctx, charge.sessionId, charge.action === 'none' ? 'paid' : 'failed');
  }
  const stripe = await stripeOf(ctx);
  try {
    if (charge.pendingIntentId.startsWith('cs_')) {
      return await settleHostedOffer(
        ctx,
        stripe,
        charge.sessionId,
        offerKey,
        charge.pendingIntentId,
      );
    }
    const intent = await stripe.client.retrievePaymentIntent(charge.pendingIntentId);
    return await settleIntent(
      ctx,
      stripe,
      { sessionId: charge.sessionId, orderId: null },
      offerKey,
      intent,
    );
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw stripeFailure(error);
  }
}

async function offerDecline(
  ctx: GatewayContext,
  input: unknown,
): Promise<Output<'checkout.offerDecline'>> {
  const { token: raw, offerKey } = parse(offerSchema, input);
  const tokenHash = await sha256Hex(raw);
  await ctx.crm('checkout.offerDecline', { tokenHash, offerKey });
  const state = await ctx.crm('checkout.offerState', { tokenHash });
  return {
    status: 'declined',
    client_secret: null,
    publishable_key: null,
    message: null,
    next: state.status === 'done' ? state.next : { kind: 'offer', url: null },
    redirect_url: null,
  };
}

/** Beacon of the offer page being closed (bank transfer purchases): the summary email goes out now. */
async function flushSummary(
  ctx: GatewayContext,
  input: unknown,
): Promise<Output<'checkout.flushSummary'>> {
  const { token: raw } = parse(tokenSchema, input);
  return ctx.crm('checkout.flushSummary', { tokenHash: await sha256Hex(raw) });
}

async function address(ctx: GatewayContext, input: unknown): Promise<Output<'checkout.address'>> {
  const { q, country, lang, ...target } = parse(addressSchema, input);
  await limit(ctx, ADDRESS_RATE);
  const { config: cfg } = await publicConfig(ctx, await refOf(target));
  if (cfg.contact.address === 'hidden' || !cfg.contact.address_autocomplete)
    return { data: [], attribution: null };
  return suggestAddresses(ctx.env, ctx.tenant.id, {
    q,
    ...(country === '' ? {} : { country: country.toUpperCase() }),
    ...(lang === '' ? {} : { lang: lang.slice(0, 2).toLowerCase() }),
  });
}

/**
 * Stripe webhook of the workspace account: verified with its signing secret,
 * then dispatched to the TenantDb (idempotent: Stripe retries, the browser
 * may have settled first).
 */
async function stripeWebhook(
  ctx: GatewayContext,
  input: unknown,
): Promise<Output<'checkout.stripeWebhook'>> {
  const { payload, signature } = parse(webhookSchema, input);
  const account: StoredStripeAccount | null = await ctx.crm('stripe.account', {});
  if (account === null || account.webhook_enc === null) {
    throw new GatewayError(404, 'not_found', 'no webhook endpoint configured');
  }
  const runtime = await commerceRuntime(ctx.env);
  const stripe = await openStripe(runtime, account);
  if (
    stripe.webhookSecret === null ||
    !(await verifyStripeSignature(payload, signature, stripe.webhookSecret, runtime.now()))
  ) {
    throw new GatewayError(400, 'invalid_signature', 'invalid Stripe signature');
  }
  const event = parseStripeEvent(payload);
  if (event === null) throw new GatewayError(400, 'bad_request', 'invalid event');
  if (event.type.startsWith('payment_intent.')) {
    const intent = asPaymentIntent(event);
    await ctx.crm('stripe.event', {
      type: 'intent',
      intent: await paymentFacts(intent, stripe.client),
      metadata: intent.metadata ?? {},
    });
  } else if (event.type.startsWith('setup_intent.')) {
    const intent = asSetupIntent(event);
    await ctx.crm('stripe.event', {
      type: 'intent',
      intent: setupFacts(intent),
      metadata: intent.metadata ?? {},
    });
  } else if (event.type.startsWith('checkout.session.')) {
    const hosted = asCheckoutSession(event);
    await ctx.crm('stripe.event', {
      type: 'intent',
      intent: checkoutFacts(hosted, event.type === 'checkout.session.async_payment_failed'),
      metadata: hosted.metadata ?? {},
    });
  } else if (event.type === 'charge.refunded') {
    const charge = asCharge(event);
    await syncUnkeyedStripeRefunds(
      ctx,
      stripe.client,
      charge.id,
      stripeObjectId(charge.payment_intent),
      charge.currency,
    );
  } else if (
    event.type === 'refund.created' ||
    event.type === 'refund.updated' ||
    event.type === 'refund.failed'
  ) {
    const refund = asRefund(event);
    if (refund.metadata?.['amable_refund_request']) {
      await syncStripeRefundEvent(ctx, await stripe.client.retrieveRefund(refund.id));
    } else if (refund.status !== 'succeeded' && refund.status !== 'failed') {
      return { received: true };
    } else {
      const chargeId = stripeObjectId(refund.charge);
      if (chargeId === null) {
        throw new GatewayError(
          502,
          'stripe_refund_context_unavailable',
          'Stripe did not provide the charge for this refund',
        );
      }
      await syncUnkeyedStripeRefunds(
        ctx,
        stripe.client,
        chargeId,
        stripeObjectId(refund.payment_intent),
        refund.currency ?? '',
        refund,
      );
    }
  }
  return { received: true };
}

function stripeObjectId(value: string | { id: string } | null | undefined): string | null {
  if (typeof value === 'string') return value;
  return value?.id ?? null;
}

async function syncStripeRefundEvent(
  ctx: GatewayContext,
  refund: {
    id: string;
    amount: number;
    currency?: string;
    status: string;
    charge: string | { id: string } | null;
    payment_intent: string | { id: string } | null;
    reason?: string | null;
    metadata?: Record<string, string>;
  },
  fallback: { paymentIntentId: string | null; currency: string } = {
    paymentIntentId: null,
    currency: '',
  },
): Promise<void> {
  if (
    refund.status !== 'pending' &&
    refund.status !== 'requires_action' &&
    refund.status !== 'succeeded' &&
    refund.status !== 'failed' &&
    refund.status !== 'canceled'
  ) {
    return;
  }
  const paymentIntentId = stripeObjectId(refund.payment_intent) ?? fallback.paymentIntentId;
  const result = await ctx.crm('stripe.event', {
    type: 'refund',
    refundId: refund.id,
    paymentIntentId,
    currency: refund.currency ?? fallback.currency,
    amountMinor: fromStripeAmount(refund.amount, refund.currency ?? fallback.currency),
    status: refund.status,
    reason: refund.metadata?.['amable_reason'] ?? refund.reason ?? null,
    requestKey: refund.metadata?.['amable_refund_request'] ?? null,
  });
  if (!result.handled && refund.status === 'succeeded') {
    throw new GatewayError(
      503,
      'stripe_refund_payment_missing',
      'the payment for this Stripe refund is not recorded yet',
    );
  }
}

/**
 * Reconcile the complete Stripe refund history in creation order. Older CRM
 * rows used cumulative charge amounts as their transaction IDs, so each item
 * carries its cumulative amount until those rows have been consumed.
 */
async function syncUnkeyedStripeRefunds(
  ctx: GatewayContext,
  stripe: OpenStripe['client'],
  chargeId: string,
  fallbackPaymentIntentId: string | null,
  fallbackCurrency: string,
  observed?: StripeRefund,
): Promise<void> {
  const refunds = await stripe.refundsForCharge(chargeId);
  if (observed !== undefined) {
    const index = refunds.findIndex((refund) => refund.id === observed.id);
    if (index === -1) {
      throw new GatewayError(
        503,
        'stripe_refund_history_unavailable',
        'the latest Stripe refund is not available in its refund history yet',
      );
    }
  }
  // Stripe lists newest first. Reversing keeps Stripe's own ordering for refunds
  // created in the same second, which is needed for old cumulative CRM markers.
  refunds.reverse();
  const paymentIntentId =
    fallbackPaymentIntentId ??
    refunds.map((refund) => stripeObjectId(refund.payment_intent)).find(Boolean) ??
    null;
  const historyRefunds = refunds.map((refund) => {
    const chargeIdFromRefund = stripeObjectId(refund.charge);
    const intentId = stripeObjectId(refund.payment_intent) ?? paymentIntentId;
    if (chargeIdFromRefund !== chargeId || intentId !== paymentIntentId) {
      throw new GatewayError(
        502,
        'stripe_refund_history_invalid',
        'Stripe refund history contains a different charge or payment',
      );
    }
    const currency = refund.currency ?? fallbackCurrency;
    if (fallbackCurrency !== '' && currency.toLowerCase() !== fallbackCurrency.toLowerCase()) {
      throw new GatewayError(
        502,
        'stripe_refund_history_invalid',
        'Stripe refund history contains a different currency',
      );
    }
    if (
      refund.status !== 'pending' &&
      refund.status !== 'requires_action' &&
      refund.status !== 'succeeded' &&
      refund.status !== 'failed' &&
      refund.status !== 'canceled'
    ) {
      throw new GatewayError(
        502,
        'stripe_refund_history_invalid',
        'Stripe refund history contains an unsupported refund status',
      );
    }
    return {
      refundId: refund.id,
      chargeId: chargeIdFromRefund,
      paymentIntentId: intentId,
      currency,
      amountMinor: fromStripeAmount(refund.amount, currency),
      status: refund.status,
      reason: refund.metadata?.['amable_reason'] ?? refund.reason ?? null,
      requestKey: refund.metadata?.['amable_refund_request'] ?? null,
    };
  });
  const succeeded = historyRefunds.filter((refund) => refund.status === 'succeeded');
  const history = await ctx.crm('stripe.event', {
    type: 'refund_history',
    chargeId,
    paymentIntentId,
    currency: fallbackCurrency || historyRefunds[0]?.currency || '',
    refunds: historyRefunds,
  });
  if (!history.handled && succeeded.length > 0) {
    throw new GatewayError(
      503,
      'stripe_refund_payment_missing',
      'the payment for this Stripe refund is not recorded yet',
    );
  }
}

/**
 * Ops that may mark orders paid: the engine drains the outbox right after
 * (automations, webhooks, ad conversions) instead of at its next poll.
 */
function kicking<I, O>(handler: (ctx: GatewayContext, input: I) => Promise<O>) {
  return async (ctx: GatewayContext, input: I): Promise<O> => {
    const out = await handler(ctx, input);
    try {
      ctx.executionCtx.waitUntil(
        ctx.env.ENGINE.get(ctx.env.ENGINE.idFromName(ctx.tenant.id))
          .kick(ctx.tenant.id)
          .catch((error: unknown) => console.error('[checkout] engine kick failed', error)),
      );
    } catch {
      // No execution context or engine binding (tests): the periodic poll picks events up.
    }
    return out;
  };
}

/** An offer action that ends the purchase sends the buyer to the thank-you page. */
function ending(handler: (ctx: GatewayContext, input: unknown) => Promise<OfferActionResult>) {
  return async (ctx: GatewayContext, input: unknown): Promise<OfferActionResult> => {
    const result = await handler(ctx, input);
    return withSummary((input as { token: string }).token, result);
  };
}

/** Public ops reachable from the edge worker (see `CheckoutGatewayOps` in @amable/checkout). */
export const checkoutGatewayHandlers: GatewayHandlers = {
  'checkout.config': config,
  'checkout.hosted': hosted,
  'checkout.availability': availability,
  'checkout.summary': summary,
  'checkout.quote': quote,
  'checkout.session': kicking(session),
  'checkout.lead': lead,
  'checkout.complete': kicking(complete),
  'checkout.offer': offer,
  'checkout.offerAccept': kicking(ending(offerAccept)),
  'checkout.offerConfirm': kicking(ending(offerConfirm)),
  'checkout.offerDecline': ending(offerDecline),
  'checkout.flushSummary': flushSummary,
  'checkout.address': address,
  'checkout.stripeWebhook': kicking(stripeWebhook),
};
