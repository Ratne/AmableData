import { generateApiKey } from '@amable/auth';
import type { Activity, FormSubmission } from '@amable/api-types';
import { submissionMetaSchema } from '@amable/forms';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { archiveTenant, type ArchiveDoStub } from '../../src/archive/scheduler';
import { insertApiKey } from '../../src/auth/store';
import { encryptSubmission } from '../../src/forms/crypto';
import { formsGatewayHandlers } from '../../src/forms/gateway';
import { FakeR2 } from '../backup/helpers';
import { createTestTenant } from '../crm/helpers';
import { collectWaits, gatewayCtx, inspectableTenantDb, leadDefinition } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';

const base = '/api/v2/t/acme';
const values = {
  first_name: 'Ordinary Fixture',
  email: 'contact@example.test',
  notes: 'Synthetic private form note',
  reference: 'Synthetic private CRM reference',
};
const restrictedValues = { first_name: values.first_name, email: values.email };

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('External fetch is forbidden in form submission tests');
    }),
  );
});

afterEach(() => {
  try {
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

async function setup() {
  const h = await createHarness();
  const tenants = inspectableTenantDb();
  const r2 = new FakeR2();
  h.env.TENANT_DB = tenants.namespace;
  h.env.FILES = r2.asBucket();
  h.env.EDIT_SESSION = fakeEditSessions().namespace;
  const tenant = await seedTenant(h, 'acme');
  const db = tenants.tenant(tenant.id).db;
  const user = await seedUser(h, { email: 'owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  const owner = await login(h, user.email);
  const field = await owner.post(`${base}/customFields/contacts`, {
    key: 'reference',
    label: 'Reference',
    type: 'TEXT',
    sensitive: true,
  });
  expect(field.status).toBe(201);
  const lead = leadDefinition();
  const definition = {
    ...lead,
    fields: [
      ...(lead.fields ?? []),
      {
        id: 'ref',
        kind: 'text' as const,
        key: 'reference',
        map_to: 'custom.reference',
      },
    ],
  };
  const form = await owner.post(`${base}/forms`, { name: 'Form fixture', definition });
  expect(form.status).toBe(201);
  const formId = String(form.body.id);
  const submit = async (extra: { hp?: string } = {}) => {
    const waits = collectWaits();
    const response = (await formsGatewayHandlers['forms.submit']!(
      gatewayCtx(h.env, waits.ctx, tenant),
      {
        formId,
        payload: { values, ...extra },
      },
    )) as { submission_id: string };
    await waits.flush();
    return response.submission_id;
  };
  const submitLegacy = async (id: string, createdAt: number) => {
    const ciphertext = await encryptSubmission(h.services.secretBox, tenant.id, id, {
      values,
      tracking: {},
      meta: submissionMetaSchema.parse({}),
    });
    db.run(
      `INSERT INTO form_submissions (id, form_id, status, ciphertext, created_at)
       VALUES (?, ?, 'processed', ?, ?)`,
      id,
      formId,
      ciphertext,
      createdAt,
    );
  };
  const headersFor = async (sensitive = false) => {
    const { key, hash, prefix } = await generateApiKey();
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Form access fixture',
      prefix,
      hash,
      scopes: [
        'contacts:read',
        'forms:submissions_read',
        'forms:write',
        ...(sensitive ? ['contacts:read_sensitive'] : []),
      ],
      createdBy: user.id,
      now: h.clock.now,
    });
    return { authorization: `Bearer ${key}` };
  };
  const requestTool = (
    name: string,
    args: Record<string, unknown>,
    headers: Awaited<ReturnType<typeof headersFor>>,
  ) =>
    h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
      headers,
    );
  const call = async (
    name: string,
    args: Record<string, unknown>,
    headers: Awaited<ReturnType<typeof headersFor>>,
  ) => {
    const res = await requestTool(name, args, headers);
    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ isError: false });
    const result = res.body.result as { content: [{ text: string }] };
    return JSON.parse(result.content[0].text);
  };
  const operation = (
    id: string,
    path_params: Record<string, string>,
    headers: Awaited<ReturnType<typeof headersFor>>,
    input: Record<string, unknown> = {},
  ) => call('call_operation', { id, path_params, ...input }, headers);
  const archive = async () => {
    const result = await archiveTenant(
      {
        bucket: r2.asBucket(),
        db: h.env.DB,
        stub: (id, db) =>
          db === 'tenant_db'
            ? (h.env.TENANT_DB.get(h.env.TENANT_DB.idFromName(id)) as unknown as ArchiveDoStub)
            : {
                archive: (op) =>
                  Promise.resolve({
                    ok: true as const,
                    value: op === 'purgeOutbox' ? { deleted: 0 } : [],
                  }),
              },
        now: () => h.clock.now,
      },
      tenant.id,
      h.clock.now + 30_000,
    );
    expect(result.complete).toBe(true);
  };
  return {
    h,
    owner,
    db,
    formId,
    fieldId: String(field.body.id),
    definition,
    submit,
    submitLegacy,
    headersFor,
    call,
    operation,
    requestTool,
    archive,
  };
}

