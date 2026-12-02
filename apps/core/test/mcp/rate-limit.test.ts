import { beforeAll, describe, expect, it } from 'vitest';
import { RATE_RULES } from '../../src/auth/rate-limit';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
} from '../helpers/harness';

const MCP = '/api/mcp/t/acme';
const rpc = (id: number, method: string, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const curated = (id: number) => rpc(id, 'tools/call', { name: 'search_contacts' });

describe('MCP D1 rate-limit consumption', () => {
  let h: Harness;
  let key: string;
  let keyId: string;

  beforeAll(async () => {
    h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'mcp-owner@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, 'mcp-owner@example.test');
    await stepUp(h, owner);
    const created = await owner.post('/api/t/acme/api-keys', {
      name: 'rate limit contract',
      scopes: ['contacts:read'],
    });
    expect(created.status).toBe(201);
    key = String(created.body['key']);
    keyId = String(created.body['id']);
  });

  it.each([
    ['curated tool', curated(1), 1],
    [
      'call_operation',
      rpc(1, 'tools/call', { name: 'call_operation', arguments: { id: 'crm.get_contacts' } }),
      1,
    ],
    ['whoami', rpc(1, 'tools/call', { name: 'whoami' }), 1],
    ['tools/list', rpc(1, 'tools/list'), 1],
    ['ping', rpc(1, 'ping'), 0],
    ['three curated calls', [curated(1), curated(2), curated(3)], 3],
    ['tools/list and two curated calls', [rpc(1, 'tools/list'), curated(2), curated(3)], 3],
  ] as const)('charges %s against the API key window', async (_label, payload, expected) => {
    const rule = RATE_RULES.apiKey;
    const window = Math.floor(h.clock.now / rule.windowMs);
    const counter = async () => {
      const row = await h.env.DB.prepare('SELECT count FROM rate_limits WHERE key = ?')
        .bind(`${rule.name}:${keyId}:${window}`)
        .first<{ count: number }>();
      return row?.count ?? 0;
    };
    const before = await counter();
    const res = await h.client().post(MCP, payload, { authorization: `Bearer ${key}` });
    expect(res.status).toBe(200);
    const requests = Array.isArray(payload) ? payload : [payload];
    const responses = Array.isArray(res.body) ? res.body : [res.body];
    expect(responses).toEqual(
      requests.map(({ id, method }) =>
        expect.objectContaining({
          jsonrpc: '2.0',
          id,
          result:
            method === 'tools/call'
              ? expect.objectContaining({ isError: false })
              : expect.any(Object),
        }),
      ),
    );
    expect((await counter()) - before).toBe(expected);
  });
});
