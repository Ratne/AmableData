import { ROLE_PERMISSIONS } from '@amable/core';
import { beforeAll, describe, expect, it } from 'vitest';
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

describe('MCP payload budgets', () => {
  let h: Harness;
  let key: string;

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
    const { body, text } = await rpc('tools/list');
    const { tools } = body['result'] as {
      tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    };
    expect(tools.length, 'owner tool count').toBeGreaterThan(0);
    expect(tools.length, 'owner tool count').toBeLessThanOrEqual(110);
    expect(bytes(text), 'tools/list response bytes').toBeLessThanOrEqual(110_000);
    for (const { name, description, inputSchema } of tools) {
      expect(description.length, `${name} description characters`).toBeLessThanOrEqual(900);
      expect(bytes(JSON.stringify(inputSchema)), `${name} schema bytes`).toBeLessThanOrEqual(6_000);
    }
  });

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
