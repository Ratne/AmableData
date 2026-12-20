import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from './helpers';

const manager = {
  type: 'user' as const,
  id: 'seller-manager',
  role: 'sales' as const,
  canReadSensitive: false,
};
const target = { ...manager, id: 'seller-b' };
const previousOwner = { ...manager, id: 'seller-a' };

describe('sales ownership transfer', () => {
  it('does not let a manager transfer an assigned or queued contact from another group', () => {
    const tenant = createTestTenant();
    const managerA = { ...manager, id: 'manager-a' };
    const managerB = { ...manager, id: 'manager-b' };
    const sharedSeller = { ...manager, id: 'shared-seller' };
    const sellerA = { ...manager, id: 'seller-a' };
    const sellerB = { ...manager, id: 'seller-b' };
    const groupA = tenant.op('sales.groups.create', {
      name: 'Group A',
      mode: 'round_robin',
      members: [
        {
          user_id: managerA.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: sellerA.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        {
          user_id: sharedSeller.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 2,
        },
      ],
    });
    const groupB = tenant.op('sales.groups.create', {
      name: 'Group B',
      mode: 'round_robin',
      members: [
        {
          user_id: managerB.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: sharedSeller.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    const queueGroup = tenant.op('sales.groups.create', {
      name: 'Group B queue',
      mode: 'queue',
      members: [
        {
          user_id: managerB.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: sellerB.id,
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 1,
        },
      ],
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: groupA.id });
    const pipeline = tenant.op('pipelines.create', { name: 'Scoped transfer' });
    const assigned = tenant.op('contacts.create', { given_name: 'Assigned B', owner_id: null });
    tenant.op('sales.intake.create', {
      source_key: 'group-b:assigned',
      source_type: 'form',
      source_label: 'Group B form',
      contact_id: assigned.id,
      interest_key: 'course',
      opportunity_title: 'Course',
      pipeline_id: pipeline.id,
      group_id: groupB.id,
    });
    const queued = tenant.op('contacts.create', { given_name: 'Queued B', owner_id: null });
    const queuedIntake = tenant.op('sales.intake.create', {
      source_key: 'group-b:queued',
      source_type: 'form',
      source_label: 'Group B queue form',
      contact_id: queued.id,
      interest_key: 'course',
      opportunity_title: 'Queued course',
      pipeline_id: pipeline.id,
      group_id: queueGroup.id,
    });

    for (const [contactId, expectedOwnerId, key] of [
      [assigned.id, sharedSeller.id, 'transfer-assigned-from-b'],
      [queued.id, null, 'transfer-queued-from-b'],
    ] as const) {
      const result = runCrmOp(
        { db: tenant.db, searchMode: tenant.mode },
        managerA,
        'sales.contacts.transfer',
        {
          transfer_key: key,
          contact_id: contactId,
          expected_owner_id: expectedOwnerId,
          new_owner_id: sellerA.id,
          group_id: groupA.id,
          reason: 'Cross-group transfer attempt',
        },
      );
      expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
    expect(tenant.op('contacts.get', { id: assigned.id }).owner_id).toBe(sharedSeller.id);
    expect(tenant.op('contacts.get', { id: queued.id }).owner_id).toBeNull();
    expect(
      tenant.db.all<{ state: string; assigned_to: string | null }>(
        `SELECT state, assigned_to FROM crm_sales_assignment_requests WHERE id = ?`,
        queuedIntake.assignment_request_id,
      ),
    ).toEqual([{ state: 'waiting', assigned_to: null }]);
  });

  it('moves all open sales work atomically, cancels pending calls and is idempotent', () => {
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
        {
          user_id: previousOwner.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        { user_id: target.id, member_role: 'seller', active: true, round_robin: true, position: 2 },
      ],
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = tenant.op('pipelines.create', { name: 'Consultation' });
    const contact = tenant.op('contacts.create', {
      given_name: 'Elena',
      owner_id: previousOwner.id,
    });
    const first = tenant.op('opportunities.create', {
      title: 'Product A',
      pipeline_id: pipeline.id,
      contact_id: contact.id,
      owner_id: previousOwner.id,
    });
    const second = tenant.op('opportunities.create', {
      title: 'Product B',
      pipeline_id: pipeline.id,
      contact_id: contact.id,
      owner_id: previousOwner.id,
    });
    const taskA = tenant.op('tasks.create', {
      title: 'Call A',
      contact_id: contact.id,
      opportunity_id: first.id,
      assigned_to: previousOwner.id,
    });
    const taskB = tenant.op('tasks.create', {
      title: 'Call B',
      contact_id: contact.id,
      opportunity_id: second.id,
      assigned_to: previousOwner.id,
    });
    const delegatedTask = tenant.op('tasks.create', {
      title: 'Delegated research',
      contact_id: contact.id,
      opportunity_id: first.id,
      assigned_to: 'sales-assistant',
    });
    const intent = tenant.op(
      'sales.calls.intent.create',
      {
        intent_key: 'transfer-call-1',
        contact_id: contact.id,
        opportunity_id: first.id,
        task_id: null,
      },
      previousOwner,
    );
    const input = {
      transfer_key: 'move-elena-1',
      contact_id: contact.id,
      expected_owner_id: previousOwner.id,
      new_owner_id: target.id,
      group_id: group.id,
      reason: 'Coverage change',
    };
    const saved = tenant.op('sales.contacts.transfer', input, manager);
    expect(saved).toMatchObject({
      moved_opportunities: 2,
      moved_tasks: 2,
      cancelled_call_intents: 1,
    });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe(target.id);
    expect(tenant.op('opportunities.get', { id: first.id }).owner_id).toBe(target.id);
    expect(tenant.op('opportunities.get', { id: second.id }).owner_id).toBe(target.id);
    expect(tenant.op('tasks.get', { id: taskA.id }).assigned_to).toBe(target.id);
    expect(tenant.op('tasks.get', { id: taskB.id }).assigned_to).toBe(target.id);
    expect(tenant.op('tasks.get', { id: delegatedTask.id }).assigned_to).toBe('sales-assistant');
    expect(tenant.op('sales.contacts.get', { id: contact.id }, target).id).toBe(contact.id);
    expect(
      runCrmOp({ db: tenant.db, searchMode: tenant.mode }, previousOwner, 'sales.contacts.get', {
        id: contact.id,
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(
      tenant.db.all<{ status: string }>(
        'SELECT status FROM crm_sales_call_intents WHERE id = ?',
        intent.id,
      )[0]?.status,
    ).toBe('cancelled');
    expect(tenant.op('sales.contacts.transfer', input, manager)).toEqual({
      ...saved,
      replayed: true,
    });
    expect(
      tenant.db.all<{ count: number }>(
        `SELECT COUNT(*) AS count FROM crm_sales_assignment_history WHERE contact_id = ? AND ended_at IS NULL`,
        contact.id,
      )[0]?.count,
    ).toBe(1);
  });

  it('hides a transfer replay after the manager or contact leaves the managed group', () => {
    const tenant = createTestTenant();
    const admin = {
      type: 'user' as const,
      id: 'workspace-owner',
      role: 'owner' as const,
      canReadSensitive: true,
    };
    const groupA = tenant.op('sales.groups.create', {
      name: 'Replay group A',
      mode: 'round_robin',
      members: [
        {
          user_id: manager.id,
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: previousOwner.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        {
          user_id: target.id,
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 2,
        },
      ],
    });
    const sellerC = { ...manager, id: 'seller-c' };
    const groupB = tenant.op('sales.groups.create', {
      name: 'Replay group B',
      mode: 'round_robin',
      members: [
        {
          user_id: sellerC.id,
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
      default_group_id: groupA.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Replay scope' });
    const firstContact = tenant.op('contacts.create', { given_name: 'Removed manager' });
    const secondContact = tenant.op('contacts.create', { given_name: 'Moved contact' });
    for (const [contact, sourceKey] of [
      [firstContact, 'replay:removed-manager'],
      [secondContact, 'replay:moved-contact'],
    ] as const) {
      tenant.op('sales.intake.create', {
        source_key: sourceKey,
        source_type: 'form',
        source_label: 'Replay test',
        contact_id: contact.id,
        interest_key: sourceKey,
        opportunity_title: 'Replay transfer',
        pipeline_id: pipeline.id,
        group_id: groupA.id,
      });
    }
    const removedManagerTransfer = {
      transfer_key: 'replay:removed-manager',
      contact_id: firstContact.id,
      expected_owner_id: previousOwner.id,
      new_owner_id: target.id,
      group_id: groupA.id,
      reason: 'Replay access check',
    };
    const movedContactTransfer = {
      ...removedManagerTransfer,
      transfer_key: 'replay:moved-contact',
      contact_id: secondContact.id,
    };
    tenant.op('sales.contacts.transfer', removedManagerTransfer, manager);
    tenant.op('sales.contacts.transfer', movedContactTransfer, manager);
    tenant.op(
      'sales.contacts.transfer',
      {
        transfer_key: 'admin:move-between-groups',
        contact_id: secondContact.id,
        expected_owner_id: target.id,
        new_owner_id: sellerC.id,
        group_id: groupB.id,
        reason: 'Admin scope change',
      },
      admin,
    );

    expect(
      runCrmOp(
        { db: tenant.db, searchMode: tenant.mode },
        manager,
        'sales.contacts.transfer',
        movedContactTransfer,
      ),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });

    tenant.op(
      'sales.groups.update',
      {
        id: groupA.id,
        version: groupA.version,
        members: [
          {
            user_id: previousOwner.id,
            member_role: 'seller',
            active: true,
            round_robin: true,
            position: 0,
          },
          {
            user_id: target.id,
            member_role: 'seller',
            active: true,
            round_robin: false,
            position: 1,
          },
        ],
      },
      admin,
    );
    expect(
      runCrmOp(
        { db: tenant.db, searchMode: tenant.mode },
        manager,
        'sales.contacts.transfer',
        removedManagerTransfer,
      ),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('rejects stale ownership and a transfer with divergent open opportunity owners', () => {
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
        { user_id: target.id, member_role: 'seller', active: true, round_robin: true, position: 1 },
      ],
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Consultation' });
    const contact = tenant.op('contacts.create', { given_name: 'Elena', owner_id: manager.id });
    const opportunity = tenant.op('opportunities.create', {
      title: 'Product A',
      pipeline_id: pipeline.id,
      contact_id: contact.id,
      owner_id: 'seller-c',
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    const input = {
      transfer_key: 'move-elena-conflict',
      contact_id: contact.id,
      expected_owner_id: manager.id,
      new_owner_id: target.id,
      group_id: group.id,
      reason: 'Coverage',
    };
    const result = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      manager,
      'sales.contacts.transfer',
      input,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe(manager.id);
    expect(tenant.op('opportunities.get', { id: opportunity.id }).owner_id).toBe('seller-c');
  });

  it('handles more than 100 selected contacts in resumable chunks and returns row conflicts', () => {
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
        {
          user_id: previousOwner.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        { user_id: target.id, member_role: 'seller', active: true, round_robin: true, position: 2 },
      ],
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    const contacts = Array.from({ length: 121 }, (_, index) =>
      tenant.op('contacts.create', { given_name: `Lead ${index}`, owner_id: previousOwner.id }),
    );
    const rows = contacts.map((contact, index) => ({
      contact_id: contact.id,
      expected_owner_id: index === 120 ? target.id : previousOwner.id,
      reason: 'Batch reallocation',
    }));
    const batchKey = 'realloc-2026-01';
    const first = tenant.op(
      'sales.contacts.transferBatch',
      {
        batch_key: batchKey,
        new_owner_id: target.id,
        group_id: group.id,
        rows: rows.slice(0, 100),
      },
      manager,
    );
    expect(first).toMatchObject({ total: 100, transferred: 100, failed: 0 });
    const replay = tenant.op(
      'sales.contacts.transferBatch',
      {
        batch_key: batchKey,
        new_owner_id: target.id,
        group_id: group.id,
        rows: rows.slice(0, 100),
      },
      manager,
    );
    expect(replay.transferred).toBe(100);
    expect(replay.data.every((row) => row.replayed)).toBe(true);
    const second = tenant.op(
      'sales.contacts.transferBatch',
      {
        batch_key: batchKey,
        new_owner_id: target.id,
        group_id: group.id,
        rows: rows.slice(100),
      },
      manager,
    );
    expect(second).toMatchObject({ total: 21, transferred: 20, failed: 1 });
    expect(second.data.at(-1)).toMatchObject({
      status: 'failed',
      code: 'conflict',
      contact_id: contacts[120]?.id,
    });
    expect(tenant.op('contacts.get', { id: contacts[0]!.id }).owner_id).toBe(target.id);
    expect(tenant.op('contacts.get', { id: contacts[120]!.id }).owner_id).toBe(previousOwner.id);
  });
});
