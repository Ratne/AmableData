import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { submissionMetaSchema } from '@amable/forms';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { encryptSubmission } from '../../src/forms/crypto';
import { inspectableTenantDb } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

import { mcpClient } from './helpers';

const base = '/api/v2/t/acme';

async function setup(scopes: Permission[], policy?: string, kind: 'agent' | 'api' = 'agent') {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'mcp-forms@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey(kind);
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Forms fixture',
    prefix,
    hash,
    scopes,
    createdBy: creator.id,
    now: h.clock.now,
    kind,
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
  return { h, owner, call, key, tenant, db: tenants.tenant(tenant.id).db };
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

async function seedWideSubmissions(
  valueLength: number,
  scopes: Permission[] = ['forms:submissions_read'],
) {
  const fixture = await setup(scopes);
  const { h, tenant, owner, db } = fixture;
  const fields = Array.from({ length: 30 }, (_, index) => ({
    id: `field_${index}`,
    key: `field_${index}`,
    kind: 'text',
    sensitive: index === 29,
  }));
  const created = await owner.post(`${base}/forms`, {
    name: 'Large fixture',
    definition: { fields },
  });
  expect(created.status).toBe(201);
  const formId = String(created.body.id);
  const values = Object.fromEntries(
    fields.map(({ key, sensitive }) => [
      key,
      sensitive ? 'synthetic-private-value' : 'v'.repeat(valueLength),
    ]),
  );
  for (let index = 0; index < 21; index++) {
    const submissionId = `fixture-submission-${index}`;
    const ciphertext = await encryptSubmission(h.services.secretBox, tenant.id, submissionId, {
      values,
      tracking: {},
      meta: submissionMetaSchema.parse({}),
      ordinaryValueKeys: fields.filter(({ sensitive }) => !sensitive).map(({ key }) => key),
    });
    db.run(
      'INSERT INTO form_submissions (id, form_id, status, ciphertext, created_at) VALUES (?, ?, ?, ?, ?)',
      submissionId,
      formId,
      'processed',
      ciphertext,
      h.clock.now + index,
    );
  }
  return { ...fixture, formId, fields };
}

it('pages 30-field submissions and selects only values already allowed by the form mask', async () => {
  const { formId, call } = await seedWideSubmissions(100);
  const { isError, data } = await call('list_form_submissions', { formId });
  expect(isError).toBe(false);
  expect(data.data).toHaveLength(20);
  expect(data.next_cursor).toEqual(expect.any(String));
  expect(Object.keys(data.data[0].values)).toHaveLength(29);
  expect(JSON.stringify(data).length).toBeLessThan(100_000);
  expect(await call('list_form_submissions', { formId, limit: null })).toEqual({ isError, data });
  const selected = await call('list_form_submissions', {
    formId,
    fields: ['field_0', 'field_29'],
    limit: 1,
  });
  expect(selected.data.data).toHaveLength(1);
  expect(selected.data.data[0].values).toEqual({ field_0: 'v'.repeat(100) });
  const remaining = await call('list_form_submissions', {
    formId,
    cursor: data.next_cursor,
    fields: [],
  });
  expect(remaining.data.data).toEqual([
    expect.objectContaining({ id: 'fixture-submission-0', values: {} }),
  ]);
  expect(remaining.data.next_cursor).toBeNull();
});

it('keeps submission identity and paging when delivery diagnostics alone exceed the MCP limit', async () => {
  const { h, key, formId, owner, db } = await seedWideSubmissions(100, [
    'forms:submissions_read',
    'contacts:read_sensitive',
  ]);
  const now = h.clock.now;
  const submissionId = 'fixture-submission-20';
  for (let index = 0; index < 27; index++) {
    const connectionId = `fixture-connection-${index}`;
    db.run(
      'INSERT INTO form_connections (id, form_id, type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      connectionId,
      formId,
      'webhook',
      connectionId,
      now,
      now,
    );
    db.run(
      'INSERT INTO form_deliveries (id, submission_id, connection_id, status, request, response, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      `fixture-delivery-${index}`,
      submissionId,
      connectionId,
      'failed',
      'r'.repeat(2000),
      's'.repeat(2000),
      now,
      now,
    );
  }
  const detail = await owner.get(`${base}/forms/${formId}/submissions/${submissionId}`);
  expect(detail.status).toBe(200);
  expect(detail.body.deliveries).toHaveLength(27);
  expect(JSON.stringify(detail.body.deliveries).length).toBeGreaterThan(100_000);

  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const list = async (args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: 'list_form_submissions',
        arguments: { formId, ...args },
      });
      expect(result.isError).toBe(false);
      const content = result.content[0];
      if (content?.type !== 'text') throw new Error('Expected the submission page as text');
      return content.text;
    };
    for (const limit of [1, 20]) {
      const content = await list({ limit, fields: limit === 1 ? ['field_0'] : [] });
      const page = JSON.parse(content);
      expect(page.data).toHaveLength(limit);
      expect(content.length).toBeLessThanOrEqual(100_000);
      expect(page.next_cursor).toEqual(expect.any(String));
      expect(page).toMatchObject({
        omitted_metadata_fields: expect.any(Number),
        note: expect.stringContaining('ask an authorized user to read the full submission in the web app'),
      });
      expect(page.omitted_metadata_fields).toBeGreaterThan(0);
      expect(page.data[0]).toMatchObject({
        id: submissionId,
        status: 'processed',
        created_at: detail.body.created_at,
        deliveries: expect.arrayContaining([
          expect.objectContaining({ connection_id: 'fixture-connection-0', status: 'failed' }),
        ]),
        values: limit === 1 ? { field_0: 'v'.repeat(100) } : {},
      });
      const next = JSON.parse(await list({ limit: 1, cursor: page.next_cursor, fields: [] }));
      expect(next.data[0].id).toBe(`fixture-submission-${20 - limit}`);
    }
  } finally {
    await client.close();
  }
});

