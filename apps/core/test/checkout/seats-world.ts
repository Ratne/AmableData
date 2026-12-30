import { overrideAuthServices, type AuthServices } from '../../src/auth/services';
import { checkoutGatewayHandlers } from '../../src/checkout/gateway';
import { releaseSeatHolds } from '../../src/checkout/holds';
import type { TenantCall } from '../../src/checkout/renewals';
import type { StripePaymentIntent } from '../../src/commerce/stripe/client';
import { overrideCommerceRuntime } from '../../src/commerce/stripe/runtime';
import type { CrmOpInput } from '../../src/crm/ops';
import type { Env } from '../../src/env';
import { GatewayError, type GatewayContext } from '../../src/public/context';
import type { CrmErrorShape } from '../../src/crm/errors';
import { commerceWorld, type CommerceWorld } from '../commerce/helpers';

/** Checkout gateway on a real tenant database and an in-memory Stripe. */

export interface FakeIntent {
  id: string;
  status: StripePaymentIntent['status'];
  amount: number;
  secretKey: string;
  params: Record<string, string>;
}

export interface FakeStripe {
  intents: Map<string, FakeIntent>;
  /** Hosted pages (Stripe Checkout Sessions), by id. */
  pages: Map<string, { status: 'open' | 'complete' | 'expired'; payment_intent: string | null }>;
  /** Stripe does not answer. */
  down: boolean;
}

function fakeStripe() {
  const stripe: FakeStripe = { intents: new Map(), pages: new Map(), down: false };
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const asStripe = (i: FakeIntent) => ({
    id: i.id,
    status: i.status,
    amount: i.amount,
    amount_received: i.status === 'succeeded' ? i.amount : 0,
    currency: 'eur',
    customer: i.params['customer'] ?? null,
    payment_method: i.status === 'succeeded' ? 'pm_1' : null,
    latest_charge: {
      id: `ch_${i.id}`,
      amount: i.amount,
      amount_refunded: 0,
      created: Math.floor(Date.now() / 1000),
      payment_method_details: { type: 'card' },
    },
    client_secret: `${i.id}_secret`,
    metadata: Object.fromEntries(
      Object.entries(i.params).flatMap(([k, v]) => {
        const m = /^metadata\[(.+)\]$/.exec(k);
        return m?.[1] === undefined ? [] : [[m[1], v]];
      }),
    ),
    last_payment_error: null,
  });
  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    if (stripe.down) return answer({ error: { type: 'api_error', message: 'down' } }, 500);
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    const params = Object.fromEntries(
      new URLSearchParams(typeof init.body === 'string' ? init.body : ''),
    );
    const secretKey = (new Headers(init.headers).get('authorization') ?? '').replace('Bearer ', '');
    if (method === 'POST' && path === '/v1/customers') return answer({ id: 'cus_1' });
    if (method === 'POST' && path === '/v1/payment_intents') {
      const created: FakeIntent = {
        id: `pi_${String(stripe.intents.size + 1)}`,
        status: params['confirm'] === 'true' ? 'succeeded' : 'requires_payment_method',
        amount: Number(params['amount']),
        secretKey,
        params,
      };
      stripe.intents.set(created.id, created);
      return answer(asStripe(created));
    }
    const hosted = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
    const page = hosted?.[1] === undefined ? undefined : stripe.pages.get(hosted[1]);
    if (hosted?.[1] !== undefined && page !== undefined) {
      if (hosted[2] !== undefined) {
        if (page.status !== 'open')
          return answer({ error: { type: 'invalid_request_error', message: 'not open' } }, 400);
        page.status = 'expired';
      }
      return answer({
        id: hosted[1],
        payment_status: 'unpaid',
        url: null,
        amount_total: 9000,
        currency: 'eur',
        metadata: {},
        ...page,
      });
    }
    const match = /^\/v1\/payment_intents\/([^/]+)(\/cancel)?$/.exec(path);
    const current = match?.[1] === undefined ? undefined : stripe.intents.get(match[1]);
    if (current === undefined || current.secretKey !== secretKey)
      return answer({ error: { type: 'invalid_request_error', message: 'No such object' } }, 404);
    if (match?.[2] !== undefined) {
      if (current.status === 'succeeded')
        return answer({ error: { type: 'invalid_request_error', message: 'succeeded' } }, 400);
      current.status = 'canceled';
    }
    return answer(asStripe(current));
  };
  return { stripe, fetch };
}

const PUBLIC = { type: 'system', id: null, canReadSensitive: false };

export const LIVE_KEY = 'sk_live_0123456789abcdef';
export const TEST_KEY = 'sk_test_0123456789abcdef';

