import { describe, expect, it } from 'vitest';
import { commerceWorld } from '../commerce/helpers';

const user = (id: string, role: 'sales' | 'admin' = 'sales') => ({
  type: 'user' as const,
  id,
  role,
  canReadSensitive: role === 'admin',
});

describe('sales flow from intake to customer report', () => {
  it('keeps one owner across products, creates a follow-up, and counts the first payment once', () => {
    const world = commerceWorld();
    const t = world.t;
    const manager = user('sales-manager');
    const workspaceAdmin = user('workspace-admin', 'admin');
    const sellerA = user('seller-a');
    const sellerB = user('seller-b');
    const group = t.op('sales.groups.create', {
      name: 'Lead response',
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
          user_id: sellerA.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
        {
          user_id: sellerB.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 2,
        },
      ],
    });
    t.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = t.op('pipelines.create', { name: 'Consulenza' });
    t.op(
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
            task_title: 'Secondo tentativo',
            task_type: 'call',
            delay_minutes: 60,
          },
        ],
      },
      workspaceAdmin,
    );
    const contact = t.op('contacts.create', {
      given_name: 'Elena',
      family_name: 'Riva',
      owner_id: null,
      emails: [{ email: 'elena@example.test' }],
    });
    const first = t.op('sales.intake.create', {
      source_key: 'form:elena:service-a',
      source_type: 'form',
      source_label: 'Richiesta servizio A',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'service-a',
      opportunity_title: 'Servizio A',
    });
    expect(first).toMatchObject({ state: 'assigned', assigned_to: sellerA.id, existing: false });
    expect(first.task_id).not.toBeNull();
    expect(t.op('contacts.get', { id: contact.id }).owner_id).toBe(sellerA.id);

    const intent = t.op(
      'sales.calls.intent.create',
      {
        intent_key: 'elena-first-attempt',
        contact_id: contact.id,
        opportunity_id: first.opportunity_id,
        task_id: first.task_id ?? undefined,
      },
      sellerA,
    );
    const call = t.op(
      'sales.calls.record',
      {
        id: intent.id,
        version: intent.version,
        started_at: intent.started_at,
        outcome: 'no_answer',
      },
      sellerA,
    );
    expect(call.next_task_id).not.toBeNull();
    expect(t.op('tasks.get', { id: first.task_id! }).status).toBe('completed');
    expect(t.op('tasks.get', { id: call.next_task_id! })).toMatchObject({
      title: 'Secondo tentativo',
      assigned_to: sellerA.id,
      contact_id: contact.id,
    });

    const order = t.op('orders.create', {
      contact_id: contact.id,
      items: [{ product_id: world.course }],
    });
    const deposit = t.op('payments.record', {
      orderId: order.id,
      data: {
        amount_minor: 2_000,
        method: 'cash',
        transaction_id: 'elena-deposit',
        paid_at: '2026-10-15T14:00:00.000Z',
      },
    });
    t.clock.now = Date.UTC(2026, 9, 15, 14, 30);
    t.op('payments.record', {
      orderId: order.id,
      data: {
        amount_minor: order.balance_minor - 2_000,
        method: 'cash',
        transaction_id: 'elena-balance',
      },
    });

    const secondProduct = t.op('sales.intake.create', {
      source_key: 'form:elena:service-b',
      source_type: 'form',
      source_label: 'Richiesta servizio B',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'service-b',
      opportunity_title: 'Servizio B',
    });
    expect(secondProduct.assigned_to).toBe(sellerA.id);
    expect(secondProduct.opportunity_id).not.toBe(first.opportunity_id);
    expect(t.op('contacts.get', { id: contact.id }).owner_id).toBe(sellerA.id);

    t.clock.now = Date.UTC(2026, 9, 15, 15);
    const summary = t.op('sales.analytics', {
      from: '2026-10-15T00:00:00.000Z',
      to: '2026-10-16T00:00:00.000Z',
      cohort_days: 7,
      seller_id: sellerA.id,
      group_id: group.id,
    });
    expect(summary).toMatchObject({
      activity: { attempts: 1, answered: 0, response_rate: 0 },
      conversion: { contacts: 1, converted: 1, conversion_rate: 1 },
    });
    expect(
      t.db.all<{ payment_id: string; amount_minor: number }>(
        `SELECT payment_id, amount_minor FROM crm_sales_first_payments WHERE contact_id = ?`,
        contact.id,
      ),
    ).toEqual([{ payment_id: deposit.id, amount_minor: 2_000 }]);
    expect(
      t.op('sales.analytics.calls', {
        from: '2026-10-15T00:00:00.000Z',
        to: '2026-10-16T00:00:00.000Z',
        page: 1,
        per_page: 25,
        seller_id: sellerA.id,
        group_id: group.id,
      }),
    ).toMatchObject({
      total: 1,
      data: [{ id: call.call.id, contact_name: 'Elena Riva', outcome: 'no_answer' }],
    });

    expect(() => t.op('sales.contacts.get', { id: contact.id }, sellerB)).toThrow(/not_found/);
  });
});