it('keeps form submission policy specific to verified MCP calls and effective scopes', async () => {
  const { h, db, formId, submit, headersFor, call, operation } = await setup();
  const submissionId = await submit();
  const { contact_id } = db.all<{ contact_id: string }>(
    'SELECT contact_id FROM form_submissions WHERE id = ?',
    submissionId,
  )[0]!;
  const restricted = await headersFor();
  const allowed = await headersFor(true);
  const [detail, allowedDetail] = await Promise.all(
    [restricted, allowed].map((headers) =>
      operation(
        'publishing.get_forms_form_id_submissions_submission_id',
        { formId, submissionId },
        headers,
      ),
    ),
  );
  expect(detail.values).toEqual(restrictedValues);
  expect(allowedDetail.values).toEqual(values);
  const list = await call('list_form_submissions', { formId }, restricted);
  expect(list.data).toEqual([
    expect.objectContaining({ id: submissionId, values: restrictedValues }),
  ]);
  const contactDetail = await operation(
    'publishing.get_contacts_id_submissions_submission_id',
    { id: contact_id, submissionId },
    restricted,
  );
  expect(contactDetail.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'first_name', value: values.first_name, masked: false }),
      expect.objectContaining({ key: 'notes', value: '', masked: true }),
      expect.objectContaining({ key: 'reference', value: '', masked: true }),
    ]),
  );

  const timeline = await call('get_contact_timeline', { id: contact_id }, restricted);
  expect(timeline.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'form.submitted',
        data: expect.objectContaining({ fields: {} }),
      }),
    ]),
  );
  const directTimeline = await h
    .client()
    .get(`${base}/contacts/${contact_id}/timeline`, restricted);
  const event = (directTimeline.body.data as Activity[]).find(
    (row) => row.type === 'form.submitted',
  );
  expect(event?.data.fields).toMatchObject({ first_name: values.first_name });

  const direct = await h.client().get(`${base}/forms/${formId}/submissions/${submissionId}`, {
    ...restricted,
    'x-mcp-dispatch': 'true',
  });
  expect(direct).toMatchObject({ status: 200, body: { values } });
});

it('keeps ordinary values after a policy change when their acceptance snapshot still permits them', async () => {
  const { owner, formId, fieldId, definition, submit, headersFor, operation } = await setup();
  const submissionId = await submit();
  const changed = {
    ...definition,
    fields: definition.fields.map((field) => ({
      ...field,
      // A sensitive field cannot stay mapped to an ordinary CRM attribute.
      ...(field.key === 'email' ? { sensitive: true, map_to: null } : {}),
    })),
  };
  expect((await owner.patch(`${base}/forms/${formId}`, { definition: changed })).status).toBe(200);
  expect(
    (await owner.patch(`${base}/customFields/contacts/${fieldId}`, { sensitive: false })).status,
  ).toBe(200);
  const detail = await operation(
    'publishing.get_forms_form_id_submissions_submission_id',
    { formId, submissionId },
    await headersFor(),
  );
  expect(detail.values).toEqual({ first_name: values.first_name });
});

