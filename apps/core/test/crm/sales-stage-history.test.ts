import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant, outbox, USER_ACTOR } from './helpers';

describe('sales opportunity stage history', () => {
  it('stores the sales group on closed-stage history for scoped won reporting', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Won report group',
      mode: 'manual',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = tenant.op('pipelines.create', { name: 'Scoped wins' });
    const contact = tenant.op('contacts.create', { given_name: 'Won contact' });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'won-report-contact',
      source_type: 'form',
      source_label: 'Lead',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'course',
      opportunity_title: 'Course',
      assignee_id: 'seller-a',
    });
    const won = pipeline.stages.find(({ kind }) => kind === 'won');
    expect(won).toBeDefined();
    tenant.op('opportunities.update', { id: intake.opportunity_id, data: { stage_id: won!.id } });

    expect(
      tenant.db.all<{ owner_id: string; sales_group_id: string }>(
        `SELECT owner_id, sales_group_id FROM crm_opportunity_stage_history WHERE opportunity_id = ?`,
        intake.opportunity_id,
      ),
    ).toEqual([{ owner_id: 'seller-a', sales_group_id: group.id }]);
  });

  it('records close and reasoned reopen intervals without emitting a false win', () => {
    const tenant = createTestTenant();
    const pipeline = tenant.op('pipelines.create', { name: 'Course' });
    const open = pipeline.stages.find(({ kind }) => kind === 'open');
    const lost = pipeline.stages.find(({ kind }) => kind === 'lost');
    expect(open).toBeDefined();
    expect(lost).toBeDefined();
    const opportunity = tenant.op('opportunities.create', {
      title: 'Course intake',
      pipeline_id: pipeline.id,
      stage_id: open!.id,
    });
    tenant.op('opportunities.update', {
      id: opportunity.id,
      data: { stage_id: lost!.id, lost_reason: 'Timing' },
    });
    const withoutReason = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      USER_ACTOR,
      'opportunities.update',
      { id: opportunity.id, data: { stage_id: open!.id } },
    );
    expect(withoutReason).toMatchObject({ ok: false, error: { code: 'validation_failed' } });
    tenant.op('opportunities.update', {
      id: opportunity.id,
      data: { stage_id: open!.id, reopen_reason: 'Customer asked us to follow up next month' },
    });
    const history = tenant.db.all<{
      from_status: string;
      to_status: string;
      reason: string | null;
      value_minor: number;
      currency: string;
    }>(
      `SELECT from_status, to_status, reason, value_minor, currency
         FROM crm_opportunity_stage_history WHERE opportunity_id = ? ORDER BY changed_at, id`,
      opportunity.id,
    );
    expect(history).toEqual([
      expect.objectContaining({ from_status: 'open', to_status: 'lost', reason: 'Timing' }),
      expect.objectContaining({
        from_status: 'lost',
        to_status: 'open',
        reason: 'Customer asked us to follow up next month',
      }),
    ]);
    expect(tenant.op('opportunities.get', { id: opportunity.id }).status).toBe('open');
    expect(outbox(tenant).filter(({ type }) => type === 'opportunity.won')).toHaveLength(0);
  });
});
