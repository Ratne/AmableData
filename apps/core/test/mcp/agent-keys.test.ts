import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { RATE_RULES } from '../../src/auth/rate-limit';
import { insertApiKey } from '../../src/auth/store';
import { catalog } from '../../src/mcp/catalog';
import { mountMcpServer } from '../../src/mcp/server';
import { authServices, type AppEnv } from '../../src/middleware';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';

const MCP = '/api/mcp/t/acme';
const contactSearch = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'search_contacts' },
};

async function setup(
  kind: 'api' | 'agent' = 'agent',
  policy?: string,
  scopes: readonly Permission[] = ['contacts:read', 'tracking:ingest'],
) {
  const h = await createHarness();
  const tenant = await seedTenant(h, 'acme');
  const creator = await seedUser(h, { email: 'mcp-creator@example.test' });
  await addMember(h, creator.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey(kind);
  const apiKey = await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'MCP fixture',
    prefix,
    hash,
    scopes,
    createdBy: creator.id,
    now: h.clock.now,
    kind,
    policy,
  });
  const headers = { authorization: `Bearer ${key}` };
  const counter = async () => {
    const rule = RATE_RULES.apiKey;
    const window = Math.floor(h.clock.now / rule.windowMs);
    const row = await h.env.DB.prepare('SELECT count FROM rate_limits WHERE key = ?')
      .bind(`${rule.name}:${apiKey}:${window}`)
      .first<{ count: number }>();
    return row?.count ?? 0;
  };
  return { h, client: h.client(), headers, counter };
}

describe('MCP agent credentials', () => {
  it.each([
    ['GET', '/api/v2/t/acme/contacts'],
    ['GET', '/api/t/acme/me'],
    ['POST', '/api/v1/events'],
  ] as const)('rejects direct %s %s and consumes one unit', async (method, path) => {
    const { client, headers, counter } = await setup();
    const before = await counter();
    const rejected = await client.request(
      method,
      path,
      method === 'POST' ? {} : undefined,
      headers,
    );
    expect(rejected.status).toBe(403);
    expect(rejected.body.error).toBe('agent_key_mcp_only');
    expect(await counter()).toBe(before + 1);
  });

  it('authenticates MCP and its in-process REST call with one unit', async () => {
    const { client, headers, counter } = await setup();
    const response = await client.post(MCP, contactSearch, headers);
    expect(response.status).toBe(200);
    expect(response.body.result).toMatchObject({ isError: false });
    expect(await counter()).toBe(1);
  });

  it('accepts agent keys in production on MCP only', async () => {
    const { h, client, headers } = await setup();
    h.env.ENVIRONMENT = 'production';
    const response = await client.post(MCP, contactSearch, headers);
    expect(response.status).toBe(200);
    expect(response.body.result).toMatchObject({ isError: false });
    const rest = await client.get('/api/v2/t/acme/contacts', headers);
    expect(rest.status).toBe(403);
    expect(rest.body.error).toBe('agent_key_mcp_only');
  });

  it('continues to accept ordinary API keys on MCP, REST, and internal routes', async () => {
    const { client, headers } = await setup('api');
    expect((await client.post(MCP, contactSearch, headers)).body.result).toMatchObject({
      isError: false,
    });
    expect((await client.get('/api/v2/t/acme/contacts', headers)).status).toBe(200);
    expect((await client.get('/api/t/acme/me', headers)).status).toBe(200);
    expect((await client.post('/api/v1/events', {}, headers)).status).toBe(422);
  });
});

