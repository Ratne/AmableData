import { SEARCH_ENTITIES, searchQuerySchema } from '@amable/api-types';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileSearchQuery } from '../../src/crm/search/query-builder';
import { searchEntityReference, searchOverview } from '../../src/mcp/reference/search';
import { createTestTenant, fakeTenantDbNamespace } from '../crm/helpers';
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

const BASE = '/api/v2/t/acme';
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

it('publishes the whole native catalog and examples accepted by the real query builder', () => {
  const tenant = createTestTenant();
  const overview = searchOverview();
  expect(bytes(JSON.stringify(overview))).toBeLessThanOrEqual(8_000);
  expect(overview.examples.map(({ entity }) => entity)).toEqual([...SEARCH_ENTITIES]);
  for (const example of overview.examples) {
    const { sql, params } = compileSearchQuery(tenant.ctx(), searchQuerySchema.parse(example));
    expect(tenant.db.all(sql, ...params)).toEqual([]);
  }

  for (const entity of SEARCH_ENTITIES) {
    const catalog = tenant.op('search.fields', { entity });
    const detail = searchEntityReference(entity, catalog);
    expect(detail.data).toEqual(catalog);
    expect(detail.omitted).toBe(0);
    expect(catalog.find(({ field }) => field === 'id')).toMatchObject({
      kind: 'id',
      sortable: true,
      selectable: true,
    });
  }
});

it('keeps fields whose choices exceed the byte budget, including the following fields', () => {
  const tenant = createTestTenant();
  tenant.op('customFields.create', {
    entity: 'contact',
    data: {
      key: 'long_choices',
      type: 'DRILLDOWN',
      label: 'Long choices',
      position: 0,
      options: [
        {
          value: 'parent',
          label: '€'.repeat(250),
          children: Array.from({ length: 32 }, (_, i) => ({
            value: `child_${i}`,
            label: '€'.repeat(250),
          })),
        },
      ],
    },
  });
  tenant.op('customFields.create', {
    entity: 'contact',
    data: { key: 'following', type: 'TEXT', label: 'Following field', position: 1 },
  });
  const fields = tenant.op('search.fields', { entity: 'contact' });
  const result = searchEntityReference('contact', fields);
  expect(bytes(JSON.stringify(result))).toBeLessThanOrEqual(12_000);
  expect(result.omitted).toBe(0);
  expect(result.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'custom.long_choices',
        label: 'Long choices',
        options: [],
        options_omitted: 33,
      }),
      expect.objectContaining({ field: 'custom.following', label: 'Following field' }),
    ]),
  );
});

describe('CRM reference over MCP with scoped SDK clients', () => {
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
    const addField = async (body: object) => {
      const result = await owner.post(`${BASE}/customFields/contacts`, body);
      expect(result.status).toBe(201);
    };
    await addField({
      key: 'first_choice',
      label: 'First choice',
      type: 'DROPDOWN',
      position: 0,
      options: Array.from({ length: 31 }, (_, i) => ({ value: `v${i}`, label: `Scelta ${i}` })),
    });
    for (let i = 1; i < 205; i += 1) {
      await addField({
        key: `custom_field_${i}`,
        label: 'è'.repeat(150),
        type: 'TEXT',
        position: i,
      });
    }
    for (const [name, entity, shared] of [
      ['Shared contacts', 'contact', true],
      ['Private contacts', 'contact', false],
      ['Shared companies', 'company', true],
    ] as const) {
      expect(
        (await owner.post(`${BASE}/savedSearches`, { name, query: { entity }, shared })).status,
      ).toBe(201);
    }
  }, 30_000);

  it('caps field and option bytes, reports cuts and lists eligible contact segments', async () => {
    const { client, connect } = mcpClient(h, key, '2026');
    try {
      await connect();
      const names = (await client.listTools()).tools.map(({ name }) => name);
      expect(names).toEqual(expect.arrayContaining(['describe_search', 'list_members']));
      const call = async (args: Record<string, unknown>) => {
        const response = await client.callTool({ name: 'describe_search', arguments: args });
        expect(response.isError).toBe(false);
        const item = response.content[0];
        if (item?.type !== 'text') throw new Error('Expected tool text content');
        return item.text;
      };
      const detail = await call({ entity: 'contact' });
      expect(bytes(detail)).toBeLessThanOrEqual(12_000);
      const fields = JSON.parse(detail);
      const nativeCount = createTestTenant().op('search.fields', { entity: 'contact' }).length;
      expect(fields.data.length + fields.omitted).toBe(nativeCount + 205);
      expect(fields.omitted).toBeGreaterThan(0);
      expect(fields.omitted_note).toMatch(/byte budget/);
      const choice = fields.data.find(
        ({ field }: { field: string }) => field === 'custom.first_choice',
      );
      expect(choice.options).toHaveLength(30);
      expect(choice.options_omitted).toBe(1);
      expect(choice.options[0]).toEqual({ value: 'v0', label: 'Scelta 0' });

      const segments = await call({ topic: 'segments' });
      expect(bytes(segments)).toBeLessThanOrEqual(12_000);
      expect(JSON.parse(segments)).toMatchObject({
        rule: expect.stringContaining('100,000'),
        data: [{ id: expect.any(String), name: 'Shared contacts', entity: 'contact' }],
      });
      const formats = await call({ topic: 'values' });
      expect(bytes(formats)).toBeLessThanOrEqual(12_000);
      expect(JSON.parse(formats)).toMatchObject({
        custom_fields: { USER: 'Workspace member ID.' },
        masked: expect.stringContaining('422 masked_value'),
      });
    } finally {
      await client.close();
    }
  });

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

  it('withholds both tools and rejects calls when contacts:read is absent', async () => {
    const { client, connect } = mcpClient(h, deniedKey, '2026');
    try {
      await connect();
      const names = (await client.listTools()).tools.map(({ name }) => name);
      for (const name of ['list_members', 'describe_search']) {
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
