import {
  CONNECTION_CONDITION_OPS,
  DELIVERY_CONDITIONS_NOT_MET,
  type ConnectionConditions,
} from '@amable/api-types';
import { CONDITION_OPS, type SubmitPayloadInput } from '@amable/forms';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret } from '../../src/forms/crypto';
import { formsGatewayHandlers } from '../../src/forms/gateway';
import { processSubmission } from '../../src/forms/process';
import { overrideFormsRuntime } from '../../src/forms/runtime';
import type { TestTenant } from '../crm/helpers';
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
import {
  collectWaits,
  gatewayCtx,
  inspectableTenantDb,
  leadDefinition,
  useFormsFakes,
  type RuntimeFakes,
} from './helpers';

const TENANT = { id: 't_acme', slug: 'acme' };
const BASE = '/api/v2/t/acme';

let h: Harness;
let db: TestTenant;
let formId: string;
let waits: ReturnType<typeof collectWaits>;
let fakes: RuntimeFakes;

const definition = leadDefinition({
  fields: [
    ...(leadDefinition().fields ?? []),
    { id: 'f9', kind: 'checkbox', key: 'wants_call', label: 'Call me' },
    {
      id: 'f10',
      kind: 'multicheck',
      key: 'interests',
      label: 'Interests',
      options: [
        { label: 'Pricing', value: 'pricing' },
        { label: 'Demo', value: 'demo' },
      ],
    },
  ],
});

const CALL: ConnectionConditions = {
  match: 'all',
  rules: [
    { field_key: 'wants_call', op: 'equals', value: 'true' },
    { field_key: 'company', op: 'filled', value: '' },
  ],
};
const DEMO_OR_BUDGET: ConnectionConditions = {
  match: 'any',
  rules: [
    { field_key: 'interests', op: 'contains', value: 'demo' },
    { field_key: 'budget', op: 'equals', value: '7' },
  ],
};

async function submit(values: Record<string, unknown>) {
  const result = (await formsGatewayHandlers['forms.submit']?.(
    gatewayCtx(h.env, waits.ctx, TENANT),
    {
      formId,
      payload: { values: values as SubmitPayloadInput['values'] },
    },
  )) as { submission_id: string };
  await waits.flush();
  return result.submission_id;
}

async function addWebhook(name: string, conditions: ConnectionConditions | null) {
  const id = `conn_${name}`;
  return db.op('forms.createConnection', {
    id,
    formId,
    type: 'webhook',
    name,
    enabled: true,
    config: { url: `https://hooks.example.net/${name}` },
    conditions,
    secretCiphertext: await encryptSecret(h.services.secretBox, TENANT.id, id, 'whsec_x'),
    secretHint: null,
  });
}

/** Hooks called since the last check, by connection name. */
function called(): string[] {
  const urls = fakes.fetch.requests.map((r) => r.url.replace('https://hooks.example.net/', ''));
  fakes.fetch.requests.length = 0;
  return urls.sort();
}

function deliveries(submissionId: string) {
  return db.db.all<{
    connection_id: string;
    status: string;
    attempts: number;
    response: string | null;
  }>(
    `SELECT connection_id, status, attempts, response FROM form_deliveries WHERE submission_id = ? ORDER BY connection_id`,
    submissionId,
  );
}

beforeEach(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  await seedTenant(h, TENANT.slug);
  db = tenants.tenant(TENANT.id);
  waits = collectWaits();
  fakes = useFormsFakes();
  db.op('customFields.create', {
    entity: 'contact',
    data: { key: 'budget', label: 'Budget', type: 'WHOLE_NUMBER' },
  });
  formId = db.op('forms.create', { name: 'Lead', definition }).id;
});

afterEach(() => overrideFormsRuntime(null));

