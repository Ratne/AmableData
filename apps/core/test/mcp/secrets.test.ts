import { describe, expect, it, vi } from 'vitest';
import { catalog } from '../../src/mcp/catalog';
import { maskCachedMcpResponse, maskSecretOutput, registerMcpCacheMask } from '../../src/mcp/result';
import { riskOf } from '../../src/mcp/risk';
import { buildTools, type ToolContext } from '../../src/mcp/tools';
import { fakeEngineNamespace } from '../automation/helpers';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';

const HIDDEN = '[hidden: read it in the web app]';
const fixtureValue = 'fixture value that must not be returned';

function context(
  data: unknown,
  caller: ToolContext['caller'] = null,
  { status = 200, authorization = '' } = {},
) {
  const fetcher = vi.fn(async () => Response.json(data, { status }));
  const ctx: ToolContext = {
    catalog: catalog(),
    caller,
    edgeOrigin: 'http://localhost',
    target: {
      fetcher,
      origin: 'http://localhost',
      slug: 'acme',
      authorization,
      requestId: null,
    },
  };
  return { ctx, fetcher };
}

async function operation(id: string, ctx: ToolContext, body?: Record<string, unknown>) {
  const op = ctx.catalog.byId.get(id)!;
  const path_params = Object.fromEntries(op.pathParams.map((param) => [param.name, 'fixture-id']));
  const tool = buildTools(ctx.catalog).find(
    (candidate) => candidate.definition.name === 'call_operation',
  )!;
  const result = await tool.run({ id, path_params, ...(body === undefined ? {} : { body }) }, ctx);
  return {
    isError: result.isError,
    data: JSON.parse(result.content[0]!.text) as Record<string, unknown>,
  };
}

