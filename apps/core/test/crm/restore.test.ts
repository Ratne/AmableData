import { describe, expect, it } from 'vitest';
import { createTestTenant } from './helpers';

describe('undo of deletes', () => {
  it('restores deleted tasks and opportunities', () => {
    const t = createTestTenant();
    const contact = t.op('contacts.create', { given_name: 'Ada' });
    const task = t.op('tasks.create', { title: 'Call back', contact_id: contact.id });
    t.op('tasks.delete', { id: task.id });
    expect(() => t.op('tasks.get', { id: task.id })).toThrow(/not found/);
    expect(t.op('tasks.restore', { id: task.id })).toMatchObject({
      id: task.id,
      title: 'Call back',
    });
    expect(t.op('tasks.get', { id: task.id }).id).toBe(task.id);

    t.op('pipelines.create', { name: 'Sales' });
    const deal = t.op('opportunities.create', { title: 'Deal', contact_id: contact.id });
    t.op('opportunities.delete', { id: deal.id });
    expect(() => t.op('opportunities.get', { id: deal.id })).toThrow(/not found/);
    expect(t.op('opportunities.restore', { id: deal.id })).toMatchObject({
      id: deal.id,
      title: 'Deal',
    });
    expect(() => t.op('opportunities.restore', { id: 'missing' })).toThrow(/not found/);
  });

  it('restores a deal whose pipeline was deleted meanwhile into the default pipeline', () => {
    const t = createTestTenant();
    const sales = t.op('pipelines.create', { name: 'Sales' });
    const other = t.op('pipelines.create', { name: 'Partners' });
    const deal = t.op('opportunities.create', { title: 'Deal', pipeline_id: other.id });
    t.op('opportunities.delete', { id: deal.id });
    t.op('pipelines.delete', { id: other.id });
    const restored = t.op('opportunities.restore', { id: deal.id });
    expect(restored.pipeline_id).toBe(sales.id);
    expect(restored.stage_id).toBe(sales.stages.find((s) => s.kind === 'open')?.id);
  });

  it('restores active sales opportunities under the contact’s current owner and blocks bulk stage reopening', () => {
    const t = createTestTenant();
    const group = t.op('sales.groups.create', {
      name: 'Restore sales',
      mode: 'round_robin',
      members: ['seller-a', 'seller-b'].map((user_id, position) => ({
        user_id,
        member_role: 'seller' as const,
        active: true,
        round_robin: true,
        position,
      })),
    });
    t.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = t.op('pipelines.create', {
      name: 'Restore pipeline',
      stages: [{ name: 'New', kind: 'open' as const }],
    });
    const stage = pipeline.stages[0]!;
    const contact = t.op('contacts.create', { given_name: 'Ada', owner_id: 'seller-a' });
    const opportunity = t.op('opportunities.create', {
      title: 'Follow-up',
      pipeline_id: pipeline.id,
      stage_id: stage.id,
      contact_id: contact.id,
      owner_id: 'seller-a',
    });

    expect(() =>
      t.op('pipelines.updateStage', {
        pipelineId: pipeline.id,
        stageId: stage.id,
        data: { kind: 'won' },
      }),
    ).toThrow(/move the opportunities before changing this stage kind/);
    expect(t.op('opportunities.get', { id: opportunity.id }).status).toBe('open');

    t.op('opportunities.delete', { id: opportunity.id });
    t.op(
      'sales.contacts.transfer',
      {
        transfer_key: 'restore-owner-transfer',
        contact_id: contact.id,
        expected_owner_id: 'seller-a',
        new_owner_id: 'seller-b',
        group_id: group.id,
        reason: 'Restore ownership test',
      },
      { type: 'user', id: 'workspace-owner', role: 'owner', canReadSensitive: true },
    );
    expect(t.op('opportunities.restore', { id: opportunity.id })).toMatchObject({
      owner_id: 'seller-b',
      status: 'open',
    });
  });
});