async function policyFixture(
  kind: 'api' | 'agent',
  policy: string | undefined,
  ids: readonly string[],
) {
  const scopes = ids.flatMap((id) => {
    const op = catalog().byId.get(id)!;
    return [...(op.permission === null ? [] : [op.permission]), ...(op.permissionAny ?? [])];
  });
  const { h, headers } = await setup(kind, policy, scopes);
  const app = new Hono<AppEnv>();
  const dispatched: string[] = [];
  app.use('*', authServices());
  mountMcpServer(app, () => async (request) => {
    dispatched.push(new URL(request.url).pathname);
    return Response.json({ accepted: true });
  });
  const rpc = async <T>(method: string, params = {}) => {
    const response = await app.request(
      'http://localhost/mcp/t/acme',
      {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      },
      h.env,
    );
    expect(response.status).toBe(200);
    return (await response.json<{ result: T }>()).result;
  };
  const names = async () => {
    const result = await rpc<{ tools: { name: string }[] }>('tools/list');
    return result.tools.map((tool) => tool.name);
  };
  const tool = async (name: string, args: object) => {
    const result = await rpc<{ isError: boolean; content: [{ text: string }] }>('tools/call', {
      name,
      arguments: args,
    });
    return { isError: result.isError, data: JSON.parse(result.content[0].text) };
  };
  return { names, tool, dispatched };
}

