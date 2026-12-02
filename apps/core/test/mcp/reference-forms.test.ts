import { generateApiKey } from '@amable/auth';
import type { Permission } from '@amable/core';
import {
  FIELD_KINDS,
  formDefinitionSchema,
  formFieldSchema,
  validateSubmission,
} from '@amable/forms';
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { formFieldReference, FORM_TOPICS } from '../../src/mcp/reference/forms';
import { addMember, createHarness, seedTenant, seedUser } from '../helpers/harness';
import { mcpClient } from './helpers';

it('covers every form field and key with a valid example', () => {
  const keys = new Set<string>();
  for (const kind of FIELD_KINDS) {
    const reference = formFieldReference(kind);
    reference.keys.forEach((key) => keys.add(key));
    const field = formFieldSchema.parse(reference.example);
    const sample = 'sample' in reference ? { [field.key]: reference.sample } : {};
    expect(validateSubmission({ fields: [field] }, sample), kind).toEqual({
      ok: true,
      values: sample,
    });
  }
  expect([...keys].sort()).toEqual(Object.keys(formFieldSchema.shape).sort());
});

it.each(['2025', '2026'] as const)(
  'serves the same bounded form reference in tools and resources (%s)',
  async (generation) => {
    const h = await createHarness();
    const tenant = await seedTenant(h, 'acme');
    const creator = await seedUser(h, { email: 'form-reference@example.test' });
    await addMember(h, creator.id, tenant.id, 'owner');
    const keyFor = async (scopes: Permission[]) => {
      const { key, hash, prefix } = await generateApiKey();
      await insertApiKey(h.env.DB, {
        tenantId: tenant.id,
        name: 'Form reference fixture',
        prefix,
        hash,
        scopes,
        createdBy: creator.id,
        now: h.clock.now,
      });
      return key;
    };
    const scoped = mcpClient(h, await keyFor(['forms:read']), generation);
    const restrictedKey = await keyFor(['contacts:read']);
    const restricted = mcpClient(h, restrictedKey, generation);
    try {
      await scoped.connect();
      await restricted.connect();
      const { tools } = await scoped.client.listTools();
      expect(tools.find(({ name }) => name === 'describe_form_builder')).toMatchObject({
        outputSchema: { type: 'object' },
      });
      expect(
        (await restricted.client.listTools()).tools.some(
          ({ name }) => name === 'describe_form_builder',
        ),
      ).toBe(false);
      const root = 'amable://reference/forms';
      const requestRestrictedResource = (method: string, params: { uri?: string }) =>
        h.client().post(
          '/api/mcp/t/acme',
          {
            jsonrpc: '2.0',
            id: 1,
            method,
            params:
              generation === '2025'
                ? params
                : {
                    ...params,
                    _meta: {
                      [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
                      [CLIENT_CAPABILITIES_META_KEY]: {},
                    },
                  },
          },
          {
            authorization: `Bearer ${restrictedKey}`,
            accept: 'application/json, text/event-stream',
            ...(generation === '2026'
              ? {
                  'mcp-protocol-version': '2026-07-28',
                  'mcp-method': method,
                  ...(params.uri === undefined ? {} : { 'mcp-name': params.uri }),
                }
              : {}),
          },
        );
      const restrictedList = await requestRestrictedResource('resources/list', {});
      expect(restrictedList.status).toBe(generation === '2025' ? 200 : 404);
      if (generation === '2025') expect(restrictedList.body.result).toEqual({ resources: [] });
      else expect(restrictedList.body.error).toMatchObject({ code: -32601 });
      const restrictedRead = await requestRestrictedResource('resources/read', { uri: root });
      expect(restrictedRead.status).toBe(generation === '2025' ? 200 : 404);
      expect(restrictedRead.body).toMatchObject({ error: { code: expect.any(Number) } });
      expect(restrictedRead.body).not.toHaveProperty('result');
      const variants = [
        { uri: root, args: {}, limit: 8000 },
        ...FORM_TOPICS.map((topic) => ({ uri: `${root}/${topic}`, args: { topic }, limit: 12000 })),
        ...FIELD_KINDS.map((field) => ({
          uri: `${root}/fields/${field}`,
          args: { field },
          limit: 12000,
        })),
      ];
      const { resources } = await scoped.client.listResources({});
      expect(resources.map(({ uri }) => uri)).toEqual(
        expect.arrayContaining(variants.map(({ uri }) => uri)),
      );
      for (const { uri, args, limit } of variants) {
        const reply = await scoped.client.callTool({
          name: 'describe_form_builder',
          arguments: args,
        });
        expect(reply.isError, uri).toBe(false);
        const { contents } = await scoped.client.readResource({ uri });
        const content = contents[0]!;
        expect(content).toMatchObject({ uri, mimeType: 'application/json' });
        const body = 'text' in content ? content.text : '';
        expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(limit);
        expect(JSON.parse(body)).toEqual(reply.structuredContent);
        if ('topic' in args && args.topic === 'recipes') {
          const { details } = JSON.parse(body) as {
            details: Record<
              string,
              { definition: unknown; sample_values: Record<string, unknown> }
            >;
          };
          for (const { definition, sample_values } of Object.values(details)) {
            expect(
              validateSubmission(formDefinitionSchema.parse(definition), sample_values).ok,
            ).toBe(true);
          }
        }
      }
      const invalid = await scoped.client.callTool({
        name: 'describe_form_builder',
        arguments: { topic: 'logic', field: 'text' },
      });
      expect(invalid.isError).toBe(true);
    } finally {
      await scoped.client.close();
      await restricted.client.close();
    }
  },
);