describe('MCP secret handling', () => {
  it.each([
    ['crm.get_automations_id_signing_secret', { secret: fixtureValue }, { secret: HIDDEN }],
    ['crm.post_automations_id_signing_secret_rotate', { secret: fixtureValue }, { secret: HIDDEN }],
    ['webhooks.post_webhooks_id_rotate_secret', { secret: fixtureValue }, { secret: HIDDEN }],
    [
      'publishing.post_forms_form_id_connections',
      { signing_secret: fixtureValue },
      { signing_secret: HIDDEN },
    ],
    [
      'publishing.patch_forms_form_id_connections_connection_id',
      { config: { headers: { authorization: fixtureValue } } },
      { config: { headers: HIDDEN } },
    ],
    [
      'publishing.post_forms_form_id_connections_connection_id_rotate_secret',
      { signing_secret: fixtureValue },
      { signing_secret: HIDDEN },
    ],
    ['crm.post_checkouts_id_connections', { secret_hint: fixtureValue }, { secret_hint: true }],
    [
      'crm.patch_checkouts_id_connections_connection_id',
      { secret_hint: fixtureValue },
      { secret_hint: true },
    ],
    [
      'crm.get_checkouts_id_connections',
      { data: [{ secret_hint: null }] },
      { data: [{ secret_hint: false }] },
    ],
    [
      'analytics.post_analytics_sites',
      { secret: fixtureValue, snippet: { html: 'Tracker', proxy: { cloudflare: fixtureValue } } },
      { secret: HIDDEN, snippet: { html: 'Tracker', proxy: { cloudflare: HIDDEN } } },
    ],
    [
      'analytics.get_analytics_sites_site_id_snippet',
      {
        proxy: {
          cloudflare: fixtureValue,
          nginx: fixtureValue,
          next: 'Next config',
          vercel: 'Vercel config',
        },
      },
      {
        proxy: { cloudflare: HIDDEN, nginx: HIDDEN, next: 'Next config', vercel: 'Vercel config' },
      },
    ],
    ['analytics.post_analytics_sites_site_id_secret', { secret: fixtureValue }, { secret: HIDDEN }],
    [
      'analytics.post_analytics_sites_site_id_keys',
      { key: { id: 'key-id' }, secret: fixtureValue },
      { key: { id: 'key-id' }, secret: HIDDEN },
    ],
    [
      'analytics.post_analytics_alerts_id_webhook_secret',
      { webhook_secret: fixtureValue },
      { webhook_secret: HIDDEN },
    ],
    [
      'analytics.post_analytics_alerts',
      { alert: { id: 'alert-id' }, webhook_secret: fixtureValue },
      { alert: { id: 'alert-id' }, webhook_secret: HIDDEN },
    ],
    [
      'analytics.patch_analytics_alerts_id',
      { alert: { id: 'alert-id' }, webhook_secret: fixtureValue },
      { alert: { id: 'alert-id' }, webhook_secret: HIDDEN },
    ],
    [
      'analytics.get_analytics_shares',
      { data: [{ id: 'share-id', url: fixtureValue }] },
      { data: [{ id: 'share-id', url: HIDDEN }] },
    ],
    [
      'analytics.post_analytics_shares',
      { id: 'share-id', url: fixtureValue },
      { id: 'share-id', url: HIDDEN },
    ],
    [
      'analytics.post_analytics_ads_connections_platform_connect',
      { state: fixtureValue, authorize_url: fixtureValue },
      { state: HIDDEN, authorize_url: HIDDEN },
    ],
    [
      'analytics.post_analytics_integrations_provider_connect',
      { authorize_url: fixtureValue },
      { authorize_url: HIDDEN },
    ],
    [
      'analytics.get_analytics_outbound_id',
      { status: 'failed', payload: { url: fixtureValue } },
      { status: 'failed', payload: { url: HIDDEN } },
    ],
    [
      'analytics.get_analytics_outbound',
      { data: [{ payload: { url: fixtureValue } }] },
      { data: [{ payload: { url: HIDDEN } }] },
    ],
    [
      'analytics.get_analytics_traffic_sources',
      { data: [{ id: 'source', conversion: { postback_url: fixtureValue, mapping: [] } }] },
      { data: [{ id: 'source', conversion: { postback_url: HIDDEN, mapping: [] } }] },
    ],
    ...[
      'analytics.post_analytics_traffic_sources',
      'analytics.get_analytics_traffic_sources_id',
      'analytics.put_analytics_traffic_sources_id',
      'analytics.post_analytics_traffic_sources_id_archive',
      'analytics.post_analytics_traffic_sources_id_restore',
    ].map(
      (id) =>
        [
          id,
          { conversion: { postback_url: fixtureValue, mapping: [] } },
          { conversion: { postback_url: HIDDEN, mapping: [] } },
        ] as const,
    ),
    [
      'analytics.post_analytics_funnels_v2_id_restore',
      { nodes: [{ config: { headers: { Authorization: fixtureValue }, url: fixtureValue } }] },
      { nodes: [{ config: { headers: HIDDEN, url: HIDDEN } }] },
    ],
    [
      'crm.put_commerce_stripe',
      { secret_key_hint: fixtureValue, webhook_secret_hint: null },
      { secret_key_hint: true, webhook_secret_hint: false },
    ],
    [
      'publishing.post_esign_requests_request_id_signers_signer_id_link',
      { url: fixtureValue },
      { url: HIDDEN },
    ],
  ] as const)('masks sensitive fields at the output of %s', async (id, input, expected) => {
    const { ctx, fetcher } = context(input);
    const risk = riskOf(id)!;
    if (risk.class === 'secret') {
      expect(maskSecretOutput(input, risk.secretOutput ?? [])).toEqual(expected);
      expect(await operation(id, ctx)).toMatchObject({
        isError: true,
        data: { error: 'secret_operation_not_allowed', class: 'secret' },
      });
      expect(fetcher).not.toHaveBeenCalled();
      return;
    }
    expect(await operation(id, ctx)).toEqual({ data: expected, isError: false });
  });

  it('masks recognizable credentials in an MCP cache entry without declared secret fields', () => {
    const mcpRequest = new Request('http://localhost/api/v2/t/acme/contacts');
    const restRequest = new Request(mcpRequest.url);
    const syntheticCredential = 'amb_live_' + 'F'.repeat(43);
    const payload = JSON.stringify({ value: syntheticCredential, unrelated: 'preserved' });
    registerMcpCacheMask(mcpRequest, []);

    const masked = JSON.parse(maskCachedMcpResponse(mcpRequest, payload));
    expect(masked.value === HIDDEN).toBe(true);
    expect(masked.unrelated).toBe('preserved');
    expect(maskCachedMcpResponse(restRequest, payload) === payload).toBe(true);
  });

  it('filters known credential prefixes inside nested and text results', async () => {
    const fixtures = [
      ...['amb_live_', 'amb_agent_', 'amb_app_', 'amb_apr_', 'amb_code_'].map(
        (prefix) => prefix + 'F'.repeat(43),
      ),
      ...['amb_ak_', 'amb_sk_'].map(
        (prefix) => prefix + 'st_' + 'f'.repeat(20) + '.' + 'f'.repeat(40),
      ),
      'whsec_' + 'AAA+/====A',
      ...['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'].map((prefix) => prefix + 'F'.repeat(10)),
    ];
    const { ctx } = context({
      notes: fixtures.map((value) => ({ text: `Example ${value} repeated.` })),
    });
    const result = await operation('crm.get_contacts', ctx);
    expect(result.isError).toBe(false);
    expect(result.data.notes).toEqual(
      fixtures.map(() => ({ text: `Example ${HIDDEN} repeated.` })),
    );
  });

  it('masks secrets on errors and before clipping long results', async () => {
    const fixture = 'sk_test_' + 'X'.repeat(10);
    const failed = context({ error: 'invalid', message: fixture }, null, { status: 422 });
    expect(await operation('crm.get_contacts', failed.ctx)).toMatchObject({
      isError: true,
      data: { error: 'invalid', message: HIDDEN, status: 422 },
    });
    const large = context({ text: fixture + ' ' + 'x'.repeat(100_100) });
    const clipped = await operation('crm.get_contacts', large.ctx);
    expect(clipped.data).toMatchObject({
      truncated: true,
      preview: expect.stringContaining(HIDDEN),
    });
    expect(String(clipped.data.preview).includes(fixture)).toBe(false);
  });

  it('rejects secret input by field before an agent dispatch', async () => {
    const permissions = new Set<never>();
    const caller: ToolContext['caller'] = {
      auth: {
        kind: 'api_key',
        user: {
          id: 'user-id',
          email: 'agent@example.test',
          name: null,
          locale: 'en',
          theme: 'system',
          lastTenantId: null,
        },
        apiKey: {
          id: 'key-id',
          name: 'Key fixture',
          tenantId: 'tenant-id',
          scopes: [],
          createdBy: 'user-id',
          kind: 'agent',
          policy: '{}',
          expiresAt: null,
        },
        session: null,
      },
      tenant: {
        tenant: { id: 'tenant-id', slug: 'acme', name: 'Acme' },
        mcpDisabledAt: null,
        role: 'owner',
        permissions,
        can: () => false,
      },
    };
    const known = context({ ok: true }, caller);
    const unresolved = context({ ok: true }, null, { authorization: 'Bearer amb_agent_fixture' });
    for (const { ctx, fetcher } of [known, unresolved]) {
      for (const [id, input, field] of [
        ['crm.put_commerce_stripe', { secret_key: fixtureValue }, 'secret_key'],
        ['crm.patch_settings_general', { slug: 'fixture-slug' }, 'slug'],
        ['crm.post_checkouts_id_connections', { secret: fixtureValue }, 'secret'],
        [
          'analytics.post_analytics_traffic_sources',
          { conversion: { postback_url: fixtureValue } },
          'conversion.postback_url',
        ],
        [
          'analytics.put_analytics_traffic_sources_id',
          { conversion: { postback_url: fixtureValue } },
          'conversion.postback_url',
        ],
        [
          'publishing.patch_forms_form_id_connections_connection_id',
          { config: { headers: { Authorization: fixtureValue } } },
          'config.headers',
        ],
        [
          'crm.post_automations',
          { graph: { nodes: [{ steps: [{ headers: { Authorization: fixtureValue } }] }] } },
          'graph.nodes.*.steps.*.headers',
        ],
      ] as const) {
        expect(await operation(id, ctx, input)).toMatchObject({
          isError: true,
          data: {
            error: 'secret_input_not_allowed',
            field,
            hint: expect.stringContaining('web app'),
          },
        });
      }
      expect(fetcher).not.toHaveBeenCalled();
    }
  });

  it('creates a webhook through MCP and returns only a masked signing secret', async () => {
    const h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'webhook-fixture@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Webhook fixture',
      scopes: ['webhooks:manage'],
    });
    expect(key.status).toBe(201);
    const response = await h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'call_operation',
          arguments: {
            id: 'webhooks.post_webhooks',
            body: {
              url: 'https://receiver.example.test/webhook',
              event_types: ['contact.created'],
            },
          },
        },
      },
      { authorization: `Bearer ${key.body.key as string}` },
    );
    expect(response.status).toBe(200);
    const result = response.body.result as { isError: boolean; content: [{ text: string }] };
    expect(result.isError).toBe(false);
    const output = JSON.parse(result.content[0].text) as {
      secret: string;
      endpoint: { secret_hint: unknown; id: string };
    };
    expect(output.secret === HIDDEN).toBe(true);
    expect(output.endpoint.secret_hint === true).toBe(true);
    const saved = await h.env.DB.prepare(
      'SELECT id FROM webhook_endpoints WHERE id = ? AND tenant_id = ?',
    )
      .bind(output.endpoint.id, tenant.id)
      .first();
    expect(saved).toEqual({ id: output.endpoint.id });
  });

  it('denies access to the stored automation signing secret through the real MCP endpoint', async () => {
    const h = await createHarness();
    h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'automation-fixture@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const automation = await owner.post('/api/v2/t/acme/automations', { name: 'Signing fixture' });
    expect(automation.status).toBe(201);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Signing fixture',
      scopes: ['automations:publish'],
    });
    expect(key.status).toBe(201);
    const response = await h.client().post(
      '/api/mcp/t/acme',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'call_operation',
          arguments: {
            id: 'crm.get_automations_id_signing_secret',
            path_params: { id: automation.body.id },
          },
        },
      },
      { authorization: `Bearer ${key.body.key as string}` },
    );
    expect(response.status).toBe(200);
    const result = response.body.result as { isError: boolean; content: [{ text: string }] };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      error: 'secret_operation_not_allowed',
      class: 'secret',
    });
    expect(Object.hasOwn(JSON.parse(result.content[0].text), 'secret')).toBe(false);
  });

  it('caches the MCP rotation masked for an idempotent REST replay and preserves ordinary REST', async () => {
    const h = await createHarness();
    h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'rotation-fixture@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const automation = await owner.post('/api/v2/t/acme/automations', { name: 'Rotation fixture' });
    expect(automation.status).toBe(201);
    const key = await owner.post('/api/t/acme/api-keys', {
      name: 'Rotation fixture',
      scopes: ['automations:publish'],
    });
    expect(key.status).toBe(201);
    const headers = { authorization: `Bearer ${key.body.key as string}` };
    const path = `/api/v2/t/acme/automations/${automation.body.id as string}/signing-secret`;
    const initial = await h.client().get(path, headers);
    expect(initial.status).toBe(200);
    const rotate = () =>
      h.client().post(
        '/api/mcp/t/acme',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'call_operation',
            arguments: {
              id: 'crm.post_automations_id_signing_secret_rotate',
              path_params: { id: automation.body.id },
              body: {},
              idempotency_key: 'mcp-rotation',
            },
          },
        },
        headers,
      );
    const assertMasked = (response: Awaited<ReturnType<typeof rotate>>) => {
      expect(response.status).toBe(200);
      const result = response.body.result as { isError: boolean; content: [{ text: string }] };
      expect(result.isError).toBe(false);
      expect(JSON.parse(result.content[0].text).secret === HIDDEN).toBe(true);
    };
    assertMasked(await rotate());
    const rotated = await h.client().get(path, headers);
    expect(rotated.status).toBe(200);
    expect(rotated.body.secret !== initial.body.secret).toBe(true);
    assertMasked(await rotate());
    const replay = await h.client().post(
      `${path}/rotate`,
      {},
      {
        ...headers,
        'idempotency-key': 'mcp-rotation',
      },
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(replay.body.secret === HIDDEN).toBe(true);
    expect((await h.client().get(path, headers)).body.secret === rotated.body.secret).toBe(true);

    const restHeaders = { ...headers, 'idempotency-key': 'rest-rotation' };
    const firstRest = await h.client().post(`${path}/rotate`, {}, restHeaders);
    const secondRest = await h.client().post(`${path}/rotate`, {}, restHeaders);
    expect([firstRest.status, secondRest.status]).toEqual([200, 200]);
    expect(secondRest.headers.get('idempotent-replayed')).toBe('true');
    expect(typeof firstRest.body.secret === 'string' && firstRest.body.secret !== HIDDEN).toBe(
      true,
    );
    expect(firstRest.body.secret === secondRest.body.secret).toBe(true);
  });
});
