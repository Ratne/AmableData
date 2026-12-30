/**
 * Minimal Stripe REST client over `fetch` (form-encoded requests, pinned API
 * version, idempotency keys). Only what checkouts and automatic renewals use:
 * customers, PaymentIntents, SetupIntents, payment methods, refunds.
 * Amounts go in as our minor units; the ones in Stripe's answers and events
 * are Stripe's, read them with `fromStripeAmount`.
 */
import { toStripeAmount } from '@amable/api-types/currencies';

const STRIPE_API = 'https://api.stripe.com';
const STRIPE_API_VERSION = '2024-06-20';
/** Managed Payments Checkout Sessions need at least `2025-03-31.basil`. */
const STRIPE_MANAGED_API_VERSION = '2025-09-30.clover';

export type StripeFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface StripeError {
  type: string;
  code: string | null;
  decline_code: string | null;
  message: string;
  /** The intent the failed call was about (card errors on confirm). */
  payment_intent: StripePaymentIntent | null;
}

export class StripeApiError extends Error {
  override readonly name = 'StripeApiError';
  constructor(
    readonly status: number,
    readonly error: StripeError,
  ) {
    super(error.message);
  }
}

export interface StripePaymentIntent {
  id: string;
  object: 'payment_intent';
  status:
    | 'requires_payment_method'
    | 'requires_confirmation'
    | 'requires_action'
    | 'processing'
    | 'requires_capture'
    | 'canceled'
    | 'succeeded';
  amount: number;
  amount_received: number;
  currency: string;
  client_secret: string | null;
  customer: string | null;
  payment_method: string | null;
  metadata: Record<string, string>;
  last_payment_error: { code?: string; decline_code?: string; message?: string } | null;
  latest_charge: string | StripeChargeSummary | null;
  created?: number;
  payment_method_types?: string[];
  automatic_payment_methods?: { enabled: boolean } | null;
}

export interface StripeSetupIntent {
  id: string;
  object: 'setup_intent';
  status:
    | 'requires_payment_method'
    | 'requires_confirmation'
    | 'requires_action'
    | 'processing'
    | 'canceled'
    | 'succeeded';
  client_secret: string | null;
  customer: string | null;
  payment_method: string | null;
  metadata: Record<string, string>;
  last_setup_error: { code?: string; message?: string } | null;
  payment_method_types?: string[];
  automatic_payment_methods?: { enabled: boolean } | null;
}

export interface StripeCustomer {
  id: string;
  object: 'customer';
}

export interface StripeRefund {
  id: string;
  object: 'refund';
  created?: number;
  status: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';
  amount: number;
  currency?: string;
  charge: string | { id: string } | null;
  payment_intent: string | { id: string } | null;
  failure_reason: string | null;
  reason?: string | null;
  metadata?: Record<string, string>;
}

export interface StripeChargeSummary {
  id: string;
  object: 'charge';
  amount: number;
  /** Cumulative, every refund of the charge included. */
  amount_refunded: number;
  /** Unix seconds; the charge creation timestamp used as the collection date. */
  created: number;
  payment_method_details: { type: string } | null;
}

export type RecordedStripePaymentMethod = 'card' | 'paypal' | 'direct_debit' | 'other';

/** CRM payment method corresponding to the method that actually created the charge. */
export function recordedStripePaymentMethod(type: string): RecordedStripePaymentMethod {
  if (type === 'card') return 'card';
  if (type === 'paypal') return 'paypal';
  if (type === 'sepa_debit') return 'direct_debit';
  return 'other';
}

export function stripeChargeSettlementFacts(
  charge: StripeChargeSummary,
): { method: RecordedStripePaymentMethod; paidAt: string } | null {
  const type = charge.payment_method_details?.type;
  if (
    type === undefined ||
    type === '' ||
    !Number.isSafeInteger(charge.created) ||
    charge.created <= 0
  ) {
    return null;
  }
  return {
    method: recordedStripePaymentMethod(type),
    paidAt: new Date(charge.created * 1000).toISOString(),
  };
}

export interface StripeCheckoutSession {
  id: string;
  object: 'checkout.session';
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  url: string | null;
  payment_intent: string | null;
  amount_total: number | null;
  currency: string | null;
  metadata: Record<string, string>;
}

/** One line of a Managed Payments Checkout Session: a digital product with its tax code. */
export interface CheckoutLine {
  name: string;
  amount: number;
  taxCode: string;
}

export interface StripeWebhookEndpoint {
  id: string;
  object: 'webhook_endpoint';
  url: string;
  /** Only in the response that creates the endpoint. */
  secret?: string;
}

