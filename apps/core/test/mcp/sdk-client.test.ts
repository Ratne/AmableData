import { ROLE_PERMISSIONS } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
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

let h: Harness;
let owner: TestClient;
let fullKey: string;
let readKey: string;

async function createKey(scopes: readonly string[]) {
  const response = await owner.post('/api/t/acme/api-keys', { name: 'MCP SDK fixture', scopes });
  expect(response.status).toBe(201);
  return { key: String(response.body['key']), id: String(response.body['id']) };
}

beforeAll(async () => {
  h = await createHarness();
  const tenant = await seedTenant(h, 'acme');
  const user = await seedUser(h, { email: 'mcp-sdk-owner@example.test' });
  await addMember(h, user.id, tenant.id, 'owner');
  owner = await login(h, user.email);
  await stepUp(h, owner);
  fullKey = (await createKey([...ROLE_PERMISSIONS.owner])).key;
  readKey = (await createKey(['contacts:read'])).key;
});

describe.each([
  ['2025', '2025-06-18'],
  ['2026', '2026-07-28'],
] as const)('official %s client', (generation, revision) => {
  it('negotiates the revision, lists tools and dispatches curated and catalog calls', async () => {
    const { client, connect, responses } = mcpClient(h, fullKey, generation);
    try {
      await connect();
      expect(client.getNegotiatedProtocolVersion()).toBe(revision);
      expect(client.getServerVersion()).toMatchObject({ name: 'amabledata', version: '1.0.0' });
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(104);
      expect(tools.map(({ name }) => name)).toContain('create_contact');

      const created = await client.callTool({
        name: 'create_contact',
        arguments: { given_name: 'Ada' },
      });
      expect(created.isError).toBe(false);
      const [createdText] = created.content;
      if (createdText?.type !== 'text') throw new Error('Expected the created contact as text');
      const contact = JSON.parse(createdText.text);
      expect(contact).toMatchObject({ id: expect.any(String), given_name: 'Ada' });

      const found = await client.callTool({
        name: 'call_operation',
        arguments: { id: 'crm.get_contacts_id', path_params: { id: contact.id } },
      });
      expect(found.isError).toBe(false);
      expect(found.content).toEqual([
        { type: 'text', text: expect.stringContaining(JSON.stringify(contact.id)) },
      ]);

      const missing = await client.callTool({
        name: 'call_operation',
        arguments: { id: 'crm.get_contacts_id', path_params: { id: 'missing' } },
      });
      expect(missing).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: expect.stringContaining('not_found') }],
      });
      expect(
        responses
          .filter(({ status }) => status === 200)
          .every(({ media }) => media?.startsWith('application/json')),
      ).toBe(true);
      expect(responses.some(({ media }) => media?.startsWith('text/event-stream'))).toBe(false);
    } finally {
      await client.close();
    }
  });

  it('lists only the tools visible to the read-only key', async () => {
    const { client, connect } = mcpClient(h, readKey, generation);
    try {
      await connect();
      const names = (await client.listTools()).tools.map(({ name }) => name);
      expect(names).toContain('get_contact');
      expect(names).not.toContain('create_contact');
      expect(names.length).toBeLessThan(62);
    } finally {
      await client.close();
    }
  });

  it('returns HTTP 401 on discovery for an invalid key', async () => {
    const { client, connect, responses } = mcpClient(h, 'invalid-fixture-key', generation);
    try {
      await expect(connect()).rejects.toBeInstanceOf(Error);
      expect(responses).toContainEqual({
        status: 401,
        media: expect.stringMatching(/^application\/json\b/),
        challenge: expect.stringMatching(/^Bearer\b/),
      });
    } finally {
      await client.close();
    }
  });

  it('propagates HTTP 401 from REST when a connected client calls a tool with a revoked key', async () => {
    const { key, id } = await createKey(['contacts:read']);
    const { client, connect, responses } = mcpClient(h, key, generation);
    try {
      await connect();
      const revoked = await owner.request('DELETE', `/api/t/acme/api-keys/${id}`);
      expect(revoked.status).toBe(200);
      await expect(client.callTool({ name: 'search_contacts' })).rejects.toBeInstanceOf(Error);
      expect(responses.at(-1)).toEqual({
        status: 401,
        media: expect.stringMatching(/^application\/json\b/),
        challenge: expect.stringMatching(/^Bearer\b/),
      });
    } finally {
      await client.close();
    }
  });
});
