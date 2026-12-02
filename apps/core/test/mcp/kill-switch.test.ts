import { AUTH_POLICY } from '@amable/auth';
import type { Role } from '@amable/core';
import { createD1MigrationStore, installationMigrations, runMigrations } from '@amable/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { m0023McpAccess } from '../../../../packages/db/src/migrations/installation/0023_mcp_access';
import { issueTokens } from '../../src/apps/tokens';
import { RATE_RULES } from '../../src/auth/rate-limit';
import { createTenantBackup, restoreTenantBackup } from '../../src/backup/service';
import { FakeDos, FakeR2, testDeps } from '../backup/helpers';
import { createShimD1 } from '../helpers/d1-shim';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  START,
  stepUp,
} from '../helpers/harness';
import { mcpClient } from './helpers';

const ACCESS = '/api/t/acme/mcp-access';
const CONTACTS = '/api/v2/t/acme/contacts';

describe('workspace MCP access', () => {
  let h: Awaited<ReturnType<typeof createHarness>>;
  let tenant: Awaited<ReturnType<typeof seedTenant>>;

  beforeEach(async () => {
    h = await createHarness();
    tenant = await seedTenant(h, 'acme');
  });

  async function signIn(role: Role) {
    const user = await seedUser(h, { email: `${role}@acme.test` });
    await addMember(h, user.id, tenant.id, role);
    return { user, browser: await login(h, user.email) };
  }

  async function issueKey(
    browser: Awaited<ReturnType<typeof login>>,
    kind: 'api' | 'agent' = 'api',
  ) {
    await stepUp(h, browser);
    const response = await browser.post('/api/t/acme/api-keys', {
      name: 'Workspace access fixture',
      scopes: ['contacts:read'],
      kind,
    });
    expect(response.status).toBe(201);
    return { key: String(response.body['key']), id: String(response.body['id']) };
  }

  it.each(['2025', '2026'] as const)(
    'stops an already connected %s client while REST remains available',
    async (generation) => {
      const { browser } = await signIn('owner');
      const { key } = await issueKey(browser);
      h.clock.advance(AUTH_POLICY.stepUpMaxAgeMs + 1);
      const headers = { authorization: `Bearer ${key}` };
      const { client, connect, responses } = mcpClient(h, key, generation);
      try {
        await connect();
        const { tools } = await client.listTools();
        expect(tools.map(({ name }) => name)).toContain('search_contacts');
        expect((await client.callTool({ name: 'search_contacts' })).isError).toBe(false);
        const rest = await h.client().get(CONTACTS, headers);
        expect(rest.status).toBe(200);
        expect((await browser.request('PUT', ACCESS, { enabled: false })).status).toBe(200);

        await expect(client.callTool({ name: 'search_contacts' })).rejects.toThrow(/mcp_disabled/);
        expect(responses.at(-1)).toMatchObject({ status: 403 });
        await expect(client.listTools()).rejects.toThrow(/mcp_disabled/);
        expect(responses.at(-1)).toMatchObject({ status: 403 });
        expect(await h.client().get(CONTACTS, headers)).toMatchObject({
          status: 200,
          body: rest.body,
        });
        await stepUp(h, browser);
        expect((await browser.request('PUT', ACCESS, { enabled: true })).status).toBe(200);
        expect((await client.callTool({ name: 'search_contacts' })).isError).toBe(false);
      } finally {
        await client.close();
      }
    },
    15_000,
  );

  it('refuses disabled requests without consuming the shared REST quota', async () => {
    const { browser } = await signIn('owner');
    const { key, id } = await issueKey(browser);
    const rule = RATE_RULES.apiKey;
    const api = h.client();
    const headers = { authorization: `Bearer ${key}` };
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    await h.env.DB.prepare('INSERT INTO rate_limits (key, count, expires_at) VALUES (?, ?, ?)')
      .bind(
        `${rule.name}:${id}:${Math.floor(h.clock.now / rule.windowMs)}`,
        rule.limit - 1,
        h.clock.now + rule.windowMs,
      )
      .run();

    expect((await browser.request('PUT', ACCESS, { enabled: false })).status).toBe(200);
    expect((await api.post('/api/mcp/t/acme', request, headers)).status).toBe(403);
    expect(await h.services.apiLimiter.peek?.(rule, id)).toBe(rule.limit - 1);
    expect((await api.get(CONTACTS, headers)).status).toBe(200);
    expect(await api.post('/api/mcp/t/acme', request, headers)).toMatchObject({
      status: 403,
      body: { error: 'mcp_disabled' },
    });
    expect(await h.services.apiLimiter.peek?.(rule, id)).toBe(rule.limit);
  });

  it('applies the same workspace state to agent keys and former slugs', async () => {
    const { browser } = await signIn('owner');
    const { key } = await issueKey(browser, 'agent');
    await h.env.DB.prepare(
      'INSERT INTO tenant_slug_aliases (slug, tenant_id, created_at) VALUES (?, ?, ?)',
    )
      .bind('acme-previous', tenant.id, h.clock.now)
      .run();
    const api = h.client();
    const headers = { authorization: `Bearer ${key}` };
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    expect((await api.post('/api/mcp/t/acme-previous', request, headers)).status).toBe(200);
    expect((await browser.request('PUT', ACCESS, { enabled: false })).status).toBe(200);
    expect(await api.post('/api/mcp/t/acme-previous', request, headers)).toMatchObject({
      status: 403,
      body: { error: 'mcp_disabled' },
    });
  });

  it('stops MCP discovery for an active app token and keeps its REST access', async () => {
    const { browser } = await signIn('admin');
    const installId = 'mcp-access-app';
    await h.env.DB.prepare(
      `INSERT INTO app_installs (id, tenant_id, app_id, source, manifest, manifest_hash,
          api_version, scopes, status, created_at, updated_at)
       VALUES (?, ?, 'mcp-access-app', 'private', ?, 'fixture', '2026-10', ?, 'active', ?, ?)`,
    )
      .bind(
        installId,
        tenant.id,
        JSON.stringify({ name: 'Workspace access fixture' }),
        JSON.stringify(['contacts:read']),
        h.clock.now,
        h.clock.now,
      )
      .run();
    const { access_token } = await issueTokens(h.env.DB, installId, h.clock.now);
    const headers = { authorization: `Bearer ${access_token}` };
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const app = h.client();
    expect((await app.post('/api/mcp/t/acme', body, headers)).status).toBe(200);
    expect((await browser.request('PUT', ACCESS, { enabled: false })).status).toBe(200);
    expect(await app.post('/api/mcp/t/acme', body, headers)).toMatchObject({
      status: 403,
      body: { error: 'mcp_disabled', message: expect.stringContaining('workspace') },
    });
    expect((await app.get(CONTACTS, headers)).status).toBe(200);
  });

  it('lets an owner or admin manage access from a session and audits both changes', async () => {
    const { user: owner, browser } = await signIn('owner');
    const { user: admin, browser: adminBrowser } = await signIn('admin');
    const { browser: viewer } = await signIn('viewer');
    const { key } = await issueKey(browser);
    h.clock.advance(AUTH_POLICY.stepUpMaxAgeMs + 1);
    const keyOnly = h.client();
    const headers = { authorization: `Bearer ${key}` };

    expect(await browser.get(ACCESS)).toMatchObject({ status: 200, body: { enabled: true } });
    expect(await adminBrowser.get(ACCESS)).toMatchObject({ status: 200, body: { enabled: true } });
    expect((await viewer.get(ACCESS)).status).toBe(403);
    expect((await viewer.request('PUT', ACCESS, { enabled: false })).status).toBe(403);
    expect((await keyOnly.get(ACCESS, headers)).status).toBe(403);
    expect((await keyOnly.request('PUT', ACCESS, { enabled: false }, headers)).status).toBe(403);

    expect((await browser.request('PUT', ACCESS, { enabled: false })).status).toBe(200);
    expect((await adminBrowser.request('PUT', ACCESS, { enabled: false })).status).toBe(200);
    expect(await adminBrowser.request('PUT', ACCESS, { enabled: true })).toMatchObject({
      status: 403,
      body: { error: 'step_up_required' },
    });
    expect(await browser.get(ACCESS)).toMatchObject({ status: 200, body: { enabled: false } });
    await stepUp(h, adminBrowser);
    expect((await adminBrowser.request('PUT', ACCESS, { enabled: true })).status).toBe(200);
    expect(await browser.get(ACCESS)).toMatchObject({ status: 200, body: { enabled: true } });

    const { results } = await h.env.DB.prepare(
      `SELECT actor_user_id, actor_type, action FROM audit_log
       WHERE tenant_id = ? AND action IN ('tenant.mcp_access_disabled', 'tenant.mcp_access_enabled')
       ORDER BY created_at`,
    )
      .bind(tenant.id)
      .all();
    expect(results).toEqual([
      { actor_user_id: owner.id, actor_type: 'user', action: 'tenant.mcp_access_disabled' },
      { actor_user_id: admin.id, actor_type: 'user', action: 'tenant.mcp_access_enabled' },
    ]);
  }, 15_000);
});

