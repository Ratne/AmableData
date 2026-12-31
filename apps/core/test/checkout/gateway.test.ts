import { afterEach, describe, expect, it, vi } from 'vitest';
import { overrideAuthServices, type AuthServices } from '../../src/auth/services';
import * as apps from '../../src/apps/store';
import { checkoutGatewayHandlers } from '../../src/checkout/gateway';
import type { StripePaymentIntent, StripeRefund } from '../../src/commerce/stripe/client';
import { overrideCommerceRuntime } from '../../src/commerce/stripe/runtime';
import { signStripePayload } from '../../src/commerce/stripe/webhook';
import type { Env } from '../../src/env';
import type { GatewayContext } from '../../src/public/context';
import { commerceWorld, type CommerceWorld } from '../commerce/helpers';

const WEBHOOK_SECRET = 'whsec_gateway_test';

interface FakeStripe {
  intents: Map<string, StripePaymentIntent>;
  refunds: StripeRefund[];
  requests: Array<{
    method: string;
    path: string;
    body: URLSearchParams;
    idempotencyKey: string | null;
  }>;
  /** What a confirmed saved-method charge answers. */
  chargeStatus: StripePaymentIntent['status'];
}

function intent(id: string, fields: Partial<StripePaymentIntent>): StripePaymentIntent {
  return {
    id,
    status: 'requires_payment_method',
    amount: 0,
    amount_received: 0,
    currency: 'eur',
    customer: 'cus_1',
    payment_method: null,
    latest_charge: {
      id: `ch_${id}`,
      amount: fields.amount ?? 0,
      amount_refunded: 0,
      created: Math.floor(Date.now() / 1000),
      payment_method_details: { type: 'card' },
    },
    client_secret: `${id}_secret`,
    metadata: {},
    last_payment_error: null,
    ...fields,
  } as StripePaymentIntent;
}

function fakeStripe(): {
  stripe: FakeStripe;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
} {
  const stripe: FakeStripe = {
    intents: new Map(),
    refunds: [],
    requests: [],
    chargeStatus: 'succeeded',
  };
  let seq = 0;
  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname;
    const method = init.method ?? 'GET';
    const body = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
    const headers = new Headers(init.headers);
    stripe.requests.push({ method, path, body, idempotencyKey: headers.get('idempotency-key') });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    const metadata: Record<string, string> = {};
    const paymentMethodTypes = [...body.entries()]
      .flatMap(([key, value]) => {
        const match = /^payment_method_types\[(\d+)\]$/.exec(key);
        return match?.[1] === undefined ? [] : [{ index: Number(match[1]), value }];
      })
      .sort((a, b) => a.index - b.index)
      .map(({ value }) => value);
    for (const [k, v] of body) {
      const m = /^metadata\[(.+)\]$/.exec(k);
      if (m?.[1] !== undefined) metadata[m[1]] = v;
    }
    if (method === 'GET' && path === '/v1/refunds') {
      const chargeId = parsedUrl.searchParams.get('charge');
      const startingAfter = parsedUrl.searchParams.get('starting_after');
      const limit = Number(parsedUrl.searchParams.get('limit') ?? '10');
      const all = stripe.refunds
        .filter(
          (refund) =>
            (typeof refund.charge === 'string' ? refund.charge : refund.charge?.id) === chargeId,
        )
        .sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
      const start =
        startingAfter === null ? 0 : all.findIndex((refund) => refund.id === startingAfter) + 1;
      const data = all.slice(Math.max(start, 0), Math.max(start, 0) + limit);
      return json({ data, has_more: Math.max(start, 0) + data.length < all.length });
    }
    if (method === 'POST' && path === '/v1/customers')
      return json({ id: 'cus_1', email: body.get('email') });
    if (method === 'POST' && path === '/v1/payment_intents') {
      seq += 1;
      const id = `pi_${String(seq)}`;
      const amount = Number(body.get('amount'));
      const confirmed = body.get('confirm') === 'true';
      const status = confirmed ? stripe.chargeStatus : 'requires_payment_method';
      const created = intent(id, {
        amount,
        currency: body.get('currency') ?? 'eur',
        status,
        amount_received: status === 'succeeded' ? amount : 0,
        payment_method: body.get('payment_method'),
        metadata,
        ...(paymentMethodTypes.length === 0 ? {} : { payment_method_types: paymentMethodTypes }),
        ...(body.get('automatic_payment_methods[enabled]') === 'true'
          ? { automatic_payment_methods: { enabled: true } }
          : {}),
      });
      stripe.intents.set(id, created);
      return json(created);
    }
    const cancel = /^\/v1\/payment_intents\/([^/]+)\/cancel$/.exec(path);
    if (method === 'POST' && cancel?.[1] !== undefined) {
      const current = stripe.intents.get(cancel[1]);
      if (current === undefined) return new Response('{}', { status: 404 });
      const canceled = { ...current, status: 'canceled' as const };
      stripe.intents.set(current.id, canceled);
      return json(canceled);
    }
    const one = /^\/v1\/payment_intents\/([^/]+)$/.exec(path);
    if (one?.[1] !== undefined) {
      const current = stripe.intents.get(one[1]);
      if (current === undefined) return new Response('{}', { status: 404 });
      if (method === 'POST') {
        const updated = {
          ...current,
          amount: Number(body.get('amount') ?? current.amount),
          metadata: { ...current.metadata, ...metadata },
        };
        stripe.intents.set(current.id, updated);
        return json(updated);
      }
      return json(current);
    }
    return new Response(
      JSON.stringify({
        error: { type: 'invalid_request_error', message: `unexpected ${method} ${path}` },
      }),
      { status: 400 },
    );
  };
  return { stripe, fetch };
}

