import {
  broadcastScheduleSchema,
  broadcastSegmentSchema,
  createEmailTemplateSchema,
} from '@amable/api-types';
import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import { lintEmailDocument } from '@amable/email-render';
import { describe, expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { STANDARD_LIQUID_FIELDS } from '../../src/email/liquid';
import { emailReferenceItems } from '../../src/mcp/reference/email';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';
import { mcpClient } from './helpers';

const uri = 'amable://reference/email';
const name = 'describe_email_builder';
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

async function setup(scopes: readonly Permission[]) {
  const h = await createHarness();
  const tenant = await seedTenant(h, 'acme');
  const owner = await seedUser(h, { email: 'creator@acme.test' });
  await addMember(h, owner.id, tenant.id, 'owner');
  const { key, hash, prefix } = await generateApiKey('agent');
  await insertApiKey(h.env.DB, {
    tenantId: tenant.id,
    name: 'Email reference fixture',
    prefix,
    hash,
    scopes,
    createdBy: owner.id,
    now: h.clock.now,
    kind: 'agent',
  });
  return { h, key };
}

describe.each(['2025', '2026'] as const)('email reference over MCP %s', (generation) => {
  it('lists and reads the reference resource using the tool overview', async () => {
    const { h, key } = await setup(['templates:write']);
    const { client, connect } = mcpClient(h, key, generation);
    try {
      await connect();
      const tool = (await client.listTools()).tools.find((entry) => entry.name === name);
      expect(tool?.description?.length).toBeLessThanOrEqual(900);
      expect(tool?.outputSchema).toMatchObject({ required: ['item', 'reference'] });
      expect(await client.listResources()).toMatchObject({
        resources: [{ uri, name: 'email', mimeType: 'application/json' }],
      });
      const result = await client.callTool({ name });
      expect(result.isError).toBe(false);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error('Expected the email authoring overview');
      expect(bytes(content.text)).toBeLessThanOrEqual(8_000);
      expect(JSON.parse(content.text)).toMatchObject({
        item: null,
        reference: { merge_fields: { standard: STANDARD_LIQUID_FIELDS.map(({ path }) => path) } },
      });
      expect(result.structuredContent).toEqual(JSON.parse(content.text));
      expect(await client.readResource({ uri })).toMatchObject({
        contents: [{ uri, mimeType: 'application/json', text: content.text }],
      });
      await expect(
        client.readResource({ uri: 'amable://reference/missing' }),
      ).rejects.toMatchObject({
        code: -32602,
        message: 'Resource not found: amable://reference/missing',
      });
    } finally {
      await client.close();
    }
  });

  it('hides the reference from credentials without an email permission', async () => {
    const { h, key } = await setup(['contacts:read']);
    const { client, connect } = mcpClient(h, key, generation);
    try {
      await connect();
      expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(name);
      await expect(client.readResource({ uri })).rejects.toBeInstanceOf(Error);
      expect(await client.callTool({ name })).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: expect.stringContaining('forbidden') }],
      });
    } finally {
      await client.close();
    }
  });
});

it('serves every reference item within its budget and documents all variant inputs', async () => {
  const { h, key } = await setup(['broadcasts:read']);
  const { client, connect } = mcpClient(h, key, '2026');
  try {
    await connect();
    const unknown = await client.callTool({ name, arguments: { item: 'unknown' } });
    expect(unknown.isError).toBe(true);
    const [unknownContent] = unknown.content;
    if (unknownContent?.type !== 'text') throw new Error('Expected the list of valid items');
    expect(JSON.parse(unknownContent.text)).toEqual({
      error: 'unknown_item',
      item: 'unknown',
      items: emailReferenceItems,
    });

    for (const item of emailReferenceItems) {
      const result = await client.callTool({ name, arguments: { item } });
      expect(result.isError, item).toBe(false);
      const [content] = result.content;
      if (content?.type !== 'text') throw new Error(`Expected the reference for ${item}`);
      expect(bytes(content.text), item).toBeLessThanOrEqual(12_000);
      const { reference } = JSON.parse(content.text);
      expect(result.structuredContent).toEqual({ item, reference });
      if (item === 'full_example') {
        const { body, subject } = createEmailTemplateSchema.parse(reference);
        expect(
          lintEmailDocument(body, { subject }).filter((issue) => issue.severity === 'error'),
        ).toEqual([]);
      }
      if (item === 'segment') {
        const variants = Object.values(reference.variants as Record<string, { input: unknown }>);
        expect(variants.map(({ input }) => broadcastSegmentSchema.parse(input).type)).toEqual(
          broadcastSegmentSchema.options.map((option) => option.shape.type.value),
        );
      }
      if (item === 'schedule') {
        const variants = Object.values(reference.variants as Record<string, { input: unknown }>);
        expect(variants.map(({ input }) => broadcastScheduleSchema.parse(input).mode)).toEqual(
          broadcastScheduleSchema.options.map((option) => option.shape.mode.value),
        );
      }
    }
  } finally {
    await client.close();
  }
});
