import { createHash } from 'node:crypto';
import { ROLE_PERMISSIONS } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { issueTokens } from '../../src/apps/tokens';
import { RATE_RULES } from '../../src/auth/rate-limit';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
  type TestClient,
} from '../helpers/harness';

const MCP = '/api/mcp/t/acme';
const rpc = (method: string, params = {}, id: string | number = 'request') => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

interface ListedTool {
  name: string;
  annotations: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
}

describe('MCP wire contract', () => {
  let h: Harness;
  let owner: TestClient;
  let fullKey: string;
  let readKey: string;
  let tenantId: string;

  async function createKey(scopes: readonly string[]) {
    const res = await owner.post('/api/t/acme/api-keys', { name: 'wire contract', scopes });
    expect(res.status).toBe(201);
    return { key: String(res.body['key']), id: String(res.body['id']) };
  }

  async function call(
    name: string,
    args: Record<string, unknown>,
    key = fullKey,
    isError = false,
  ): Promise<Record<string, unknown>> {
    const res = await h
      .client()
      .post(MCP, rpc('tools/call', { name, arguments: args }), bearer(key));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(res.body).toMatchObject({
      jsonrpc: '2.0',
      id: 'request',
      result: { content: [{ type: 'text', text: expect.any(String) }], isError },
    });
    const { content } = res.body['result'] as { content: Array<{ text: string }> };
    return JSON.parse(content[0]!.text) as Record<string, unknown>;
  }

  beforeAll(async () => {
    h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    tenantId = tenant.id;
    await seedTenant(h, 'other');
    const user = await seedUser(h, { email: 'mcp-owner@example.test' });
    await addMember(h, user.id, tenantId, 'owner');
    owner = await login(h, 'mcp-owner@example.test');
    await stepUp(h, owner);
    fullKey = (await createKey([...ROLE_PERMISSIONS.owner])).key;
    readKey = (await createKey(['contacts:read', 'tasks:read'])).key;
  });

  it.each([
    ['2025-06-18', '2025-06-18'],
    ['2025-03-26', '2025-03-26'],
    ['2024-11-05', '2024-11-05'],
    ['2099-01-01', '2025-06-18'],
  ])('negotiates protocol %s as %s', async (protocolVersion, expectedVersion) => {
    const res = await h.client().post(
      MCP,
      rpc('initialize', {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      }),
      bearer(fullKey),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(res.body).toMatchObject({
      jsonrpc: '2.0',
      id: 'request',
      result: {
        protocolVersion: expectedVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'amabledata', version: expect.any(String) },
        instructions: expect.any(String),
      },
    });
  });

  it('lists owner and read-only tools in wire order', async () => {
    async function list(key: string) {
      const res = await h.client().post(MCP, rpc('tools/list'), bearer(key));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
      expect(res.body).toMatchObject({ jsonrpc: '2.0', id: 'request' });
      return (res.body['result'] as { tools: ListedTool[] }).tools;
    }

    const full = await list(fullKey);
    expect(full).toHaveLength(62);
    expect(
      full.map(({ name, annotations, inputSchema }) => ({
        name,
        annotations,
        inputSchemaSha256: createHash('sha256').update(JSON.stringify(inputSchema)).digest('hex'),
      })),
    ).toMatchSnapshot('owner tools');
    expect((await list(readKey)).map(({ name }) => name)).toMatchSnapshot('read-only tool names');
  });

  it('returns the same JSON for omitted, JSON-only and JSON plus event-stream Accept headers', async () => {
    const request = rpc('tools/list');
    const baseline = await h.client().post(MCP, request, bearer(readKey));
    expect(baseline.status).toBe(200);
    expect(baseline.headers.get('content-type')).toMatch(/^application\/json\b/);
    for (const accept of ['application/json', 'application/json, text/event-stream']) {
      const res = await h.client().post(MCP, request, { ...bearer(readKey), accept });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
      expect(res.body).toEqual(baseline.body);
    }
  });

  it('wraps a REST success and maps REST 403, 404 and 422 results', async () => {
    const created = await call('create_contact', { given_name: 'Ada' });
    expect(created).toMatchObject({ id: expect.any(String), given_name: 'Ada' });
    expect(
      await call(
        'call_operation',
        { id: 'crm.post_contacts', body: { given_name: 'Ada' } },
        readKey,
        true,
      ),
    ).toMatchObject({ status: 403, error: 'forbidden', missing: ['contacts:write'] });
    expect(
      await call(
        'call_operation',
        { id: 'crm.get_contacts_id', path_params: { id: 'missing' } },
        readKey,
        true,
      ),
    ).toMatchObject({ status: 404, error: 'not_found' });
    expect(await call('create_contact', { emails: 'not-a-list' }, fullKey, true)).toMatchObject({
      status: 422,
      error: 'validation_failed',
      details: expect.arrayContaining([
        expect.objectContaining({ path: 'emails', message: expect.any(String) }),
      ]),
    });
  });

  it('maps a REST 409 when an import is already complete', async () => {
    const job = await call('call_operation', {
      id: 'crm.post_imports',
      body: { entity: 'contact', mapping: { Name: 'given_name' } },
    });
    expect(job).toMatchObject({ status: 'pending', id: expect.any(String) });
    const upload = {
      id: 'crm.put_imports_id_csv',
      path_params: { id: job['id'] },
      body: 'Name\nAda\n',
    };
    expect(await call('call_operation', upload)).toMatchObject({ status: 'completed', created: 1 });
    expect(await call('call_operation', upload, fullKey, true)).toMatchObject({
      status: 409,
      error: 'conflict',
    });
  });

  it('maps REST 429 and propagates Retry-After in seconds', async () => {
    const limited = await createKey(['contacts:read']);
    const rule = RATE_RULES.apiKey;
    const window = Math.floor(h.clock.now / rule.windowMs);
    await h.env.DB.prepare('INSERT INTO rate_limits (key, count, expires_at) VALUES (?, ?, ?)')
      .bind(`${rule.name}:${limited.id}:${window}`, rule.limit, (window + 1) * rule.windowMs)
      .run();
    expect(await call('search_contacts', {}, limited.key, true)).toMatchObject({
      status: 429,
      error: 'rate_limited',
      retry_after: 60,
    });
  });

  it('omits notifications from batch responses and returns 202 for a lone notification', async () => {
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    const single = await h.client().post(MCP, note, bearer(fullKey));
    expect(single.status).toBe(202);
    expect(single.headers.get('content-type')).toBeNull();
    expect(single.body).toEqual({});

    const batch = await h
      .client()
      .post(MCP, [rpc('ping', {}, 'a'), note, rpc('resources/list', {}, 2)], bearer(fullKey));
    expect(batch.status).toBe(200);
    expect(batch.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(batch.body).toEqual([
      { jsonrpc: '2.0', id: 'a', result: {} },
      { jsonrpc: '2.0', id: 2, result: { resources: [] } },
    ]);
  });

  it('returns HTTP 400 and JSON-RPC -32700 for malformed JSON', async () => {
    // TestClient serializes its body, so send the malformed body directly to the same app.
    const res = await app.request(
      `${ORIGIN}${MCP}`,
      {
        method: 'POST',
        headers: { ...bearer(fullKey), 'content-type': 'application/json' },
        body: '{',
      },
      h.env,
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(await res.json()).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: expect.any(String) },
    });
  });

  it.each([
    [{ jsonrpc: '2.0', id: 'request' }, 400, null, -32600],
    [rpc('unknown/method'), 200, 'request', -32601],
    [rpc('tools/call', { name: 'unknown_tool' }), 200, 'request', -32602],
    [rpc('tools/call', { name: 'whoami', arguments: [] }), 200, 'request', -32602],
  ] as const)('reports the JSON-RPC error for %j', async (request, status, id, code) => {
    const res = await h.client().post(MCP, request, bearer(fullKey));
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(res.body).toMatchObject({
      jsonrpc: '2.0',
      id,
      error: { code, message: expect.any(String) },
    });
  });

  it.each(['GET', 'DELETE'])('rejects %s with 405 and Allow: POST', async (method) => {
    const res = await h.client().request(method, MCP, undefined, bearer(fullKey));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('requires Bearer auth even with session cookies and returns 404 for a different workspace', async () => {
    for (const client of [h.client(), owner]) {
      const res = await client.post(MCP, rpc('tools/list'));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toMatch(/^Bearer\b/);
    }
    const other = await h.client().post('/api/mcp/t/other', rpc('tools/list'), bearer(fullKey));
    expect(other.status).toBe(404);
  });

  it('accepts an active app token and reports its granted scope', async () => {
    const installId = 'mcp-wire-app';
    await h.env.DB.prepare(
      `INSERT INTO app_installs (id, tenant_id, app_id, source, manifest, manifest_hash,
          api_version, scopes, status, created_at, updated_at)
       VALUES (?, ?, 'wire-app', 'private', ?, 'fixture', '2026-10', ?, 'active', ?, ?)`,
    )
      .bind(
        installId,
        tenantId,
        JSON.stringify({ name: 'Wire app' }),
        JSON.stringify(['contacts:read']),
        h.clock.now,
        h.clock.now,
      )
      .run();
    const { access_token } = await issueTokens(h.env.DB, installId, h.clock.now);
    expect(await call('whoami', {}, access_token)).toMatchObject({
      workspace: { slug: 'acme' },
      credential: 'app',
      permissions: ['contacts:read'],
    });
  });

  it.each([
    ['resources/list', { resources: [] }],
    ['prompts/list', { prompts: [] }],
  ])('returns an empty result for %s', async (method, result) => {
    const res = await h.client().post(MCP, rpc(method), bearer(fullKey));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jsonrpc: '2.0', id: 'request', result });
  });
});