describe('MCP agent policy', () => {
  it.each([
    ['publish', 'publishing.post_pages_id_publish', 'publish_page'],
    ['outbound', 'email.post_contacts_id_emails', 'send_email'],
    ['irreversible', 'crm.post_orders_id_payments', 'record_payment'],
    ['money', 'crm.post_orders_id_refunds', 'refund_order'],
    ['admin', 'crm.post_pipelines', null],
  ] as const)('denies %s even with the required permission', async (riskClass, id, curated) => {
    const { names, tool, dispatched } = await policyFixture('agent', '{}', [id]);
    if (curated !== null) {
      expect(await names()).not.toContain(curated);
      expect(await tool(curated, { id: 'fixture' })).toMatchObject({
        isError: true,
        data: { error: 'risk_class_disabled', class: riskClass },
      });
    }
    expect(await tool('call_operation', { id, path_params: { id: 'fixture' } })).toMatchObject({
      isError: true,
      data: {
        error: 'risk_class_disabled',
        class: riskClass,
        hint: expect.stringContaining('API keys'),
      },
    });
    expect(await tool('describe_operation', { id })).toMatchObject({
      data: { available: false, reason: expect.stringContaining(riskClass) },
    });
    expect(await tool('search_operations', { query: id, include_unavailable: true })).toMatchObject(
      {
        data: {
          operations: expect.arrayContaining([expect.objectContaining({ id, available: false })]),
        },
      },
    );
    expect(dispatched).toEqual([]);
  });

  it.each([
    ['{}', true, 'admin'],
    ['{"admin":"allow"}', true, 'outbound'],
    ['{"outbound":"allow"}', true, 'admin'],
    ['{"admin":"allow","outbound":"allow"}', false, null],
    ['{"admin":"allow","outbound":"allow"}', true, null],
  ] as const)(
    'requires scope, admin and outbound for domain verification (%s, scope=%s)',
    async (policy, scoped, disabled) => {
      const id = 'domains.post_domains_id_verify';
      const { tool, dispatched } = await policyFixture('agent', policy, scoped ? [id] : []);
      const available = scoped && disabled === null;
      expect(await tool('describe_operation', { id })).toMatchObject({ data: { available } });
      const result = await tool('call_operation', { id, path_params: { id: 'fixture' } });
      expect(result.isError).toBe(!available);
      if (!scoped)
        expect(result.data).toMatchObject({ error: 'forbidden', missing: ['domains:manage'] });
      if (disabled !== null)
        expect(result.data).toMatchObject({ error: 'risk_class_disabled', class: disabled });
      expect(dispatched).toHaveLength(available ? 1 : 0);
    },
  );

  const externalOperations = [
    ['domains.post_domains', 'admin'],
    ['domains.post_domains_id_apply_dns', 'admin'],
    ['domains.delete_domains_id', 'irreversible'],
    ['analytics.post_analytics_tracking_domains', 'admin'],
    ['analytics.post_analytics_tracking_domains_id_check', 'admin'],
    ['analytics.delete_analytics_tracking_domains_id', 'irreversible'],
    ['analytics.delete_analytics_sites_site_id', 'irreversible'],
    ['analytics.post_analytics_ads_connections_platform_connect', 'admin'],
    ['analytics.post_analytics_ads_connections_platform_accounts', 'admin'],
    ['analytics.post_analytics_ads_connections_platform_cancel', 'admin'],
    ['analytics.delete_analytics_ads_connections_id', 'admin'],
    ['crm.post_orders_id_refunds', 'money'],
    ['crm.put_commerce_stripe', 'admin'],
    ['crm.delete_commerce_stripe', 'admin'],
    ['crm.patch_commerce_stripe_managed_payments', 'admin'],
    ['crm.post_subscriptions_id_resume', 'money'],
    ['crm.post_subscriptions_id_change_plan', 'money'],
    ['crm.post_billing_run', 'money'],
    ['publishing.post_forms_form_id_connections', 'admin'],
    ['publishing.patch_forms_form_id_connections_connection_id', 'admin'],
    ['publishing.get_booking_event_types_event_type_id_availability', 'read'],
    ['publishing.get_booking_calendars_calendar_id_sync', 'read'],
    ['publishing.delete_booking_calendars_calendar_id_google', 'admin'],
    ['publishing.post_esign_requests_request_id_finalize', 'irreversible'],
    ['email.patch_email_settings', 'admin'],
  ] as const;

  function externalOperationInput(id: string) {
    const operation = catalog().byId.get(id)!;
    return {
      id,
      path_params: Object.fromEntries(
        operation.pathParams.map(({ name }) => [name, name === 'platform' ? 'meta' : 'fixture']),
      ),
      ...(id === 'domains.post_domains'
        ? { body: { kind: 'sending', hostname: 'sender.example.test' } }
        : {}),
      ...(id === 'crm.post_orders_id_refunds'
        ? { body: { amount_minor: 100, stripe: false } }
        : {}),
      ...(id === 'publishing.post_forms_form_id_connections'
        ? {
            body: {
              type: 'webhook',
              name: 'Webhook fixture',
              config: { url: 'https://receiver.example.test/forms' },
            },
          }
        : {}),
      ...(id === 'publishing.patch_forms_form_id_connections_connection_id'
        ? { body: { enabled: true } }
        : {}),
      ...(id === 'email.patch_email_settings'
        ? { body: { reply_to: 'support@example.test' } }
        : {}),
    };
  }

  it.each(externalOperations)(
    'requires outbound for %s in addition to its %s class',
    async (id, riskClass) => {
      const input = externalOperationInput(id);
      const modes = riskClass === 'read' ? {} : { [riskClass]: 'allow' };
      const restricted = await policyFixture('agent', JSON.stringify(modes), [
        id,
      ]);
      expect(await restricted.tool('describe_operation', { id })).toMatchObject({
        data: { available: false },
      });
      expect(await restricted.tool('call_operation', input)).toMatchObject({
        isError: true,
        data: { error: 'risk_class_disabled', class: 'outbound' },
      });
      expect(restricted.dispatched).toEqual([]);

      const permitted = await policyFixture(
        'agent',
        JSON.stringify({ ...modes, outbound: 'allow' }),
        [id],
      );
      expect(await permitted.tool('describe_operation', { id })).toMatchObject({
        data: { available: true },
      });
      expect(await permitted.tool('call_operation', input)).toMatchObject({ isError: false });
      expect(permitted.dispatched).toHaveLength(1);
    },
  );

  it('keeps ordinary API key access to provider-capable operations with the required scopes', async () => {
    const ids = externalOperations.map(([id]) => id);
    const { tool, dispatched } = await policyFixture('api', undefined, ids);
    for (const id of ids) {
      expect(await tool('call_operation', externalOperationInput(id)), id).toMatchObject({
        isError: false,
      });
    }
    expect(dispatched).toHaveLength(ids.length);
  });

  it('keeps confirm visible and denies execution until confirmation is available', async () => {
    const id = 'publishing.post_pages_id_publish';
    const { names, tool, dispatched } = await policyFixture('agent', '{"publish":"confirm"}', [id]);
    expect(await names()).toContain('publish_page');
    expect(await tool('publish_page', { id: 'fixture' })).toMatchObject({
      isError: true,
      data: { error: 'confirmation_required', class: 'publish' },
    });
    expect(dispatched).toEqual([]);
  });

  it('list and dispatch agree for a tool whose arguments affect its risk', async () => {
    const id = 'publishing.patch_pages_id';
    const { names, tool, dispatched } = await policyFixture('agent', '{}', [id]);
    expect(await names()).toContain('update_page');
    expect(await tool('update_page', { id: 'fixture', title: 'Updated draft' })).toMatchObject({
      isError: false,
    });
    expect(await tool('update_page', { id: 'fixture', path: '/draft' })).toMatchObject({
      isError: true,
      data: { error: 'risk_class_disabled', class: 'publish' },
    });
    expect(
      await tool('call_operation', {
        id,
        path_params: { id: 'fixture' },
        body: { path: '/draft' },
      }),
    ).toMatchObject({
      isError: true,
      data: { error: 'risk_class_disabled', class: 'publish' },
    });
    expect(dispatched).toHaveLength(1);
  });

  it.each(['{invalid', '{"publish":"allow","outbound":true}'])(
    'fails closed on a malformed stored policy (%s)',
    async (policy) => {
      const id = 'publishing.post_pages_id_publish';
      const { names, tool, dispatched } = await policyFixture('agent', policy, [id]);
      expect(await names()).not.toContain('publish_page');
      expect(await tool('publish_page', { id: 'fixture' })).toMatchObject({
        isError: true,
        data: { error: 'risk_class_disabled', class: 'publish' },
      });
      expect(dispatched).toEqual([]);
    },
  );

  it.each(['api', 'agent'] as const)(
    'denies secret operations to a key of kind %s',
    async (kind) => {
      const id = 'crm.get_automations_id_signing_secret';
      const { tool, dispatched } = await policyFixture(kind, '{"admin":"allow"}', [id]);
      expect(await tool('call_operation', { id, path_params: { id: 'fixture' } })).toMatchObject({
        isError: true,
        data: { error: 'secret_operation_not_allowed', class: 'secret' },
      });
      expect(dispatched).toEqual([]);
    },
  );
});

