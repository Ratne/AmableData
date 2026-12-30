import type { Role } from '@amable/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkoutGatewayHandlers } from '../../src/checkout/gateway';
import { overrideCommerceRuntime } from '../../src/commerce/stripe/runtime';
import type { GatewayContext } from '../../src/public/context';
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
const TEST_KEYS = {
  publishable_key: 'pk_test_0123456789abcdef',
  secret_key: 'sk_test_0123456789abcdef',
};

let h: Harness;
let tenantId = '';
const clients = {} as Record<'owner' | 'marketer' | 'analyst' | 'viewer', TestClient>;
let checkoutId = '';

type Crm = (
  op: string,
  actor: unknown,
  input: unknown,
) => Promise<{ ok: true; value: unknown } | { ok: false; error: { message: string } }>;

const tenantDb = () =>
  h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(tenantId)) as unknown as { crm: Crm };
const SYSTEM = { type: 'system', id: null, canReadSensitive: false };

/** A free purchase through the public checkout. */
async function buy(payload: Record<string, unknown>): Promise<void> {
  const ctx = {
    env: h.env,
    executionCtx: { waitUntil: () => undefined },
    tenant: { id: tenantId, slug: 'shop', name: 'Shop' },
    client: {
      ip: null,
      userAgent: null,
      country: null,
      visitorId: 'v',
      referer: null,
      acceptLanguage: 'it',
    },
    crm: async (op: string, input: unknown) => {
      const result = await tenantDb().crm(op, SYSTEM, input);
      if (!result.ok) throw new Error(`${op}: ${result.error.message}`);
      return result.value;
    },
  } as unknown as GatewayContext;
  const opened = (await checkoutGatewayHandlers['checkout.session']!(ctx, {
    checkoutId,
    payload: {
      buyer: { email: 'anna@example.test', given_name: 'Anna', family_name: 'Esempio' },
      ...payload,
    },
  })) as { session_token: string };
  await checkoutGatewayHandlers['checkout.complete']!(ctx, { token: opened.session_token });
}

beforeAll(async () => {
  h = await createHarness();
  h.env.TENANT_DB = fakeTenantDbNamespace();
  overrideCommerceRuntime((base) => ({
    ...base,
    fetch: async (_url: string, init: RequestInit = {}) =>
      new Headers(init.headers).get('authorization')?.endsWith('bad') === true
        ? new Response(JSON.stringify({ error: { type: 'x', message: 'Invalid API Key' } }), {
            status: 401,
          })
        : new Response(JSON.stringify({ object: 'balance' })),
  }));
  const shop = await seedTenant(h, 'shop');
  tenantId = shop.id;
  for (const role of ['owner', 'marketer', 'analyst', 'viewer'] satisfies Role[]) {
    const user = await seedUser(h, { email: `${role}@shop.test` });
    await addMember(h, user.id, shop.id, role);
    clients[role] = await login(h, user.email);
  }
  const product = await clients.owner.post(`${BASE}/products`, {
    name: 'Sabato',
    price_minor: 0,
    currency: 'EUR',
    capacity: 10,
  });
  expect(product).toMatchObject({
    status: 201,
    body: { capacity: 10, seats_sold: 0, seats_held: 0 },
  });
  const checkout = await clients.owner.post(`${BASE}/checkouts`, {
    name: 'Corso',
    status: 'active',
    definition: {
      items: [{ id: 'sat', kind: 'product', ref_id: product.body['id'] }],
      settings: { allow_quantity: true },
      participants: {
        enabled: true,
        fields: [
          { id: 'n', key: 'name', kind: 'text', label: 'Nome', required: true },
          { id: 'h', key: 'health', kind: 'text', label: 'Salute', sensitive: true },
        ],
      },
    },
  });
  expect(checkout.status).toBe(201);
  checkoutId = String(checkout.body['id']);
  await tenantDb().crm('stripe.saveAccount', SYSTEM, {
    tenantId,
    publishableKey: 'pk_live_0123456789abcdef',
    secret: { enc: 'x', hint: 'cdef' },
    webhook: null,
  });
  await buy({
    selection: { quantities: { sat: 2 } },
    participants: [{ name: '=1+1', health: 'Segreto' }, { name: 'Bea' }],
  });
});
afterAll(() => overrideCommerceRuntime(null));

const audits = (event: string) =>
  h.env.DB.prepare(`SELECT details FROM audit_log WHERE action = ?`).bind(event).all();

