import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { catalog } from '../../src/mcp/catalog';
import { riskOf } from '../../src/mcp/risk';
import { inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';

it('allows inactive authoring and denies public and outbound form, booking and signature operations', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'f6-risk@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'F6 policy fixture',
    prefix,
    hash,
    scopes: [
      'forms:write',
      'forms:read',
      'forms:connections_manage',
      'booking:write',
      'booking:read',
      'booking:manage_bookings',
      'esign:write',
    ],
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
  });
  const client = h.client();
  const call = async (id: string, args: Record<string, unknown> = {}) => {
    const response = await client.post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'call_operation', arguments: { id, ...args } },
      },
      { authorization: `Bearer ${key}` },
    );
    expect(response.status).toBe(200);
    const result = response.body.result as { isError: boolean; content: [{ text: string }] };
    return { isError: result.isError, data: JSON.parse(result.content[0].text) };
  };

  const draft = await call('publishing.post_forms', {
    body: { name: 'Draft fixture', status: 'inactive' },
  });
  expect(draft).toMatchObject({ isError: false, data: { status: 'inactive' } });
  const formId = String(draft.data.id);
  expect(
    await call('publishing.post_forms_form_id_archive', { path_params: { formId } }),
  ).toMatchObject({
    isError: false,
    data: { archived: true },
  });
  for (const [id, riskClass] of [
    ['publishing.post_forms', 'publish'],
    ['publishing.patch_forms_form_id', 'publish'],
    ['publishing.post_forms_form_id_restore', 'publish'],
    ['publishing.post_booking_event_types', 'publish'],
    ['publishing.patch_booking_event_types_event_type_id', 'publish'],
    ['publishing.get_booking_event_types_event_type_id_availability', 'outbound'],
    ['publishing.get_booking_calendars_calendar_id_sync', 'outbound'],
    ['publishing.post_forms_form_id_submissions_submission_id_reprocess', 'outbound'],
    ['publishing.post_forms_form_id_connections_connection_id_test', 'outbound'],
    ['publishing.post_bookings', 'outbound'],
    ['publishing.post_bookings_booking_id_cancel', 'outbound'],
    ['publishing.post_bookings_booking_id_reschedule', 'outbound'],
    ['publishing.post_esign_requests', 'outbound'],
    ['publishing.post_esign_requests_request_id_remind', 'outbound'],
  ] as const) {
    const operation = catalog().byId.get(id)!;
    const pathParams = Object.fromEntries(
      operation.pathParams.map(({ name }) => [name, 'fixture']),
    );
    expect(await call(id, { path_params: pathParams }), id).toMatchObject({
      isError: true,
      data: { status: 403, error: 'risk_class_disabled', class: riskClass },
    });
  }
  expect(
    await call('publishing.post_esign_requests_request_id_signers_signer_id_link'),
  ).toMatchObject({
    isError: true,
    data: { status: 403, error: 'secret_operation_not_allowed' },
  });
  const db = tenants.tenant(tenant.id).db;
  expect(db.all('SELECT name, status FROM form_forms')).toEqual([
    { name: 'Draft fixture', status: 'inactive' },
  ]);
  expect(db.all('SELECT id FROM booking_bookings')).toEqual([]);
  expect(db.all('SELECT id FROM esign_requests')).toEqual([]);
});

it('classifies every exposed form, booking and signature route', () => {
  const domain =
    /^(?:\/forms(?:\/|$)|\/formConnectorTypes$|\/contacts\/\{id\}\/submissions|\/booking|\/esign)/;
  const operations = catalog().operations.filter(({ path }) => domain.test(path));
  expect(operations.length).toBeGreaterThanOrEqual(67);
  for (const operation of operations) expect(riskOf(operation.id), operation.id).toBeDefined();
});
