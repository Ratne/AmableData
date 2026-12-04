import { app as edgeApp, type Env as EdgeEnv } from '@amable/app-edge';
import type { FormFieldInput } from '@amable/forms';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { stripeAccountAd } from '../../src/commerce/stripe/account';
import { overrideCommerceRuntime } from '../../src/commerce/stripe/runtime';
import { handleEdgeGateway } from '../../src/public/gateway';
import type { TestTenant } from '../crm/helpers';
import { collectWaits, fakeFetch, inspectableTenantDb } from '../forms/helpers';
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

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));

const BASE = '/api/v2/t/shop/checkouts';
const first = { id: 'field_one', kind: 'text', key: 'first_extra' } as const;
const second = { id: 'field_two', kind: 'text', key: 'second_extra' } as const;
const cases: Array<{ name: string; fields: FormFieldInput[]; path: string }> = [
  { name: 'repeated custom ID', fields: [first, { ...second, id: first.id }], path: '1.id' },
  { name: 'built-in ID', fields: [{ ...first, id: 'b_email' }], path: '0.id' },
  {
    name: 'required select without options',
    fields: [{ ...first, kind: 'select', required: true }],
    path: '0.options',
  },
  {
    name: 'display field with a CRM target',
    fields: [{ ...first, kind: 'html', map_to: 'job_title' }],
    path: '0.map_to',
  },
  {
    name: 'repeated CRM target',
    fields: [
      { ...first, map_to: 'job_title' },
      { ...second, map_to: 'job_title' },
    ],
    path: '1.map_to',
  },
  {
    name: 'visibility depends on a missing field',
    fields: [{ ...first, visible_if: [{ field_key: 'missing', op: 'filled' }] }],
    path: '0.visible_if.0.field_key',
  },
  {
    name: 'visibility depends on a hidden built-in field',
    fields: [{ ...first, visible_if: [{ field_key: 'phone', op: 'filled' }] }],
    path: '0.visible_if.0.field_key',
  },
];

let h: Harness;
let owner: TestClient;
let db: TestTenant;
let edgeEnv: EdgeEnv;
let productId: string;
const waits = collectWaits();
const payments = fakeFetch(() => {
  throw new Error('an invalid checkout must never call the payment provider');
});

beforeAll(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  const gatewayKey = crypto.randomUUID();
  h.env.EDGE_GATEWAY_SECRET = gatewayKey;
  const shop = await seedTenant(h, 'shop');
  const user = await seedUser(h, { email: 'owner@shop.test' });
  await addMember(h, user.id, shop.id, 'owner');
  owner = await login(h, user.email);
  db = tenants.tenant(shop.id);
  productId = db.op('products.create', { name: 'Sample course', price_minor: 1_000 }).id;
  const enc = await h.services.secretBox.encrypt(
    crypto.randomUUID(),
    stripeAccountAd(shop.id, 'secret'),
  );
  db.op('stripe.saveAccount', {
    tenantId: shop.id,
    publishableKey: 'pk_test_fixture',
    secret: { enc, hint: 'test' },
    webhook: null,
  });
  overrideCommerceRuntime((base) => ({ ...base, fetch: payments.fetchFn }));
  edgeEnv = {
    EDGE_GATEWAY_SECRET: gatewayKey,
    CORE: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        handleEdgeGateway(new Request(input, init), h.env, waits.ctx),
    } as Fetcher,
  } as EdgeEnv;
});

afterAll(() => overrideCommerceRuntime(null));

function definition(fields: FormFieldInput[] = []) {
  return {
    items: [{ id: 'course', kind: 'product', ref_id: productId }],
    contact: { phone: 'hidden' },
    fields,
  };
}

it.each(cases)('rejects $name on REST create', async ({ fields, path }) => {
  const before = db.db.all('SELECT id FROM crm_checkouts');
  const res = await owner.post(BASE, { name: 'Invalid checkout', definition: definition(fields) });
  expect(res.status).toBe(422);
  expect(res.body).toMatchObject({
    error: 'validation_failed',
    details: [{ path: `definition.fields.${path}` }],
  });
  expect(db.db.all('SELECT id FROM crm_checkouts')).toEqual(before);
});

it.each(cases)('rejects $name on REST update without saving', async ({ fields, path }) => {
  const initial = db.op('checkouts.create', { name: 'Valid checkout', definition: definition() });
  const url = `${BASE}/${initial.id}`;
  const res = await owner.patch(url, {
    revision: initial.revision,
    name: 'Rejected edit',
    definition: definition(fields),
  });
  expect(res.status).toBe(422);
  expect(res.body).toMatchObject({
    error: 'validation_failed',
    details: [{ path: `definition.fields.${path}` }],
  });
  expect((await owner.get(url)).body).toMatchObject({
    name: initial.name,
    revision: initial.revision,
    definition: initial.definition,
  });
});

