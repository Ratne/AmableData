import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant, USER_ACTOR } from './helpers';

const seller = (id: string) => ({
  type: 'user' as const,
  id,
  role: 'sales' as const,
  canReadSensitive: false,
});

describe('sales ownership invariants', () => {
  it('lets a seller inspect and move pipeline stages only on a visible contact', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Pipeline sellers',
      mode: 'round_robin',
      members: ['seller-a', 'seller-b'].map((user_id, position) => ({
        user_id,
        member_role: 'seller' as const,
        active: true,
        round_robin: true,
        position,
      })),
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = tenant.op('pipelines.create', {
      name: 'Seller pipeline',
      stages: [
        { name: 'New', probability: 10 },
        { name: 'Won', probability: 100, kind: 'won' as const },
      ],
    });
    const contact = tenant.op('contacts.create', { given_name: 'Elena', owner_id: 'seller-a' });
    const opportunity = tenant.op('opportunities.create', {
      title: 'Consulting',
      contact_id: contact.id,
      owner_id: 'seller-a',
      pipeline_id: pipeline.id,
      stage_id: pipeline.stages[0]!.id,
    });

    expect(
      tenant.op(
        'sales.opportunities.list',
        {
          contactId: contact.id,
          query: { limit: 50 },
        },
        seller('seller-a'),
      ).data,
    ).toMatchObject([{ id: opportunity.id, stage_id: pipeline.stages[0]!.id }]);
    expect(
      runCrmOp(
        { db: tenant.db, searchMode: tenant.mode },
        seller('seller-b'),
        'sales.opportunities.list',
        { contactId: contact.id, query: { limit: 50 } },
      ),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const moved = tenant.op(
      'sales.opportunities.stage',
      { id: opportunity.id, stage_id: pipeline.stages[1]!.id },
      seller('seller-a'),
    );
    expect(moved).toMatchObject({ status: 'won', stage_id: pipeline.stages[1]!.id });
    expect(
      runCrmOp(
        { db: tenant.db, searchMode: tenant.mode },
        seller('seller-b'),
        'sales.opportunities.stage',
        { id: opportunity.id, stage_id: pipeline.stages[0]!.id, reopen_reason: 'Retry' },
      ),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const reopened = tenant.op(
      'sales.opportunities.stage',
      { id: opportunity.id, stage_id: pipeline.stages[0]!.id, reopen_reason: 'Retry' },
      seller('seller-a'),
    );
    expect(reopened).toMatchObject({ status: 'open', owner_id: 'seller-a' });
  });

  it('rejects legacy owner changes and mismatched opportunity owners while sales is enabled', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Invariant team',
      mode: 'round_robin',
      members: ['seller-a', 'seller-b'].map((user_id, position) => ({
        user_id,
        member_role: 'seller' as const,
        active: true,
        round_robin: true,
        position,
      })),
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = tenant.op('pipelines.create', { name: 'Invariant pipeline' });
    const contact = tenant.op('contacts.create', { given_name: 'Elena', owner_id: 'seller-a' });
    const updateContact = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      USER_ACTOR,
      'contacts.update',
      { id: contact.id, data: { owner_id: 'seller-b' } },
    );
    const wrongOwner = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      USER_ACTOR,
      'opportunities.create',
      {
        title: 'Wrong owner',
        pipeline_id: pipeline.id,
        contact_id: contact.id,
        owner_id: 'seller-b',
      },
    );
    const opportunity = tenant.op('opportunities.create', {
      title: 'Correct owner',
      pipeline_id: pipeline.id,
      contact_id: contact.id,
      owner_id: 'seller-a',
    });
    const updateOpportunity = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      USER_ACTOR,
      'opportunities.update',
      { id: opportunity.id, data: { owner_id: 'seller-b' } },
    );

    expect(updateContact).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(wrongOwner).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(updateOpportunity).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe('seller-a');
    expect(tenant.op('opportunities.get', { id: opportunity.id }).owner_id).toBe('seller-a');
    expect(() =>
      tenant.op('automation.once', {
        key: 'automation:owner-change',
        op: 'automation.assignOwner',
        input: {
          id: contact.id,
          key: 'rr:owner-change',
          userIds: ['seller-b', 'seller-a'],
          legacyCursor: 0,
          strategy: 'round_robin',
        },
      }),
    ).toThrow(/use sales intake or transfer/);
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe('seller-a');
    expect(tenant.op('opportunities.get', { id: opportunity.id }).owner_id).toBe('seller-a');
  });

  it('keeps new interests in an existing anonymous queue until one seller claims the contact', () => {
    const tenant = createTestTenant();
    const queueGroup = tenant.op('sales.groups.create', {
      name: 'Waiting queue',
      mode: 'queue',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    const roundRobinGroup = tenant.op('sales.groups.create', {
      name: 'Other round robin',
      mode: 'round_robin',
      members: [
        {
          user_id: 'seller-b',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: queueGroup.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Multiple interests' });
    const contact = tenant.op('contacts.create', { given_name: 'Irene', owner_id: null });
    const first = tenant.op('sales.intake.create', {
      source_key: 'first-interest',
      source_type: 'form',
      source_label: 'First interest',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'course-a',
      opportunity_title: 'Course A',
    });
    const second = tenant.op('sales.intake.create', {
      source_key: 'second-interest',
      source_type: 'form',
      source_label: 'Second interest',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      group_id: roundRobinGroup.id,
      interest_key: 'course-b',
      opportunity_title: 'Course B',
    });

    expect(first.state).toBe('waiting');
    expect(second).toMatchObject({ state: 'waiting', assigned_to: null, task_id: null });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBeNull();
    expect(
      tenant.db.all<{ owner_id: string | null }>(
        'SELECT owner_id FROM crm_opportunities WHERE contact_id = ? ORDER BY title',
        contact.id,
      ),
    ).toEqual([{ owner_id: null }, { owner_id: null }]);
    const claim = tenant.op(
      'sales.pool.claim',
      { id: first.assignment_request_id, version: 1 },
      seller('seller-a'),
    );
    expect(claim.assigned_to).toBe('seller-a');
    expect(
      tenant.db.all<{ owner_id: string | null }>(
        'SELECT owner_id FROM crm_opportunities WHERE contact_id = ? ORDER BY title',
        contact.id,
      ),
    ).toEqual([{ owner_id: 'seller-a' }, { owner_id: 'seller-a' }]);
  });

  it('schedules the first call inside workspace business hours', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Business hours',
      mode: 'round_robin',
      members: [
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = tenant.op('pipelines.create', { name: 'Business hours pipeline' });
    tenant.clock.now = Date.UTC(2026, 0, 9, 16, 45); // Friday, 17:45 in Europe/Rome.
    const contact = tenant.op('contacts.create', { given_name: 'Late lead', owner_id: null });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'late-friday-lead',
      source_type: 'form',
      source_label: 'Friday form',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'course',
      opportunity_title: 'Course',
    });

    if (intake.task_id === null) throw new Error('round-robin intake must create its first task');
    const task = tenant.op('tasks.get', { id: intake.task_id });
    const due = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Rome',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(task.due_at!));
    expect(due).toBe('Mon 09:45');
  });

  it('does not let a group manager expand membership to another seller', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Scoped managers',
      mode: 'queue',
      members: [
        {
          user_id: 'manager-1',
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: 'seller-a',
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const update = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      seller('manager-1'),
      'sales.groups.update',
      {
        id: group.id,
        version: group.version,
        members: [
          {
            user_id: 'manager-1',
            member_role: 'manager',
            active: true,
            round_robin: false,
            position: 0,
          },
          {
            user_id: 'seller-a',
            member_role: 'seller',
            active: true,
            round_robin: true,
            position: 1,
          },
          {
            user_id: 'seller-b',
            member_role: 'seller',
            active: true,
            round_robin: true,
            position: 2,
          },
        ],
      },
    );
    expect(update).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(
      tenant.op('sales.groups.get', { id: group.id }, seller('manager-1')).members,
    ).toHaveLength(2);
  });

  it('deactivates removed workspace sellers before the next round-robin assignment', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Membership sync',
      mode: 'round_robin',
      members: ['seller-a', 'seller-b'].map((user_id, position) => ({
        user_id,
        member_role: 'seller' as const,
        active: true,
        round_robin: true,
        position,
      })),
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    tenant.op(
      'sales.membership.deactivate',
      { user_id: 'seller-a' },
      { ...USER_ACTOR, id: 'admin-1', role: 'admin' },
    );
    const pipeline = tenant.op('pipelines.create', { name: 'Membership sync pipeline' });
    const contact = tenant.op('contacts.create', { given_name: 'Removed seller lead' });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'membership-sync-lead',
      source_type: 'form',
      source_label: 'Lead',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'course',
      opportunity_title: 'Course',
    });

    expect(intake.assigned_to).toBe('seller-b');
    expect(
      tenant.op('sales.groups.get', { id: group.id }).members.map((member) => ({
        user_id: member.user_id,
        active: member.active,
        round_robin: member.round_robin,
      })),
    ).toEqual([
      { user_id: 'seller-a', active: false, round_robin: false },
      { user_id: 'seller-b', active: true, round_robin: true },
    ]);
  });
});
