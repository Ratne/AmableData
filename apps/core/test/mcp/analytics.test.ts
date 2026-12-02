import { ANALYTICS_FILTER_DIMENSIONS } from '@amable/api-types';
import { beforeAll, expect, it } from 'vitest';
import { ev, FakeAnalyticsNamespace } from '../../../edge/test/helpers';
import { analyticsOpenApiDocument } from '../../src/analytics/routes';
import type { Env } from '../../src/env';
import { fakeTenantDbNamespace } from '../crm/helpers';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';
import { mcpClient } from './helpers';

const analytics = '/api/v2/t/acme/analytics';

let h: Harness;
let owner: TestClient;
let apiKey: string;
let siteId: string;

beforeAll(async () => {
  h = await createHarness();
  const ns = new FakeAnalyticsNamespace(() => h.clock.now);
  h.env.ANALYTICS = ns as unknown as Env['ANALYTICS'];
  h.env.TENANT_DB = fakeTenantDbNamespace(() => h.clock.now);
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'analytics-owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  owner = await login(h, user.email);
  const site = await owner.post(`${analytics}/sites`, {
    name: 'Campaign metrics fixture',
    hostnames: ['example.test'],
  });
  expect(site.status).toBe(201);
  siteId = (site.body['site'] as { id: string }).id;
  await stepUp(h, owner);
  const created = await owner.post('/api/t/acme/api-keys', {
    name: 'Analytics fixture',
    scopes: ['analytics:read'],
  });
  expect(created.status).toBe(201);
  apiKey = String(created.body['key']);

  ns.store(`site:${siteId}`).ingest(
    ['spring', 'summer'].map((campaign) =>
      ev({
        site: siteId,
        ts: h.clock.now - 60_000,
        vid: `visitor-${campaign}`,
        sid: `session-${campaign}`,
        utm: { source: 'newsletter', medium: 'email', campaign, term: null, content: null },
      }),
    ),
    [],
  );
});

const cases = [
  {
    name: 'analytics_overview',
    path: 'overview',
    args: {},
    counts: { visitors: 1, sessions: 1, pageviews: 1 },
  },
  {
    name: 'analytics_timeseries',
    path: 'timeseries',
    args: {},
    counts: { points: [{ visitors: 1, sessions: 1, pageviews: 1 }] },
  },
  {
    name: 'analytics_breakdown',
    path: 'breakdown/campaign',
    args: { dimension: 'campaign' },
    counts: { rows: [{ value: 'spring', visitors: 1, sessions: 1, pageviews: 1 }] },
  },
] as const;

it.each(['/overview', '/timeseries', '/breakdown/{dimension}'])(
  'advertises every supported REST filter on %s',
  (path) => {
    expect(documentedFilters(path).sort()).toEqual(
      ANALYTICS_FILTER_DIMENSIONS.map((name) => `filter_${name}`).sort(),
    );
  },
);

function documentedFilters(path: string): string[] {
  const document = analyticsOpenApiDocument();
  const parameters = document.paths?.[path]?.get?.parameters;
  expect(parameters).toBeDefined();
  return (parameters ?? []).flatMap((parameter) =>
    'name' in parameter && parameter.in === 'query' && parameter.name.startsWith('filter_')
      ? [parameter.name]
      : [],
  );
}

it.each(['/bots', '/tracking-coverage', '/search-console'])(
  'keeps undocumented REST filters off %s because its query uses dates only',
  (path) => {
    expect(documentedFilters(path)).toEqual([]);
  },
);

it('documents the date-only bot breakdowns in the REST filter schema', () => {
  const document = analyticsOpenApiDocument();
  const campaign = document.paths?.['/breakdown/{dimension}']?.get?.parameters?.find(
    (parameter) => 'name' in parameter && parameter.name === 'filter_campaign',
  );
  expect(campaign).toBeDefined();
  expect(JSON.stringify(campaign)).toContain('The bot and bot_category breakdowns use dates only.');
});

it('still combines repeated REST filter parameters', async () => {
  const day = new Date(h.clock.now - 60_000).toISOString().slice(0, 10);
  const query = new URLSearchParams({ site_id: siteId, from: day, to: day, timezone: 'UTC' });
  query.append('filter_campaign', '~spr');
  query.append('filter_campaign', '!spring');
  const result = await owner.get(`${analytics}/overview?${query}`);
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ visitors: 0, sessions: 0, pageviews: 0 });
});

