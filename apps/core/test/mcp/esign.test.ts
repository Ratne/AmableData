import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { runEsignDue } from '../../src/esign/runner';
import { fakeEmailQueue } from '../booking/helpers';
import { clockedTenantDb, fakeEngine, signingToken, systemCall } from '../esign/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

import { expectAuditRecovery, holdAndFailAudit } from './audit-fixture';

it('lists readiness, sends once, reads progress, reminds and voids without exposing a signing link', async () => {
  const base = '/api/v2/t/acme';
  const h = await createHarness();
  const tenants = clockedTenantDb();
  const mail = fakeEmailQueue();
  h.env.TENANT_DB = tenants.namespace;
  h.env.EMAIL_SEND = mail.queue;
  h.env.ENGINE = fakeEngine().namespace;
  h.env.EMAIL_TOKEN_SECRET = 'fixture-esign-token-seed';
  h.env.EDGE_ORIGIN = 'https://signing.example.test';
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'esign-owner@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const owner = await login(h, creator.email);
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Signature fixture',
    prefix,
    hash,
    scopes: ['esign:read', 'esign:write'],
    createdBy: creator.id,
    now: h.clock.now,
    kind: 'agent',
    policy: '{"outbound":"allow","irreversible":"allow"}',
  });
  const rpc = h.client();
  const replies: unknown[] = [];
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await rpc.post(
      '/api/mcp/t/acme',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      { authorization: `Bearer ${key}` },
    );
    expect(response.status).toBe(200);
    const result = response.body.result as { isError: boolean; content: [{ text: string }] };
    replies.push(result);
    return { isError: result.isError, data: JSON.parse(result.content[0].text) };
  };
  const db = tenants.tenant(tenant.id);
  const draft = await owner.post(`${base}/esignTemplates`, { name: 'Missing document fixture' });
  const configured = await owner.post(`${base}/esignTemplates`, { name: 'Prepared fixture' });
  expect(draft.status).toBe(201);
  expect(configured.status).toBe(201);
  const templateId = String(configured.body.id);
  const sha = 'a'.repeat(64);
  db.op('esign.templates.setSource', {
    id: templateId,
    r2_key: 'fixture.pdf',
    filename: 'fixture.pdf',
    size: 1024,
    sha256: sha,
    pages: [{ width: 600, height: 800 }],
  });
  const preflight = await call('list_esign_templates');
  expect(preflight).toMatchObject({
    isError: false,
    data: {
      data: expect.arrayContaining([
        expect.objectContaining({
          id: draft.body.id,
          status: 'draft',
          ready: false,
          missing: expect.arrayContaining([{ type: 'document' }]),
        }),
        expect.objectContaining({
          id: templateId,
          ready: false,
          missing: [
            { type: 'page_image', page: 0 },
            { type: 'party_field', party_id: 'first' },
            { type: 'activation' },
          ],
        }),
      ]),
    },
  });
  db.op('esign.templates.setPageImage', {
    id: templateId,
    page: 0,
    image_key: 'page.png',
    image_type: 'image/png',
    source_sha256: sha,
  });
  const active = await owner.patch(`${base}/esignTemplates/${templateId}`, {
    status: 'active',
    fields: [
      { id: 'sig', type: 'signature', party_id: 'first', page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.07 },
    ],
  });
  expect(active.status).toBe(200);
  expect(await call('list_esign_templates', { status: 'active' })).toMatchObject({
    isError: false,
    data: {
      data: [
        {
          id: templateId,
          status: 'active',
          ready: true,
          parties: [expect.objectContaining({ id: 'first' })],
          missing: [],
        },
      ],
    },
  });

  const request = {
    template_id: templateId,
    signers: [{ party_id: 'first', email: 'signer@example.test' }],
  };
  const stable = { ...request, idempotency_key: 'stable-signature-fixture' };
  const audit = holdAndFailAudit(h, 'esign.request_sent');
  const initial = call('send_esign_request', stable);
  await audit.started;
  const concurrent = await call('send_esign_request', stable).finally(() => audit.release());
  const sent = await initial;
  expect(concurrent).toEqual(sent);
  expect(sent).toMatchObject({ isError: false, data: { status: 'sent' } });
  expect(await call('send_esign_request', stable)).toEqual(sent);
  const requestId = String(sent.data.id);
  expect(db.db.all('SELECT id FROM esign_requests')).toEqual([{ id: requestId }]);
  await expectAuditRecovery(db.db, h, 'esign.request_sent', requestId);
  await runEsignDue(h.env, systemCall(db), () => db.clock.now);
  expect(mail.messages).toHaveLength(1);
  expect(mail.messages[0]?.toEmail).toBe('signer@example.test');
  const token = signingToken(mail.messages[0]!);
  const signerId = String(sent.data.signers[0].id);
  const status = await call('list_esign_requests', { template_id: templateId });
  expect(status.data.data).toMatchObject([
    { id: requestId, status: 'sent', signers: [{ sent_at: expect.any(String) }] },
  ]);
  expect(
    await call('call_operation', {
      id: 'publishing.post_esign_requests_request_id_signers_signer_id_link',
      path_params: { requestId, signerId },
    }),
  ).toMatchObject({ isError: true, data: { error: 'secret_operation_not_allowed' } });
  expect(
    await call('call_operation', {
      id: 'publishing.post_esign_requests_request_id_remind',
      path_params: { requestId },
      body: { signer_id: signerId },
    }),
  ).toMatchObject({ isError: false });
  await runEsignDue(h.env, systemCall(db), () => db.clock.now);
  expect(mail.messages).toHaveLength(2);
  expect(
    await call('call_operation', {
      id: 'publishing.post_esign_requests_request_id_void',
      path_params: { requestId },
      body: { reason: 'Synthetic cancellation' },
    }),
  ).toMatchObject({ isError: false, data: { status: 'voided' } });
  expect(JSON.stringify(replies)).not.toContain(token);
  expect(JSON.stringify(replies)).not.toContain('/sign/acme/');

  const headers = { 'idempotency-key': 'rest-signature-fixture' };
  const firstRest = await owner.post(`${base}/esignRequests`, request, headers);
  expect(firstRest.status).toBe(201);
  const replayRest = await owner.post(`${base}/esignRequests`, request, headers);
  expect(replayRest).toMatchObject({ status: 201, body: firstRest.body });
  const generated = await call('send_esign_request', request);
  expect(generated).toMatchObject({ isError: false, data: { status: 'sent' } });
  expect(db.db.all('SELECT id FROM esign_requests')).toHaveLength(3);
  expect(db.db.all('SELECT key, status FROM crm_idempotency_keys')).toEqual(
    expect.arrayContaining([{ key: expect.stringMatching(/:[\da-f-]{36}$/), status: 201 }]),
  );
});