export interface SeatsWorld extends CommerceWorld {
  stripe: FakeStripe;
  call<T = Record<string, unknown>>(op: string, input: unknown): Promise<T>;
  /** Seat reservations due now, as the TenantDb alarm runs them. */
  release(): Promise<{ settledTenant: string | null }>;
  /** A product with a capacity and an active checkout selling it. */
  sell(
    definition?: Record<string, unknown>,
    options?: { capacity?: number | null; price?: number; status?: 'draft' | 'active' },
  ): { checkoutId: string; productId: string };
  pay(
    checkoutId: string,
    payload?: Record<string, unknown>,
    test?: string,
  ): Promise<{ session_token: string; intent: { kind: string } }>;
  /** Marks the last payment as collected and lets the page complete. */
  confirm(token: string): Promise<Record<string, unknown>>;
}

export function seatsWorld(): SeatsWorld {
  const w = commerceWorld();
  w.t.clock.now = Date.now();
  const { stripe, fetch } = fakeStripe();
  overrideAuthServices(async () => ({ now: () => w.t.clock.now }) as unknown as AuthServices);
  overrideCommerceRuntime(() => ({
    now: () => w.t.clock.now,
    secretBox: {
      encrypt: async (plain: string) => `enc:${plain}`,
      decrypt: async (enc: string) => enc.replace(/^enc:/, ''),
    } as never,
    fetch,
    limiter: { consume: async () => ({ allowed: true }) } as never,
  }));
  w.t.op('stripe.saveAccount', {
    tenantId: 'tenant_test',
    publishableKey: 'pk_live_0123456789abcdef',
    secret: { enc: `enc:${LIVE_KEY}`, hint: 'cdef' },
    webhook: null,
  });
  const ctx = {
    env: {} as Env,
    executionCtx: { waitUntil: () => undefined } as unknown as ExecutionContext,
    tenant: { id: 'tenant_test', slug: 'demo', name: 'Demo' },
    client: {
      ip: null,
      userAgent: null,
      country: null,
      visitorId: 'v',
      referer: null,
      acceptLanguage: 'it',
    },
    crm: async (op: string, input: unknown) => {
      try {
        return (w.t.op as (op: string, input: unknown, actor: unknown) => unknown)(
          op,
          input,
          PUBLIC,
        );
      } catch (error) {
        const shape = (error as { shape?: CrmErrorShape }).shape;
        if (shape === undefined) throw error;
        throw new GatewayError(shape.status, shape.code, shape.message, shape.details);
      }
    },
  } as unknown as GatewayContext;
  const call = async <T>(op: string, input: unknown): Promise<T> => {
    const handler = checkoutGatewayHandlers[op];
    if (handler === undefined) throw new Error(`no handler ${op}`);
    return (await handler(ctx, input)) as T;
  };
  let products = 0;
  return Object.assign(w, {
    stripe,
    call,
    release: () => releaseSeatHolds({} as Env, w.t.op as unknown as TenantCall),
    sell(
      definition: Record<string, unknown> = {},
      {
        capacity = null,
        price = 9000,
        status = 'active' as const,
      }: {
        capacity?: number | null;
        price?: number;
        status?: 'draft' | 'active';
      } = {},
    ) {
      products += 1;
      const product = w.t.op('products.create', {
        name: `Sabato ${String(products)}`,
        price_minor: price,
        currency: 'EUR',
        tax_rate_bps: 0,
        capacity,
      } as CrmOpInput<'products.create'>);
      const checkout = w.t.op('checkouts.create', {
        name: 'Corso',
        status,
        definition: {
          items: [{ id: 'sat', kind: 'product', ref_id: product.id }],
          ...definition,
          settings: {
            allow_quantity: true,
            item_selection: 'one',
            ...(definition['settings'] as object | undefined),
          },
        },
      });
      return { checkoutId: checkout.id, productId: product.id };
    },
    pay(checkoutId: string, payload: Record<string, unknown> = {}, test?: string) {
      return call<{ session_token: string; intent: { kind: string } }>('checkout.session', {
        checkoutId,
        ...(test === undefined ? {} : { test }),
        payload: {
          buyer: { email: 'anna@example.test', given_name: 'Anna', family_name: 'Esempio' },
          ...payload,
        },
      });
    },
    async confirm(token: string) {
      const last = [...stripe.intents.values()].at(-1);
      if (last !== undefined) last.status = 'succeeded';
      return call<Record<string, unknown>>('checkout.complete', { token });
    },
  }) as SeatsWorld;
}

export function restore(): void {
  overrideCommerceRuntime(null);
  overrideAuthServices(null);
}

/** `details` of a refused call, as `path: message`. */
export async function refusal(run: Promise<unknown>): Promise<string[]> {
  const error: unknown = await run.then(
    () => null,
    (e: unknown) => e,
  );
  if (error === null) return [];
  if (!(error instanceof GatewayError)) throw error;
  const details = error.details ?? [];
  return details.length > 0
    ? details.map((d) => `${d.path}: ${d.message}`)
    : [`${error.code}: ${error.message}`];
}