it.each(cases)('$name counts the same filtered traffic as the dashboard', async (testCase) => {
  const day = new Date(h.clock.now - 60_000).toISOString().slice(0, 10);
  const range = { site_id: siteId, from: day, to: day, timezone: 'UTC' };
  const filter = '~spr';
  const query = new URLSearchParams({ ...range, filter_campaign: filter });
  const unfiltered = await owner.get(`${analytics}/overview?${new URLSearchParams(range)}`);
  expect(unfiltered.body).toMatchObject({ visitors: 2, sessions: 2, pageviews: 2 });
  const dashboard = await owner.get(`${analytics}/${testCase.path}?${query}`);
  expect(dashboard.status).toBe(200);
  expect(dashboard.body).toMatchObject(testCase.counts);

  const { client, connect } = mcpClient(h, apiKey, '2026');
  try {
    await connect();
    const { tools } = await client.listTools();
    expect(tools.find(({ name }) => name === testCase.name)?.inputSchema).toMatchObject({
      properties: { filters: { properties: { campaign: { type: 'string' } } } },
    });
    const result = await client.callTool({
      name: testCase.name,
      arguments: { ...range, ...testCase.args, filters: { campaign: filter } },
    });
    expect(result.isError).toBe(false);
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Expected analytics result as text');
    expect(JSON.parse(content.text)).toEqual(dashboard.body);
  } finally {
    await client.close();
  }
});

it('authenticates before rejecting invalid analytics arguments', async () => {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'analytics_overview', arguments: { unrecognized: true } },
  };
  const rejected = await h.client().post('/api/mcp/t/acme', request, {
    authorization: 'Bearer invalid-local-fixture',
  });
  expect(rejected.status).toBe(401);
  expect(rejected.body).toEqual({ error: 'invalid_api_key' });

  const accepted = await h.client().post('/api/mcp/t/acme', request, {
    authorization: `Bearer ${apiKey}`,
  });
  expect(accepted.status).toBe(200);
  expect(JSON.stringify(accepted.body.result)).toContain('validation_failed');
});

it('lists the tracked site and rejects unsupported filters or arguments', async () => {
  const { client, connect } = mcpClient(h, apiKey, '2026');
  try {
    await connect();
    const sites = await client.callTool({ name: 'list_analytics_sites', arguments: {} });
    expect(sites.isError).toBe(false);
    expect(sites.content).toEqual([{ type: 'text', text: expect.stringContaining(siteId) }]);

    const unknownDimension = await client.callTool({
      name: 'analytics_overview',
      arguments: { site_id: siteId, filters: { unknown_dimension: 'spring' } },
    });
    expect(unknownDimension.isError).toBe(true);
    const [content] = unknownDimension.content;
    if (content?.type !== 'text') throw new Error('Expected validation result as text');
    expect(content.text).toContain('unknown_dimension');
    for (const dimension of ANALYTICS_FILTER_DIMENSIONS) expect(content.text).toContain(dimension);

    const unsupportedArg = await client.callTool({
      name: 'list_analytics_sites',
      arguments: { misspelled_argument: true },
    });
    expect(unsupportedArg).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining('misspelled_argument') }],
    });
  } finally {
    await client.close();
  }
});

it('rejects session filters on the date-only bot breakdowns', async () => {
  const { client, connect } = mcpClient(h, apiKey, '2026');
  try {
    await connect();
    for (const dimension of ['bot', 'bot_category']) {
      const args = { site_id: siteId, dimension };
      const dateOnly = await client.callTool({ name: 'analytics_breakdown', arguments: args });
      expect(dateOnly.isError).toBe(false);
      const filtered = await client.callTool({
        name: 'analytics_breakdown',
        arguments: { ...args, filters: { campaign: 'spring' } },
      });
      expect(filtered).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: expect.stringContaining(dimension) }],
      });
    }
  } finally {
    await client.close();
  }
});

it('rejects session filters on bot breakdowns called through the catalog', async () => {
  const { client, connect } = mcpClient(h, apiKey, '2026');
  try {
    await connect();
    for (const dimension of ['bot', 'bot_category']) {
      const args = {
        id: 'analytics.get_analytics_breakdown_dimension',
        path_params: { dimension },
      };
      const dateOnly = await client.callTool({
        name: 'call_operation',
        arguments: { ...args, query: { site_id: siteId } },
      });
      expect(dateOnly.isError).toBe(false);
      const filtered = await client.callTool({
        name: 'call_operation',
        arguments: {
          ...args,
          query: { site_id: siteId, filter_campaign: ['spring', '!summer'] },
        },
      });
      expect(filtered.isError).toBe(true);
      const [content] = filtered.content;
      if (content?.type !== 'text') throw new Error('Expected validation result as text');
      expect(JSON.parse(content.text)).toMatchObject({
        error: 'validation_failed',
        message: expect.stringContaining(dimension),
      });
    }
  } finally {
    await client.close();
  }
});