/** What the checkout webhook handles (gateway.ts `stripeWebhook`). */
export const STRIPE_WEBHOOK_EVENTS = [
  'payment_intent.succeeded',
  'payment_intent.processing',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'setup_intent.succeeded',
  'setup_intent.setup_failed',
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
] as const;

type Param = string | number | boolean | null | undefined | Param[] | { [key: string]: Param };

/** `a[b][c]=…` bracket encoding of nested params (Stripe's form convention). */
function formEncode(params: Record<string, Param>): string {
  const out = new URLSearchParams();
  const walk = (prefix: string, value: Param): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(`${prefix}[${String(i)}]`, item));
    } else if (typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) walk(`${prefix}[${key}]`, nested);
    } else {
      out.append(prefix, String(value));
    }
  };
  for (const [key, value] of Object.entries(params)) walk(key, value);
  return out.toString();
}

function parseError(status: number, body: unknown): StripeApiError {
  const raw =
    typeof body === 'object' && body !== null && 'error' in body
      ? ((body as { error: Record<string, unknown> }).error ?? {})
      : {};
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return new StripeApiError(status, {
    type: str(raw['type']) ?? 'api_error',
    code: str(raw['code']),
    decline_code: str(raw['decline_code']),
    message: str(raw['message']) ?? `Stripe request failed (${String(status)})`,
    payment_intent:
      typeof raw['payment_intent'] === 'object' && raw['payment_intent'] !== null
        ? (raw['payment_intent'] as StripePaymentIntent)
        : null,
  });
}

/** Explicit method types, or the methods enabled in the Stripe dashboard (null). */
function methodsParam(types: readonly string[] | null): Record<string, Param> {
  return types === null
    ? { automatic_payment_methods: { enabled: true } }
    : { payment_method_types: [...types] };
}

/** The intent offers exactly these methods (null: the automatic ones), so the Payment Element can confirm it. */
export function sameMethods(
  intent: Pick<StripePaymentIntent, 'payment_method_types' | 'automatic_payment_methods'>,
  types: readonly string[] | null,
): boolean {
  const automatic =
    intent.automatic_payment_methods === undefined ||
    intent.automatic_payment_methods?.enabled === true;
  if (types === null) return automatic;
  if (intent.automatic_payment_methods?.enabled === true) return false;
  const current = [...(intent.payment_method_types ?? [])].sort();
  const wanted = [...types].sort();
  return current.length === wanted.length && wanted.every((t, i) => t === current[i]);
}

/** Stripe emails its receipt to this address once the payment succeeds (live mode only). */
function receipt(email: string | null): { receipt_email?: string } {
  return email === null || email === '' ? {} : { receipt_email: email };
}

export class StripeClient {
  constructor(
    private readonly secretKey: string,
    private readonly fetchFn: StripeFetch,
  ) {}