describe('conditional connections', () => {
  it('uses the same operators as the field visibility rules', () => {
    expect([...CONNECTION_CONDITION_OPS]).toEqual([...CONDITION_OPS]);
  });

  it('runs each connection only when its conditions hold and records the others as skipped', async () => {
    await addWebhook('always', null);
    await addWebhook('call', CALL);
    await addWebhook('demo', DEMO_OR_BUDGET);

    const both = await submit({
      first_name: 'Ada',
      email: 'ada@example.com',
      wants_call: true,
      company: 'Acme',
    });
    expect(called()).toEqual(['always', 'call']);
    expect(deliveries(both)).toEqual([
      {
        connection_id: 'conn_always',
        status: 'success',
        attempts: 1,
        response: expect.any(String),
      },
      { connection_id: 'conn_call', status: 'success', attempts: 1, response: expect.any(String) },
      {
        connection_id: 'conn_demo',
        status: 'skipped',
        attempts: 1,
        response: DELIVERY_CONDITIONS_NOT_MET,
      },
    ]);

    // All rules: checkbox without company is not enough.
    await submit({ first_name: 'Ada', email: 'ada@example.com', wants_call: true });
    expect(called()).toEqual(['always']);
    // Any rule: one of them is enough.
    await submit({ first_name: 'Ada', email: 'ada@example.com', interests: ['pricing', 'demo'] });
    expect(called()).toEqual(['always', 'demo']);
    await submit({ first_name: 'Ada', email: 'ada@example.com', budget: 7 });
    expect(called()).toEqual(['always', 'demo']);
    await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(called()).toEqual(['always']);
  });

  it('never retries a skipped delivery on automatic retries', async () => {
    let status = 503;
    overrideFormsRuntime(null);
    fakes = useFormsFakes({ respond: () => new Response('busy', { status }) });
    await addWebhook('always', null);
    await addWebhook('call', CALL);
    h.env.FORM_SUBMISSIONS = { send: () => Promise.resolve() } as unknown as Queue<unknown>;
    const id = await submit({ first_name: 'Ada', email: 'ada@example.com' });

    expect(
      await processSubmission(h.env, TENANT.id, id, { attempt: 1, final: false }),
    ).toMatchObject({ retry: true });
    status = 200;
    expect(
      await processSubmission(h.env, TENANT.id, id, { attempt: 2, final: false }),
    ).toMatchObject({ retry: false });
    expect(called()).toEqual(['always', 'always']);
    expect(deliveries(id)).toMatchObject([
      { connection_id: 'conn_always', status: 'success', attempts: 2 },
      {
        connection_id: 'conn_call',
        status: 'skipped',
        attempts: 1,
        response: DELIVERY_CONDITIONS_NOT_MET,
      },
    ]);
  });

  it('keeps forms without conditions sending to every connection', async () => {
    await addWebhook('always', null);
    await addWebhook('empty', { match: 'any', rules: [] });
    const id = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(called()).toEqual(['always', 'empty']);
    expect(db.op('forms.getConnection', { formId, id: 'conn_empty' }).conditions).toBeNull();
    expect(deliveries(id).map((d) => d.status)).toEqual(['success', 'success']);
  });

  it('never sends when stored conditions cannot be read', async () => {
    await addWebhook('broken', CALL);
    db.db.run(
      `UPDATE form_connections SET conditions = '{"match":"some"}' WHERE id = 'conn_broken'`,
    );
    const id = await submit({
      first_name: 'Ada',
      email: 'ada@example.com',
      wants_call: true,
      company: 'Acme',
    });
    expect(called()).toEqual([]);
    expect(deliveries(id)).toMatchObject([
      { status: 'skipped', response: DELIVERY_CONDITIONS_NOT_MET },
    ]);
  });
});

