import { generateApiKey } from '@amable/auth';
import { describe, expect, it, vi } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { INSTALLATION_BACKUP_PREFIX, tenantBackupPrefix } from '../../src/backup/format';
import { readJsonlGzip } from '../../src/backup/jsonl-gzip';
import { listBackups, runScheduledBackups } from '../../src/backup/service';
import { runRetention } from '../../src/platform/retention';
import { FakeDos, FakeR2, testDeps } from '../backup/helpers';
import { addMember, createHarness, login, seedTenant, seedUser } from '../helpers/harness';

const DAY = 86_400_000;
const ARGUMENT_SENTINEL = 'fixture text excluded from the call log';
const RESULT_SENTINEL = 'Call log workspace fixture';
const MCP = '/api/mcp/t/calls';
const IP = '203.0.113.11';
const USER_AGENT = 'fixture'.repeat(35);

const rpc = (id: number, name: string, args = {}) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});

async function setup() {
  const h = await createHarness();
  const tenant = await seedTenant(h, 'calls');
  await h.env.DB.prepare('UPDATE tenants SET name = ? WHERE id = ?')
    .bind(RESULT_SENTINEL, tenant.id)
    .run();
  const owner = await seedUser(h, { email: 'call-owner@example.test' });
  await addMember(h, owner.id, tenant.id, 'owner');
  const viewer = await seedUser(h, { email: 'call-viewer@example.test' });
  await addMember(h, viewer.id, tenant.id, 'viewer');
  const { key, hash, prefix } = await generateApiKey('agent');
  const id = await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Call log fixture',
    prefix,
    hash,
    kind: 'agent',
    policy: '{}',
    scopes: ['contacts:read', 'pages:publish'],
    createdBy: owner.id,
    now: h.clock.now,
  });
  const headers = {
    authorization: `Bearer ${key}`,
    'cf-connecting-ip': IP,
    'user-agent': USER_AGENT,
  };
  return { h, id, owner, viewer, tenant, headers, path: `/api/t/calls/api-keys/${id}/calls` };
}