  async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params: Record<string, Param> = {},
    idempotencyKey?: string,
    version: string = STRIPE_API_VERSION,
  ): Promise<T> {
    const body = formEncode(params);
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.secretKey}`,
      'stripe-version': version,
    };
    let url = `${STRIPE_API}${path}`;
    if (method === 'POST') {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      if (idempotencyKey !== undefined) headers['idempotency-key'] = idempotencyKey;
    } else if (body !== '') {
      url = `${url}?${body}`;
    }
    const response = await this.fetchFn(url, {
      method,
      headers,
      ...(method === 'POST' ? { body } : {}),
    });
    const json: unknown = await response.json().catch(() => ({}));
    if (!response.ok) throw parseError(response.status, json);
    return json as T;
  }

  /** Cheap authenticated call to validate a secret key. */
  async verify(): Promise<void> {
    await this.request('GET', '/v1/balance');
  }

  /** Our endpoints are found by URL: the signing secret is only returned when an endpoint is created. */
  async webhookEndpoints(): Promise<StripeWebhookEndpoint[]> {
    const page = await this.request<{ data: StripeWebhookEndpoint[] }>(
      'GET',
      '/v1/webhook_endpoints',
      { limit: 100 },
    );
    return page.data;
  }

  createWebhookEndpoint(params: {
    url: string;
    events: readonly string[];
    description: string;
  }): Promise<StripeWebhookEndpoint> {
    return this.request('POST', '/v1/webhook_endpoints', {
      url: params.url,
      enabled_events: [...params.events],
      api_version: STRIPE_API_VERSION,
      description: params.description,
    });
  }

  updateWebhookEndpoint(id: string, events: readonly string[]): Promise<StripeWebhookEndpoint> {
    return this.request('POST', `/v1/webhook_endpoints/${encodeURIComponent(id)}`, {
      enabled_events: [...events],
    });
  }

  deleteWebhookEndpoint(id: string): Promise<{ id: string; deleted: boolean }> {
    return this.request('DELETE', `/v1/webhook_endpoints/${encodeURIComponent(id)}`);
  }

  /**
   * Registers a domain for Apple Pay, Google Pay and Link in the Payment
   * Element; a domain the account already holds counts as registered.
   */
  async registerPaymentMethodDomain(domain: string): Promise<void> {
    try {
      await this.request('POST', '/v1/payment_method_domains', {
        domain_name: domain,
        enabled: true,
      });
    } catch (error) {
      if (
        error instanceof StripeApiError &&
        (error.error.code === 'resource_already_exists' || /already/i.test(error.message))
      )
        return;
      throw error;
    }
  }

  /** Id of the account the key belongs to; null when the key may not read it (restricted keys). */
  async accountId(): Promise<string | null> {
    try {
      const account = await this.request<{ id?: unknown }>('GET', '/v1/account');
      return typeof account.id === 'string' ? account.id : null;
    } catch (error) {
      if (error instanceof StripeApiError) return null;
      throw error;
    }
  }

  createCustomer(
    params: { email: string | null; name: string | null; metadata: Record<string, string> },
    idempotencyKey: string,
  ): Promise<StripeCustomer> {
    return this.request('POST', '/v1/customers', params, idempotencyKey);
  }

  /**
   * On-session intent the Payment Element confirms in the browser. With
   * `save` the method is attached to the customer for later off-session
   * charges (renewals, one-click post-purchase offers).
   */
  createPaymentIntent(
    params: {
      amount: number;
      currency: string;
      /** Null: test purchases, which leave no customer behind. */
      customer: string | null;
      save: boolean;
      receiptEmail: string | null;
      description: string;
      metadata: Record<string, string>;
      /** Null: the methods enabled in the Stripe dashboard. */
      methodTypes: readonly string[] | null;
    },
    idempotencyKey: string,
  ): Promise<StripePaymentIntent> {
    return this.request(
      'POST',
      '/v1/payment_intents',
      {
        amount: toStripeAmount(params.amount, params.currency),
        currency: params.currency.toLowerCase(),
        ...(params.customer === null ? {} : { customer: params.customer }),
        description: params.description,
        metadata: params.metadata,
        ...methodsParam(params.methodTypes),
        ...(params.save ? { setup_future_usage: 'off_session' } : {}),
        ...receipt(params.receiptEmail),
      },
      idempotencyKey,
    );
  }

  updatePaymentIntent(
    id: string,
    params: {
      amount: number;
      currency: string;
      save: boolean;
      receiptEmail: string | null;
      description: string;
      metadata: Record<string, string>;
    },
  ): Promise<StripePaymentIntent> {
    return this.request('POST', `/v1/payment_intents/${encodeURIComponent(id)}`, {
      amount: toStripeAmount(params.amount, params.currency),
      description: params.description,
      metadata: params.metadata,
      // Empty string unsets it.
      setup_future_usage: params.save ? 'off_session' : '',
      ...receipt(params.receiptEmail),
    });
  }

  /**
   * Charges a saved method. `offSession`: the buyer is not present (renewals);
   * otherwise the buyer just clicked (one-click offers) and 3-D Secure may be
   * asked back through `requires_action`.
   */
  chargeSavedMethod(
    params: {
      amount: number;
      currency: string;
      customer: string;
      paymentMethod: string;
      offSession: boolean;
      receiptEmail: string | null;
      description: string;
      metadata: Record<string, string>;
    },
    idempotencyKey: string,
  ): Promise<StripePaymentIntent> {
    return this.request(
      'POST',
      '/v1/payment_intents',
      {
        amount: toStripeAmount(params.amount, params.currency),
        currency: params.currency.toLowerCase(),
        customer: params.customer,
        payment_method: params.paymentMethod,
        confirm: true,
        description: params.description,
        metadata: params.metadata,
        // Saved methods never redirect: 3-D Secure comes back as `requires_action`.
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        ...(params.offSession ? { off_session: true } : {}),
        ...receipt(params.receiptEmail),
      },
      idempotencyKey,
    );
  }

  retrievePaymentIntent(id: string): Promise<StripePaymentIntent> {
    return this.request('GET', `/v1/payment_intents/${encodeURIComponent(id)}`);
  }

  cancelPaymentIntent(id: string): Promise<StripePaymentIntent> {
    return this.request('POST', `/v1/payment_intents/${encodeURIComponent(id)}/cancel`);
  }

  /** Saves a method without charging (trial subscriptions, 100% discounts). */
  createSetupIntent(
    params: {
      /** Null: test purchases, which leave no customer behind. */
      customer: string | null;
      metadata: Record<string, string>;
      methodTypes: readonly string[] | null;
    },
    idempotencyKey: string,
  ): Promise<StripeSetupIntent> {
    return this.request(
      'POST',
      '/v1/setup_intents',
      {
        ...(params.customer === null ? {} : { customer: params.customer }),
        usage: 'off_session',
        metadata: params.metadata,
        ...methodsParam(params.methodTypes),
      },
      idempotencyKey,
    );
  }

  retrieveSetupIntent(id: string): Promise<StripeSetupIntent> {
    return this.request('GET', `/v1/setup_intents/${encodeURIComponent(id)}`);
  }

  cancelSetupIntent(id: string): Promise<StripeSetupIntent> {
    return this.request('POST', `/v1/setup_intents/${encodeURIComponent(id)}/cancel`);
  }

  /** Full or partial refund of a PaymentIntent's charge, back to the buyer's card. */
  createRefund(
    params: {
      paymentIntent: string;
      amount: number;
      currency: string;
      metadata: Record<string, string>;
    },
    idempotencyKey: string,
  ): Promise<StripeRefund> {
    return this.request(
      'POST',
      '/v1/refunds',
      {
        payment_intent: params.paymentIntent,
        amount: toStripeAmount(params.amount, params.currency),
        metadata: params.metadata,
      },
      idempotencyKey,
    );
  }

  retrieveCharge(id: string): Promise<StripeChargeSummary> {
    return this.request('GET', `/v1/charges/${encodeURIComponent(id)}`);
  }

  /**
   * Hosted Stripe Checkout with Managed Payments: Stripe is the merchant of
   * record, adds the taxes on top of the lines and picks the payment methods.
   * One-time payments only; nothing is saved for later charges.
   */
  createManagedCheckoutSession(
    params: {
      lines: readonly CheckoutLine[];
      currency: string;
      email: string | null;
      successUrl: string;
      cancelUrl: string;
      /** Unix seconds, 30 minutes to 24 hours from now. */
      expiresAt: number;
      metadata: Record<string, string>;
    },
    idempotencyKey: string,
  ): Promise<StripeCheckoutSession> {
    return this.request(
      'POST',
      '/v1/checkout/sessions',
      {
        mode: 'payment',
        managed_payments: { enabled: true },
        ...(params.email === null ? {} : { customer_email: params.email }),
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        expires_at: params.expiresAt,
        metadata: params.metadata,
        line_items: params.lines.map((line) => ({
          quantity: 1,
          price_data: {
            currency: params.currency.toLowerCase(),
            unit_amount: toStripeAmount(line.amount, params.currency),
            product_data: {
              name: line.name,
              ...(line.taxCode === '' ? {} : { tax_code: line.taxCode }),
            },
          },
        })),
      },
      idempotencyKey,
      STRIPE_MANAGED_API_VERSION,
    );
  }

  retrieveCheckoutSession(id: string): Promise<StripeCheckoutSession> {
    return this.request(
      'GET',
      `/v1/checkout/sessions/${encodeURIComponent(id)}`,
      {},
      undefined,
      STRIPE_MANAGED_API_VERSION,
    );
  }

  expireCheckoutSession(id: string): Promise<StripeCheckoutSession> {
    return this.request(
      'POST',
      `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`,
      {},
      undefined,
      STRIPE_MANAGED_API_VERSION,
    );
  }

  retrieveRefund(id: string): Promise<StripeRefund> {
    return this.request('GET', `/v1/refunds/${encodeURIComponent(id)}`);
  }

  /**
   * Lists every refund for a charge. Stripe embeds only the ten most recent
   * refunds in a Charge, so webhook reconciliation must use this paginated API.
   */
  async refundsForCharge(chargeId: string): Promise<StripeRefund[]> {
    const refunds: StripeRefund[] = [];
    let startingAfter: string | undefined;
    for (;;) {
      const page = await this.request<{
        data: StripeRefund[];
        has_more: boolean;
      }>('GET', '/v1/refunds', {
        charge: chargeId,
        limit: 100,
        ...(startingAfter === undefined ? {} : { starting_after: startingAfter }),
      });
      refunds.push(...page.data);
      if (!page.has_more) return refunds;
      const last = page.data[page.data.length - 1];
      if (last === undefined) throw new Error('Stripe refunds page has no pagination cursor');
      startingAfter = last.id;
    }
  }
}
