import { generateApiKey } from '@amable/auth';
import { PERMISSIONS } from '@amable/core';
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { FakeAnalyticsNamespace } from '../../../edge/test/helpers';
import { insertApiKey } from '../../src/auth/store';
import { stripeAccountAd } from '../../src/commerce/stripe/account';
import type { Env } from '../../src/env';
import { formsGatewayHandlers } from '../../src/forms/gateway';
import { catalog, type CatalogOperation } from '../../src/mcp/catalog';
import {
  maskCachedMcpResponse,
  maskSecretOutput,
  registerMcpCacheMask,
} from '../../src/mcp/result';
import { riskOf } from '../../src/mcp/risk';
import { buildTools, type ToolContext } from '../../src/mcp/tools';
import { fakeEngineNamespace, graph, seq } from '../automation/helpers';
import { fakeMailDbNamespace } from '../email/helpers';
import { collectWaits, gatewayCtx, inspectableTenantDb, leadDefinition } from '../forms/helpers';
import { fakeEditSessions } from '../helpers/edit-lock';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp } from '../helpers/harness';
import { fakeR2 } from '../pages/helpers';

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
        salesWorkspaceEnabled: false,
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

it('keeps workspace sentinels out of MCP catalog reads and observability', async () => {
  const outbound = vi.fn(() => {
    throw new Error('External fetch is forbidden in the MCP catalog fixture');
  });
  vi.stubGlobal('fetch', outbound);
  const logs = (['error', 'warn', 'info', 'log', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  try {
    const h = await createHarness();
    const tenants = inspectableTenantDb();
    h.env.TENANT_DB = tenants.namespace;
    h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock);
    const analytics = new FakeAnalyticsNamespace(() => h.clock.now);
    h.env.ANALYTICS = analytics as unknown as Env['ANALYTICS'];
    h.env.MAIL_DB = fakeMailDbNamespace().namespace;
    h.env.EDIT_SESSION = fakeEditSessions().namespace;
    h.env.FILES = fakeR2();
    h.env.EDGE_ORIGIN = 'https://catalog.example.test';
    h.env.APP_ORIGIN = 'http://localhost';
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'catalog-owner@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const base = '/api/v2/t/acme';
    const create = async (path: string, body: unknown) => {
      const response = await owner.post(base + path, body);
      expect(response.status, path).toBe(201);
      return response.body;
    };
    const sensitive = 'F11.8 synthetic private contact reference';
    const companySensitive = 'F11.8 synthetic private company reference';
    const opportunitySensitive = 'F11.8 synthetic private opportunity reference';
    const orderSensitive = 'F11.8 synthetic private order reference';
    const formSensitive = 'F11.8 synthetic private submission note';
    const automationHeader = 'F11.8 synthetic automation header';
    const formHeader = 'F11.8 synthetic form connection header';
    const formApiKey = 'F11.8 synthetic form connector API key';
    const checkoutSecret = 'F11.8 synthetic checkout connection token';
    const stripeSecret = 'F11.8 synthetic Stripe account secret';
    const stripeWebhookSecret = 'F11.8 synthetic Stripe webhook secret';
    const postbackToken = 'synthetic-postback-fixture';
    const outboundToken = 'synthetic-outbound-fixture';
    const funnelToken = 'synthetic-funnel-fixture';
    const postbackUrl = `https://receiver.example.test/catalog-postback?token=${postbackToken}`;
    const outboundUrl = `https://receiver.example.test/catalog-outbound?token=${outboundToken}`;
    const funnelUrl = `https://receiver.example.test/catalog-funnel?token=${funnelToken}`;
    const funnelHeader = 'F11.8 synthetic funnel header';
    const contactName = 'Catalog fixture contact';
    const field = await create('/customFields/contacts', {
      key: 'reference',
      label: 'Reference',
      type: 'TEXT',
      sensitive: true,
    });
    for (const entity of ['companies', 'opportunities', 'orders']) {
      await create(`/customFields/${entity}`, {
        key: 'reference',
        label: 'Reference',
        type: 'TEXT',
        sensitive: true,
      });
    }
    const contact = await create('/contacts', {
      given_name: contactName,
      emails: [{ email: 'catalog-contact@example.test' }],
      custom_fields: { reference: sensitive },
    });
    const automation = await create('/automations', { name: 'Catalog fixture automation' });
    const webhook = await create('/webhooks', {
      url: 'https://receiver.example.test/catalog',
      event_types: ['contact.created'],
    });
    const form = await create('/forms', {
      name: 'Catalog fixture form',
      definition: leadDefinition(),
    });
    const site = await create('/analytics/sites', {
      name: 'Catalog fixture site',
      hostnames: ['catalog.example.test'],
    });
    const contactId = String(contact.id);
    const automationId = String(automation.id);
    const webhookId = (webhook.endpoint as { id: string }).id;
    const deliveryId = 'catalog-delivery';
    const deliveryStatus = 'failed';
    await h.env.DB.prepare(
      `INSERT INTO webhook_deliveries
        (id, tenant_id, endpoint_id, event_id, event_type, payload, status, attempts,
         last_status, last_error, last_response, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        deliveryId,
        tenant.id,
        webhookId,
        'catalog-event',
        'form.submitted',
        JSON.stringify({ notes: formSensitive }),
        deliveryStatus,
        1,
        422,
        formSensitive,
        formSensitive,
        h.clock.now,
      )
      .run();
    const restDelivery = await owner.get(`${base}/webhooks/deliveries/${deliveryId}`);
    expect(restDelivery.status).toBe(200);
    expect(restDelivery.body).toMatchObject({
      id: deliveryId,
      payload: { notes: formSensitive },
      last_error: formSensitive,
      last_response: formSensitive,
    });
    const siteId = (site.site as { id: string }).id;
    const formId = String(form.id);
    const page = await create('/pages', { title: 'Catalog fixture page', path: '/catalog' });
    const template = await create('/emailTemplates', {
      name: 'Catalog fixture template',
      subject: 'Fixture',
      body: { type: 'doc' },
    });
    const broadcast = await create('/broadcasts', {
      name: 'Catalog fixture broadcast',
      template_id: template.id,
    });
    const product = await create('/products', {
      name: 'Catalog fixture product',
      price_minor: 1000,
    });
    const checkout = await create('/checkouts', {
      name: 'Catalog fixture checkout',
      definition: { items: [{ id: 'item', kind: 'product', ref_id: product.id }] },
    });
    const company = await create('/companies', {
      name: 'Catalog fixture company',
      custom_fields: { reference: companySensitive },
    });
    const pipeline = await create('/pipelines', { name: 'Catalog fixture pipeline' });
    const opportunity = await create('/opportunities', {
      title: 'Catalog fixture opportunity',
      pipeline_id: pipeline.id,
      contact_id: contactId,
      custom_fields: { reference: opportunitySensitive },
    });
    const order = await create('/orders', {
      contact_id: contactId,
      items: [{ product_id: product.id, quantity: 1 }],
      custom_fields: { reference: orderSensitive },
    });
    const tag = await create('/tags', { name: 'Catalog fixture tag' });
    const savedSearch = await create('/savedSearches', {
      name: 'Catalog fixture search',
      query: { entity: 'contact', columns: ['given_name', 'custom.reference'] },
      shared: true,
    });
    const waits = collectWaits();
    const submitted = (await formsGatewayHandlers['forms.submit']!(
      gatewayCtx(h.env, waits.ctx, tenant),
      {
        formId,
        payload: {
          values: {
            first_name: contactName,
            email: 'catalog-contact@example.test',
            notes: formSensitive,
          },
        },
      },
    )) as { submission_id: string };
    await waits.flush();
    const formConnection = await create(`/forms/${formId}/connections`, {
      type: 'webhook',
      name: 'Catalog fixture form connection',
      config: { url: 'https://receiver.example.test/form', headers: { 'x-fixture': formHeader } },
    });
    const apiConnection = await create(`/forms/${formId}/connections`, {
      type: 'docuseal',
      name: 'Catalog fixture API connection',
      enabled: false,
      config: { template_id: 1, send_email: false },
      secret: formApiKey,
    });
    expect(apiConnection).toMatchObject({ has_secret: true, signing_secret: null });
    await create(`/checkouts/${String(checkout.id)}/connections`, {
      type: 'facebook_capi',
      name: 'Catalog fixture checkout connection',
      config: { pixel_id: '1234567890' },
      secret: checkoutSecret,
    });
    const stripeAccount = tenants.tenant(tenant.id).op('stripe.saveAccount', {
      tenantId: tenant.id,
      publishableKey: 'fixture-publishable-key',
      secret: {
        enc: await h.services.secretBox.encrypt(stripeSecret, stripeAccountAd(tenant.id, 'secret')),
        hint: stripeSecret.slice(-4),
      },
      webhook: {
        enc: await h.services.secretBox.encrypt(
          stripeWebhookSecret,
          stripeAccountAd(tenant.id, 'webhook'),
        ),
        hint: stripeWebhookSecret.slice(-4),
      },
    });
    expect(stripeAccount).toMatchObject({ configured: true });
    const draft = graph(
      [
        seq('sequence', [
          {
            id: 'http',
            type: 'http_request',
            method: 'POST',
            url: 'https://receiver.example.test/automation',
            headers: { 'x-fixture': automationHeader },
          },
        ]),
      ],
      [],
    );
    expect(
      (
        await owner.request('PUT', `${base}/automations/${automationId}/draft`, {
          graph: draft,
          revision: 1,
        })
      ).status,
    ).toBe(200);
    const share = await create(`/analytics/shares?site_id=${siteId}`, {
      name: 'Catalog fixture share',
    });
    const trackingKey = await create(`/analytics/sites/${siteId}/keys`, {
      name: 'Catalog fixture tracking credential',
      scopes: ['write'],
    });
    const alert = await create(`/analytics/alerts?site_id=${siteId}`, {
      name: 'Catalog fixture alert',
      goal: 'signup',
      webhook_url: 'https://receiver.example.test/catalog-alert',
    });
    const source = await create(`/analytics/traffic-sources?site_id=${siteId}`, {
      name: 'Catalog fixture traffic source',
      reserved_fields: {
        campaign: { url_param: 'campaign', source_token: '{campaign}' },
        external: { url_param: 'external', source_token: '' },
      },
      conversion: { postback_url: postbackUrl },
    });
    const funnel = await create(`/analytics/funnels-v2?site_id=${siteId}`, {
      name: 'Catalog fixture funnel',
      nodes: [
        { id: 'traffic', kind: 'traffic', config: {} },
        {
          id: 'notify',
          kind: 'webhook',
          config: { url: funnelUrl, headers: { 'x-fixture': funnelHeader } },
        },
        { id: 'exit', kind: 'external_url', config: { url: 'https://catalog.example.test/next' } },
      ],
      edges: [
        { id: 'first', from: 'traffic', to: 'notify', via: { type: 'default' } },
        { id: 'second', from: 'notify', to: 'exit', via: { type: 'default' } },
      ],
    });
    const queued = analytics.store(`site:${siteId}`).enqueueOutbound({
      platform: 'meta',
      connection_id: 'catalog-connection',
      kind: 'purchase',
      event_id: 'catalog-event',
      payload: {
        event_name: 'Purchase',
        event_time: h.clock.now,
        value_minor: 1000,
        currency: 'EUR',
        click_ids: {},
        url: outboundUrl,
      },
    });
    if (!queued.ok) throw new Error('Could not seed the local analytics outbound record');
    const signing = await owner.get(`${base}/automations/${automationId}/signing-secret`);
    expect(signing.status).toBe(200);
    for (const [path, reference] of [
      [`/contacts/${contactId}`, sensitive],
      [`/companies/${String(company.id)}`, companySensitive],
      [`/opportunities/${String(opportunity.id)}`, opportunitySensitive],
      [`/orders/${String(order.id)}`, orderSensitive],
    ]) {
      expect(await owner.get(base + path)).toMatchObject({
        status: 200,
        body: { custom_fields: { reference } },
      });
    }
    expect(
      await owner.get(`${base}/forms/${formId}/submissions/${submitted.submission_id}`),
    ).toMatchObject({ status: 200, body: { values: { notes: formSensitive } } });
    const { key, hash, prefix } = await generateApiKey('agent');
    const authorized = await generateApiKey('agent');
    const sentinels = {
      sensitive,
      formSensitive,
      automationHeader,
      formHeader,
      formApiKey,
      checkoutSecret,
      stripeSecret,
      stripeWebhookSecret,
      automationSigning: signing.body.secret,
      webhookSigning: webhook.secret,
      siteTracking: site.secret,
      formSigning: formConnection.signing_secret,
      shareToken: new URL(String(share.url)).pathname.split('/').at(-1),
      trackingKey: trackingKey.secret,
      alertSigning: alert.webhook_secret,
      postbackToken,
      outboundToken,
      companySensitive,
      opportunitySensitive,
      orderSensitive,
      funnelToken,
      funnelHeader,
      agentKey: key,
      authorizedKey: authorized.key,
    };
    for (const [label, sentinel] of Object.entries(sentinels)) {
      expect(sentinel, label).toEqual(expect.stringMatching(/.{11,}/));
    }

    const keyId = await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Catalog fixture agent',
      prefix,
      hash,
      kind: 'agent',
      policy: '{}',
      scopes: PERMISSIONS.filter((permission) => permission !== 'contacts:read_sensitive'),
      createdBy: user.id,
      now: h.clock.now,
    });
    const client = h.client();
    const headers = { authorization: `Bearer ${key}` };
    const day = new Date(h.clock.now).toISOString().slice(0, 10);
    const collectionIds: Record<string, string> = {
      emailTemplates: String(template.id),
      broadcasts: String(broadcast.id),
      contacts: contactId,
      automations: automationId,
      webhooks: webhookId,
      deliveries: deliveryId,
      forms: formId,
      sites: siteId,
      companies: String(company.id),
      opportunities: String(opportunity.id),
      orders: String(order.id),
      pipelines: String(pipeline.id),
      tags: String(tag.id),
      products: String(product.id),
      pages: String(page.id),
      checkouts: String(checkout.id),
      savedSearches: String(savedSearch.id),
      submissions: submitted.submission_id,
      'traffic-sources': String(source.id),
      'funnels-v2': String(funnel.id),
      outbound: queued.value.id,
    };
    const values: Record<string, string> = {
      site_id: siteId,
      from: day,
      to: day,
      dimension: 'channel',
      q: 'Catalog',
      month: day.slice(0, 7),
      contact_id: contactId,
      reportId: 'sales_monthly',
    };
    const readBodies: Record<string, Record<string, unknown>> = {
      'crm.post_automations_validate': { graph: draft },
      'crm.post_automations_id_simulate': { contact_id: contactId, start_node_id: 'sequence' },
      'crm.post_search': {
        entity: 'contact',
        q: 'Catalog',
        columns: ['given_name', 'custom.reference'],
      },
      'publishing.post_forms_validate': { definition: form.definition },
      'publishing.post_pages_validate': { page_id: String(page['id']) },
      'email.post_liquid_preview': {
        template: '{{ contact.custom.reference }}',
        contact_id: contactId,
      },
      'email.post_email_preview': {
        subject: '{{ contact.custom.reference }}',
        body: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fixture' }] }],
        },
        contact_id: contactId,
      },
      'reports.post_reports_run': {
        definition: {
          source: 'orders',
          measures: ['count'],
          dimension: 'status',
          date_range: { preset: 'this_year' },
        },
      },
      'reports.post_reports_report_id_run': {},
    };
    const argumentsFor = (op: CatalogOperation) => {
      const segments = op.path.split('/');
      const path_params = Object.fromEntries(
        op.pathParams.map(({ name }) => [
          name,
          values[name] ??
            (name === 'entity' ? 'contacts' : undefined) ??
            (op.id === 'crm.get_custom_fields_entity_id' && name === 'id'
              ? String(field.id)
              : undefined) ??
            (op.id === 'email.get_broadcasts_id_archive_csv' && name === 'id'
              ? 'missing-archived-broadcast'
              : undefined) ??
            collectionIds[segments[segments.indexOf(`{${name}}`) - 1] ?? ''] ??
            'fixture-id',
        ]),
      );
      const query = Object.fromEntries(
        op.queryParams.flatMap(({ name, required, schema }) => {
          const dateTime =
            schema.format === 'date-time' && (name === 'from' || name === 'to')
              ? `${day}T${name === 'from' ? '00:00:00' : '23:59:59'}.000Z`
              : undefined;
          const value =
            dateTime ??
            values[name] ??
            (name === 'entity' ? 'contact' : undefined) ??
            (required && Array.isArray(schema.enum) ? schema.enum[0] : undefined);
          return value === undefined ? [] : [[name, value]];
        }),
      );
      const body = readBodies[op.id] ?? (op.bodyRequired ? {} : undefined);
      return { path_params, query, body };
    };
    const assertClean = (value: unknown, surface: string) => {
      const serialized = typeof value === 'string' ? value : JSON.stringify(value);
      for (const [label, sentinel] of Object.entries(sentinels)) {
        expect
          .soft(serialized.includes(String(sentinel)), `${surface} contains sentinel ${label}`)
          .toBe(false);
      }
    };
    const registry = catalog();
    const reads = registry.operations.filter(
      (op) => op.readOnly || riskOf(op.id, registry)?.class === 'read',
    );
    const toolFixtures: Record<string, Record<string, unknown>> = {
      describe_operation: { id: 'crm.get_contacts_id' },
      validate_automation: { id: automationId },
    };
    const calls = [
      ...reads.map((op) => ({
        name: 'call_operation',
        label: op.id,
        args: { id: op.id, ...argumentsFor(op) },
      })),
      ...buildTools(registry)
        .filter((tool) => tool.definition.annotations?.readOnlyHint)
        .map(({ definition, operation: op }) => {
          const input = op === null ? undefined : argumentsFor(op);
          const metaArgs = toolFixtures[definition.name] ?? {};
          return {
            name: definition.name,
            label: definition.name,
            args:
              input === undefined
                ? metaArgs
                : definition.name === 'preview_email'
                  ? { body: input.body }
                  : { ...input.path_params, ...input.query, ...input.body },
          };
        }),
    ];
    const unavailable: Record<string, string[]> = {};
    for (const [index, call] of calls.entries()) {
      const response = await client.post(
        '/api/mcp/t/acme',
        {
          jsonrpc: '2.0',
          id: index + 1,
          method: 'tools/call',
          params: { name: call.name, arguments: call.args },
        },
        headers,
      );
      const result = response.body.result as { isError: boolean; content: [{ text: string }] };
      assertClean(
        `${JSON.stringify(response.body)}\n${result?.content?.map(({ text }) => text).join('\n')}`,
        call.label,
      );
      expect(response.status, call.label).toBe(200);
      expect(typeof result?.isError, call.label).toBe('boolean');
      expect(result.content[0]?.text, call.label).toEqual(expect.stringMatching(/\S/));
      if (result.isError) {
        const { error, status } = JSON.parse(result.content[0].text);
        const reason = status === undefined ? String(error) : `${status} ${error}`;
        (unavailable[reason] ??= []).push(call.label);
      }
      if (call.label === 'whoami') {
        expect(result.isError).toBe(false);
        const identity = JSON.parse(result.content[0].text);
        expect(identity).toMatchObject({
          api_key_id: keyId,
          permissions: expect.arrayContaining(['contacts:read', 'forms:submissions_read']),
        });
        expect(identity.permissions).not.toContain('contacts:read_sensitive');
      }
      if (call.label === 'preview_email' || call.label === 'email.post_email_preview') {
        expect(result.isError).toBe(false);
        expect(JSON.parse(result.content[0].text)).toMatchObject({
          ok: true,
          subject: expect.stringMatching(/^\*+ence$/),
        });
      }
      if (
        call.label === 'simulate_automation' ||
        call.label === 'crm.post_automations_id_simulate'
      ) {
        expect(result.isError).toBe(false);
        expect(JSON.parse(result.content[0].text)).toMatchObject({
          stopped_reason: 'completed',
          path: [expect.objectContaining({ step_id: 'http', step_type: 'http_request' })],
        });
      }
      if (call.label === 'webhooks.get_webhooks_deliveries_delivery_id') {
        expect(result.isError).toBe(false);
        expect(JSON.parse(result.content[0].text)).toMatchObject({
          id: deliveryId,
          status: deliveryStatus,
          attempts: 1,
          last_status: 422,
          payload: null,
          last_error: null,
          last_response: null,
        });
      }
      if (call.label === 'webhooks.get_webhooks_id_deliveries') {
        expect(result.isError).toBe(false);
        expect(JSON.parse(result.content[0].text)).toMatchObject({
          data: [{ id: deliveryId, status: deliveryStatus, last_error: null }],
        });
      }
      if (call.label === 'get_contact' || call.label === 'crm.get_contacts_id') {
        expect(result.isError).toBe(false);
        expect(JSON.parse(result.content[0].text)).toMatchObject({
          id: contactId,
          given_name: contactName,
          custom_fields: { reference: expect.stringMatching(/^\*+ence$/) },
        });
      }
    }

    const authorizedKeyId = await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Webhook delivery detail fixture',
      prefix: authorized.prefix,
      hash: authorized.hash,
      kind: 'agent',
      policy: '{}',
      scopes: ['webhooks:manage', 'contacts:read_sensitive'],
      createdBy: user.id,
      now: h.clock.now,
    });
    for (const [id, pathParams, expected] of [
      [
        'webhooks.get_webhooks_deliveries_delivery_id',
        { deliveryId },
        {
          id: deliveryId,
          payload: { notes: formSensitive },
          last_error: formSensitive,
          last_response: formSensitive,
        },
      ],
      [
        'webhooks.get_webhooks_id_deliveries',
        { id: webhookId },
        { data: [{ id: deliveryId, last_error: formSensitive }] },
      ],
    ] as const) {
      const response = await client.post(
        '/api/mcp/t/acme',
        {
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'call_operation', arguments: { id, path_params: pathParams } },
        },
        { authorization: `Bearer ${authorized.key}` },
      );
      expect(response.status, id).toBe(200);
      const result = response.body.result as { isError: boolean; content: [{ text: string }] };
      expect(result.isError, id).toBe(false);
      expect(JSON.parse(result.content[0].text), id).toMatchObject(expected);
    }
    const authorizedLog = await h.env.DB.prepare('SELECT * FROM mcp_calls WHERE api_key_id = ?')
      .bind(authorizedKeyId)
      .all();
    expect(authorizedLog.results).toHaveLength(2);
    assertClean(authorizedLog.results, 'authorized MCP call log');

    const callLog = await h.env.DB.prepare('SELECT * FROM mcp_calls WHERE api_key_id = ?')
      .bind(keyId)
      .all();
    expect(callLog.results).toHaveLength(calls.length);
    assertClean(callLog.results, 'MCP call log');
    const audit = await h.env.DB.prepare('SELECT * FROM audit_log').all();
    expect(audit.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'analytics.share_created' }),
        expect.objectContaining({ action: 'reports.exported', actor_key_id: keyId }),
      ]),
    );
    assertClean(audit.results, 'audit log');
    assertClean(
      inspect(
        logs.flatMap((spy) => spy.mock.calls),
        { depth: null, maxArrayLength: null, maxStringLength: null },
      ),
      'console logs',
    );
    expect(outbound).not.toHaveBeenCalled();
    // Every call above also checks its error output. These entries lack a successful data read:
    // 403 = agent policy, 404 = missing local records, 422 = incomplete route-specific inputs,
    // websocket_only = MCP cannot proxy the upgrade. Unexpected failures change the snapshot.
    expect(unavailable).toMatchInlineSnapshot(`
      {
        "403 risk_class_disabled": [
          "crm.get_address_suggestions",
          "crm.post_commerce_stripe_check",
          "publishing.get_booking_calendars_calendar_id_sync",
          "publishing.get_booking_event_types_event_type_id_availability",
          "check_availability",
        ],
        "403 secret_operation_not_allowed": [
          "crm.get_automations_id_signing_secret",
          "publishing.get_builder_clipboard",
        ],
        "403 session_required": [
          "crm.get_sales_analytics",
          "crm.get_sales_analytics_calls",
          "crm.get_sales_analytics_calls_csv",
          "crm.get_sales_follow_up_rules",
          "crm.get_sales_follow_up_suggestion",
          "crm.get_sales_contacts_id_timeline",
          "crm.get_sales_recordings_id_content",
          "crm.get_sales_recordings_id_download",
          "crm.get_sales_contacts_id_email_draft",
          "crm.get_sales_contacts_id_email_replies",
          "crm.get_sales_contacts_id_opportunities",
          "crm.get_sales_contacts_id_calls",
          "crm.get_sales_bookings_hosted",
          "crm.get_sales_pool",
          "crm.get_sales_pipelines",
          "crm.get_sales_members",
          "crm.get_sales_tasks",
          "crm.get_sales_contacts",
          "crm.get_sales_contacts_id",
          "crm.get_sales_groups",
          "crm.get_sales_groups_id",
          "crm.get_sales_settings",
          "crm.get_sales_admin_ownership_audit",
          "crm.get_tasks_mine",
          "email.get_sales_email_settings",
        ],
        "404 not_found": [
          "crm.get_notes_id",
          "crm.get_tasks_id",
          "crm.get_appointments_id",
          "crm.get_imports_id",
          "crm.get_automations_id_versions_version_id",
          "crm.get_automations_id_enrollments_enrollment_id",
          "crm.get_automation_folders_id",
          "crm.get_product_categories_id",
          "crm.get_plans_id",
          "crm.get_promo_codes_id",
          "crm.get_orders_id_fattureincloud_documents_document_id_pdf",
          "crm.get_payments_id",
          "crm.get_refunds_id",
          "crm.get_subscriptions_id",
          "crm.get_invoices_id",
          "crm.get_workspace_logo",
          "crm.get_conversations_id",
          "crm.get_conversations_id_messages",
          "email.get_email_template_folders_id",
          "email.get_email_snippets_id",
          "email.get_email_messages_id",
          "email.get_broadcasts_id_archive_csv",
          "analytics.get_analytics_visitors_visitor_id",
          "analytics.get_analytics_funnels_id",
          "analytics.get_analytics_funnels_id_results",
          "analytics.get_analytics_tracking_domains_id",
          "publishing.get_forms_form_id_submissions_submission_id_files_file_id",
          "publishing.get_booking_calendars_calendar_id",
          "publishing.get_booking_calendars_calendar_id_availability",
          "publishing.get_booking_event_types_event_type_id",
          "publishing.get_booking_event_types_event_type_id_embed",
          "publishing.get_bookings_booking_id",
          "publishing.get_page_folders_id",
          "publishing.get_media_folders_id",
          "publishing.get_page_folders_id_code",
          "publishing.get_media_id_content",
          "publishing.get_esign_templates_template_id",
          "publishing.get_esign_templates_template_id_document",
          "publishing.get_esign_requests_request_id",
          "publishing.get_esign_requests_request_id_document",
          "publishing.get_shortlinks_id_stats",
          "publishing.get_course_events_id",
          "publishing.get_courses_id",
          "publishing.get_courses_id_outline",
          "publishing.get_course_modules_id",
          "publishing.get_course_lessons_id",
          "publishing.get_course_lessons_id_files",
          "publishing.get_course_lesson_files_id_content",
          "publishing.get_course_videos_id",
          "publishing.get_course_videos_id_source",
          "publishing.get_course_lesson_file_imports_id",
          "publishing.get_courses_id_students",
          "publishing.get_courses_id_students_export",
          "publishing.get_courses_id_report",
          "publishing.get_video_galleries_id",
          "publishing.get_videos_id",
          "publishing.get_videos_id_embed",
          "publishing.get_videos_id_stats",
          "publishing.get_video_versions_id_source",
          "get_course_outline",
          "get_course_lesson",
          "get_lesson_video",
          "list_course_students",
        ],
        "422 validation_failed": [
          "crm.get_conversations_channels_channel_templates",
          "analytics.get_analytics_funnels_v2_id_links",
          "publishing.get_page_templates_contents",
          "publishing.get_esign_templates_template_id_pages_page_image",
          "publishing.post_courses_id_preview_as",
          "publishing.get_course_videos_id_hls_file",
          "publishing.get_videos_id_captions_locale",
          "publishing.get_video_versions_id_hls_file",
          "reports.get_custom_reports_id",
          "reports.get_dashboards_id",
          "preview_course_as_contact",
        ],
        "websocket_only": [
          "crm.get_automations_id_lock",
          "crm.get_checkouts_id_lock",
          "email.get_email_templates_id_lock",
          "email.get_broadcasts_id_lock",
          "publishing.get_forms_form_id_lock",
          "publishing.get_pages_id_lock",
        ],
      }
    `);
  } finally {
    for (const spy of logs) spy.mockRestore();
    vi.unstubAllGlobals();
  }
});
