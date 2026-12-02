import { generateApiKey } from '@amable/auth';
import { describe, expect, it } from 'vitest';
import { RATE_RULES } from '../../src/auth/rate-limit';
import { insertApiKey } from '../../src/auth/store';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';

const MCP = '/api/mcp/t/acme';
const contactSearch = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'search_contacts' },
};

async function setup(kind: 'api' | 'agent' = 'agent', policy?: string) {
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
    scopes: ['contacts:read', 'tracking:ingest'],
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

  it('keeps production MCP agent credentials inactive before the release gate', async () => {
    const { h, client, headers } = await setup();
    h.env.ENVIRONMENT = 'production';
    const response = await client.post(MCP, contactSearch, headers);
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('agent_key_mcp_only');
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
