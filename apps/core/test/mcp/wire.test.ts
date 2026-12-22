import { createHash } from 'node:crypto';
import { ROLE_PERMISSIONS } from '@amable/core';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../src/app';
import { issueTokens } from '../../src/apps/tokens';
import { RATE_RULES } from '../../src/auth/rate-limit';
import { mountMcpServer } from '../../src/mcp/server';
import { authServices, type AppEnv } from '../../src/middleware';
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

  it('accepts minimal initialize and batches containing initialize without advertising empty surfaces', async () => {
    const initialize = rpc('initialize', { protocolVersion: '2025-06-18' }, 'init');
    const single = await h.client().post(MCP, initialize, bearer(readKey));
    expect(single.status).toBe(200);
    expect(single.body).toEqual({
      jsonrpc: '2.0',
      id: 'init',
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'amabledata', title: 'amabledata', version: '1.0.0' },
        instructions: expect.any(String),
      },
    });
    const batch = await h.client().post(MCP, [initialize, rpc('ping')], bearer(readKey));
    expect(batch.status).toBe(200);
    expect(batch.body).toEqual([single.body, { jsonrpc: '2.0', id: 'request', result: {} }]);
  });

  it('keeps legacy initialization and rejects a malformed tool cursor', async () => {
    const initialize = await h
      .client()
      .post(
        MCP,
        rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'test' } }),
        bearer(fullKey),
      );
    expect(initialize.status).toBe(200);
    expect(initialize.body).toMatchObject({
      result: { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } } },
    });

    const baseline = await h.client().post(MCP, rpc('tools/list'), bearer(readKey));
    const withCursor = await h
      .client()
      .post(MCP, rpc('tools/list', { cursor: 1 }), bearer(readKey));
    expect(withCursor.status).toBe(200);
    expect(baseline.body['result']).toBeDefined();
    expect(withCursor.body['error']).toMatchObject({ code: -32602 });
  });

  it('keeps the legacy protocol error text for non-object tool arguments', async () => {
    const response = await h
      .client()
      .post(MCP, rpc('tools/call', { name: 'whoami', arguments: [] }), bearer(fullKey));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      jsonrpc: '2.0',
      id: 'request',
      error: { code: -32602, message: 'arguments must be an object' },
    });
  });

  it.each([null, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'echoes legacy id %s and preserves the array shape of a single-result batch',
    async (id) => {
      const message = { ...rpc('ping'), id };
      const expected = { jsonrpc: '2.0', id, result: {} };
      const single = await h.client().post(MCP, message, bearer(fullKey));
      expect(single.status).toBe(200);
      expect(single.body).toEqual(expected);
      const batch = await h.client().post(MCP, [message], bearer(fullKey));
      expect(batch.status).toBe(200);
      expect(batch.body).toEqual([expected]);
    },
  );

  it('ignores unknown protocol headers on legacy calls and requires an envelope for 2026', async () => {
    const legacy = await h.client().post(MCP, rpc('ping'), {
      ...bearer(fullKey),
      'mcp-protocol-version': '2099-01-01',
    });
    expect(legacy.status).toBe(200);
    expect(legacy.body).toEqual({ jsonrpc: '2.0', id: 'request', result: {} });

    const modern = await h.client().post(MCP, rpc('ping'), {
      ...bearer(fullKey),
      'mcp-protocol-version': '2026-07-28',
    });
    expect(modern.status).toBe(400);
    expect(modern.body).toMatchObject({ error: { code: -32602 } });
  });

  it('rejects batches sent with the explicit 2026 protocol header', async () => {
    const response = await h.client().post(MCP, [rpc('ping')], {
      ...bearer(fullKey),
      'mcp-protocol-version': '2026-07-28',
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: -32600 } });
  });

  it.each(['unknown/method', 'prompts/get'])(
    'preserves the legacy method-not-found message for %s',
    async (method) => {
      const response = await h.client().post(MCP, rpc(method), bearer(fullKey));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        jsonrpc: '2.0',
        id: 'request',
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    },
  );

  it.each(['get_contact', 'describe_search'])(
    'dispatches batches in sequence and keeps a REST 401 local to %s',
    async (rejectedTool) => {
      const fixture = new Hono<AppEnv>();
      fixture.use('*', authServices());
      const calls: string[] = [];
      mountMcpServer(fixture, () => async (request) => {
        const endpoint = new URL(request.url).pathname.split('/').at(-1);
        const id = endpoint === 'fields' ? 'second' : endpoint;
        calls.push(`start:${id}`);
        await new Promise((resolve) => setTimeout(resolve, 0));
        calls.push(`end:${id}`);
        return id === 'second'
          ? Response.json({ error: 'unauthenticated' }, { status: 401 })
          : Response.json({ id });
      });
      const response = await fixture.request(
        `${ORIGIN}/mcp/t/acme`,
        {
          method: 'POST',
          headers: { ...bearer(fullKey), 'content-type': 'application/json' },
          body: JSON.stringify(
            ['first', 'second', 'third'].map((id) =>
              id === 'second' && rejectedTool === 'describe_search'
                ? rpc('tools/call', { name: rejectedTool, arguments: { entity: 'contact' } }, id)
                : rpc('tools/call', { name: 'get_contact', arguments: { id } }, id),
            ),
          ),
        },
        h.env,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('www-authenticate')).toBeNull();
      const replies =
        await response.json<
          Array<{ id: string; result: { isError: boolean; content: [{ text: string }] } }>
        >();
      expect(
        replies.map((reply) => [
          reply.id,
          reply.result.isError,
          JSON.parse(reply.result.content[0].text),
        ]),
      ).toEqual([
        ['first', false, { id: 'first' }],
        ['second', true, { status: 401, error: 'unauthenticated' }],
        ['third', false, { id: 'third' }],
      ]);
      expect(calls).toEqual([
        'start:first',
        'end:first',
        'start:second',
        'end:second',
        'start:third',
        'end:third',
      ]);
    },
  );

  it('dispatches a valid batch in order with the client IP and one generated request id', async () => {
    const fixture = new Hono<AppEnv>();
    fixture.use('*', authServices());
    const calls: Array<{ id: string | undefined; ip: string | null; requestId: string | null }> =
      [];
    mountMcpServer(fixture, () => async (request) => {
      const id = new URL(request.url).pathname.split('/').at(-1);
      calls.push({
        id,
        ip: request.headers.get('cf-connecting-ip'),
        requestId: request.headers.get('x-request-id'),
      });
      return Response.json({ id });
    });
    const response = await fixture.request(
      `${ORIGIN}/mcp/t/acme`,
      {
        method: 'POST',
        headers: {
          ...bearer(fullKey),
          'content-type': 'application/json',
          'cf-connecting-ip': '192.0.2.44',
          'x-request-id': 'untrusted-client-id',
        },
        body: JSON.stringify(
          ['first', 'second'].map((id) =>
            rpc('tools/call', { name: 'get_contact', arguments: { id } }, id),
          ),
        ),
      },
      h.env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([{ id: 'first' }, { id: 'second' }]);
    const generated = calls[0]?.requestId;
    expect(generated).toMatch(/^[a-f0-9-]{36}$/);
    expect(calls).toEqual([
      { id: 'first', ip: '192.0.2.44', requestId: generated },
      { id: 'second', ip: '192.0.2.44', requestId: generated },
    ]);
  });

  it('lists owner and read-only tools in wire order', async () => {
    async function list(key: string) {
      const tools: ListedTool[] = [];
      let cursor: string | undefined;
      do {
        const res = await h.client().post(MCP, rpc('tools/list', { cursor }), bearer(key));
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
        expect(res.body).toMatchObject({ jsonrpc: '2.0', id: 'request' });
        const page = res.body['result'] as { tools: ListedTool[]; nextCursor?: string };
        tools.push(...page.tools);
        expect(tools.length).toBeLessThanOrEqual(128);
        expect(page.nextCursor === undefined || page.nextCursor !== cursor).toBe(true);
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return tools;
    }

    const full = await list(fullKey);
    expect(full).toHaveLength(128);
    const structuredTools = [
      'whoami',
      'validate_automation',
      'describe_email_builder',
      'describe_form_builder',
      'validate_form',
    ];
    for (const tool of full) {
      const fields = ['annotations', 'description', 'inputSchema', 'name', 'title'];
      if (structuredTools.includes(tool.name)) {
        expect(tool.annotations.readOnlyHint).toBe(true);
        fields.push('outputSchema');
      }
      expect(Object.keys(tool).sort()).toEqual(fields.sort());
    }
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

  it('refuses a local tool when its effective scope is absent', async () => {
    expect(await call('describe_page_builder', {}, readKey, true)).toMatchObject({
      error: 'forbidden',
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

  it('returns an HTTP 429 before dispatch and propagates Retry-After in seconds', async () => {
    const limited = await createKey(['contacts:read']);
    const rule = RATE_RULES.apiKey;
    const window = Math.floor(h.clock.now / rule.windowMs);
    await h.env.DB.prepare('INSERT INTO rate_limits (key, count, expires_at) VALUES (?, ?, ?)')
      .bind(`${rule.name}:${limited.id}:${window}`, rule.limit, (window + 1) * rule.windowMs)
      .run();
    const fixture = new Hono<AppEnv>();
    fixture.use('*', authServices());
    const dispatches: Request[] = [];
    mountMcpServer(fixture, () => async (request) => {
      dispatches.push(request);
      return Response.json({ ok: true });
    });
    const response = await fixture.request(
      `${ORIGIN}/mcp/t/acme`,
      {
        method: 'POST',
        headers: { ...bearer(limited.key), 'content-type': 'application/json' },
        body: JSON.stringify(rpc('tools/call', { name: 'search_contacts' })),
      },
      h.env,
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await response.json()).toEqual({ error: 'rate_limited' });
    expect(dispatches).toHaveLength(0);
  });

  it('authenticates before validating locally an invalid tool argument', async () => {
    const fixture = new Hono<AppEnv>();
    fixture.use('*', authServices());
    const dispatches: Request[] = [];
    mountMcpServer(fixture, () => async (request) => {
      dispatches.push(request);
      return Response.json({ ok: true });
    });
    const response = await fixture.request(
      `${ORIGIN}/mcp/t/acme`,
      {
        method: 'POST',
        headers: { ...bearer('amb_live_' + 'x'.repeat(43)), 'content-type': 'application/json' },
        body: JSON.stringify(rpc('tools/call', { name: 'get_contact', arguments: { id: '' } })),
      },
      h.env,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer\b/);
    expect(await response.json()).toEqual({ error: 'invalid_api_key' });
    expect(dispatches).toHaveLength(0);
  });

  it('omits notifications from batch responses and returns 202 for a lone notification', async () => {
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    const single = await h.client().post(MCP, note, bearer(fullKey));
    expect(single.status).toBe(202);
    expect(single.headers.get('content-type')).toBeNull();
    expect(single.body).toEqual({});

    const batch = await h
      .client()
      .post(MCP, [rpc('ping', {}, 'a'), note, rpc('resources/list', {}, 2)], bearer(readKey));
    expect(batch.status).toBe(200);
    expect(batch.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(batch.body).toEqual([
      { jsonrpc: '2.0', id: 'a', result: {} },
      { jsonrpc: '2.0', id: 2, result: { resources: [] } },
    ]);
  });

  it('authenticates requests that only ping or acknowledge initialization', async () => {
    const invalid = bearer('amb_live_' + 'x'.repeat(43));
    for (const payload of [rpc('ping'), { jsonrpc: '2.0', method: 'notifications/initialized' }]) {
      const response = await h.client().post(MCP, payload, invalid);
      expect(response.status).toBe(401);
      expect(response.body.error).toBe('invalid_api_key');
      expect(response.headers.get('www-authenticate')).toMatch(/^Bearer\b/);
    }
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

  it('rejects a declared body over 4 MiB before parsing JSON', async () => {
    const res = await app.request(
      `${ORIGIN}${MCP}`,
      {
        method: 'POST',
        headers: {
          ...bearer(fullKey),
          'content-type': 'application/json',
          'content-length': String(4 * 1024 * 1024 + 1),
        },
        body: '{',
      },
      h.env,
    );
    expect(res.status).toBe(413);
    expect(res.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(await res.json()).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { message: expect.stringContaining('4 MiB') },
    });
  });

  it.each([
    [0, 200],
    [1, 413],
  ])('counts actual body bytes without Content-Length at 4 MiB + %i', async (extra, status) => {
    const body = JSON.stringify(rpc('ping', { padding: 'é' }));
    const bytes = new TextEncoder().encode(body).byteLength;
    const request = new Request(`${ORIGIN}${MCP}`, {
      method: 'POST',
      headers: { ...bearer(fullKey), 'content-type': 'application/json' },
      body: ' '.repeat(4 * 1024 * 1024 - bytes + extra) + body,
    });
    expect(request.headers.get('content-length')).toBeNull();
    const response = await app.request(request, undefined, h.env);
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toMatch(/^application\/json\b/);
    if (extra === 0) {
      expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 'request', result: {} });
    } else {
      expect(await response.json()).toMatchObject({
        id: null,
        error: { message: expect.stringContaining('4 MiB') },
      });
    }
  });

  it.each([false, true])('limits JSON container depth to 128 (batch: %s)', async (batch) => {
    const makeRequest = (depth: number) => {
      // The message and params add two levels. A batch adds its outer array.
      const nested = Array.from({ length: depth - (batch ? 3 : 2) }).reduce<unknown>(
        (value, _, index) => (index % 2 === 0 ? [value] : { value }),
        'A quote " followed by literal brackets [{{[ and a backslash \\',
      );
      const ping = rpc('ping', { nested });
      return batch ? [ping] : ping;
    };

    const accepted = await h.client().post(MCP, makeRequest(128), bearer(fullKey));
    expect(accepted.status).toBe(200);
    const result = { jsonrpc: '2.0', id: 'request', result: {} };
    expect(accepted.body).toEqual(batch ? [result] : result);

    const rejected = await h.client().post(MCP, makeRequest(129), bearer(fullKey));
    expect(rejected.status).toBe(400);
    expect(rejected.body).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'JSON nesting must not exceed 128 levels' },
    });
  });

  it('accepts 20 batch messages and rejects 21 with a JSON error', async () => {
    const messages = Array.from({ length: 21 }, (_, id) => rpc('ping', {}, id));
    const boundary = await h.client().post(MCP, messages.slice(0, 20), bearer(fullKey));
    expect(boundary.status).toBe(200);
    expect(boundary.body).toEqual(
      messages.slice(0, 20).map(({ id }) => ({ jsonrpc: '2.0', id, result: {} })),
    );

    const over = await h.client().post(MCP, messages, bearer(fullKey));
    expect(over.status).toBe(400);
    expect(over.headers.get('content-type')).toMatch(/^application\/json\b/);
    expect(over.body).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: expect.stringContaining('20 messages') },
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

  it('includes a Bearer challenge when the key creator is no longer a workspace member', async () => {
    const user = await seedUser(h, { email: 'retired-mcp-member@example.test' });
    await addMember(h, user.id, tenantId, 'owner');
    const creator = await login(h, 'retired-mcp-member@example.test');
    await stepUp(h, creator);
    const created = await creator.post('/api/t/acme/api-keys', {
      name: 'Retired creator',
      scopes: ['contacts:read'],
    });
    expect(created.status).toBe(201);
    await h.env.DB.prepare('DELETE FROM memberships WHERE user_id = ? AND tenant_id = ?')
      .bind(user.id, tenantId)
      .run();

    const response = await h
      .client()
      .post(MCP, rpc('tools/list'), bearer(String(created.body.key)));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer\b/);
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
    expect(await call('search_contacts', {}, access_token)).toMatchObject({
      data: expect.any(Array),
    });
    const metric = await h.env.DB.prepare(
      "SELECT calls, errors FROM app_metrics WHERE install_id = ? AND kind = 'api'",
    )
      .bind(installId)
      .first();
    expect(metric).toEqual({ calls: 1, errors: 0 });
  });

  it.each([
    ['resources/list', { resources: [] }],
    ['prompts/list', { prompts: [] }],
  ])('returns an empty result for %s', async (method, result) => {
    const res = await h.client().post(MCP, rpc(method), bearer(readKey));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jsonrpc: '2.0', id: 'request', result });
  });
});
