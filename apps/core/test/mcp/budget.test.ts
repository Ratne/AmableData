import { ROLE_PERMISSIONS } from '@amable/core';
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { mcpClient } from './helpers';
import { app } from '../../src/app';
import { PAGE_BUILDER_TOPICS, widgetTypes } from '../../src/mcp/reference/page-builder';
import {
  addMember,
  createHarness,
  login,
  ORIGIN,
  seedTenant,
  seedUser,
  stepUp,
  type Harness,
} from '../helpers/harness';

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

// Some MCP clients accept at most 128 tools per request (VS Code Copilot, OpenAI functions).
const MAX_OWNER_TOOLS = 128;

describe('MCP payload budgets', () => {
  let h: Harness;
  let key: string;
  let readKey: string;

  beforeAll(async () => {
    h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    const user = await seedUser(h, { email: 'mcp-owner@example.test' });
    await addMember(h, user.id, tenant.id, 'owner');
    const owner = await login(h, 'mcp-owner@example.test');
    await stepUp(h, owner);
    const created = await owner.post('/api/t/acme/api-keys', {
      name: 'payload budget',
      scopes: [...ROLE_PERMISSIONS.owner],
    });
    expect(created.status).toBe(201);
    key = String(created.body['key']);
    const read = await owner.post('/api/t/acme/api-keys', {
      name: 'read budget',
      scopes: ['contacts:read'],
    });
    expect(read.status).toBe(201);
    readKey = String(read.body['key']);
  });

  async function rpc(method: string, params = {}) {
    const res = await app.request(
      `${ORIGIN}/api/mcp/t/acme`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      },
      h.env,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    return { text, body: JSON.parse(text) as Record<string, unknown> };
  }

  it('caps the number and sizes of tools listed for an owner', async () => {
    let cursor: string | undefined;
    let count = 0;
    do {
      const { body, text } = await rpc('tools/list', { cursor });
      const { tools, nextCursor } = body['result'] as {
        tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
        nextCursor?: string;
      };
      count += tools.length;
      expect(count, 'owner tool count').toBeLessThanOrEqual(MAX_OWNER_TOOLS);
      expect(bytes(text), 'tools/list response bytes').toBeLessThanOrEqual(110_000);
      for (const { name, description, inputSchema } of tools) {
        expect(description.length, `${name} description characters`).toBeLessThanOrEqual(900);
        expect(bytes(JSON.stringify(inputSchema)), `${name} schema bytes`).toBeLessThanOrEqual(
          6_000,
        );
      }
      expect(nextCursor === undefined || (nextCursor !== cursor && tools.length > 0)).toBe(true);
      cursor = nextCursor;
    } while (cursor !== undefined);
    expect(count).toBeGreaterThan(0);
  });

  it.each(['2025', '2026'] as const)(
    'paginates the real %s wire response in order',
    async (era) => {
      const id = 'pagina-é🔎'.repeat(500);
      async function list(cursor?: string, credential = key) {
        const modern = era === '2026';
        const response = await app.request(
          `${ORIGIN}/api/mcp/t/acme`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${credential}`,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              ...(modern && { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' }),
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id,
              method: 'tools/list',
              params: {
                cursor,
                ...(modern && {
                  _meta: {
                    [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
                    [CLIENT_CAPABILITIES_META_KEY]: {},
                  },
                }),
              },
            }),
          },
          h.env,
        );
        const text = await response.text();
        expect(bytes(text)).toBeLessThanOrEqual(110_000);
        const envelope = JSON.parse(text);
        expect(envelope.id).toBe(id);
        return envelope;
      }

      const sdk = mcpClient(h, key, era);
      await sdk.connect();
      const expected = await sdk.client.listTools();
      await sdk.client.close();
      const first = (await list()).result;
      expect(first.nextCursor).toEqual(expect.any(String));
      expect((await list()).result.nextCursor).toBe(first.nextCursor);
      const all = [...first.tools];
      let cursor = first.nextCursor;
      while (cursor !== undefined) {
        const { result } = await list(cursor);
        expect(result.tools.length).toBeGreaterThan(0);
        all.push(...result.tools);
        expect(all.length).toBeLessThanOrEqual(MAX_OWNER_TOOLS);
        cursor = result.nextCursor;
      }
      expect(all.map(({ name }) => name)).toEqual(expected.tools.map(({ name }) => name));
      expect((await list('invalid cursor')).error).toMatchObject({ code: -32602 });
      expect((await list(first.nextCursor, readKey)).error).toMatchObject({ code: -32602 });
    },
  );

  async function builderText(args: Record<string, unknown>) {
    const { body } = await rpc('tools/call', { name: 'describe_page_builder', arguments: args });
    expect(body['result']).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: expect.any(String) }],
    });
    const { content } = body['result'] as { content: Array<{ text: string }> };
    return content[0]!.text;
  }

  it('caps the page builder overview', async () => {
    const overview = await builderText({});
    expect(JSON.parse(overview)).toHaveProperty('document_kinds');
    expect(bytes(overview), 'page builder overview bytes').toBeLessThanOrEqual(8_000);
  });

  it.each(widgetTypes())('caps the page builder detail for %s', async (widget) => {
    const detail = await builderText({ widget });
    expect(JSON.parse(detail)).toHaveProperty('type', widget);
    expect(bytes(detail), `${widget} detail bytes`).toBeLessThanOrEqual(12_000);
  });

  it.each(PAGE_BUILDER_TOPICS)('caps the page builder topic %s', async (topic) => {
    const detail = await builderText({ topic });
    expect(bytes(detail), `${topic} details`).toBeLessThanOrEqual(12_000);
  });
});
