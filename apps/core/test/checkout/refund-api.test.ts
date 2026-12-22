import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { overrideCommerceRuntime } from '../../src/commerce/stripe/runtime';
import { fakeTenantDbNamespace } from '../crm/helpers';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';

const BASE = '/api/v2/t/shop';

interface FakeStripe {
  refunded: number;
  requests: Array<{
    method: string;
    path: string;
    body: URLSearchParams;
    idempotencyKey: string | null;
  }>;
  /** Next refund answers this Stripe error instead. */
  failNext: string | null;
  failNextStatus: number;
  /** Next new refund is committed by Stripe but its response is lost. */
  loseNextRefundResponse: boolean;
  /** Status returned for the next refund response. */
  nextStatus: 'pending' | 'succeeded' | null;
  currency: string;
  intentCurrency: string;
}

const stripe: FakeStripe = {
  refunded: 0,
  requests: [],
  failNext: null,
  failNextStatus: 400,
  loseNextRefundResponse: false,
  nextStatus: null,
  currency: 'EUR',
  intentCurrency: 'EUR',
};
const CHARGE_AMOUNT = 12_200;
const seenKeys = new Map<string, unknown>();

async function fakeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const path = new URL(url).pathname;
  const method = init.method ?? 'GET';
  const body = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
  const idempotencyKey = new Headers(init.headers).get('idempotency-key');
  stripe.requests.push({ method, path, body, idempotencyKey });
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  if (method === 'GET' && path === '/v1/balance') return json({ object: 'balance' });
  if (method === 'GET' && path === '/v1/payment_intents/pi_1') {
    return json({
      id: 'pi_1',
      status: 'succeeded',
      amount: CHARGE_AMOUNT,
      amount_received: CHARGE_AMOUNT,
      currency: stripe.intentCurrency.toLowerCase(),
    });
  }
  if (method === 'GET' && path.startsWith('/v1/refunds/')) {
    const id = decodeURIComponent(path.slice('/v1/refunds/'.length));
    const refund = [...seenKeys.values()].find(
      (value) => typeof value === 'object' && value !== null && 'id' in value && value.id === id,
    );
    return refund === undefined
      ? json({ error: { type: 'invalid_request_error', message: 'refund not found' } }, 404)
      : json(refund);
  }
  if (method === 'POST' && path === '/v1/refunds') {
    if (stripe.failNext !== null) {
      const message = stripe.failNext;
      stripe.failNext = null;
      const status = stripe.failNextStatus;
      stripe.failNextStatus = 400;
      return json({ error: { type: 'invalid_request_error', message } }, status);
    }
    if (idempotencyKey !== null && seenKeys.has(idempotencyKey))
      return json(seenKeys.get(idempotencyKey));
    const amount = Number(body.get('amount'));
    const status = stripe.nextStatus ?? 'succeeded';
    stripe.nextStatus = null;
    if (status === 'succeeded') stripe.refunded += amount;
    const refund = {
      id: `re_${String(stripe.requests.length)}`,
      status,
      amount,
      currency: stripe.currency.toLowerCase(),
      charge: 'ch_1',
      payment_intent: 'pi_1',
    };
    if (idempotencyKey !== null) seenKeys.set(idempotencyKey, refund);
    if (stripe.loseNextRefundResponse) {
      stripe.loseNextRefundResponse = false;
      return json({ error: { type: 'api_error', message: 'connection ended after refund' } }, 500);
    }
    return json(refund);
  }
  if (method === 'GET' && path === '/v1/charges/ch_1') {
    return json({ id: 'ch_1', amount: CHARGE_AMOUNT, amount_refunded: stripe.refunded });
  }
  return json(
    { error: { type: 'invalid_request_error', message: `unexpected ${method} ${path}` } },
    400,
  );
}

let h: Harness;
let owner: TestClient;
let orderId = '';

