import type { Permission } from '@amable/core';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { RATE_RULES } from '../../src/auth/rate-limit';
import { requireAuth, requirePermission } from '../../src/middleware/access';
import type { AppEnv, AuthContext, TenantContext } from '../../src/middleware/context';
import { authServices } from '../../src/middleware/security';
import { handOff, preAuthenticated } from '../../src/mcp/preauth';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
} from '../helpers/harness';

const origin = 'http://localhost';

describe('MCP internal authentication hand-off', () => {
  let h: Harness;
  let caller: { auth: AuthContext; tenant: TenantContext };
  const permissions = new Set<Permission>(['contacts:read']);

  beforeAll(async () => {
    h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    await seedTenant(h, 'other');
    await h.env.DB.prepare(
      'INSERT INTO tenant_slug_aliases (slug, tenant_id, created_at) VALUES (?, ?, ?)',
    )
      .bind('acme-previous', tenant.id, h.clock.now)
      .run();
    caller = {
      auth: {
        kind: 'api_key',
        user: {
          id: 'creator',
          email: 'creator@example.test',
          name: null,
          locale: 'en',
          theme: 'system',
          lastTenantId: null,
        },
        apiKey: {
          id: 'key-id',
          name: 'Key fixture',
          tenantId: tenant.id,
          scopes: ['contacts:read'],
          createdBy: 'creator',
          kind: 'api',
          policy: null,
          expiresAt: null,
        },
        session: null,
      },
      tenant: {
        tenant: { ...tenant, name: 'Acme' },
        salesWorkspaceEnabled: false,
        mcpDisabledAt: null,
        role: 'owner',
        permissions,
        can: (permission) => permissions.has(permission),
      },
    };
  });

  it.each(['fetch', 'request'] as const)(
    'uses the original Request with Hono %s',
    async (method) => {
      const app = new Hono<AppEnv>();
      const request = new Request(`${origin}/v2/t/acme/contacts`);
      app.use('/v2/t/:slug/*', preAuthenticated());
      app.get('/v2/t/:slug/contacts', (c) =>
        c.json({
          sameRequest: c.req.raw === request,
          sameCaller: c.get('auth') === caller.auth && c.get('tenant') === caller.tenant,
        }),
      );
      handOff(request, caller);
      const response =
        method === 'fetch'
          ? await app.fetch(request, h.env)
          : await app.request(request, undefined, h.env);
      expect(await response.json()).toEqual({ sameRequest: true, sameCaller: true });
    },
  );

  it('keeps authority on the original request independently of transport metadata', async () => {
    const app = new Hono<AppEnv>();
    app.use('/v2/t/:slug/*', preAuthenticated());
    app.post('/v2/t/:slug/fixture', (c) => c.body(null, c.get('auth') === caller.auth ? 204 : 401));
    const original = new Request(`${origin}/v2/t/acme/fixture`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'local-fixture',
        cookie: 'locale=it',
      },
      body: JSON.stringify({ label: 'Synthetic fixture' }),
    });
    handOff(original, caller);
    const transported = new Request(original.url, {
      method: original.method,
      headers: Array.from(original.headers),
      body: await original.clone().text(),
    });
    expect((await app.fetch(transported, h.env)).status).toBe(401);
    expect((await app.fetch(original, h.env)).status).toBe(204);
  });

  it('accepts a verified workspace alias but still checks route permissions', async () => {
    const app = new Hono<AppEnv>();
    app.use('/v2/t/:slug/*', preAuthenticated());
    app.get('/v2/t/:slug/contacts', requirePermission('contacts:read'), (c) =>
      c.json({ tenant: c.get('tenant')?.tenant.slug }),
    );
    app.get('/v2/t/:slug/settings', requirePermission('settings:manage'), (c) => c.text('allowed'));
    const list = new Request(`${origin}/v2/t/acme-previous/contacts`);
    const settings = new Request(`${origin}/v2/t/acme-previous/settings`);
    handOff(list, caller);
    handOff(settings, caller);
    expect(await (await app.fetch(list, h.env)).json()).toEqual({ tenant: 'acme' });
    const denied = await app.fetch(settings, h.env);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: 'forbidden', missing: ['settings:manage'] });
  });

  it('requires normal authentication without an in-process hand-off for this workspace', async () => {
    const app = new Hono<AppEnv>();
    app.use('/v2/t/:slug/*', preAuthenticated(), requireAuth({ apiKey: true }));
    app.get('/v2/t/:slug/contacts', (c) => c.body(null, 204));
    const external = new Request(`${origin}/v2/t/acme/contacts`, {
      headers: { 'x-request-id': 'fixture-request-id' },
    });
    const wrongWorkspace = new Request(`${origin}/v2/t/other/contacts`);
    handOff(wrongWorkspace, caller);
    for (const request of [external, wrongWorkspace]) {
      const denied = await app.fetch(request, h.env);
      expect(denied.status).toBe(401);
      expect(await denied.json()).toMatchObject({ error: 'unauthenticated' });
    }
  });

  it('passes the verified scope into Core and consumes the hand-off once', async () => {
    const list = new Request(`${origin}/api/v2/t/acme/contacts`);
    const restricted = new Request(`${origin}/api/v2/t/acme/checkouts`);
    handOff(list, caller);
    handOff(restricted, caller);
    expect((await app.fetch(new Request(list), h.env)).status).toBe(401);
    const allowed = await app.fetch(list, h.env);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ data: [] });
    const forbidden = await app.fetch(restricted, h.env);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      error: 'forbidden',
      missing: ['checkouts:read'],
    });
    expect((await app.fetch(list, h.env)).status).toBe(401);
  });

  it('records the client IP in an audit entry written by a real MCP dispatch', async () => {
    const user = await seedUser(h, { email: 'mcp-audit@example.test' });
    await addMember(h, user.id, caller.tenant.tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const created = await owner.post('/api/t/acme/api-keys', {
      name: 'MCP audit fixture',
      scopes: ['checkouts:write'],
    });
    expect(created.status).toBe(201);
    const ip = '192.0.2.33';
    const response = await h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 'audit-ip',
        method: 'tools/call',
        params: {
          name: 'call_operation',
          arguments: { id: 'crm.post_checkouts', body: { name: 'Audit fixture' } },
        },
      },
      { authorization: `Bearer ${created.body.key as string}`, 'cf-connecting-ip': ip },
    );
    expect(response.status).toBe(200);
    expect(response.body.result).toMatchObject({ isError: false });
    const audit = await h.env.DB.prepare(
      "SELECT ip, actor_type FROM audit_log WHERE tenant_id = ? AND action = 'checkouts.created'",
    )
      .bind(caller.tenant.tenant.id)
      .first();
    expect(audit).toEqual({ ip, actor_type: 'api_key' });
  });

  it('can authenticate a bearer while charging zero or several rate-limit units', async () => {
    const user = await seedUser(h, { email: 'mcp-quota@example.test' });
    await addMember(h, user.id, caller.tenant.tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const created = await owner.post('/api/t/acme/api-keys', {
      name: 'Quota fixture',
      scopes: ['contacts:read'],
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const request = { headers: { authorization: `Bearer ${created.body.key as string}` } };
    const app = new Hono<AppEnv>();
    app.use('*', authServices());
    for (const units of [0, 3]) {
      app.get(`/charge-${units}`, requireAuth({ apiKey: true, rateLimitUnits: units }), (c) =>
        c.json({ id: c.get('auth')?.apiKey?.id }),
      );
    }
    const counter = async () => h.services.apiLimiter.peek?.(RATE_RULES.apiKey, id);
    const free = await app.request(`${origin}/charge-0`, request, h.env);
    expect(await free.json()).toEqual({ id });
    expect(await counter()).toBe(0);
    const charged = await app.request(`${origin}/charge-3`, request, h.env);
    expect(await charged.json()).toEqual({ id });
    expect(await counter()).toBe(3);
  });
});