it('masks a value saved to a sensitive custom field unless the MCP key can read it', async () => {
  const { db, submit, headersFor, call } = await setup();
  const submissionId = await submit();
  const { contact_id } = db.all<{ contact_id: string }>(
    'SELECT contact_id FROM form_submissions WHERE id = ?',
    submissionId,
  )[0]!;
  const allowed = await call('get_contact', { id: contact_id }, await headersFor(true));
  expect(allowed.custom_fields).toEqual({ reference: values.reference });
  const restricted = await call('get_contact', { id: contact_id }, await headersFor());
  expect(restricted.custom_fields.reference).toMatch(/^\*+ence$/);
  expect(JSON.stringify(restricted)).not.toContain(values.reference);
});

it('refuses an unsafe mapping through MCP and reprocesses a historical one without writing it', async () => {
  const {
    h,
    owner,
    db,
    formId,
    fieldId,
    definition,
    submit,
    headersFor,
    call,
    operation,
    requestTool,
  } = await setup();
  const unsafe = {
    ...definition,
    fields: definition.fields.map((field) =>
      field.key === 'notes' ? { ...field, map_to: 'job_title' as const } : field,
    ),
    crm: { update_policy: 'overwrite' as const },
  };
  const headers = await headersFor();
  const refused = await requestTool(
    'call_operation',
    { id: 'publishing.post_forms', body: { name: 'Unsafe', definition: unsafe } },
    headers,
  );
  expect(refused.body.result).toMatchObject({ isError: true });
  const index = unsafe.fields.findIndex((field) => field.key === 'notes');
  expect(JSON.stringify(refused.body.result)).toContain(
    `definition.fields.${String(index)}.map_to`,
  );

  // Held before processing, then its form carries a mapping saved before the rule
  // and the custom field it was sent to becomes ordinary.
  const submissionId = await submit({ hp: 'autofilled' });
  db.run('UPDATE form_forms SET definition = ? WHERE id = ?', JSON.stringify(unsafe), formId);
  expect(
    (await owner.patch(`${base}/customFields/contacts/${fieldId}`, { sensitive: false })).status,
  ).toBe(200);
  const existing = await owner.post(`${base}/contacts`, {
    given_name: 'Before',
    job_title: 'Existing title',
    emails: [{ email: values.email }],
    custom_fields: { reference: 'Existing reference' },
  });
  expect(existing.status).toBe(201);
  const contactId = String(existing.body.id);

  for (const idempotency_key of ['unsafe-replay', 'unsafe-replay', 'unsafe-second-run']) {
    const output = await operation(
      'publishing.post_forms_form_id_submissions_submission_id_reprocess',
      { formId, submissionId },
      headers,
      { body: {}, idempotency_key },
    );
    expect(output).toMatchObject({
      status: 'processed',
      contact_id: contactId,
      values: restrictedValues,
    });
  }
  const contact = await call('get_contact', { id: contactId }, await headersFor(true));
  expect(contact).toMatchObject({
    given_name: values.first_name,
    job_title: 'Existing title',
    custom_fields: { reference: 'Existing reference' },
  });

  const direct = await h
    .client()
    .get(`${base}/forms/${formId}/submissions/${submissionId}`, headers);
  expect(direct.body.values).toEqual(values);
  expect(direct.body.warnings).toEqual([
    expect.stringMatching(/^notes: not saved to job_title/),
    expect.stringMatching(/^reference: not saved to custom\.reference/),
  ]);
  const stored = JSON.stringify([
    db.all('SELECT * FROM crm_activities'),
    db.all('SELECT * FROM crm_outbox'),
    db.all('SELECT warnings, error FROM form_submissions'),
  ]);
  expect(stored).not.toContain(values.notes);
  expect(stored).not.toContain(values.reference);
  expect(db.all("SELECT id FROM crm_activities WHERE type = 'form.submitted'")).toHaveLength(1);
});