async function setup(currency: string) {
  Object.assign(stripe, {
    refunded: 0,
    requests: [],
    failNext: null,
    failNextStatus: 400,
    loseNextRefundResponse: false,
    nextStatus: null,
    currency,
    intentCurrency: currency,
  });
  seenKeys.clear();
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  overrideCommerceRuntime((base) => ({ ...base, fetch: fakeFetch }));
  const shop = await seedTenant(h, 'shop');
  const user = await seedUser(h, { email: 'owner@shop.test' });
  await addMember(h, user.id, shop.id, 'owner');
  owner = await login(h, user.email);
  await stepUp(h, owner);
  const connect = await owner.request('PUT', `${BASE}/commerce/stripe`, {
    publishable_key: 'pk_test_0123456789abcdef',
    secret_key: 'sk_test_0123456789abcdef',
  });
  expect(connect.status).toBe(200);

  const contact = await owner.post(`${BASE}/contacts`, { given_name: 'Buyer' });
  const product = await owner.post(`${BASE}/products`, {
    name: 'Course',
    sku: 'C-1',
    price_minor: 10_000,
    currency,
    tax_rate_bps: 2200,
  });
  const order = await owner.post(`${BASE}/orders`, {
    contact_id: contact.body['id'],
    items: [{ product_id: product.body['id'] }],
  });
  expect(order.body['total_minor']).toBe(CHARGE_AMOUNT);
  orderId = String(order.body['id']);
  await owner.post(`${BASE}/orders/${orderId}/finalize`);
  const paid = await owner.post(`${BASE}/orders/${orderId}/payments`, {
    amount_minor: CHARGE_AMOUNT,
    method: 'card',
    transaction_id: 'pi_1',
  });
  expect(paid.status).toBe(201);
}

afterAll(() => overrideCommerceRuntime(null));

