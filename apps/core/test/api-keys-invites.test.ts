import { generateApiKey, looksLikeApiKey } from '@amable/auth';
import { agentPresetPermissions, ROLE_PERMISSIONS } from '@amable/core';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideAuthServices } from '../src/auth/services';
import { findTenantApiKey, insertApiKey, updateApiKey } from '../src/auth/store';
import {
  addMember,
  createHarness,
  lastEmail,
  login,
  seedTenant,
  seedUser,
  stepUp,
  TEST_PASSWORD,
  tokenFromEmail,
} from './helpers/harness';

afterEach(() => overrideAuthServices(null));

async function setup() {
  const h = await createHarness();
  const acme = await seedTenant(h, 'acme');
  const other = await seedTenant(h, 'other');
  const admin = await seedUser(h, { email: 'admin@acme.test' });
  await addMember(h, admin.id, acme.id, 'admin');
  const client = await login(h, admin.email);
  return { h, acme, other, admin, client };
}

describe('API keys', () => {
  it('creates an agent key from the drafts preset and updates its restrictions in place', async () => {
    const { h, acme, client } = await setup();
    const payload = {
      kind: 'agent',
      name: 'Drafts',
      description: 'Prepare email drafts',
      scopes: agentPresetPermissions('drafts', ROLE_PERMISSIONS.admin),
    };
    expect((await client.get('/api/t/acme/api-keys')).body.error).toBe('step_up_required');
    expect((await client.post('/api/t/acme/api-keys', payload)).body.error).toBe(
      'step_up_required',
    );
    await stepUp(h, client);
    const denied = await client.post('/api/t/acme/api-keys', {
      ...payload,
      scopes: ['contacts:read', 'api_keys:manage'],
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({
      error: 'scope_not_allowed_for_agent',
      scopes: ['api_keys:manage'],
    });

    const created = await client.post('/api/t/acme/api-keys', payload);
    expect(created.status).toBe(201);
    expect(String(created.body.key).startsWith('amb_agent_')).toBe(true);
    const id = created.body.id as string;
    const path = `/api/t/acme/api-keys/${id}`;
    const listed = await client.get('/api/t/acme/api-keys');
    expect(listed.body).toMatchObject({
      apiKeys: [
        {
          id,
          kind: 'agent',
          description: payload.description,
          scopes: payload.scopes,
          expiresAt: h.clock.now + 90 * 86_400_000,
          policy: {},
          status: 'active',
        },
      ],
    });
    expect(JSON.stringify(listed.body).includes(created.body.key as string)).toBe(false);

    const updated = await client.request('PATCH', path, {
      name: 'Drafts only',
      description: null,
      expires_in_days: null,
      policy: { outbound: 'deny', publish: 'confirm' },
      scopes: ['contacts:read'],
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      apiKey: {
        id,
        name: 'Drafts only',
        description: null,
        expiresAt: null,
        policy: { outbound: 'deny', publish: 'confirm' },
        scopes: ['contacts:read'],
      },
    });
    expect(JSON.stringify(updated.body).includes(created.body.key as string)).toBe(false);
    expect((await client.request('PATCH', path, { scopes: ['tenant:billing'] })).status).toBe(403);
    expect((await client.request('PATCH', path, { policy: { read: 'allow' } })).status).toBe(422);
    const audit = await h.env.DB.prepare(
      'SELECT action, details FROM audit_log WHERE tenant_id = ? AND target = ?',
    )
      .bind(acme.id, id)
      .all<{ action: string; details: string }>();
    expect(audit.results.map((row) => [row.action, JSON.parse(row.details)])).toEqual([
      [
        'tenant.api_key_created',
        { name: payload.name, kind: 'agent', scopes: payload.scopes.join(','), classes: '' },
      ],
      ['tenant.api_key_updated', { fields: 'name,description,scopes,expires_in_days,policy' }],
    ]);
  });

  it('requires a stepped-up session to list and update keys', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    const created = await client.post('/api/t/acme/api-keys', {
      name: 'Manager fixture',
      scopes: ['api_keys:manage'],
    });
    expect(created.status).toBe(201);
    const path = `/api/t/acme/api-keys/${created.body.id as string}`;
    const deniedByRole = await client.request('PATCH', path, { scopes: ['tenant:billing'] });
    expect(deniedByRole.status).toBe(403);
    expect(deniedByRole.body).toMatchObject({
      error: 'scope_exceeds_role',
      scopes: ['tenant:billing'],
    });
    const headers = { authorization: `Bearer ${created.body.key as string}` };
    const keyClient = h.client();
    expect((await keyClient.get('/api/t/acme/api-keys', headers)).body.error).toBe(
      'session_required',
    );
    expect((await keyClient.request('PATCH', path, { name: 'Changed' }, headers)).body.error).toBe(
      'session_required',
    );
    h.clock.advance(10 * 60_000);
    expect((await client.request('PATCH', path, { name: 'Changed' })).body.error).toBe(
      'step_up_required',
    );
  });

  it('lists active, expired, revoked and creator-inactive keys', async () => {
    const { h, acme, admin, client } = await setup();
    await stepUp(h, client);
    const scopes = ['contacts:read'];
    const expired = await client.post('/api/t/acme/api-keys', {
      name: 'Short-lived fixture',
      scopes,
      expires_in_days: 30,
    });
    const revoked = await client.post('/api/t/acme/api-keys', { name: 'Revoked fixture', scopes });
    const inactive = await client.post('/api/t/acme/api-keys', {
      name: 'Inactive fixture',
      scopes,
    });
    expect([expired.status, revoked.status, inactive.status]).toEqual([201, 201, 201]);
    expect((await client.delete(`/api/t/acme/api-keys/${revoked.body.id as string}`)).status).toBe(
      200,
    );
    await h.env.DB.prepare('DELETE FROM memberships WHERE user_id = ? AND tenant_id = ?')
      .bind(admin.id, acme.id)
      .run();

    h.clock.advance(30 * 86_400_000);
    const manager = await seedUser(h, { email: 'manager@acme.test' });
    await addMember(h, manager.id, acme.id, 'admin');
    const other = await login(h, manager.email);
    await stepUp(h, other);
    const active = await other.post('/api/t/acme/api-keys', { name: 'Active fixture', scopes });
    expect(active.status).toBe(201);
    const listed = await other.get('/api/t/acme/api-keys');
    expect(listed.status).toBe(200);
    const keys = listed.body.apiKeys as Array<{ id: string; status: string }>;
    expect(Object.fromEntries(keys.map(({ id, status }) => [id, status]))).toEqual({
      [active.body.id as string]: 'active',
      [expired.body.id as string]: 'expired',
      [revoked.body.id as string]: 'revoked',
      [inactive.body.id as string]: 'creator_inactive',
    });
  });

  it('requires the full resulting scope set when extending another creator’s expiry', async () => {
    const { h, acme, client } = await setup();
    const ownerUser = await seedUser(h, { email: 'tenant-owner@acme.test' });
    await addMember(h, ownerUser.id, acme.id, 'owner');
    const owner = await login(h, ownerUser.email);
    await stepUp(h, owner);
    await stepUp(h, client);
    const created = await owner.post('/api/t/acme/api-keys', {
      name: 'Owner fixture',
      scopes: ['contacts:read', 'tenant:billing'],
      expires_in_days: 30,
    });
    expect(created.status).toBe(201);
    const path = `/api/t/acme/api-keys/${created.body.id as string}`;
    const extension = await client.request('PATCH', path, { expires_in_days: null });
    expect(extension.status).toBe(403);
    expect(extension.body).toMatchObject({
      error: 'scope_exceeds_role',
      scopes: ['tenant:billing'],
    });
    const reduced = await client.request('PATCH', path, {
      scopes: ['contacts:read'],
      expires_in_days: null,
    });
    expect(reduced.status).toBe(200);
  });

  it('rolls back key changes when their audit write fails', async () => {
    const { h, acme, client } = await setup();
    await stepUp(h, client);
    const existing = await client.post('/api/t/acme/api-keys', {
      name: 'Existing fixture',
      scopes: ['contacts:read'],
    });
    expect(existing.status).toBe(201);
    await h.env.DB.prepare(
      `CREATE TRIGGER fail_key_audit BEFORE INSERT ON audit_log
       WHEN NEW.action IN ('tenant.api_key_created', 'tenant.api_key_updated')
       BEGIN SELECT RAISE(ABORT, 'fixture audit rejection'); END`,
    ).run();
    const failed = await client.post('/api/t/acme/api-keys', {
      name: 'Uncommitted fixture',
      scopes: ['contacts:read'],
    });
    const update = await client.request('PATCH', `/api/t/acme/api-keys/${existing.body.id as string}`, {
      name: 'Uncommitted update',
    });
    expect([failed.status, update.status]).toEqual([500, 500]);
    const rows = await h.env.DB.prepare('SELECT id, name FROM api_keys WHERE tenant_id = ?')
      .bind(acme.id)
      .all();
    expect(rows.results).toEqual([{ id: existing.body.id, name: 'Existing fixture' }]);
  });

  it('rejects a stale policy or expiry edit without writing an audit row', async () => {
    const { h, acme, admin, client } = await setup();
    await stepUp(h, client);
    const created = await client.post('/api/t/acme/api-keys', {
      kind: 'agent',
      name: 'Concurrent fixture',
      scopes: ['contacts:read'],
      policy: { publish: 'allow' },
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const stale = await findTenantApiKey(h.env.DB, acme.id, id);
    expect(stale).not.toBeNull();
    const changed = await client.request('PATCH', `/api/t/acme/api-keys/${id}`, {
      expires_in_days: 30,
      policy: { publish: 'deny' },
    });
    expect(changed.status).toBe(200);
    expect(
      await updateApiKey(
        h.env.DB,
        stale!,
        {
          name: undefined,
          description: undefined,
          scopes: undefined,
          expiresAt: null,
          policy: JSON.stringify({ publish: 'allow' }),
        },
        {
          tenantId: acme.id,
          actorUserId: admin.id,
          actorType: 'user',
          action: 'tenant.api_key_updated',
          target: null,
          details: null,
          ip: null,
          now: h.clock.now,
        },
      ),
    ).toBeNull();
    const current = await findTenantApiKey(h.env.DB, acme.id, id);
    expect(current).toMatchObject({
      expiresAt: h.clock.now + 30 * 86_400_000,
      policy: JSON.stringify({ publish: 'deny' }),
    });
    const audit = await h.env.DB.prepare(
      "SELECT count(*) AS count FROM audit_log WHERE tenant_id = ? AND target = ? AND action = 'tenant.api_key_updated'",
    )
      .bind(acme.id, id)
      .first();
    expect(audit).toEqual({ count: 1 });
  });

  it('recognizes distinct API and agent key prefixes', async () => {
    const api = await generateApiKey();
    const agent = await generateApiKey('agent');
    expect(api.prefix.startsWith('amb_live_')).toBe(true);
    expect(agent.prefix.startsWith('amb_agent_')).toBe(true);
    expect(looksLikeApiKey(api.key)).toBe(true);
    expect(looksLikeApiKey(agent.key)).toBe(true);
  });

  it('keeps agent credentials inactive before MCP policy enforcement', async () => {
    const { h, acme, admin } = await setup();
    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: acme.id,
      name: 'policy fixture',
      prefix,
      hash,
      scopes: ['audit:read'],
      createdBy: admin.id,
      now: h.clock.now,
      kind: 'agent',
    });
    const denied = await h.client().get('/api/t/acme/audit', { authorization: `Bearer ${key}` });
    expect(denied.status).toBe(401);
    expect(denied.body.error).toBe('invalid_api_key');
  });

  it('rejects a key from the instant it expires', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    const created = await client.post('/api/t/acme/api-keys', {
      name: 'expires',
      scopes: ['audit:read'],
    });
    expect(created.status).toBe(201);
    await h.env.DB.prepare('UPDATE api_keys SET expires_at = ? WHERE id = ?')
      .bind(h.clock.now + 1, created.body.id as string)
      .run();

    const auth = { authorization: `Bearer ${created.body.key as string}` };
    expect((await h.client().get('/api/t/acme/audit', auth)).status).toBe(200);
    h.clock.advance(1);
    const expired = await h.client().get('/api/t/acme/audit', auth);
    expect(expired.status).toBe(401);
    expect(expired.body.error).toBe('invalid_api_key');
  });

  it('requires a step-up to create one', async () => {
    const { client } = await setup();
    const res = await client.post('/api/t/acme/api-keys', { name: 'n', scopes: ['contacts:read'] });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('step_up_required');
  });

  it('caps scopes at the creator role and shows the key only once (hash at rest)', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    const tooBroad = await client.post('/api/t/acme/api-keys', {
      name: 'billing',
      scopes: ['contacts:read', 'tenant:billing'],
    });
    expect(tooBroad.status).toBe(403);
    expect(tooBroad.body).toMatchObject({ error: 'scope_exceeds_role', scopes: ['tenant:billing'] });

    const unknownScope = await client.post('/api/t/acme/api-keys', { name: 'x', scopes: ['root:all'] });
    expect(unknownScope.status).toBe(422);

    const created = await client.post('/api/t/acme/api-keys', { name: 'sync', scopes: ['contacts:read'] });
    expect(created.status).toBe(201);
    const key = created.body.key as string;
    expect(key).toMatch(/^amb_live_/);
    const listed = await client.get('/api/t/acme/api-keys');
    expect(JSON.stringify(listed.body)).not.toContain(key);
    const row = await h.env.DB.prepare(`SELECT key_hash FROM api_keys`).first<{ key_hash: string }>();
    expect(row?.key_hash).not.toBe(key);
  });

  it('authenticates tenant routes within its scopes, only on its own tenant', async () => {
    const { h, client, admin } = await setup();
    await stepUp(h, client);
    const created = await client.post('/api/t/acme/api-keys', { name: 'k', scopes: ['audit:read'] });
    const auth = { authorization: `Bearer ${created.body.key as string}`, origin: '' };
    const anon = h.client();

    expect((await anon.get('/api/t/acme/audit', auth)).status).toBe(200);
    // Outside its scopes (admin could, the key cannot).
    expect((await anon.get('/api/t/acme/members', auth)).status).toBe(403);
    // Another tenant: invisible.
    expect((await anon.get('/api/t/other/audit', auth)).status).toBe(404);
    // Account routes never accept API keys.
    expect((await anon.get('/api/me', auth)).status).toBe(401);
    // No CSRF requirement for Bearer calls, but step-up actions are impossible.
    const write = await anon.post('/api/t/acme/api-keys', { name: 'y', scopes: ['audit:read'] }, auth);
    expect(write.status).toBe(403);

    // Revoking needs a session with a fresh step-up, never a key.
    const manager = await client.post('/api/t/acme/api-keys', { name: 'm', scopes: ['api_keys:manage'] });
    const managerAuth = { authorization: `Bearer ${manager.body.key as string}`, origin: '' };
    const byKey = await anon.delete(`/api/t/acme/api-keys/${created.body.id as string}`, managerAuth);
    expect(byKey.status).toBe(403);
    expect(byKey.body.error).toBe('session_required');
    h.clock.advance(10 * 60_000);
    const stale = await client.delete(`/api/t/acme/api-keys/${created.body.id as string}`);
    expect(stale.body.error).toBe('step_up_required');
    await stepUp(h, client);

    // Revocation is immediate.
    await client.delete(`/api/t/acme/api-keys/${created.body.id as string}`);
    expect((await anon.get('/api/t/acme/audit', auth)).status).toBe(401);
    const revoked = await h.env.DB.prepare('SELECT revoked_by FROM api_keys WHERE id = ?')
      .bind(created.body.id as string)
      .first<{ revoked_by: string }>();
    expect(revoked?.revoked_by).toBe(admin.id);
  });

  it('shrinks with the creator: a demoted creator caps the key at the new role', async () => {
    const { h, acme, admin, client } = await setup();
    await stepUp(h, client);
    const created = await client.post('/api/t/acme/api-keys', { name: 'k', scopes: ['audit:read'] });
    const auth = { authorization: `Bearer ${created.body.key as string}` };
    await h.env.DB.prepare(`UPDATE memberships SET role = 'viewer' WHERE user_id = ? AND tenant_id = ?`)
      .bind(admin.id, acme.id)
      .run();
    expect((await h.client().get('/api/t/acme/audit', auth)).status).toBe(403);
    await h.env.DB.prepare(`DELETE FROM memberships WHERE user_id = ?`).bind(admin.id).run();
    expect((await h.client().get('/api/t/acme/audit', auth)).status).toBe(401);
  });

  it('answers 429 with Retry-After, not 401, once a key exceeds its rate limit', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    const created = await client.post('/api/t/acme/api-keys', { name: 'k', scopes: ['audit:read'] });
    const auth = { authorization: `Bearer ${created.body.key as string}` };
    expect((await h.client().get('/api/t/acme/audit', auth)).status).toBe(200);
    await h.env.DB.prepare(`UPDATE rate_limits SET count = 100000 WHERE key LIKE ?`)
      .bind(`%:${created.body.id as string}:%`)
      .run();
    const limited = await h.client().get('/api/t/acme/audit', auth);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('rate_limited');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('rejects malformed and unknown keys', async () => {
    const { h } = await setup();
    const res = await h.client().get('/api/t/acme/audit', { authorization: 'Bearer amb_live_nope' });
    expect(res.status).toBe(401);
  });
});