it('rejects new and changed sensitive checkout mappings and duplication of a legacy mapping', async () => {
  const field = { ...first, sensitive: true, map_to: 'job_title' } as const;
  const rejected = {
    status: 422,
    body: { error: 'validation_failed', details: [{ path: 'definition.fields.0.map_to' }] },
  };
  expect(
    await owner.post(BASE, { name: 'Unsafe checkout', definition: definition([field]) }),
  ).toMatchObject(rejected);
  const old = db.op('checkouts.create', { name: 'Legacy checkout', definition: definition() });
  const url = `${BASE}/${old.id}`;
  db.db.run(
    'UPDATE crm_checkouts SET definition = ? WHERE id = ?',
    JSON.stringify(definition([field])),
    old.id,
  );
  expect(
    await owner.patch(url, { definition: definition([{ ...field, map_to: 'website' }]) }),
  ).toMatchObject(rejected);
  expect(await owner.post(`${url}/duplicate`)).toMatchObject(rejected);
  expect(await owner.patch(url, { name: 'Updated legacy checkout' })).toMatchObject({
    status: 200,
    body: { name: 'Updated legacy checkout', definition: definition([field]) },
  });
  const renamedField = { ...field, label: 'New field label' };
  expect(
    await owner.patch(url, { definition: definition([renamedField]) }),
  ).toMatchObject({ status: 200, body: { definition: definition([renamedField]) } });
});

it.each(cases)('returns 409 to a buyer when $name was stored historically', async ({ fields }) => {
  const initial = db.op('checkouts.create', {
    name: 'Historical checkout',
    status: 'active',
    definition: definition(),
  });
  db.db.run(
    'UPDATE crm_checkouts SET definition = ? WHERE id = ?',
    JSON.stringify(definition(fields)),
    initial.id,
  );
  const read = await owner.get(`${BASE}/${initial.id}`);
  expect(read.status).toBe(200);
  expect(read.body).toMatchObject({ definition: definition(fields) });

  const res = await edgeApp.request(
    `https://checkout.shop.test/c/shop/${initial.id}/session`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        buyer: { email: 'buyer@shop.test', given_name: 'Sample', family_name: 'Buyer' },
      }),
    },
    edgeEnv,
    waits.ctx,
  );
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({
    error: 'conflict',
    message: 'this checkout is not configured correctly',
  });
  expect(db.db.all('SELECT id FROM crm_contacts')).toHaveLength(0);
  expect(db.db.all('SELECT id FROM crm_orders')).toHaveLength(0);
  expect(db.db.all('SELECT id FROM crm_checkout_sessions')).toHaveLength(0);
  expect(payments.requests).toHaveLength(0);
});

it('allows visibility against an enabled built-in and preserves mapping normalization', async () => {
  const fields: FormFieldInput[] = [
    { ...first, kind: 'html', map_to: 'email', visible_if: [{ field_key: 'email', op: 'filled' }] },
  ];
  const res = await owner.post(BASE, {
    name: 'Valid checkout',
    status: 'active',
    definition: definition(fields),
  });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ definition: definition(fields) });
  const config = db.op('checkout.public', { checkoutId: String(res.body['id']) });
  expect(config.config.fields).toMatchObject([{ ...fields[0], map_to: null }]);
});

it('reports the REST save error through MCP call_operation', async () => {
  await stepUp(h, owner);
  const issued = await owner.post('/api/t/shop/api-keys', {
    name: 'Checkout validation test',
    scopes: ['checkouts:write'],
  });
  expect(issued.status).toBe(201);
  const res = await h.client().post(
    '/api/mcp/t/shop',
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'call_operation',
        arguments: {
          id: 'crm.post_checkouts',
          body: {
            name: 'Invalid checkout',
            definition: definition([{ ...first, kind: 'select' }]),
          },
        },
      },
    },
    { authorization: `Bearer ${String(issued.body['key'])}` },
  );
  expect(res.status).toBe(200);
  const result = res.body['result'] as { isError: boolean; content: Array<{ text: string }> };
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0]?.text ?? 'null')).toMatchObject({
    status: 422,
    error: 'validation_failed',
    details: [{ path: 'definition.fields.0.options' }],
  });
});
