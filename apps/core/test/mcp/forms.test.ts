import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

const base = '/api/v2/t/acme';

async function setup(scopes: Permission[], policy?: string) {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'mcp-forms@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Forms fixture',
    prefix,
    hash,
    scopes,
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
    policy,
  });
  const client = h.client();
  const owner = await login(h, creator.email);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await client.post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
      { authorization: `Bearer ${key}` },
    );
    expect(response.status).toBe(200);
    const result = response.body.result as {
      isError: boolean;
      content: [{ text: string }];
      structuredContent?: unknown;
    };
    return {
      isError: result.isError,
      data: JSON.parse(result.content[0].text),
      structured: result.structuredContent,
    };
  };
  return { h, owner, call, db: tenants.tenant(tenant.id).db };
}

it('validates definitions and saved forms with a forms-only agent key and masks sensitive mappings', async () => {
  const { owner, call, db } = await setup(['forms:read']);
  expect(
    (
      await owner.post(`${base}/customFields/contacts`, {
        key: 'reference',
        label: 'Reference',
        type: 'TEXT',
        sensitive: true,
      })
    ).status,
  ).toBe(201);
  const definition = {
    fields: [
      { id: 'email', key: 'email', kind: 'email', map_to: 'email', required: true },
      { id: 'reference', key: 'reference', kind: 'text', map_to: 'custom.reference' },
    ],
    settings: {},
    style: {},
    crm: {},
  };
  const created = await owner.post(`${base}/forms`, { name: 'Sample fixture', definition });
  expect(created.status).toBe(201);
  const before = db.all('SELECT total_changes() AS n');
  const sample = { email: 'Sample@EXAMPLE.TEST', reference: 'sensitive-fixture-1234' };
  for (const input of [{ id: created.body.id }, { definition }]) {
    const result = await call('validate_form', { ...input, sample_values: sample });
    expect(result).toMatchObject({
      isError: false,
      data: {
        valid: true,
        warnings: [],
        sample: {
          visible_fields: ['email', 'reference'],
          field_errors: {},
          contact: {
            emails: [{ email: 'sample@example.test' }],
            custom_fields: { reference: '******************1234' },
          },
        },
      },
    });
    expect(result.structured).toMatchObject({ valid: true });
    expect(JSON.stringify(result)).not.toContain('sensitive-fixture');
  }
  expect((await call('validate_form', { definition, id: created.body.id })).data).toMatchObject({
    error: 'invalid_arguments',
  });
  expect((await call('validate_form', { id: 'missing' })).data).toMatchObject({ status: 404 });
  expect(db.all('SELECT total_changes() AS n')).toEqual(before);
});

it('validates the authoritative saved options before masking and does not disclose an existing contact', async () => {
  const { owner, call, db } = await setup(['forms:read']);
  const fixtureOption = 'amb_live_synthetic_option_fixture_123456789';
  const definition = {
    settings: {},
    style: {},
    crm: {},
    fields: [
      { id: 'email', key: 'email', kind: 'email', map_to: 'email', required: true },
      {
        id: 'choice',
        key: 'choice',
        kind: 'select',
        required: true,
        options: [{ label: 'Fixture option', value: fixtureOption }],
      },
    ],
  };
  const saved = await owner.post(`${base}/forms`, { name: 'Authoritative fixture', definition });
  expect(saved.status).toBe(201);
  const args = {
    id: saved.body.id,
    sample_values: { email: 'known@example.test', choice: fixtureOption },
  };
  const before = await call('validate_form', args);
  expect(before).toMatchObject({
    isError: false,
    data: {
      valid: true,
      sample: {
        field_errors: {},
        contact: { emails: [{ email: 'known@example.test' }], source_type: 'form' },
      },
    },
  });
  expect(JSON.stringify(before)).not.toContain(fixtureOption);
  const existing = await owner.post(`${base}/contacts`, {
    given_name: 'Unrelated existing fixture',
    emails: [{ email: 'known@example.test' }],
  });
  expect(existing.status).toBe(201);
  const writes = db.all('SELECT total_changes() AS n');
  expect(await call('validate_form', args)).toEqual(before);
  expect(db.all('SELECT total_changes() AS n')).toEqual(writes);
});

it('preserves the verdict and sample when a valid normalized form exceeds the MCP budget', async () => {
  const { owner, call } = await setup(['forms:read']);
  const definition = {
    settings: {},
    style: {},
    crm: {},
    fields: [
      { id: 'email', key: 'email', kind: 'email', map_to: 'email', required: true },
      ...Array.from({ length: 60 }, (_, index) => ({
        id: `field_${index}`,
        key: `field_${index}`,
        kind: 'text',
        description: 'A'.repeat(2_000),
      })),
    ],
  };
  const sample_values = { email: 'sample@example.test' };
  const rest = await owner.post(`${base}/forms/validate`, { definition, sample_values });
  expect(rest.status).toBe(200);
  expect(rest.body['valid']).toBe(true);
  expect(JSON.stringify(rest.body['normalized']).length).toBeGreaterThan(100_000);

  const result = await call('validate_form', { definition, sample_values });
  expect(result).toMatchObject({
    isError: false,
    data: {
      valid: true,
      normalized: null,
      normalized_omitted: true,
      errors: rest.body['errors'],
      warnings: rest.body['warnings'],
      sample: rest.body['sample'],
      hint: expect.stringContaining('POST /forms/validate'),
    },
  });
  expect(result.structured).toEqual(result.data);
  expect(JSON.stringify(result.data).length).toBeLessThanOrEqual(100_000);
});