describe.each([
  ['EUR', 1],
  // Stripe counts whole krónur in hundredths.
  ['ISK', 100],
])('POST /orders/{id}/refunds with stripe: true (%s)', (currency, factor) => {
  beforeAll(() => setup(currency));

  it('does not request a Stripe refund when the saved PaymentIntent has another currency', async () => {
    stripe.intentCurrency = 'USD';
    try {
      const res = await owner.post(`${BASE}/orders/${orderId}/refunds`, {
        amount_minor: 1_000,
        idempotency_key: '00000000-0000-4000-8000-000000000099',
        stripe: true,
      });
      expect(res.status).toBe(409);
      expect(
        stripe.requests.some(
          (request) => request.path === '/v1/refunds' && request.method === 'POST',
        ),
      ).toBe(false);
      expect((await owner.get(`${BASE}/orders/${orderId}`)).body['refunded_minor']).toBe(0);
    } finally {
      stripe.intentCurrency = currency;
    }
  });

  it('refunds part of the payment on Stripe and records it on the order', async () => {
    const request = {
      amount_minor: 2_000,
      reason: 'Damaged',
      idempotency_key: '00000000-0000-4000-8000-000000000001',
      stripe: true,
    };
    const res = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'succeeded',
      refund: { amount_minor: 2_000, reason: 'Damaged' },
    });
    const call = stripe.requests.find((r) => r.path === '/v1/refunds');
    expect(call?.body.get('payment_intent')).toBe('pi_1');
    expect(call?.body.get('amount')).toBe(String(2_000 * factor));
    expect(call?.idempotencyKey).toBe(
      `amable-refund:${request.idempotency_key}:${String((res.body['refund'] as { payment_id: string }).payment_id)}`,
    );
    const retry = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(retry.status).toBe(201);
    expect(retry.body['refund']).toMatchObject({ id: (res.body['refund'] as { id: string }).id });
    expect(
      stripe.requests.filter((r) => r.method === 'POST' && r.path === '/v1/refunds'),
    ).toHaveLength(1);
    expect(
      stripe.requests.some(
        (r) =>
          r.method === 'GET' &&
          r.path ===
            `/v1/refunds/${(res.body['refund'] as { transaction_id: string }).transaction_id?.slice(7)}`,
      ),
    ).toBe(true);
    expect(stripe.refunded).toBe(2_000 * factor);
    const order = await owner.get(`${BASE}/orders/${orderId}`);
    expect(order.body).toMatchObject({ status: 'paid', refunded_minor: 2_000 });
  });

  it('records nothing when Stripe refuses the refund', async () => {
    stripe.failNext = 'Charge already disputed';
    const res = await owner.post(`${BASE}/orders/${orderId}/refunds`, {
      amount_minor: 1_000,
      idempotency_key: '00000000-0000-4000-8000-000000000002',
      stripe: true,
    });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('Charge already disputed');
    const order = await owner.get(`${BASE}/orders/${orderId}`);
    expect(order.body['refunded_minor']).toBe(2_000);
  });

  it('returns pending without recording a refund until Stripe confirms it', async () => {
    stripe.nextStatus = 'pending';
    const request = {
      amount_minor: 1_000,
      idempotency_key: '00000000-0000-4000-8000-000000000003',
      stripe: true,
    };
    const res = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      status: 'pending',
      amount_minor: 1_000,
      pending_refund_ids: [expect.any(String)],
    });
    const order = await owner.get(`${BASE}/orders/${orderId}`);
    expect(order.body['refunded_minor']).toBe(2_000);
    const refunds = await owner.get(`${BASE}/orders/${orderId}/refunds`);
    expect(refunds.body['data'] as unknown[]).toHaveLength(1);

    const entry = [...seenKeys.entries()].find(([key]) => key.includes(request.idempotency_key));
    expect(entry).toBeDefined();
    const [key, pendingRefund] = entry!;
    expect(typeof pendingRefund).toBe('object');
    Object.assign(pendingRefund as object, { status: 'succeeded' });
    seenKeys.set(key, pendingRefund);
    stripe.refunded += 1_000 * factor;
    const retry = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(retry.status).toBe(201);
    expect(retry.body['refund']).toMatchObject({ amount_minor: 1_000 });
  });

  it('refunds the rest when no amount is given, and stops there', async () => {
    const res = await owner.post(`${BASE}/orders/${orderId}/refunds`, {
      idempotency_key: '00000000-0000-4000-8000-000000000004',
      stripe: true,
    });
    expect(res.status).toBe(201);
    expect(res.body['refund']).toMatchObject({ amount_minor: CHARGE_AMOUNT - 3_000 });
    expect(stripe.refunded).toBe(CHARGE_AMOUNT * factor);
    const order = await owner.get(`${BASE}/orders/${orderId}`);
    expect(order.body).toMatchObject({ status: 'refunded', refunded_minor: CHARGE_AMOUNT });
    const again = await owner.post(`${BASE}/orders/${orderId}/refunds`, {
      idempotency_key: '00000000-0000-4000-8000-000000000005',
      stripe: true,
    });
    expect(again.status).toBe(409);
  });

  it('keeps an ambiguous refund reserved after the replay gets an authentication error', async () => {
    await setup(currency);
    const request = {
      amount_minor: 2_000,
      idempotency_key: '00000000-0000-4000-8000-000000000006',
      stripe: true,
    };
    stripe.loseNextRefundResponse = true;
    const first = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(first.status).toBe(409);
    expect(stripe.refunded).toBe(2_000 * factor);
    expect((await owner.get(`${BASE}/orders/${orderId}`)).body['refunded_minor']).toBe(0);

    stripe.failNext = 'Stripe credential was revoked';
    stripe.failNextStatus = 401;
    const replay = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(replay.status).toBe(409);
    expect(stripe.refunded).toBe(2_000 * factor);
    expect((await owner.get(`${BASE}/orders/${orderId}`)).body['refunded_minor']).toBe(0);
    const over = await owner.post(`${BASE}/orders/${orderId}/refunds`, {
      amount_minor: CHARGE_AMOUNT - 1_999,
      idempotency_key: '00000000-0000-4000-8000-000000000007',
      stripe: true,
    });
    expect(over.status).toBe(422);
    expect(stripe.refunded).toBe(2_000 * factor);

    const recovered = await owner.post(`${BASE}/orders/${orderId}/refunds`, request);
    expect(recovered.status).toBe(201);
    expect(recovered.body['refund']).toMatchObject({ amount_minor: 2_000 });
    expect(stripe.refunded).toBe(2_000 * factor);
    expect((await owner.get(`${BASE}/orders/${orderId}`)).body['refunded_minor']).toBe(2_000);
  });
});