it('preserves metadata and a replayable cursor when valid submission values exceed the MCP result cap', async () => {
  const { h, key, formId, fields } = await seedWideSubmissions(200);
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const list = async (args: Record<string, unknown> = {}) => {
      const result = await client.callTool({
        name: 'list_form_submissions',
        arguments: { formId, ...args },
      });
      expect(result.isError).toBe(false);
      const content = result.content[0];
      if (content?.type !== 'text') throw new Error('Expected the submission page as text');
      expect(content.text.length).toBeLessThanOrEqual(100_000);
      expect(content.text).not.toContain('synthetic-private-value');
      return JSON.parse(content.text);
    };
    const page = await list();
    expect(page.data).toHaveLength(20);
    expect(page.next_cursor).toEqual(expect.any(String));
    expect(page.note).toMatch(/fields.*limit.*detail/i);
    const metadata = await list({ fields: [] });
    expect(
      page.data.map((row: { values: Record<string, string> }) => ({ ...row, values: {} })),
    ).toEqual(metadata.data);
    expect(metadata.next_cursor).toBe(page.next_cursor);
    const shown = page.data.flatMap((row: { values: Record<string, string> }) =>
      Object.entries(row.values),
    );
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(20 * 29);
    expect(page.omitted_values).toBe(20 * 29 - shown.length);
    expect(
      shown.every(
        ([field, value]: [string, string]) => field !== 'field_29' && value === 'v'.repeat(200),
      ),
    ).toBe(true);
    expect(await list({ fields: fields.map(({ key }) => key) })).toEqual(page);
    const selected = await list({ fields: ['field_0', 'field_29'] });
    expect(selected).not.toHaveProperty('omitted_values');
    expect(selected.next_cursor).toBe(page.next_cursor);
    expect(selected.data.map((row: { values: unknown }) => row.values)).toEqual(
      Array.from({ length: 20 }, () => ({ field_0: 'v'.repeat(200) })),
    );
    const next = await list({ cursor: page.next_cursor, fields: ['field_0', 'field_29'] });
    expect(next.data).toEqual([
      expect.objectContaining({ id: 'fixture-submission-0', values: { field_0: 'v'.repeat(200) } }),
    ]);
    expect(next.next_cursor).toBeNull();
    expect(await list({ cursor: page.next_cursor, fields: ['field_0', 'field_29'] })).toEqual(next);
  } finally {
    await client.close();
  }
});

