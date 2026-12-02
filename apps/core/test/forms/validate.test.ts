import { validateFormResultSchema } from '@amable/api-types';
import { afterEach, expect, it } from 'vitest';
import { formsGatewayHandlers } from '../../src/forms/gateway';
import { overrideFormsRuntime } from '../../src/forms/runtime';
import { formReference } from '../../src/mcp/reference/forms';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';
import { collectWaits, gatewayCtx, inspectableTenantDb, useFormsFakes } from './helpers';

const base = '/api/v2/t/acme';
afterEach(() => overrideFormsRuntime(null));

it('validates recipes without a tenant write, event or delivery and projects the same contact as a real submission', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'validation-owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  const fakes = useFormsFakes();
  const db = tenants.tenant(tenant.id);
  const recipes = formReference({ topic: 'recipes' }).details as Record<
    string,
    { definition: Record<string, unknown>; sample_values: Record<string, unknown> }
  >;
  for (const [name, recipe] of Object.entries(recipes)) {
    const before = db.db.all('SELECT total_changes() AS n');
    const response = await owner.post(`${base}/forms/validate`, recipe, {
      'idempotency-key': `fixture-${name}`,
    });
    expect(response.status).toBe(200);
    const validation = validateFormResultSchema.parse(response.body);
    expect(validation).toMatchObject({
      valid: true,
      errors: [],
      warnings: [],
      sample: { field_errors: {}, warnings: [] },
    });
    expect(validation.sample?.contact).not.toBeNull();
    expect(db.db.all('SELECT total_changes() AS n')).toEqual(before);
    expect(fakes.fetch.requests).toEqual([]);
    expect(fakes.emails).toEqual([]);

    const saved = await owner.post(`${base}/forms`, { name, definition: recipe.definition });
    expect(saved.status).toBe(201);
    expect(saved.body.definition).toEqual(validation.normalized);
    const waits = collectWaits();
    const actual = (await formsGatewayHandlers['forms.submit']!(
      gatewayCtx(h.env, waits.ctx, tenant),
      {
        formId: saved.body.id,
        payload: { values: recipe.sample_values },
      },
    )) as { submission_id: string };
    await waits.flush();
    const [submission] = db.db.all<{ contact_id: string }>(
      'SELECT contact_id FROM form_submissions WHERE id = ?',
      actual.submission_id,
    );
    const contact = db.op('contacts.get', { id: submission!.contact_id });
    const { company_name, ...expected } = validation.sample!.contact!;
    expect(contact).toMatchObject(expected);
    if (company_name !== undefined) {
      expect(db.db.all('SELECT name FROM crm_companies WHERE id = ?', contact.company_id)).toEqual([
        { name: company_name },
      ]);
    }
  }
});

it('reports stripped keys, non-member owners, unsafe mappings and sample errors', async () => {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'validation-errors@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  const result = await owner.post(`${base}/forms/validate`, {
    definition: {
      settings: { success_mode: 'redirect' },
      style: { primary_colour: 'red' },
      crm: { owner_id: 'missing-member' },
      fields: [
        { id: 'email', key: 'email', kind: 'email', map_to: 'email', required: true },
        { id: 'private', key: 'private', kind: 'text', map_to: 'given_name', sensitive: true },
        { id: 'hidden', key: 'hidden', kind: 'hidden', map_to: 'custom.missing', required: true },
      ],
    },
    sample_values: { email: 'invalid' },
  });
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({
    valid: false,
    errors: [expect.objectContaining({ path: 'definition.fields.1.map_to' })],
    warnings: expect.arrayContaining(
      [
        'style.primary_colour',
        'settings.redirect_url',
        'crm.owner_id',
        'fields.2.map_to',
        'fields.2.required',
      ].map((path) => expect.objectContaining({ path: `definition.${path}` })),
    ),
    sample: { field_errors: { email: 'invalid_email' }, contact: null },
  });
  const invalid = await owner.post(`${base}/forms/validate`, {
    definition: { fields: [{ kind: 'unsupported' }] },
  });
  expect(invalid.status).toBe(200);
  expect(invalid.body).toMatchObject({
    valid: false,
    normalized: null,
    errors: expect.arrayContaining([expect.objectContaining({ path: 'definition.fields.0.kind' })]),
  });
});