describe('MCP call log', () => {
  it('records success, failure and policy denial without storing arguments or results', async () => {
    const { h, owner, viewer, headers, path, id, tenant } = await setup();
    const calledAt = h.clock.now;
    const response = await h
      .client()
      .post(
        MCP,
        [
          rpc(1, 'whoami'),
          rpc(2, 'get_contact', { id: ARGUMENT_SENTINEL }),
          rpc(3, 'publish_page', { id: 'fixture' }),
        ],
        headers,
      );
    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      expect.objectContaining({ result: expect.objectContaining({ isError: false }) }),
      expect.objectContaining({ result: expect.objectContaining({ isError: true }) }),
      expect.objectContaining({ result: expect.objectContaining({ isError: true }) }),
    ]);
    const result = await (await login(h, owner.email)).get(path);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ next_cursor: null, calls: expect.any(Array) });
    const calls = result.body.calls as Array<Record<string, unknown>>;
    expect(calls).toHaveLength(3);
    const fixtures = [
      ['whoami', null, 'read', 'ok', 200],
      ['get_contact', 'crm.get_contacts_id', 'read', 'error', 404],
      ['publish_page', 'publishing.post_pages_id_publish', 'publish', 'denied', 403],
    ];
    expect(calls).toEqual(
      expect.arrayContaining(
        fixtures.map(([tool, operation, riskClass, outcome, status]) =>
          expect.objectContaining({
            tool,
            operation,
            risk_class: riskClass,
            outcome,
            http_status: status,
            duration_ms: expect.any(Number),
            request_id: expect.any(String),
            ip: IP,
            user_agent: USER_AGENT.slice(0, 200),
            created_at: calledAt,
          }),
        ),
      ),
    );
    expect(calls.every(({ duration_ms }) => Number(duration_ms) >= 0)).toBe(true);
    expect(new Set(calls.map(({ request_id }) => request_id)).size).toBe(1);
    const persisted = await h.env.DB.prepare(
      'SELECT * FROM mcp_calls WHERE tenant_id = ? AND api_key_id = ?',
    )
      .bind(tenant.id, id)
      .all();
    const data = JSON.stringify(persisted.results);
    expect(data.includes(ARGUMENT_SENTINEL)).toBe(false);
    expect(data.includes(RESULT_SENTINEL)).toBe(false);
    expect((await (await login(h, viewer.email)).get(path)).status).toBe(403);
    const other = await seedTenant(h, 'other');
    await addMember(h, owner.id, other.id, 'owner');
    const ownerClient = await login(h, owner.email);
    expect((await ownerClient.get(`/api/t/other/api-keys/${id}/calls`)).status).toBe(404);
  });

  it('applies outcome and risk filters to the full call log before pagination', async () => {
    const { h, owner, headers, path } = await setup();
    for (const [id, tool, args] of [
      [1, 'publish_page', { id: 'fixture' }],
      [2, 'whoami', {}],
      [3, 'publish_page', { id: 'fixture' }],
      [4, 'whoami', {}],
    ] as const) {
      expect((await h.client().post(MCP, rpc(id, tool, args), headers)).status).toBe(200);
      h.clock.now++;
    }
    const client = await login(h, owner.email);
    const filters = 'outcome=denied&risk_class=publish&limit=1';
    const first = await client.get(`${path}?${filters}`);
    expect(first.status).toBe(200);
    expect(first.body.calls).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        tool: 'publish_page',
        outcome: 'denied',
        risk_class: 'publish',
      }),
    ]);
    const cursor = first.body.next_cursor;
    expect(cursor).toEqual(expect.any(String));
    expect(cursor).toBe((first.body.calls as { id: string }[])[0]?.id);
    const second = await client.get(`${path}?${filters}&cursor=${String(cursor)}`);
    expect(second.status).toBe(200);
    expect(second.body.calls).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        tool: 'publish_page',
        outcome: 'denied',
        risk_class: 'publish',
      }),
    ]);
    expect((second.body.calls as { id: string }[])[0]?.id).not.toBe(cursor);
    expect(second.body.next_cursor).toBeNull();
    expect((await client.get(`${path}?outcome=denied&risk_class=read`)).body.calls).toEqual([]);
    expect((await client.get(`${path}?outcome=invalid`)).status).toBe(422);
  });

  it('keeps the operation and class when a curated tool rejects an argument locally', async () => {
    const { h, headers } = await setup();
    const response = await h.client().post(
      MCP,
      rpc(1, 'publish_page', { id: 'fixture', unrecognized: true }),
      headers,
    );
    expect(response.body.result).toMatchObject({ isError: true });
    expect(JSON.stringify(response.body.result)).toContain('validation_failed');
    const persisted = await h.env.DB.prepare(
      'SELECT operation, risk_class, outcome, http_status FROM mcp_calls',
    ).all();
    expect(persisted.results).toEqual([
      { operation: 'publishing.post_pages_id_publish', risk_class: 'publish', outcome: 'error', http_status: 400 },
    ]);
  });

  it('records SDK rejections and never persists an unregistered caller-supplied tool name', async () => {
    const { h, headers } = await setup();
    const legacy = await h
      .client()
      .post(MCP, [rpc(1, 'whoami', []), rpc(2, ARGUMENT_SENTINEL)], headers);
    expect(legacy.status).toBe(200);
    expect(legacy.body).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: -32602 }) }),
      expect.objectContaining({ error: expect.objectContaining({ code: -32602 }) }),
    ]);
    const modern = await h.client().post(MCP, rpc(3, 'whoami', []), {
      ...headers,
      'mcp-protocol-version': '2026-07-28',
    });
    expect(modern.body).toMatchObject({ error: expect.any(Object) });
    const persisted = await h.env.DB.prepare(
      'SELECT tool, outcome, http_status FROM mcp_calls ORDER BY tool',
    ).all();
    expect(persisted.results).toEqual([
      { tool: 'unknown_tool', outcome: 'error', http_status: 400 },
      { tool: 'whoami', outcome: 'error', http_status: 400 },
      { tool: 'whoami', outcome: 'error', http_status: 400 },
    ]);
  });

  it('excludes MCP calls from installation and tenant backup artifacts', async () => {
    const { h, headers, tenant } = await setup();
    const result = await h.client().post(MCP, rpc(1, 'whoami'), headers);
    expect(result.body.result).toMatchObject({ isError: false });
    const count = await h.env.DB.prepare('SELECT count(*) AS count FROM mcp_calls').first<number>(
      'count',
    );
    expect(count).toBe(1);
    const r2 = new FakeR2();
    const deps = testDeps(r2, new FakeDos(), h.env.DB, h.clock, 16 * 1024);
    const backup = await runScheduledBackups(deps, { maxBackups: 2 });
    expect(backup).toMatchObject({ status: 'ran', done: ['_installation', tenant.id], failed: [] });
    for (const prefix of [INSTALLATION_BACKUP_PREFIX, tenantBackupPrefix(tenant.id)]) {
      const entries = await listBackups(deps, prefix);
      expect(entries).toHaveLength(1);
      const object = await r2.get(entries[0]!.key);
      const tables: unknown[] = [];
      for await (const line of readJsonlGzip(object!.body as ReadableStream<Uint8Array>)) {
        tables.push((line as { table?: string }).table);
      }
      expect(tables).toContain('tenants');
      expect(tables).not.toContain('mcp_calls');
    }
  });

  it('pages a revoked key with same-time calls and retains rows for only 30 days', async () => {
    const { h, id, owner, headers, path } = await setup();
    const client = await login(h, owner.email);
    for (const id of [1, 2, 3]) {
      expect((await h.client().post(MCP, rpc(id, 'whoami'), headers)).status).toBe(200);
    }
    await h.env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?')
      .bind(h.clock.now, id)
      .run();
    const first = await client.get(`${path}?limit=2`);
    expect(first.status).toBe(200);
    const second = await client.get(`${path}?limit=2&cursor=${String(first.body.next_cursor)}`);
    expect(second.status).toBe(200);
    const firstIds = (first.body.calls as { id: string }[]).map((row) => row.id);
    const secondIds = (second.body.calls as { id: string }[]).map((row) => row.id);
    expect(firstIds).toHaveLength(2);
    expect(secondIds).toHaveLength(1);
    expect(new Set([...firstIds, ...secondIds]).size).toBe(3);
    expect(second.body.next_cursor).toBeNull();
    expect((await client.get(`${path}?cursor=invalid`)).status).toBe(422);
    const count = () =>
      h.env.DB.prepare('SELECT count(*) AS count FROM mcp_calls').first<number>('count');
    await runRetention(h.env, h.clock.now + 30 * DAY);
    expect(await count()).toBe(3);
    await runRetention(h.env, h.clock.now + 30 * DAY + 1);
    expect(await count()).toBe(0);
  });

  it('keeps the tool result when persistence fails', async () => {
    const { h, headers } = await setup();
    const original = h.shim.prepare.bind(h.shim);
    const prepare = vi.spyOn(h.shim, 'prepare').mockImplementation((sql) => {
      if (sql.includes('INSERT INTO mcp_calls')) throw new Error('test unsupported write');
      return original(sql);
    });
    try {
      const result = await h.client().post(MCP, rpc(1, 'whoami'), headers);
      expect(result.status).toBe(200);
      expect(result.body.result).toMatchObject({ isError: false });
      expect(prepare.mock.calls.some(([sql]) => sql.includes('INSERT INTO mcp_calls'))).toBe(true);
    } finally {
      prepare.mockRestore();
    }
  });
});