describe('invites', () => {
  it('revoking an invite needs a session step-up', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    const sent = await client.post('/api/t/acme/invites', { email: 'gone@acme.test', role: 'viewer' });
    const listed = await client.get('/api/t/acme/invites');
    const invite = (listed.body.invites as { id: string; email: string }[]).find((i) => i.email === 'gone@acme.test');
    expect(sent.status).toBe(201);
    h.clock.advance(10 * 60_000);
    const stale = await client.delete(`/api/t/acme/invites/${invite?.id ?? ''}`);
    expect(stale.status).toBe(403);
    expect(stale.body.error).toBe('step_up_required');
    await stepUp(h, client);
    expect((await client.delete(`/api/t/acme/invites/${invite?.id ?? ''}`)).status).toBe(200);
    const token = tokenFromEmail(lastEmail(h, 'gone@acme.test'));
    expect((await h.client().post('/api/invites/peek', { token })).status).toBe(400);
  });

  it('new user: 7-day single-use link, then mandatory 2FA enrollment', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    const sent = await client.post('/api/t/acme/invites', { email: 'New@Acme.test', role: 'marketer' });
    expect(sent.status).toBe(201);
    const email = lastEmail(h, 'new@acme.test');
    expect(email.subject).toMatch(/invited you/);
    const token = tokenFromEmail(email);

    const invitee = h.client();
    const peek = await invitee.post('/api/invites/peek', { token });
    expect(peek.body).toMatchObject({ email: 'new@acme.test', role: 'marketer', accountExists: false });

    h.clock.advance(6 * 24 * 3600_000);
    const accepted = await invitee.post('/api/invites/accept', {
      token,
      name: 'New Person',
      password: 'invitee-password-123',
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ status: 'mfa_required', enrolled: false, slug: 'acme' });
    expect(accepted.body.methods).toEqual(['enroll_totp', 'enroll_email']);

    // Enrollment with TOTP.
    const setupRes = await invitee.post('/api/auth/challenge/totp-setup');
    const secret = setupRes.body.secret as string;
    expect(setupRes.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const { totpCode } = await import('@amable/auth');
    const done = await invitee.post('/api/auth/challenge/verify', {
      method: 'enroll_totp',
      code: await totpCode(secret, h.clock.now),
    });
    expect(done.status).toBe(200);
    expect(done.body.recoveryCodes).toHaveLength(10);
    expect((await invitee.get('/api/t/acme/me')).body.role).toBe('marketer');

    // Single use.
    expect((await h.client().post('/api/invites/accept', { token })).status).toBe(400);
  });

  it('expires after 7 days', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    await client.post('/api/t/acme/invites', { email: 'late@acme.test', role: 'viewer' });
    const token = tokenFromEmail(lastEmail(h, 'late@acme.test'));
    h.clock.advance(7 * 24 * 3600_000);
    expect((await h.client().post('/api/invites/accept', { token })).status).toBe(400);
  });

  it('existing user: must be signed in as the invited address', async () => {
    const { h, other, client } = await setup();
    const existing = await seedUser(h, { email: 'known@acme.test' });
    await addMember(h, existing.id, other.id, 'owner');
    await stepUp(h, client);
    await client.post('/api/t/acme/invites', { email: existing.email, role: 'sales' });
    const token = tokenFromEmail(lastEmail(h, existing.email));

    const anonymous = await h.client().post('/api/invites/accept', { token });
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error).toBe('login_required');

    const session = await login(h, existing.email);
    const joined = await session.post('/api/invites/accept', { token });
    expect(joined.body).toEqual({ status: 'joined', slug: 'acme' });
    expect((await session.get('/api/t/acme/me')).body.role).toBe('sales');
  });

  it('a new account without password can sign in with a magic link + 2FA', async () => {
    const { h, client } = await setup();
    await stepUp(h, client);
    await client.post('/api/t/acme/invites', { email: 'nopw@acme.test', role: 'viewer' });
    const token = tokenFromEmail(lastEmail(h, 'nopw@acme.test'));
    const invitee = h.client();
    await invitee.post('/api/invites/accept', { token });
    await invitee.post('/api/auth/challenge/email-code');
    const code = /(\d{6})/.exec(lastEmail(h, 'nopw@acme.test').text)?.[1] ?? '';
    const done = await invitee.post('/api/auth/challenge/verify', { method: 'enroll_email', code });
    expect(done.status).toBe(200);
    // Password login is impossible (no password set).
    const pw = await h.client().post('/api/auth/login', { email: 'nopw@acme.test', password: TEST_PASSWORD });
    expect(pw.status).toBe(401);
  });
});