function gateway(w: CommerceWorld): {
  stripe: FakeStripe;
  call: (op: string, input: unknown) => Promise<unknown>;
} {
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
    publishableKey: 'pk_test_0123456789abcdef',
    secret: { enc: 'enc:sk_test_0123456789abcdef', hint: 'cdef' },
    webhook: { enc: `enc:${WEBHOOK_SECRET}`, hint: 'test' },
  });
  const ctx = {
    env: { ENVIRONMENT: 'dev' } as unknown as Env,
    executionCtx: { waitUntil: () => undefined } as unknown as ExecutionContext,
    tenant: { id: 'tenant_test', slug: 'demo', name: 'Demo' },
    client: {
      ip: null,
      userAgent: null,
      country: null,
      visitorId: 'v_gw',
      referer: null,
      acceptLanguage: 'en',
    },
    tenantDb: () => {
      throw new Error('not used');
    },
    crm: async (op: string, input: unknown) =>
      (w.t.op as (op: string, input: unknown) => unknown)(op, input),
  } as unknown as GatewayContext;
  return {
    stripe,
    call: (op, input) => {
      const handler = checkoutGatewayHandlers[op];
      if (handler === undefined) throw new Error(`no handler ${op}`);
      return handler(ctx, input);
    },
  };
}

async function webhook(
  call: (op: string, input: unknown) => Promise<unknown>,
  event: unknown,
  secret = WEBHOOK_SECRET,
  at = Date.now(),
) {
  const payload = JSON.stringify(event);
  const t = Math.floor(at / 1000);
  const signature = `t=${String(t)},v1=${await signStripePayload(secret, t, payload)}`;
  return call('checkout.stripeWebhook', { payload, signature });
}

afterEach(() => {
  vi.restoreAllMocks();
  overrideCommerceRuntime(null);
  overrideAuthServices(null);
});