it('adds an enabled-by-default flag and keeps its disabled timestamp when restoring a local backup', async () => {
  const { db } = createShimD1();
  const store = createD1MigrationStore(db, { metaTable: 'installation_meta' });
  const before = installationMigrations.filter(({ id }) => id < m0023McpAccess.id);
  await runMigrations(store, before);
  const tenant = { id: 'tenant_acme', slug: 'acme' };
  await db
    .prepare('INSERT INTO tenants (id, slug, name, created_at) VALUES (?, ?, ?, ?)')
    .bind(tenant.id, tenant.slug, 'Acme', START)
    .run();

  expect(await runMigrations(store, [...before, m0023McpAccess])).toBe(23);
  const readFlag = () =>
    db.prepare('SELECT mcp_disabled_at FROM tenants WHERE id = ?').bind(tenant.id).first();
  expect(await readFlag()).toEqual({ mcp_disabled_at: null });

  const clock = { now: START };
  const dos = new FakeDos();
  const deps = testDeps(new FakeR2(), dos, db, clock);
  const crm = dos.get(tenant.id).crm;
  const saved = crm.op('contacts.create', { given_name: 'Saved' });
  const backup = await createTenantBackup(deps, tenant, 'manual');

  clock.now += 60_000;
  const disabledAt = clock.now;
  await db
    .prepare('UPDATE tenants SET mcp_disabled_at = ? WHERE id = ?')
    .bind(disabledAt, tenant.id)
    .run();
  const later = crm.op('contacts.create', { given_name: 'Later' });
  expect(crm.db.all<{ id: string }>('SELECT id FROM crm_contacts ORDER BY id')).toEqual(
    [saved.id, later.id].sort().map((id) => ({ id })),
  );

  clock.now += 60_000;
  await restoreTenantBackup(deps, tenant, backup.id);
  expect(crm.db.all<{ id: string }>('SELECT id FROM crm_contacts')).toEqual([{ id: saved.id }]);
  expect(await readFlag()).toEqual({ mcp_disabled_at: disabledAt });
});
