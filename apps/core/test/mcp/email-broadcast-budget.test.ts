import { generateApiKey } from '@amable/auth';
import { expect, it } from 'vitest';
import { insertApiKey } from '../../src/auth/store';
import { login } from '../helpers/harness';
import { createEmailMcpHarness } from './email-helpers';
import { mcpClient } from './helpers';

it.each([300, 1_500])(
  'preserves the estimate summary with %i checks and leaves REST complete',
  async (count) => {
    const { h, creator, tenant, world } = await createEmailMcpHarness();
    world.contact({ tags: ['News'] });
    const tag = world.crm.op('tags.list', { limit: 10 }).data.find(({ name }) => name === 'News');
    expect(tag).toBeDefined();
    world.quota.current = {
      check: () => Promise.resolve({ action: 'deny', reason: 'insufficient_balance' }),
    };
    const draft = await world.op('broadcasts.create', {
      name: 'Large fixture',
      subject: 'Newsletter',
      body: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: Array.from({ length: count }, (_, index) => ({
              type: 'liquidVariable',
              attrs: { path: `contact.fixture_${index}_field_unavailable_in_this_workspace` },
            })),
          },
        ],
      },
      track_opens: true,
      createdBy: creator.id,
      segment: { type: 'tags', match: 'any', tag_ids: [tag!.id] },
    });
    const owner = await login(h, creator.email);
    const rest = await owner.get(`/api/v2/t/acme/broadcasts/${draft.id}/estimate`);
    expect(rest.status).toBe(200);
    const checks = rest.body.checks as unknown[];
    expect(checks.length).toBeGreaterThanOrEqual(count);
    expect(rest.body).not.toHaveProperty('checks_omitted');

    const { key, hash, prefix } = await generateApiKey('agent');
    await insertApiKey(h.env.DB, {
      tenantId: tenant.id,
      name: 'Estimate fixture',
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
      for (const [name, args] of [
        ['validate_broadcast', { id: draft.id }],
        [
          'call_operation',
          { id: 'email.get_broadcasts_id_estimate', path_params: { id: draft.id } },
        ],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBe(false);
        const [content] = result.content;
        if (content?.type !== 'text') throw new Error('Expected the estimate in text');
        expect(content.text.length).toBeLessThanOrEqual(100_000);
        const data = JSON.parse(content.text);
        expect(data).toMatchObject({
          eligible: 1,
          quota: { action: 'deny', reason: 'insufficient_balance' },
          block_reason: 'quota_denied',
          blockers: [expect.objectContaining({ code: 'quota_denied' })],
          checks: expect.any(Array),
        });
        if (count === 300) {
          expect(JSON.stringify(rest.body).length).toBeLessThan(100_000);
          expect(data.checks).toEqual(checks);
          expect(data).not.toHaveProperty('checks_omitted');
        } else {
          expect(JSON.stringify(rest.body).length).toBeGreaterThan(100_000);
          expect(data.checks.length).toBeGreaterThan(0);
          expect(data.checks.length).toBeLessThan(checks.length);
          expect(data.checks).toEqual(checks.slice(0, data.checks.length));
          expect(data.checks_omitted).toBe(checks.length - data.checks.length);
          expect(
            JSON.stringify({
              ...data,
              checks: checks.slice(0, data.checks.length + 1),
              checks_omitted: data.checks_omitted - 1,
            }).length,
          ).toBeGreaterThan(100_000);
        }
      }
    } finally {
      await client.close();
    }
    expect(world.queue).toEqual([]);
    expect(world.provider.sent).toEqual([]);
  },
  15_000,
);
