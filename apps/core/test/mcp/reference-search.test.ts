import { beforeAll, describe, expect, it } from 'vitest';
import { fakeTenantDbNamespace } from '../crm/helpers';
import {
  addMember,
  createHarness,
  login,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
} from '../helpers/harness';
import { mcpClient } from './helpers';

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

describe('CRM members over MCP with scoped SDK clients', () => {
  let h: Harness;
  let key: string;
  let deniedKey: string;
  let memberCount: number;

  beforeAll(async () => {
    h = await createHarness();
    h.env.TENANT_DB = fakeTenantDbNamespace();
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'reference-owner@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, user.email);
    await stepUp(h, owner);
    const makeKey = async (scopes: string[]) => {
      const result = await owner.post('/api/t/acme/api-keys', { name: 'Search reference', scopes });
      expect(result.status).toBe(201);
      return String(result.body['key']);
    };
    key = await makeKey(['contacts:read']);
    deniedKey = await makeKey(['tasks:read']);

    memberCount = 206;
    for (let i = 1; i < memberCount; i += 1) {
      const member = await seedUser(h, { email: `member-${i}@example.test`, mfa: null });
      await addMember(h, member.id, tenant.id, 'viewer');
    }
  }, 30_000);

  it('pages through more than 200 members without emails', async () => {
    const { client, connect } = mcpClient(h, key, '2026');
    try {
      await connect();
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const response = await client.callTool({
          name: 'list_members',
          arguments: cursor === null ? {} : { cursor },
        });
        expect(response.isError).toBe(false);
        const item = response.content[0];
        if (item?.type !== 'text') throw new Error('Expected tool text content');
        expect(bytes(item.text)).toBeLessThanOrEqual(10_000);
        expect(item.text).not.toMatch(/email|example\.test/);
        const result = JSON.parse(item.text) as {
          data: Array<{ id: string }>;
          next_cursor: string | null;
        };
        expect(result.data).toHaveLength(page < 4 ? 50 : 6);
        ids.push(...result.data.map(({ id }) => id));
        cursor = result.next_cursor;
      }
      expect(cursor).toBeNull();
      expect(new Set(ids).size).toBe(memberCount);
    } finally {
      await client.close();
    }
  });

  it('withholds the tool and rejects calls when contacts:read is absent', async () => {
    const { client, connect } = mcpClient(h, deniedKey, '2026');
    try {
      await connect();
      const names = (await client.listTools()).tools.map(({ name }) => name);
      for (const name of ['list_members']) {
        expect(names).not.toContain(name);
        const response = await client.callTool({ name, arguments: {} });
        expect(response).toMatchObject({
          isError: true,
          content: [{ type: 'text', text: expect.stringContaining('forbidden') }],
        });
      }
    } finally {
      await client.close();
    }
  });
});