describe('connection conditions over REST', () => {
  let owner: TestClient;

  beforeEach(async () => {
    const user = await seedUser(h, { email: 'owner@acme.test' });
    await addMember(h, user.id, TENANT.id, 'owner');
    owner = await login(h, user.email);
  });

  it('saves, returns and replaces the conditions, refusing unknown fields and operators', async () => {
    await stepUp(h, owner);
    const path = `${BASE}/forms/${formId}/connections`;
    const created = await owner.post(path, {
      type: 'webhook',
      name: 'Calls',
      config: { url: 'https://hooks.example.net/call' },
      conditions: CALL,
    });
    expect(created.status).toBe(201);
    expect(created.body['conditions']).toEqual(CALL);
    const id = String(created.body['id']);

    const unknown = await owner.patch(`${path}/${id}`, {
      conditions: { match: 'all', rules: [{ field_key: 'nope', op: 'filled' }] },
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body['details']).toEqual([
      { path: 'conditions.rules.0.field_key', message: 'unknown field' },
    ]);
    const display = await owner.post(path, {
      type: 'webhook',
      name: 'Bad',
      config: { url: 'https://hooks.example.net/bad' },
      conditions: { match: 'all', rules: [{ field_key: 'email', op: 'matches' }] },
    });
    expect(display.status).toBe(422);
    const listed = (await owner.get(path)).body['data'] as Array<{
      id: string;
      conditions: unknown;
    }>;
    expect(listed.find((c) => c.id === id)?.conditions).toEqual(CALL);

    // Changing only the conditions needs no step-up (a fresh session) and keeps the rest; config still does.
    const fresh = await login(h, 'owner@acme.test');
    expect(
      (await fresh.patch(`${path}/${id}`, { config: { url: 'https://hooks.example.net/other' } }))
        .body['error'],
    ).toBe('step_up_required');
    const replaced = await fresh.patch(`${path}/${id}`, { conditions: DEMO_OR_BUDGET });
    expect(replaced.status).toBe(200);
    expect(replaced.body).toMatchObject({
      conditions: DEMO_OR_BUDGET,
      name: 'Calls',
      config: { url: 'https://hooks.example.net/call' },
    });
    const cleared = await owner.patch(`${path}/${id}`, { conditions: null });
    expect(cleared.body['conditions']).toBeNull();
  });

  it('reprocess respects the conditions by default and sends to all on request, never repeating a success', async () => {
    await addWebhook('always', null);
    await addWebhook('call', CALL);
    const id = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(called()).toEqual(['always']);
    const reprocess = `${BASE}/forms/${formId}/submissions/${id}/reprocess`;

    // No body: conditions respected, still false.
    expect((await owner.post(reprocess)).status).toBe(200);
    expect(called()).toEqual([]);
    expect(deliveries(id)[1]).toMatchObject({
      status: 'skipped',
      response: DELIVERY_CONDITIONS_NOT_MET,
    });

    // Conditions changed: "respect" evaluates them again on the skipped delivery.
    db.op('forms.updateConnection', {
      formId,
      id: 'conn_call',
      conditions: { match: 'all', rules: [{ field_key: 'email', op: 'filled', value: '' }] },
    });
    const respected = await owner.post(reprocess, { conditions: 'respect' });
    expect(respected.status).toBe(200);
    expect(called()).toEqual(['call']);

    // "ignore" sends even when the conditions are false.
    db.op('forms.updateConnection', { formId, id: 'conn_call', conditions: CALL });
    db.db.run(`UPDATE form_deliveries SET status = 'skipped' WHERE connection_id = 'conn_call'`);
    expect((await owner.post(reprocess, { conditions: 'respect' })).status).toBe(200);
    expect(called()).toEqual([]);
    const forced = await owner.post(reprocess, { conditions: 'ignore' });
    expect(forced.status).toBe(200);
    expect(called()).toEqual(['call']);
    expect(deliveries(id)).toMatchObject([
      { connection_id: 'conn_always', status: 'success', attempts: 1 },
      { connection_id: 'conn_call', status: 'success' },
    ]);
    expect((await owner.post(reprocess, { conditions: 'bogus' })).status).toBe(422);
  });
});