it('whoami returns an advertised, structured policy for the drafts key', async () => {
  const { h, client, headers } = await setup('agent', '{}', ['contacts:read']);
  const expiresAt = h.clock.now + 86_400_000;
  await h.env.DB.prepare('UPDATE api_keys SET expires_at = ?').bind(expiresAt).run();
  const listed = await client.post(MCP, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers);
  const { tools } = listed.body.result as { tools: { name: string; outputSchema?: unknown }[] };
  expect(tools.find(({ name }) => name === 'whoami')?.outputSchema).toMatchObject({
    type: 'object',
    required: expect.arrayContaining(['api_key', 'classes', 'denied_classes', 'permissions']),
  });
  const result = await client.post(
    MCP,
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'whoami' },
    },
    headers,
  );
  expect(result.status).toBe(200);
  const value = result.body.result as {
    isError: boolean;
    structuredContent: unknown;
    content: [{ text: string }];
  };
  expect(value.isError).toBe(false);
  expect(value.structuredContent).toMatchObject({
    api_key: { kind: 'agent', name: 'MCP fixture', expires_at: expiresAt },
    role: 'owner',
    permissions: ['contacts:read'],
    classes: { read: 'allow', write: 'allow', publish: 'deny', outbound: 'deny', secret: 'deny' },
    denied_classes: ['publish', 'outbound', 'irreversible', 'money', 'admin', 'secret'],
  });
  expect(JSON.parse(value.content[0].text)).toEqual(value.structuredContent);

  const marker = 'amb_agent_' + 'X'.repeat(43);
  await h.env.DB.prepare('UPDATE api_keys SET name = ?').bind(marker).run();
  const masked = await client.post(
    MCP,
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami' } },
    headers,
  );
  expect(masked.status).toBe(200);
  const payload = masked.body.result as { structuredContent: unknown; content: [{ text: string }] };
  expect(payload.structuredContent).toMatchObject({
    api_key: { name: '[hidden: read it in the web app]' },
  });
  expect(JSON.parse(payload.content[0].text)).toEqual(payload.structuredContent);
});
