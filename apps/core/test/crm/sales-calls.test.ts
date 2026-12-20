import { describe, expect, it } from 'vitest';
import { recordSalesCallSchema } from '@amable/api-types';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from './helpers';

const seller = {
  type: 'user' as const,
  id: 'seller-a',
  role: 'sales' as const,
  canReadSensitive: false,
};

function prepare() {
  const tenant = createTestTenant();
  const group = tenant.op('sales.groups.create', {
    name: 'Chiamate',
    mode: 'queue',
    members: [
      {
        user_id: 'sales-manager',
        member_role: 'manager',
        active: true,
        round_robin: false,
        position: 0,
      },
      {
        user_id: seller.id,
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
  });
  tenant.op('sales.settings.update', {
    version: 0,
    enabled: true,
    default_group_id: group.id,
  });
  const pipeline = tenant.op('pipelines.create', { name: 'Chiamate' });
  const contact = tenant.op('contacts.create', {
    given_name: 'Ada',
    owner_id: seller.id,
    phones: [{ number: '+393331234567' }],
  });
  const opportunity = tenant.op('opportunities.create', {
    title: 'Consulenza',
    pipeline_id: pipeline.id,
    contact_id: contact.id,
    owner_id: seller.id,
  });
  const task = tenant.op('tasks.create', {
    title: 'Prima chiamata',
    type: 'call',
    assigned_to: seller.id,
    contact_id: contact.id,
    opportunity_id: opportunity.id,
  });
  return { tenant, group, contact, opportunity, task };
}

describe('sales call outcomes', () => {
  it('records a declared no-answer outcome once, completes its call task and creates the edited follow-up', () => {
    const { tenant, contact, opportunity, task } = prepare();
    const intent = tenant.op(
      'sales.calls.intent.create',
      {
        intent_key: 'phone:attempt-1',
        contact_id: contact.id,
        opportunity_id: opportunity.id,
        task_id: task.id,
      },
      seller,
    );
    const replayIntent = tenant.op(
      'sales.calls.intent.create',
      {
        intent_key: 'phone:attempt-1',
        contact_id: contact.id,
        opportunity_id: opportunity.id,
        task_id: task.id,
      },
      seller,
    );
    expect(replayIntent).toEqual(intent);

    const input = {
      id: intent.id,
      version: intent.version,
      started_at: intent.started_at,
      outcome: 'no_answer' as const,
      duration_seconds: null,
      note: 'Richiamare domani',
      next_task: {
        title: 'Richiamare il giorno successivo',
        due_at: '2026-10-16T09:00:00.000Z',
        type: 'call' as const,
      },
    };
    const saved = tenant.op('sales.calls.record', input, seller);
    expect(saved).toMatchObject({
      replayed: false,
      call: {
        contact_id: contact.id,
        opportunity_id: opportunity.id,
        task_id: task.id,
        seller_id: seller.id,
        outcome: 'no_answer',
        duration_seconds: null,
        note: 'Richiamare domani',
      },
      completed_task_id: task.id,
    });
    expect(saved.next_task_id).toBeTruthy();
    expect(tenant.op('tasks.get', { id: task.id }).status).toBe('completed');
    expect(
      tenant
        .op('tasks.list', { limit: 50, contact_id: contact.id })
        .data.filter((item: { status: string }) => item.status === 'open'),
    ).toEqual([
      expect.objectContaining({ id: saved.next_task_id, title: 'Richiamare il giorno successivo' }),
    ]);
    expect(tenant.op('opportunities.get', { id: opportunity.id }).next_action).toBe(
      'Richiamare il giorno successivo',
    );

    const replay = tenant.op('sales.calls.record', input, seller);
    expect(replay).toEqual({ ...saved, replayed: true });
    expect(
      tenant.op('sales.calls.list', { contact_id: contact.id, limit: 50 }, seller).data,
    ).toEqual([expect.objectContaining({ id: saved.call.id, outcome: 'no_answer' })]);
    const conflict = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      seller,
      'sales.calls.record',
      { ...input, outcome: 'answered' },
    );
    expect(conflict).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('keeps unknown conversation duration null and rejects technical outcomes with duration', () => {
    const valid = recordSalesCallSchema.safeParse({
      version: 1,
      started_at: '2026-10-15T12:00:00.000Z',
      outcome: 'answered',
      duration_seconds: null,
    });
    expect(valid.success).toBe(true);
    const invalid = recordSalesCallSchema.safeParse({
      version: 1,
      started_at: '2026-10-15T12:00:00.000Z',
      outcome: 'voicemail',
      duration_seconds: 30,
    });
    expect(invalid.success).toBe(false);
  });

  it('does not count a discarded intention or reveal calls after ownership changes', () => {
    const { tenant, group, contact } = prepare();
    const intent = tenant.op(
      'sales.calls.intent.create',
      { intent_key: 'phone:discarded', contact_id: contact.id },
      seller,
    );
    tenant.op('sales.calls.intent.cancel', { id: intent.id, version: intent.version }, seller);
    expect(
      tenant.op('sales.calls.list', { contact_id: contact.id, limit: 50 }, seller).data,
    ).toEqual([]);
    tenant.op(
      'sales.contacts.transfer',
      {
        transfer_key: 'transfer-call-contact',
        contact_id: contact.id,
        expected_owner_id: seller.id,
        new_owner_id: 'seller-b',
        group_id: group.id,
        reason: 'Coverage change',
      },
      {
        type: 'user',
        id: 'sales-manager',
        role: 'sales',
        canReadSensitive: false,
      },
    );
    const hidden = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      seller,
      'sales.calls.list',
      { contact_id: contact.id, limit: 50 },
    );
    expect(hidden).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});