it('reads archived submissions with their stored policy and withholds legacy values when metadata is missing', async () => {
  const { h, db, formId, submit, submitLegacy, headersFor, operation, archive } = await setup();
  const snapshotId = await submit();
  const legacyId = 'legacy-submission';
  const may = Date.UTC(2023, 4, 10);
  const { contact_id } = db.all<{ contact_id: string }>(
    'SELECT contact_id FROM form_submissions WHERE id = ?',
    snapshotId,
  )[0]!;
  db.run('UPDATE form_submissions SET created_at = ? WHERE id = ?', may, snapshotId);
  db.run(
    "UPDATE crm_activities SET occurred_at = ? WHERE contact_id = ? AND type = 'form.submitted'",
    may,
    contact_id,
  );
  await submitLegacy(legacyId, may + 86_400_000);
  await archive();
  expect(db.all('SELECT id FROM form_submissions')).toEqual([]);

  const restricted = await headersFor();
  const page = await operation(
    'publishing.get_forms_form_id_archived_submissions_month',
    { formId, month: '2023-05' },
    restricted,
  );
  const byId = Object.fromEntries(
    (page.data as FormSubmission[]).map((row) => [row.id, row.values]),
  );
  expect(byId).toEqual({ [snapshotId]: restrictedValues, [legacyId]: {} });
  const direct = await h
    .client()
    .get(`${base}/forms/${formId}/archivedSubmissions/2023-05`, restricted);
  expect(direct.status).toBe(200);
  expect((direct.body.data as FormSubmission[]).map((row) => row.values)).toEqual([values, values]);
  const archived = await operation(
    'crm.get_contacts_id_timeline_archive',
    { id: contact_id },
    restricted,
  );
  expect(archived.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'form.submitted',
        data: expect.objectContaining({ fields: {} }),
      }),
    ]),
  );
  const directTimeline = await h
    .client()
    .get(`${base}/contacts/${contact_id}/timeline/archive`, restricted);
  const event = (directTimeline.body.data as Activity[]).find(
    (row) => row.type === 'form.submitted',
  );
  expect(event?.data.fields).toMatchObject({ first_name: values.first_name });
});

it('classifies intact legacy form metadata and applies the same policy to reprocessing and replay', async () => {
  const { h, owner, db, formId, submitLegacy, headersFor, operation } = await setup();
  const submissionId = 'legacy-submission';
  const { updated_at } = db.all<{ updated_at: number }>(
    'SELECT updated_at FROM form_forms WHERE id = ?',
    formId,
  )[0]!;
  await submitLegacy(submissionId, updated_at + 1000);
  db.run(
    'UPDATE form_submissions SET error = ?, warnings = ? WHERE id = ?',
    values.reference,
    JSON.stringify([values.notes]),
    submissionId,
  );
  const headers = await headersFor();
  await stepUp(h, owner);
  const connection = await owner.post(`${base}/forms/${formId}/connections`, {
    type: 'email_notification',
    name: 'Local delivery fixture',
    enabled: false,
    config: { recipients: ['delivery@example.test'] },
  });
  expect(connection.status).toBe(201);
  db.run(
    `INSERT INTO form_deliveries
       (id, submission_id, connection_id, status, attempts, request, response, created_at, updated_at)
       VALUES ('fixture-delivery', ?, ?, 'success', 1, ?, ?, ?, ?)`,
    submissionId,
    String(connection.body.id),
    values.reference,
    values.notes,
    updated_at,
    updated_at,
  );
  const path = `${base}/forms/${formId}/submissions/${submissionId}/reprocess`;
  const sameKey = { ...headers, 'idempotency-key': 'rest-fixture-reprocess' };
  const rest = await h.client().post(path, {}, sameKey);
  expect(rest).toMatchObject({
    status: 200,
    body: {
      values,
      error: values.reference,
      warnings: [values.notes],
      deliveries: [{ id: 'fixture-delivery', request: values.reference, response: values.notes }],
    },
  });
  const restReplay = await h.client().post(path, {}, sameKey);
  expect(restReplay.body).toEqual(rest.body);
  expect(restReplay.headers.get('idempotent-replayed')).toBe('true');

  const op = 'publishing.post_forms_form_id_submissions_submission_id_reprocess';
  for (const idempotency_key of [
    'rest-fixture-reprocess',
    'mcp-fixture-reprocess',
    'mcp-fixture-reprocess',
  ]) {
    const output = await operation(op, { formId, submissionId }, headers, {
      body: {},
      idempotency_key,
    });
    expect(output).toMatchObject({
      id: submissionId,
      values: restrictedValues,
      error: null,
      warnings: [],
      deliveries: [{ id: 'fixture-delivery', request: null, response: null }],
    });
  }
  const rawMcpCache = db.all<{ response: string }>(
    "SELECT response FROM crm_idempotency_keys WHERE key LIKE '%:mcp-fixture-reprocess'",
  )[0]!;
  expect(rawMcpCache.response.startsWith('sealed-idempotency:')).toBe(true);
  expect(rawMcpCache.response.includes(values.notes)).toBe(false);
  const restAfterMcp = await h.client().post(
    path,
    {},
    {
      ...headers,
      'idempotency-key': 'mcp-fixture-reprocess',
    },
  );
  expect(restAfterMcp.body).toEqual(rest.body);
  expect(restAfterMcp.headers.get('idempotent-replayed')).toBe('true');
  const reprocessed = await h.env.DB.prepare(
    "SELECT count(*) AS n FROM audit_log WHERE action = 'forms.submission_reprocessed'",
  ).first<number>('n');
  expect(reprocessed).toBe(2);

  db.run(
    "UPDATE form_submissions SET ciphertext = 'unreadable-fixture' WHERE id = ?",
    submissionId,
  );
  const unavailable = await operation(op, { formId, submissionId }, headers, {
    body: {},
    idempotency_key: 'rest-fixture-reprocess',
  });
  expect(unavailable).toMatchObject({ values: {}, error: null, warnings: [] });
});

