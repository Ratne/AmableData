import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { maskCredentialText } from '../../src/mcp/result';
import { MAX_RESULT_CHARS } from '../../src/mcp/tools';
import { login } from '../helpers/harness';
import { createEmailMcpHarness } from './email-helpers';
import { mcpClient } from './helpers';

it.each([false, true])(
  'bounds used_by after masking with long visible names: %s',
  async (large) => {
    const { h, creator, tenant, world } = await createEmailMcpHarness();
    const snippet = await world.op('snippets.create', {
      key: 'greeting',
      name: 'Fixture',
      body: 'Hello',
    });
    const template = await world.op('templates.create', {
      name: 'Newsletter fixture',
      body: { type: 'doc', content: [] },
      subject: '{{ snippets.greeting }}',
      createdBy: creator.id,
    });
    // The token-shaped substring is synthetic and exercises sizing after the normal output mask.
    const name = large ? 'n'.repeat(200) : ['sk', 'test', 'n'.repeat(180)].join('_');
    for (let i = 0; i < 480; i++) {
      await world.op('broadcasts.create', {
        name,
        template_id: template.id,
        createdBy: creator.id,
      });
    }
    world.deps.db.run(
      "UPDATE mail_broadcasts SET status = 'paused' WHERE template_id = ?",
      template.id,
    );
    const owner = await login(h, creator.email);
    const rest = await owner.get(`/api/v2/t/acme/emailTemplates/${template.id}`);
    expect(rest.status).toBe(200);
    const rawUses = rest.body.used_by as { broadcasts: { broadcast_id: string; name: string }[] };
    expect(rawUses.broadcasts).toHaveLength(480);
    expect(rawUses.broadcasts[0]?.name).toBe(name);
    const raw = JSON.stringify({ used_by: { broadcasts: rawUses.broadcasts } });
    expect(raw.length).toBeGreaterThan(MAX_RESULT_CHARS);
    const masked = maskCredentialText(raw);
    expect(masked.length > MAX_RESULT_CHARS).toBe(large);
    const expected = JSON.parse(masked).used_by.broadcasts;

    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Fixture SDK key',
      prefix,
      hash,
      scopes: ['broadcasts:read'],
      createdBy: creator.id,
      now: h.clock.now,
      kind: 'agent',
    });
    const { client, connect } = mcpClient(h, key, '2026');
    try {
      await connect();
      for (const [tool, args] of [
        ['get_email_template', { id: template.id, fields: ['used_by'] }],
        [
          'call_operation',
          { id: 'email.get_email_templates_id', path_params: { id: template.id } },
        ],
        ['call_operation', { id: 'email.get_email_snippets_id', path_params: { id: snippet.id } }],
      ] as const) {
        const result = await client.callTool({ name: tool, arguments: args });
        expect(result.isError).toBe(false);
        const [content] = result.content;
        if (content?.type !== 'text') throw new Error('Expected the usage result in text');
        expect(content.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
        const data = JSON.parse(content.text);
        expect(data.used_by.broadcasts.length).toBeGreaterThan(0);
        expect(data.used_by).not.toHaveProperty('automations');
        if (args.id === 'email.get_email_snippets_id') {
          expect(data.used_by.templates).toEqual([
            { template_id: template.id, name: template.name },
          ]);
        }
        if (large) {
          const kept = data.used_by.broadcasts.length;
          expect(kept).toBeLessThan(480);
          expect(data.used_by_omitted).toEqual({ broadcasts: 480 - kept });
          expect(data.used_by.broadcasts).toEqual(expected.slice(0, kept));
        } else {
          expect(data.used_by.broadcasts).toEqual(expected);
          expect(data).not.toHaveProperty('used_by_omitted');
        }
      }
      if (large) {
        const body = {
          type: 'doc' as const,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(110_000) }] }],
        };
        await world.op('templates.update', { id: template.id, data: { body } });
        const complete = await owner.get(`/api/v2/t/acme/emailTemplates/${template.id}`);
        expect(complete).toMatchObject({
          status: 200,
          body: { body, used_by: { broadcasts: expected } },
        });

        const result = await client.callTool({
          name: 'get_email_template',
          arguments: { id: template.id },
        });
        const [content] = result.content;
        if (content?.type !== 'text') throw new Error('Expected the usage result in text');
        expect(result.isError).toBe(false);
        expect(content.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
        const data = JSON.parse(content.text);
        expect(data).toMatchObject({ id: template.id, body_omitted: true });
        expect(data).not.toHaveProperty('body');
        const kept = data.used_by.broadcasts.length;
        expect(kept).toBeGreaterThan(0);
        expect(data.used_by.broadcasts).toEqual(expected.slice(0, kept));
        expect(data.used_by_omitted).toEqual({ broadcasts: expected.length - kept });
      }
    } finally {
      await client.close();
    }
    expect(world.alarms).toEqual([]);
    expect(world.queue).toEqual([]);
    expect(world.provider.sent).toEqual([]);
  },
  15_000,
);