it('keeps form updates atomic and refuses stale revisions on REST', async () => {
  const { owner } = await setup([]);
  const created = await owner.post(`${base}/forms`, { name: 'Live definition' });
  expect(created.status).toBe(201);
  const path = `${base}/forms/${String(created.body.id)}`;
  const mismatch = await owner.patch(path, { name: 'Do not write', if_status: 'inactive' });
  expect(mismatch.status).toBe(409);
  const updated = await owner.patch(path, {
    name: 'Fresh update',
    expected_updated_at: created.body.updated_at,
  });
  expect(updated.status).toBe(200);
  expect(updated.body.updated_at).not.toEqual(created.body.updated_at);
  const stale = await owner.patch(path, {
    name: 'Stale update',
    expected_updated_at: created.body.updated_at,
  });
  expect(stale.status).toBe(409);
  expect((await owner.get(path)).body).toMatchObject({
    name: 'Fresh update',
    updated_at: updated.body.updated_at,
  });
});

it('projects a REST create receipt replayed through MCP without creating a second form', async () => {
  const { h, key, call, db } = await setup(['forms:write'], undefined, 'api');
  const body = { status: 'inactive', name: 'Replay fixture' };
  const created = await h.client().post(`${base}/forms`, body, {
    authorization: `Bearer ${key}`,
    'idempotency-key': 'rest-form-replay-fixture',
  });
  expect(created.status).toBe(201);
  expect(created.body).not.toHaveProperty('warnings');
  expect(created.body).not.toHaveProperty('editor_url');
  const replay = await call('create_form', {
    ...body,
    idempotency_key: 'rest-form-replay-fixture',
  });
  expect(replay).toMatchObject({
    isError: false,
    data: {
      id: created.body.id,
      status: 'inactive',
      updated_at: created.body.updated_at,
      warnings: [{ path: 'definition', message: expect.stringContaining('validate_form') }],
      editor_url: expect.stringContaining(`/t/acme/forms/${String(created.body.id)}`),
    },
  });
  expect(replay.data).not.toHaveProperty('definition');
  expect(replay.structured).toBeUndefined();
  expect(db.all('SELECT id FROM form_forms')).toEqual([{ id: created.body.id }]);
});

it('preserves form status and revision when an oversized definition is omitted from MCP', async () => {
  const { owner, call } = await setup(['forms:read']);
  const definition = {
    fields: Array.from({ length: 6 }, (_, index) => ({
      id: `text_${index}`,
      key: `text_${index}`,
      kind: 'html',
      html: `<p>${'x'.repeat(18_000)}</p>`,
    })),
  };
  const created = await owner.post(`${base}/forms`, {
    name: 'Long fixture',
    status: 'inactive',
    definition,
  });
  expect(created.status).toBe(201);
  expect(JSON.stringify(created.body).length).toBeGreaterThan(100_000);
  const formId = String(created.body.id);
  const result = await call('get_form', { formId });
  expect(result).toMatchObject({
    isError: false,
    data: {
      id: formId,
      name: 'Long fixture',
      status: 'inactive',
      updated_at: created.body.updated_at,
      definition_omitted: true,
      note: expect.stringMatching(/GET .*\/forms\/.*editor/i),
    },
  });
  expect(result.data).not.toHaveProperty('definition');
  expect(result.structured).toBeUndefined();
  expect((await owner.get(`${base}/forms/${formId}`)).body).toEqual(created.body);
  const small = await owner.post(`${base}/forms`, { name: 'Small fixture' });
  const full = await call('get_form', { formId: small.body.id });
  expect(full.data).toEqual(small.body);
  expect(full.structured).toBeUndefined();
});