describe('participants export', () => {
  const path = () => `${BASE}/checkouts/${checkoutId}/participants/export`;

  it('gives one row per person, safe for a spreadsheet', async () => {
    const res = await clients.owner.get(path());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    const lines = String(res.body['text']).replace('\uFEFF', '').trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('buyer_phone,Nome,Salute');
    expect(lines[1]).toContain("Sabato,Anna Esempio,anna@example.test,,'=1+1,Segreto");
    expect(lines[2]).toContain(',Bea,');
    expect((await audits('checkouts.participants_exported')).results).toHaveLength(1);
  });

  it('needs an export permission', async () => {
    expect((await clients.viewer.get(path())).status).toBe(403);
    for (const role of ['marketer', 'analyst'] as const) {
      const res = await clients[role].get(path());
      expect(res.status).toBe(200);
      expect(String(res.body['text'])).toContain('Bea');
    }
  });

  it('refuses unknown checkouts and filters by order', async () => {
    const none = await clients.owner.get(`${path()}?order_id=01ARZ3NDEKTSV4RRFFQ69G5FAV`);
    expect(String(none.body['text']).trim().split(/\r?\n/)).toHaveLength(1);
    expect((await clients.owner.get(`${path()}?status=whatever`)).status).toBe(422);
  });
});

describe('seats of an order', () => {
  it('are freed by who can change orders', async () => {
    const orders = await clients.owner.get(`${BASE}/orders`);
    const order = (orders.body['data'] as Array<{ id: string; items: Array<{ id: string }> }>)[0]!;
    const body = { items: [{ item_id: order.items[0]!.id, released: 1 }] };
    expect((await clients.viewer.post(`${BASE}/orders/${order.id}/seats`, body)).status).toBe(403);
    const freed = await clients.owner.post(`${BASE}/orders/${order.id}/seats`, body);
    expect(freed).toMatchObject({ status: 200, body: { items: [{ seats_released: 1 }] } });
    const products = await clients.owner.get(`${BASE}/products`);
    expect(products.body['data']).toMatchObject([{ capacity: 10, seats_sold: 1 }]);
    expect((await audits('orders.seats_released')).results).toHaveLength(1);
  });
});

describe('test link and test keys', () => {
  it('gives the link once, to who can edit checkouts', async () => {
    const path = `${BASE}/checkouts/${checkoutId}/test-link`;
    expect((await clients.viewer.post(path)).status).toBe(403);
    const link = await clients.owner.post(path);
    expect(link.body['url']).toMatch(new RegExp(`/c/shop/${checkoutId}\\?test=[\\w-]{43}$`));
    const read = await clients.owner.get(`${BASE}/checkouts/${checkoutId}`);
    expect(read.body['test_link']).toBe(true);
    const token = new URL(String(link.body['url'])).searchParams.get('test')!;
    expect(JSON.stringify(read.body)).not.toContain(token);
    expect(JSON.stringify(await audits('checkouts.test_link_created'))).not.toContain(token);
    expect((await clients.owner.delete(path)).status).toBe(200);
    expect((await clients.owner.get(`${BASE}/checkouts/${checkoutId}`)).body['test_link']).toBe(
      false,
    );
  });

  it('saves only verified test keys, after a fresh sign-in, and never returns the secret', async () => {
    const path = `${BASE}/commerce/stripe/test-keys`;
    expect((await clients.marketer.request('PUT', path, TEST_KEYS)).status).toBe(403);
    expect((await clients.owner.request('PUT', path, TEST_KEYS)).status).not.toBe(200);
    await stepUp(h, clients.owner);
    const put = (body: unknown) => clients.owner.request('PUT', path, body);
    expect((await put({ ...TEST_KEYS, secret_key: 'sk_live_0123456789abcdef' })).status).toBe(422);
    expect((await put({ ...TEST_KEYS, secret_key: 'sk_test_0123456789abcbad' })).status).toBe(422);
    const saved = await put(TEST_KEYS);
    expect(saved).toMatchObject({
      status: 200,
      body: { test_ready: true, test_publishable_key: TEST_KEYS.publishable_key },
    });
    expect(JSON.stringify(saved.body)).not.toContain(TEST_KEYS.secret_key);
    expect((await clients.owner.delete(path)).body['test_ready']).toBe(false);
  });
});

describe('Fatture in Cloud state', () => {
  const read = (role: keyof typeof clients) => clients[role].get(`${BASE}/commerce/fattureincloud`);

  it('says whether invoices can be issued', async () => {
    expect((await read('viewer')).body).toMatchObject({
      connected: false,
      app_status: null,
      settings: null,
    });
    await h.env.DB.prepare(
      `INSERT INTO app_installs (id, tenant_id, app_id, source, manifest, manifest_hash, api_version, scopes, status, created_at, updated_at)
       VALUES ('i1', ?, 'fattureincloud', 'catalog', '{}', 'h', '2026-10', '["orders:read"]', 'active', 0, 0)`,
    )
      .bind(tenantId)
      .run();
    // Installed, but it never published its settings.
    expect((await read('viewer')).body).toMatchObject({
      connected: false,
      app_status: 'active',
      orders_access: true,
      documents: { pending: 0, attention: 0 },
    });
  });
});
