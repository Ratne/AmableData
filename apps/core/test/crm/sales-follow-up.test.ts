import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant, USER_ACTOR } from './helpers';

const manager = {
  type: 'user' as const,
  id: 'seller-a',
  role: 'sales' as const,
  canReadSensitive: false,
};

describe('sales follow-up rules', () => {
  it('schedules a configured proposal across weekend and configured holiday in workspace time', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Team',
      mode: 'round_robin',
      members: [
        {
          user_id: manager.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
      time_zone: 'Europe/Rome',
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Sales' });
    const contact = tenant.op('contacts.create', {
      given_name: 'Ada',
      owner_id: manager.id,
    });
    const opportunity = tenant.op('opportunities.create', {
      title: 'Consultation',
      pipeline_id: pipeline.id,
      contact_id: contact.id,
      owner_id: manager.id,
    });
    const saved = tenant.op(
      'sales.followUp.update',
      {
        version: 0,
        schedule: {
          working_days: [1, 2, 3, 4, 5],
          day_start: '09:00',
          day_end: '18:00',
          holidays: ['2026-10-19'],
        },
        rules: [
          {
            pipeline_id: pipeline.id,
            outcome: 'no_answer',
            enabled: true,
            task_title: 'Call again',
            task_type: 'call',
            delay_minutes: 60,
          },
        ],
      },
      { ...USER_ACTOR, role: 'admin' },
    );
    expect(saved.version).toBe(1);
    tenant.clock.now = Date.UTC(2026, 9, 16, 15, 45, 0) - 1;
    const suggestion = tenant.op(
      'sales.followUp.suggest',
      { opportunity_id: opportunity.id, outcome: 'no_answer' },
      manager,
    );
    expect(suggestion).toEqual({
      suggestion: {
        title: 'Call again',
        type: 'call',
        due_at: '2026-10-20T07:45:00.000Z',
      },
      time_zone: 'Europe/Rome',
    });
  });

  it('rejects global rule changes by any seller, including a group manager', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    const pipeline = tenant.op('pipelines.create', { name: 'Sales' });
    const result = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      manager,
      'sales.followUp.update',
      {
        version: 0,
        schedule: {
          working_days: [1, 2, 3, 4, 5],
          day_start: '09:00',
          day_end: '18:00',
          holidays: [],
        },
        rules: [
          {
            pipeline_id: pipeline.id,
            outcome: 'no_answer',
            enabled: true,
            task_title: 'Follow up',
            task_type: 'call',
            delay_minutes: 60,
          },
        ],
      },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});
