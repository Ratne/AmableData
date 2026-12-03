import { expect, it } from 'vitest';
import { automationValidationData } from '../../src/automation/crm-validation';
import type { SqlValue } from '../../src/crm/db/sql';
import { createMailWorld } from '../email/helpers';
import { createEngineHarness, edge, goal, graph, seq } from './helpers';

it('finds referenced email templates in active and pinned versions without using drafts', async () => {
  const h = createEngineHarness();
  const templateId = 'synthetic-template';
  const oldGraph = graph(
    [
      goal('g', [{ type: 'api', call_name: 'fixture' }]),
      seq('s', [
        { id: 'delay', type: 'delay', duration: { amount: 1, unit: 'days' } },
        { id: 'email', type: 'send_email', template_id: templateId },
      ]),
    ],
    [edge('g', 's')],
  );
  const draftOnly = await h.op('automations.create', { name: 'Draft only', graph: oldGraph });
  expect(await h.op('automations.templateUsage', { templateId })).toEqual([]);
  await h.op('automations.publish', { id: draftOnly.id });
  expect(await h.op('automations.templateUsage', { templateId })).toEqual([
    { automation_id: draftOnly.id, name: 'Draft only' },
  ]);
  await h.op('automations.enroll', {
    id: draftOnly.id,
    data: { contact_id: h.contact(), node_id: 's' },
  });

  const newGraph = graph(
    [goal('g', [{ type: 'api', call_name: 'fixture' }]), seq('s', [{ id: 'done', type: 'end' }])],
    [edge('g', 's')],
  );
  await h.op('automations.saveDraft', { id: draftOnly.id, data: { revision: 1, graph: newGraph } });
  await h.op('automations.publish', { id: draftOnly.id });
  await h.op('automations.unpublish', { id: draftOnly.id });
  expect(await h.op('automations.templateUsage', { templateId })).toEqual([
    { automation_id: draftOnly.id, name: 'Draft only' },
  ]);
  expect(h.emails).toEqual([]);
});

it('looks up only requested mail template IDs and excludes soft-deleted templates', async () => {
  const mail = createMailWorld();
  const makeTemplate = (name: string) =>
    mail.op('templates.create', {
      name,
      subject: 'Fixture',
      body: { type: 'doc' },
      createdBy: null,
    });
  const live = await makeTemplate('Live');
  const dropped = await makeTemplate('Deleted');
  await makeTemplate('Unrequested');
  await mail.op('templates.delete', { id: dropped.id });
  const ids = [...Array.from({ length: 95 }, (_, i) => 'missing-' + i), live.id, dropped.id];
  expect(await mail.op('templates.existing', { ids })).toEqual([live.id]);
});

it('resolves large reference lists in chunks and rejects oversized branch queries without querying contacts', () => {
  const h = createEngineHarness();
  const existing = h.tag('Existing');
  const missing = Array.from({ length: 95 }, (_, i) => `missing-${i}`);
  const db = h.tenant.db;
  const ctx = h.tenant.ctx();
  const reads: string[] = [];
  const result = automationValidationData(
    {
      ...ctx,
      db: {
        ...db,
        all<T extends object>(sql: string, ...args: SqlValue[]): T[] {
          expect(args.length).toBeLessThanOrEqual(90);
          expect(sql).not.toContain('FROM crm_contacts');
          reads.push(sql);
          return db.all<T>(sql, ...args);
        },
      },
    },
    {
      references: { tag: [...missing, existing] },
      filters: [
        {
          node_id: 'decision',
          path: 'nodes[0].branches[0].filter',
          filter: {
            type: 'group',
            op: 'and',
            conditions: Array.from({ length: 50 }, (_, i) => ({
              type: 'tags',
              match: 'all',
              tag_ids: [`fixture-${i}`],
            })),
          },
        },
      ],
    },
  );
  expect(result.found.tag).toEqual([existing]);
  expect(reads.filter((sql) => sql.includes('FROM crm_tags'))).toHaveLength(2);
  expect(result.filterIssues).toEqual([
    expect.objectContaining({
      code: 'invalid_filter',
      message: expect.stringContaining('parameter limit'),
    }),
  ]);
});