it('withholds cached values when the submission snapshot or the replay body is unreadable', async () => {
  const { h, db, formId, submit, headersFor, operation, requestTool } = await setup();
  const submissionId = await submit();
  const headers = await headersFor();
  const id = 'publishing.post_forms_form_id_submissions_submission_id_reprocess';
  const idempotency_key = 'unreadable-replay-fixture';
  const path_params = { formId, submissionId };
  const path = `${base}/forms/${formId}/submissions/${submissionId}/reprocess`;
  expect(await operation(id, path_params, headers, { body: {}, idempotency_key })).toMatchObject({
    values: restrictedValues,
  });
  expect(
    await h.client().post(path, {}, { ...headers, 'idempotency-key': idempotency_key }),
  ).toMatchObject({ status: 200, body: { values } });

  db.run(
    "UPDATE form_submissions SET ciphertext = 'unreadable-fixture' WHERE id = ?",
    submissionId,
  );
  expect(await operation(id, path_params, headers, { body: {}, idempotency_key })).toMatchObject({
    values: {},
  });

  db.run(
    "UPDATE crm_idempotency_keys SET response = 'sealed-idempotency:unreadable-fixture' WHERE key LIKE ?",
    `%:${idempotency_key}`,
  );
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const failed = await requestTool(
      'call_operation',
      { id, path_params, body: {}, idempotency_key },
      headers,
    );
    expect(failed.status).toBe(200);
    expect(failed.body.result).toMatchObject({ isError: true });
    const output = JSON.parse(
      (failed.body.result as { content: [{ text: string }] }).content[0].text,
    );
    expect(output).toMatchObject({ error: 'internal_error', status: 500 });
    expect(output).not.toHaveProperty('values');
    expect(JSON.stringify(log.mock.calls)).not.toContain(values.notes);
  } finally {
    log.mockRestore();
  }
});

it('returns a plain submission policy record for an unedited form', () => {
  const tenant = createTestTenant();
  const form = tenant.op('forms.create', { name: 'Unedited form', definition: leadDefinition() });
  const result = tenant.op('forms.submissionFieldPolicy', { formId: form.id });
  expect(result?.legacyOrdinary).toMatchObject({ first_name: 0, email: 0 });
  expect(Object.getPrototypeOf(result?.legacyOrdinary)).toBe(Object.prototype);
});