describe('checkout gateway', () => {
  it.each([
    ['hidden', ''],
    ['optional', 'Scala B'],
  ])('bills an address whose second line is %s', async (address_line2, line2) => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { call } = gateway(w);
    vi.spyOn(apps, 'installFor').mockResolvedValue({
      status: 'active',
      source: 'catalog',
      scopes: ['orders:read'],
    } as never);
    const mapping = { method: 1, account: 1, code: 'MP08' };
    const vat = { type_id: 1, rate_bps: 2200, nature: '' };
    w.t.op('fic.config.publish', {
      appId: 'fattureincloud',
      revision: '00000000-0000-4000-8000-000000000001',
      companyId: 123,
      config: {
        payments: { card: mapping, paypal: mapping, direct_debit: mapping, other: mapping },
        vat: { IT: vat, DE: vat, EU_B2B: { type_id: 4, rate_bps: 0, nature: 'N4' } },
        template: null,
        auto_send_sdi: false,
      },
    });
    // The address stays hidden: billing asks for it anyway.
    const checkout = w.t.op('checkouts.create', {
      name: 'Billed',
      status: 'active',
      definition: {
        items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
        contact: { address_line2 },
        settings: { billing_enabled: true },
      },
    });
    const address = { line1: 'Via Roma 1', city: 'Roma', postal_code: '00100', country: 'IT' };
    await call('checkout.session', {
      checkoutId: checkout.id,
      payload: {
        buyer: {
          email: 'billed@example.test',
          given_name: 'Anna',
          family_name: 'Esempio',
          address: { ...address, line2: 'Scala B' },
        },
        billing: { customer_type: 'private', tax_code: 'RSSMRA80A01H501U' },
      },
    });
    const [stored] = w.t.db.all<{ billing_protected_data: string }>(
      'SELECT billing_protected_data FROM crm_checkout_sessions',
    );
    expect(JSON.parse(stored!.billing_protected_data.slice(4))).toMatchObject({
      buyer: { address: { ...address, line2 } },
    });
  });

  it('settles a payment while ignoring a historical sensitive mapping to an ordinary CRM field', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    for (const [key, sensitive] of [
      ['vault', true],
      ['public_note', false],
      ['ordinary', false],
    ] as const) {
      w.t.op('customFields.create', {
        entity: 'contact',
        data: { key, label: key, type: 'TEXT', sensitive },
      });
    }
    const contact = w.t.op('contacts.create', {
      emails: [{ email: 'historical-buyer@example.test' }],
      custom_fields: { public_note: 'Existing value' },
    });
    const supported = [
      { id: 'f_vault', kind: 'text', key: 'vault', sensitive: true, map_to: 'custom.vault' },
      { id: 'f_ordinary', kind: 'text', key: 'ordinary', map_to: 'custom.ordinary' },
    ] as const;
    const checkout = w.t.op('checkouts.create', {
      name: 'Legacy mapping checkout',
      status: 'active',
      definition: {
        items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
        crm: { update_policy: 'overwrite' },
        fields: [...supported],
      },
    });
    w.t.db.run(
      'UPDATE crm_checkouts SET definition = ? WHERE id = ?',
      JSON.stringify({
        ...checkout.definition,
        fields: [
          ...supported,
          {
            id: 'f_legacy',
            kind: 'text',
            key: 'legacy_note',
            sensitive: true,
            map_to: 'custom.public_note',
          },
        ],
      }),
      checkout.id,
    );
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const session = (await call('checkout.session', {
        checkoutId: checkout.id,
        payload: {
          buyer: {
            email: 'historical-buyer@example.test',
            given_name: 'Synthetic',
            family_name: 'Buyer',
          },
          values: {
            legacy_note: 'Synthetic skipped value',
            vault: 'Private fixture',
            ordinary: 'Ordinary fixture',
          },
        },
      })) as { session_token: string; intent: { kind: string } };
      expect(session.intent.kind).toBe('payment');
      expect(warned.mock.calls).toEqual([
        ['[checkout] incompatible sensitive mappings skipped', { fields: ['legacy_note'] }],
      ]);
      const pi = stripe.intents.get('pi_1');
      if (pi === undefined) throw new Error('intent missing');
      const paid = {
        ...pi,
        status: 'succeeded' as const,
        amount_received: pi.amount,
        payment_method: 'pm_1',
      };
      stripe.intents.set(pi.id, paid);
      expect(
        await webhook(call, {
          id: 'evt_paid_mapping',
          type: 'payment_intent.succeeded',
          data: { object: paid },
        }),
      ).toEqual({ received: true });
      expect(await call('checkout.complete', { token: session.session_token })).toMatchObject({
        status: 'paid',
      });
      expect(w.t.op('orders.list', { limit: 10 }).data).toEqual([
        expect.objectContaining({ status: 'paid', contact_id: contact.id }),
      ]);
      expect(w.t.op('contacts.get', { id: contact.id }).custom_fields).toEqual({
        public_note: 'Existing value',
        vault: 'Private fixture',
        ordinary: 'Ordinary fixture',
      });
    } finally {
      warned.mockRestore();
    }
  });

  it('opens the intent, settles it from a signed webhook and charges an upsell with one click', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const c = w.t.op('checkouts.create', {
      name: 'Launch',
      status: 'active',
      definition: {
        items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
        offers: [{ key: 'up', ref_id: w.mug, title: 'Mug' }],
        settings: { first_offer: 'up' },
      },
    });
    const session = (await call('checkout.session', {
      checkoutId: c.id,
      payload: {
        buyer: { email: 'buyer@example.com', given_name: 'Mary', family_name: 'Shelley' },
        tracking: { utm_source: 'ads' },
      },
    })) as { session_token: string; intent: { kind: string; client_secret: string } };
    expect(session.intent).toEqual({
      kind: 'payment',
      client_secret: 'pi_1_secret',
      redirect_url: null,
    });
    const created = stripe.requests.find((r) => r.path === '/v1/payment_intents');
    expect(created?.body.get('setup_future_usage')).toBe('off_session');
    expect(created?.body.get('metadata[amable_kind]')).toBe('checkout');

    // A re-submit keeps the same token and the same intent.
    const again = (await call('checkout.session', {
      checkoutId: c.id,
      payload: {
        buyer: { email: 'buyer@example.com', given_name: 'Mary', family_name: 'Shelley' },
        tracking: { utm_source: 'ads' },
        session_token: session.session_token,
      },
    })) as { session_token: string; intent: { client_secret: string } };
    expect(again.session_token).toBe(session.session_token);
    expect(again.intent.client_secret).toBe('pi_1_secret');
    expect(
      stripe.requests.filter((r) => r.method === 'POST' && r.path === '/v1/payment_intents'),
    ).toHaveLength(1);

    const pi = stripe.intents.get('pi_1');
    if (pi === undefined) throw new Error('intent missing');
    const paidIntent = {
      ...pi,
      status: 'succeeded',
      amount_received: pi.amount,
      payment_method: 'pm_1',
    };
    stripe.intents.set('pi_1', paidIntent as StripePaymentIntent);
    const event = { id: 'evt_1', type: 'payment_intent.succeeded', data: { object: paidIntent } };
    await expect(webhook(call, event, 'whsec_wrong')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_signature',
    });
    expect(await webhook(call, event)).toEqual({ received: true });
    expect(await webhook(call, event)).toEqual({ received: true });

    const completed = (await call('checkout.complete', { token: session.session_token })) as {
      status: string;
      next: unknown;
    };
    expect(completed).toMatchObject({ status: 'paid', next: { kind: 'offer', url: null } });
    const orders = w.t.op('orders.list', { limit: 10 }).data;
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      status: 'paid',
      source: 'checkout',
      analytics_visitor_id: 'v_gw',
    });

    const accepted = (await call('checkout.offerAccept', {
      token: session.session_token,
      offerKey: 'up',
    })) as { status: string; next: unknown };
    expect(accepted).toMatchObject({ status: 'paid', next: { kind: 'thank_you' } });
    const charge = stripe.requests.filter(
      (r) => r.method === 'POST' && r.path === '/v1/payment_intents',
    )[1];
    expect(charge?.body.get('payment_method')).toBe('pm_1');
    expect(charge?.body.get('confirm')).toBe('true');
    expect(charge?.idempotencyKey).toMatch(/^offer:.+:up:1$/);
    // A second click after the payment does not charge again.
    const twice = (await call('checkout.offerAccept', {
      token: session.session_token,
      offerKey: 'up',
    })) as { status: string };
    expect(twice.status).toBe('failed');
    expect(
      stripe.requests.filter((r) => r.method === 'POST' && r.path === '/v1/payment_intents'),
    ).toHaveLength(2);
    expect(
      w.t.op('orders.list', { limit: 10 }).data.filter((o) => o.status === 'paid'),
    ).toHaveLength(2);
  });

  it('cancels the old card intent before changing the buyer or payment method on a reused session', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const accountId = w.t.op('bankAccounts.create', {
      label: 'Main',
      holder: 'Demo Srl',
      iban: 'IT60 X054 2811 1010 0000 0123 456',
      bic: 'BPMOIT22',
      bank_name: 'Banca Demo',
      instructions: '',
    }).id;
    const c = w.t.op('checkouts.create', {
      name: 'Changeable payment',
      status: 'active',
      definition: {
        items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
        payments: { card: true, bank_transfer: { enabled: true, account_id: accountId } },
      },
    });
    const first = (await call('checkout.session', {
      checkoutId: c.id,
      payload: {
        buyer: { email: 'buyer@example.com', given_name: 'Mary', family_name: 'Shelley' },
      },
    })) as { session_token: string; intent: { kind: string; client_secret: string } };
    expect(first.intent.kind).toBe('payment');

    const second = (await call('checkout.session', {
      checkoutId: c.id,
      payload: {
        buyer: { email: 'new@example.com', given_name: 'Mary', family_name: 'Shelley' },
        payment_method: 'bank_transfer',
        session_token: first.session_token,
      },
    })) as { session_token: string; intent: { kind: string; client_secret: string | null } };

    expect(stripe.intents.get('pi_1')?.status).toBe('canceled');
    expect(second).toMatchObject({
      session_token: first.session_token,
      intent: { kind: 'bank_transfer' },
    });
    expect(
      stripe.requests.filter(
        (r) => r.method === 'POST' && r.path === '/v1/payment_intents/pi_1/cancel',
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['ISK', 100],
    ['UGX', 100],
    ['CLP', 1],
  ])(
    'charges, updates, settles and refunds %s in the units Stripe counts (x%i)',
    async (currency, factor) => {
      const w = commerceWorld();
      w.t.clock.now = Date.now();
      const { stripe, call } = gateway(w);
      const product = (name: string, price_minor: number) =>
        w.t.op('products.create', { name, price_minor, currency }).id;
      const c = w.t.op('checkouts.create', {
        name: 'Whole units',
        status: 'active',
        definition: {
          items: [{ id: 'i1', kind: 'product', ref_id: product('Course', 5_000) }],
          offers: [{ key: 'up', ref_id: product('Mug', 700), title: 'Mug' }],
          settings: { first_offer: 'up', allow_quantity: true },
        },
      });
      const submit = (quantity: number, token?: string) =>
        call('checkout.session', {
          checkoutId: c.id,
          payload: {
            buyer: { email: 'buyer@example.com', given_name: 'Mary', family_name: 'Shelley' },
            selection: { items: ['i1'], quantities: { i1: quantity } },
            ...(token === undefined ? {} : { session_token: token }),
          },
        }) as Promise<{ session_token: string }>;
      const { session_token: token } = await submit(1);
      expect(stripe.intents.get('pi_1')?.amount).toBe(5_000 * factor);
      // Same attempt: the intent is reused. A changed total cancels it and opens a new one.
      const updates = () =>
        stripe.requests.filter((r) => r.method === 'POST' && r.path === '/v1/payment_intents/pi_1')
          .length;
      await submit(1, token);
      expect(updates()).toBe(0);
      expect(stripe.intents.size).toBe(1);
      await submit(2, token);
      expect(stripe.intents.size).toBe(2);
      expect(updates()).toBe(0);
      expect(stripe.intents.get('pi_1')?.status).toBe('canceled');
      const pi = stripe.intents.get('pi_2');
      if (pi === undefined) throw new Error('intent missing');
      expect(pi.amount).toBe(10_000 * factor);

      const paid = {
        ...pi,
        status: 'succeeded',
        amount_received: pi.amount,
        payment_method: 'pm_1',
      } as StripePaymentIntent;
      stripe.intents.set('pi_2', paid);
      await webhook(call, {
        id: 'evt_1',
        type: 'payment_intent.succeeded',
        data: { object: paid },
      });
      const [order] = w.t.op('orders.list', { limit: 10 }).data;
      expect(order).toMatchObject({
        status: 'paid',
        currency,
        total_minor: 10_000,
        paid_minor: 10_000,
      });

      expect(await call('checkout.offerAccept', { token, offerKey: 'up' })).toMatchObject({
        status: 'paid',
      });
      expect(stripe.intents.get('pi_3')?.amount).toBe(700 * factor);
      expect(
        w.t
          .op('orders.list', { limit: 10 })
          .data.map((o) => o.paid_minor)
          .sort(),
      ).toEqual([10_000, 700]);

      const charge = {
        id: 'ch_1',
        object: 'charge',
        payment_intent: 'pi_2',
        amount_refunded: 4_000 * factor,
        currency: currency.toLowerCase(),
        refunds: {
          data: [
            {
              id: 're_pending',
              object: 'refund',
              amount: 1_000 * factor,
              currency: currency.toLowerCase(),
              status: 'pending',
              charge: 'ch_1',
              payment_intent: 'pi_2',
              reason: null,
              metadata: {},
            },
            {
              id: 're_succeeded',
              object: 'refund',
              amount: 3_000 * factor,
              currency: currency.toLowerCase(),
              status: 'succeeded',
              charge: 'ch_1',
              payment_intent: 'pi_2',
              reason: null,
              metadata: {},
            },
          ],
        },
      };
      stripe.refunds = charge.refunds.data.map((refund, index) => ({
        ...refund,
        object: 'refund' as const,
        status: refund.status as StripeRefund['status'],
        failure_reason: null,
        created: index + 1,
      }));
      await webhook(call, { id: 'evt_2', type: 'charge.refunded', data: { object: charge } });
      expect(w.t.op('orders.get', { id: order?.id ?? '' })).toMatchObject({
        refunded_minor: 3_000,
      });
      const completedPending = {
        id: 're_pending',
        object: 'refund',
        amount: 1_000 * factor,
        currency: currency.toLowerCase(),
        status: 'succeeded',
        charge: 'ch_1',
        payment_intent: 'pi_2',
        failure_reason: null,
        reason: null,
        metadata: {},
        created: 1,
      } as const;
      stripe.refunds = stripe.refunds.map((refund) =>
        refund.id === 're_pending' ? completedPending : refund,
      );
      await webhook(call, {
        id: 'evt_3',
        type: 'refund.updated',
        data: {
          object: completedPending,
        },
      });
      expect(w.t.op('orders.get', { id: order?.id ?? '' })).toMatchObject({
        refunded_minor: 4_000,
      });
    },
  );

  it('migrates old cumulative refund markers without double-counting later Stripe refunds', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ product_id: w.course }],
    });
    const payment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 4_000, method: 'card', transaction_id: 'pi_legacy' },
    });
    w.t.op('refunds.record', {
      orderId: order.id,
      data: {
        amount_minor: 2_000,
        payment_id: payment.id,
        transaction_id: 'stripe:ch_legacy:2000',
      },
    });
    // Stripe lists newest first; these refunds share a second and the newer
    // refund ID sorts lexically before the historical one.
    stripe.refunds = [
      {
        id: 're_a_new',
        object: 'refund',
        created: 100,
        amount: 1_000,
        currency: 'eur',
        status: 'succeeded',
        charge: 'ch_legacy',
        payment_intent: 'pi_legacy',
        failure_reason: null,
        reason: null,
      },
      {
        id: 're_z_legacy',
        object: 'refund',
        created: 100,
        amount: 2_000,
        currency: 'eur',
        status: 'succeeded',
        charge: 'ch_legacy',
        payment_intent: 'pi_legacy',
        failure_reason: null,
        reason: null,
      },
    ];
    const charge = {
      id: 'ch_legacy',
      object: 'charge',
      payment_intent: 'pi_legacy',
      amount_refunded: 3_000,
      currency: 'eur',
      refunds: { data: stripe.refunds },
    };

    await webhook(call, { id: 'evt_legacy_1', type: 'charge.refunded', data: { object: charge } });
    await webhook(call, { id: 'evt_legacy_2', type: 'charge.refunded', data: { object: charge } });

    expect(w.t.op('orders.get', { id: order.id })).toMatchObject({ refunded_minor: 3_000 });
    expect(
      w.t
        .op('refunds.list', { order_id: order.id, limit: 10 })
        .data.map((refund) => [refund.transaction_id, refund.amount_minor]),
    ).toEqual([
      ['stripe:re_a_new', 1_000],
      ['stripe:ch_legacy:2000', 2_000],
    ]);
  });

  it('uses the current Stripe refund state when a stale succeeded webhook arrives after failure', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ product_id: w.course }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 4_000, method: 'card', transaction_id: 'pi_late_refund' },
    });
    stripe.refunds = [
      {
        id: 're_late_failure',
        object: 'refund',
        created: 100,
        amount: 1_000,
        currency: 'eur',
        status: 'failed',
        charge: 'ch_late_refund',
        payment_intent: 'pi_late_refund',
        failure_reason: 'insufficient_funds',
        reason: null,
        metadata: {},
      },
    ];
    const stale = {
      id: 're_late_failure',
      object: 'refund',
      created: 100,
      amount: 1_000,
      currency: 'eur',
      status: 'succeeded',
      charge: 'ch_late_refund',
      payment_intent: 'pi_late_refund',
      failure_reason: null,
      reason: null,
      metadata: {},
    };

    await webhook(call, {
      id: 'evt_late_refund_success',
      type: 'refund.updated',
      data: { object: stale },
    });

    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(0);
    expect(w.t.op('refunds.list', { order_id: order.id, limit: 10 }).data).toEqual([]);
  });

  it('holds a Stripe refund whose currency differs from the CRM payment currency', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ product_id: w.course }],
    });
    w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 4_000, method: 'card', transaction_id: 'pi_currency_check' },
    });
    const refund = {
      id: 're_currency_mismatch',
      object: 'refund',
      created: 100,
      amount: 1_234,
      currency: 'usd',
      status: 'succeeded',
      charge: 'ch_currency_check',
      payment_intent: 'pi_currency_check',
      failure_reason: null,
      reason: null,
      metadata: {},
    } as const;
    stripe.refunds = [refund];

    await expect(
      webhook(call, {
        id: 'evt_currency_mismatch',
        type: 'refund.updated',
        data: { object: refund },
      }),
    ).rejects.toThrow('Stripe refund currency does not match the CRM payment');
    expect(w.t.op('orders.get', { id: order.id }).refunded_minor).toBe(0);
    expect(w.t.op('refunds.list', { order_id: order.id, limit: 10 }).data).toEqual([]);
  });

  it('returns a retryable failure when a Stripe refund arrives before its payment', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ product_id: w.course }],
    });
    stripe.refunds = [
      {
        id: 're_early',
        object: 'refund',
        created: 100,
        amount: 1_000,
        currency: 'eur',
        status: 'succeeded',
        charge: 'ch_early',
        payment_intent: 'pi_early',
        failure_reason: null,
      },
    ];
    const event = {
      id: 'evt_refund_before_payment',
      type: 'refund.updated',
      data: {
        object: {
          ...stripe.refunds[0],
          reason: null,
          metadata: {},
        },
      },
    };

    await expect(webhook(call, event)).rejects.toMatchObject({
      status: 503,
      code: 'stripe_refund_payment_missing',
    });
    const payment = w.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 4_000, method: 'card', transaction_id: 'pi_early' },
    });
    expect(payment.amount_minor).toBe(4_000);

    await expect(webhook(call, event)).resolves.toEqual({ received: true });
    expect(w.t.op('orders.get', { id: order.id })).toMatchObject({ refunded_minor: 1_000 });
  });

  it('asks the buyer back for 3-D Secure on an upsell, then confirms it', async () => {
    const w = commerceWorld();
    w.t.clock.now = Date.now();
    const { stripe, call } = gateway(w);
    const c = w.t.op('checkouts.create', {
      name: 'Launch',
      status: 'active',
      definition: {
        items: [{ id: 'i1', kind: 'product', ref_id: w.course }],
        offers: [{ key: 'up', ref_id: w.mug, title: 'Mug' }],
        settings: { first_offer: 'up' },
      },
    });
    const session = (await call('checkout.session', {
      checkoutId: c.id,
      payload: {
        buyer: { email: 'buyer@example.com', given_name: 'Mary', family_name: 'Shelley' },
      },
    })) as { session_token: string };
    const pi = stripe.intents.get('pi_1');
    if (pi === undefined) throw new Error('intent missing');
    stripe.intents.set('pi_1', {
      ...pi,
      status: 'succeeded',
      amount_received: pi.amount,
      payment_method: 'pm_1',
    } as StripePaymentIntent);
    await call('checkout.complete', { token: session.session_token });

    stripe.chargeStatus = 'requires_action';
    const pending = (await call('checkout.offerAccept', {
      token: session.session_token,
      offerKey: 'up',
    })) as Record<string, unknown>;
    expect(pending).toMatchObject({
      status: 'requires_action',
      client_secret: 'pi_2_secret',
      publishable_key: 'pk_test_0123456789abcdef',
    });
    const upsell = stripe.intents.get('pi_2');
    if (upsell === undefined) throw new Error('upsell intent missing');
    stripe.intents.set('pi_2', {
      ...upsell,
      status: 'succeeded',
      amount_received: upsell.amount,
    } as StripePaymentIntent);
    const confirmed = (await call('checkout.offerConfirm', {
      token: session.session_token,
      offerKey: 'up',
    })) as Record<string, unknown>;
    expect(confirmed).toMatchObject({ status: 'paid', next: { kind: 'thank_you' } });
    expect(
      stripe.requests.filter((r) => r.method === 'POST' && r.path === '/v1/payment_intents'),
    ).toHaveLength(2);
  });
});