it('creates and edits inactive forms without opening an active form to a write-only key', async () => {
  const { call, owner } = await setup(['forms:read', 'forms:write']);
  const draft = await call('create_form', { name: 'Draft fixture' });
  expect(draft).toMatchObject({
    isError: false,
    data: { status: 'inactive', warnings: [], editor_url: expect.any(String) },
  });
  expect(draft.data).not.toHaveProperty('definition');
  const formId = String(draft.data.id);
  expect(
    await call('update_form', { formId, name: 'New name', if_status: 'inactive' }),
  ).toMatchObject({ isError: false, data: { name: 'New name' } });
  expect(
    await call('update_form', { formId, if_status: 'inactive', definition: { fields: [] } }),
  ).toMatchObject({ isError: true, data: { error: 'validation_failed' } });
  const fetched = await call('get_form', { formId });
  expect(fetched.data.definition.fields.length).toBeGreaterThan(0);
  const activated = await owner.patch(`${base}/forms/${formId}`, { status: 'active' });
  expect(activated.status).toBe(200);
  expect(
    await call('update_form', { formId, if_status: 'inactive', name: 'Rejected' }),
  ).toMatchObject({ isError: true, data: { status: 409 } });
  expect(await call('update_form', { formId, name: 'Rejected' })).toMatchObject({
    isError: true,
    data: { class: 'publish' },
  });
  expect(await call('create_form', { name: 'Rejected', status: 'active' })).toMatchObject({
    isError: true,
    data: { class: 'publish' },
  });
  expect(
    await call('update_form', { formId, if_status: 'inactive', status: 'active' }),
  ).toMatchObject({ isError: true, data: { class: 'publish' } });
  expect(await call('get_form_embed', { formId })).toMatchObject({
    isError: false,
    data: { snippet: expect.stringContaining(formId) },
  });
});

it('keeps form write receipts and their revision when warnings exceed the MCP budget', async () => {
  const { call, owner } = await setup(['forms:read', 'forms:write']);
  const unknownKeys = Object.fromEntries(
    Array.from({ length: 60 }, (_, index) => [`unknown_${index}_${'x'.repeat(2_000)}`, true]),
  );
  const definition = { fields: [], settings: {}, style: {}, crm: {}, ...unknownKeys };
  const validation = await owner.post(`${base}/forms/validate`, { definition });
  expect(validation.status).toBe(200);
  const warnings = validation.body.warnings as unknown[];
  expect(warnings.length).toBeGreaterThanOrEqual(60);
  expect(JSON.stringify(warnings).length).toBeGreaterThan(100_000);
  const create = await call('create_form', { name: 'Large warnings fixture', definition });
  expect(create).toMatchObject({
    isError: false,
    data: {
      id: expect.any(String),
      status: 'inactive',
      updated_at: expect.any(String),
      warnings_omitted: expect.any(Number),
    },
  });
  expect(create.structured).toBeUndefined();
  expect(create.data.warnings.length + create.data.warnings_omitted).toBe(warnings.length);
  expect(create.data.warnings).toEqual(warnings.slice(0, create.data.warnings.length));

  const formId = String(create.data.id);
  const update = await call('update_form', {
    formId,
    definition,
    if_status: 'inactive',
    expected_updated_at: create.data.updated_at,
  });
  expect(update).toMatchObject({
    isError: false,
    data: { id: formId, status: 'inactive', updated_at: expect.any(String), warnings_omitted: expect.any(Number) },
  });
  expect(update.structured).toBeUndefined();
  expect(update.data.warnings.length + update.data.warnings_omitted).toBe(warnings.length);
  expect(update.data.warnings).toEqual(warnings.slice(0, update.data.warnings.length));
  expect(update.data.updated_at).not.toBe(create.data.updated_at);
  expect((await owner.get(`${base}/forms/${formId}`)).body).toMatchObject({
    id: formId,
    updated_at: update.data.updated_at,
  });
});
