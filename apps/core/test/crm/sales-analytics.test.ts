import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant, USER_ACTOR } from './helpers';

describe('sales analytics', () => {
  it('reconstructs the documented 120-attempt weekly cohort with distinct denominators', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    const contacts = Array.from({ length: 60 }, (_, index) =>
      tenant.op('contacts.create', { given_name: `Lead ${index}`, owner_id: 'seller-a' }),
    );
    const start = Date.UTC(2026, 10, 2, 9);
    for (let index = 0; index < 120; index += 1) {
      const contact = contacts[index % contacts.length]!;
      const intentId = `intent-${index}`;
      const callId = `call-${index}`;
      const startedAt = start + index * 60 * 60_000;
      const answered = index < 68;
      const duration = index < 64 ? 375 : null;
      tenant.db.run(
        `INSERT INTO crm_sales_call_intents
          (id, intent_key, contact_id, seller_id, started_at, status, version, created_at, updated_at)
         VALUES (?, ?, ?, 'seller-a', ?, 'recorded', 2, ?, ?)`,
        intentId,
        `weekly-${index}`,
        contact.id,
        startedAt,
        startedAt,
        startedAt,
      );
      tenant.db.run(
        `INSERT INTO crm_sales_calls
          (id, intent_id, contact_id, seller_id, started_at, recorded_at, outcome, duration_seconds, version, created_at)
         VALUES (?, ?, ?, 'seller-a', ?, ?, ?, ?, 1, ?)`,
        callId,
        intentId,
        contact.id,
        startedAt,
        startedAt,
        answered ? 'answered' : 'no_answer',
        duration,
        startedAt,
      );
    }
    const productId = tenant.op('products.create', {
      name: 'Course',
      price_minor: 20_000,
      currency: 'EUR',
    }).id;
    for (let index = 0; index < 12; index += 1) {
      const order = tenant.op('orders.create', {
        contact_id: contacts[index]!.id,
        items: [{ product_id: productId }],
      });
      tenant.op('payments.record', {
        orderId: order.id,
        data: {
          amount_minor: 2_000,
          method: 'cash',
          transaction_id: `weekly-payment-${index}`,
          paid_at: '2026-11-20T12:00:00.000Z',
        },
      });
    }
    tenant.clock.now = Date.UTC(2026, 11, 14);
    const result = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode, now: () => tenant.clock.now },
      USER_ACTOR,
      'sales.analytics',
      {
        from: '2026-11-02T00:00:00.000Z',
        to: '2026-11-09T00:00:00.000Z',
        cohort_days: 30,
      },
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        activity: {
          attempts: 120,
          answered: 68,
          durations: 64,
          duration_seconds_total: 24_000,
          duration_seconds_average: 375,
        },
        conversion: {
          cohort_days: 30,
          contacts: 60,
          converted: 12,
          conversion_rate: 0.2,
          mature_contacts: 60,
          mature_converted: 12,
          mature_conversion_rate: 0.2,
        },
      },
    });
  });

  it('reports assignment-to-first-call and lead-to-first-payment time separately', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Latency team',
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
    const pipeline = tenant.op('pipelines.create', { name: 'Consultation' });
    tenant.clock.now = Date.UTC(2026, 0, 5, 15);
    const contact = tenant.op('contacts.create', { given_name: 'Elena' });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'lead:elena:consultation',
      source_type: 'form',
      source_label: 'Consultation request',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'consultation',
      opportunity_title: 'Consultation',
    });

    tenant.clock.now = Date.UTC(2026, 0, 5, 16);
    const intent = tenant.op(
      'sales.calls.intent.create',
      {
        intent_key: 'elena-first-call',
        contact_id: contact.id,
        opportunity_id: intake.opportunity_id,
        task_id: intake.task_id,
      },
      {
        type: 'user',
        id: 'seller-a',
        role: 'sales',
        canReadSensitive: false,
      },
    );
    tenant.op(
      'sales.calls.record',
      {
        id: intent.id,
        version: intent.version,
        started_at: intent.started_at,
        outcome: 'answered',
        duration_seconds: 300,
      },
      {
        type: 'user',
        id: 'seller-a',
        role: 'sales',
        canReadSensitive: false,
      },
    );

    const productId = tenant.op('products.create', {
      name: 'Consultation',
      price_minor: 10_000,
      currency: 'EUR',
    }).id;
    const order = tenant.op('orders.create', {
      contact_id: contact.id,
      items: [{ product_id: productId }],
    });
    tenant.op('payments.record', {
      orderId: order.id,
      data: {
        amount_minor: 2_000,
        method: 'cash',
        transaction_id: 'elena-deposit',
        paid_at: '2026-01-07T15:00:00.000Z',
      },
    });
    tenant.clock.now = Date.UTC(2026, 0, 8);

    const result = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode, now: () => tenant.clock.now },
      USER_ACTOR,
      'sales.analytics',
      {
        from: '2026-01-05T00:00:00.000Z',
        to: '2026-01-08T00:00:00.000Z',
        cohort_days: 7,
      },
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        activity: {
          first_call_after_assignment: { count: 1, average_seconds: 3_600 },
        },
        conversion: {
          new_customers: 1,
          lead_to_customer: {
            measured: 1,
            origin_missing: 0,
            average_seconds: 172_800,
          },
        },
      },
    });
  });

  it('paginates call details and hides contacts outside the caller current sales scope', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Report team',
      mode: 'round_robin',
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
    });
    tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const own = tenant.op('contacts.create', { given_name: 'Own Lead', owner_id: 'seller-a' });
    const teammate = tenant.op('contacts.create', {
      given_name: 'Team Lead',
      owner_id: 'seller-b',
    });
    const unassigned = tenant.op('contacts.create', { given_name: 'Unassigned Lead' });
    const deleted = tenant.op('contacts.create', {
      given_name: 'Erased Lead',
      owner_id: 'seller-b',
    });
    tenant.op('contacts.delete', { id: deleted.id });
    const start = Date.UTC(2026, 10, 4, 12);
    const addCall = (
      id: string,
      contactId: string,
      sellerId: string,
      outcome: string,
      at: number,
    ) => {
      tenant.db.run(
        `INSERT INTO crm_sales_call_intents
          (id, intent_key, contact_id, seller_id, started_at, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'recorded', 2, ?, ?)`,
        `intent-${id}`,
        id,
        contactId,
        sellerId,
        at,
        at,
        at,
      );
      tenant.db.run(
        `INSERT INTO crm_sales_calls
          (id, intent_id, contact_id, seller_id, group_id, started_at, recorded_at, outcome, duration_seconds, version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 60, 1, ?)`,
        id,
        `intent-${id}`,
        contactId,
        sellerId,
        group.id,
        at,
        at,
        outcome,
        at,
      );
    };
    addCall('own-call', own.id, 'seller-a', 'answered', start);
    addCall('team-call', teammate.id, 'seller-b', 'no_answer', start + 1_000);
    addCall('unassigned-call', unassigned.id, 'seller-a', 'answered', start + 2_000);
    addCall('deleted-call', deleted.id, 'seller-b', 'answered', start + 3_000);

    const manager = {
      type: 'user' as const,
      id: 'manager-1',
      role: 'sales' as const,
      canReadSensitive: false,
    };
    const report = tenant.op(
      'sales.analytics.calls',
      {
        from: '2026-11-04T00:00:00.000Z',
        to: '2026-11-05T00:00:00.000Z',
        page: 1,
        per_page: 1,
        group_id: group.id,
      },
      manager,
    );
    const second = tenant.op(
      'sales.analytics.calls',
      {
        from: '2026-11-04T00:00:00.000Z',
        to: '2026-11-05T00:00:00.000Z',
        page: 2,
        per_page: 1,
        group_id: group.id,
      },
      manager,
    );
    expect(report.total).toBe(2);
    expect(report.data[0]).toMatchObject({ id: 'team-call', contact_name: 'Team Lead' });
    expect(second.data[0]).toMatchObject({ id: 'own-call', contact_name: 'Own Lead' });

    const scoped = tenant.op(
      'sales.analytics.calls',
      {
        from: '2026-11-04T00:00:00.000Z',
        to: '2026-11-05T00:00:00.000Z',
        page: 1,
        per_page: 10,
      },
      {
        type: 'user',
        id: 'seller-a',
        role: 'sales',
        canReadSensitive: false,
      },
    );
    expect(scoped.data.map((row) => row.id)).toEqual(['own-call']);
    expect(scoped.total).toBe(1);
  });

  it('scopes manager activity and wins to the sales group recorded at event time', () => {
    const tenant = createTestTenant();
    const managerGroup = tenant.op('sales.groups.create', {
      name: 'Manager group',
      mode: 'manual',
      members: [
        {
          user_id: 'manager-1',
          member_role: 'manager',
          active: true,
          round_robin: false,
          position: 0,
        },
        {
          user_id: 'shared-seller',
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 1,
        },
      ],
    });
    const otherGroup = tenant.op('sales.groups.create', {
      name: 'Other group',
      mode: 'manual',
      members: [
        {
          user_id: 'shared-seller',
          member_role: 'seller',
          active: true,
          round_robin: false,
          position: 0,
        },
      ],
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: managerGroup.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Group attribution' });
    tenant.clock.now = Date.UTC(2026, 11, 10, 12);
    const contact = tenant.op('contacts.create', { given_name: 'Other group lead' });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'other-group-lead',
      source_type: 'form',
      source_label: 'Lead',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      group_id: otherGroup.id,
      assignee_id: 'shared-seller',
      interest_key: 'course',
      opportunity_title: 'Course',
    });
    const seller = {
      type: 'user' as const,
      id: 'shared-seller',
      role: 'sales' as const,
      canReadSensitive: false,
    };
    const intent = tenant.op(
      'sales.calls.intent.create',
      {
        intent_key: 'other-group-call',
        contact_id: contact.id,
        opportunity_id: intake.opportunity_id,
        task_id: intake.task_id,
      },
      seller,
    );
    tenant.op(
      'sales.calls.record',
      {
        id: intent.id,
        version: intent.version,
        started_at: intent.started_at,
        outcome: 'answered',
        duration_seconds: 90,
      },
      seller,
    );
    const won = pipeline.stages.find(({ kind }) => kind === 'won');
    expect(won).toBeDefined();
    tenant.op('opportunities.update', {
      id: intake.opportunity_id,
      data: { stage_id: won!.id },
    });
    tenant.clock.now = Date.UTC(2026, 11, 10, 13);
    const from = '2026-12-10T11:00:00.000Z';
    const to = '2026-12-10T14:00:00.000Z';

    const managerReport = tenant.op(
      'sales.analytics',
      { from, to, cohort_days: 30 },
      {
        type: 'user',
        id: 'manager-1',
        role: 'sales',
        canReadSensitive: false,
      },
    );
    const groupReport = tenant.op('sales.analytics', {
      from,
      to,
      cohort_days: 30,
      group_id: otherGroup.id,
    });

    expect(managerReport.activity.attempts).toBe(0);
    expect(managerReport.won_opportunities).toBe(0);
    expect(groupReport.activity.attempts).toBe(1);
    expect(groupReport.won_opportunities).toBe(1);
    expect(
      tenant.op(
        'sales.analytics.calls',
        { from, to, page: 1, per_page: 25 },
        {
          type: 'user',
          id: 'manager-1',
          role: 'sales',
          canReadSensitive: false,
        },
      ).total,
    ).toBe(0);
    expect(
      tenant.op(
        'sales.analytics.calls',
        { from, to, page: 1, per_page: 25, group_id: otherGroup.id },
        USER_ACTOR,
      ).total,
    ).toBe(1);
  });

  it('returns an exact middle page across 100,000 synthetic contacts and calls', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    tenant.db.transaction(() => {
      tenant.db.run(
        `WITH RECURSIVE sequence(n) AS (
           SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 100000
         )
         INSERT INTO crm_contacts (id, given_name, owner_id, created_at, updated_at)
         SELECT 'lead-' || printf('%06d', n), 'Lead ' || n, 'seller-a', n, n FROM sequence`,
      );
      tenant.db.run(
        `WITH RECURSIVE sequence(n) AS (
           SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 100000
         )
         INSERT INTO crm_sales_call_intents
           (id, intent_key, contact_id, seller_id, started_at, status, version, created_at, updated_at)
         SELECT 'intent-' || printf('%06d', n), 'large-' || n, 'lead-' || printf('%06d', n),
                'seller-a', n, 'recorded', 2, n, n FROM sequence`,
      );
      tenant.db.run(
        `WITH RECURSIVE sequence(n) AS (
           SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 100000
         )
         INSERT INTO crm_sales_calls
           (id, intent_id, contact_id, seller_id, started_at, recorded_at, outcome, created_at)
         SELECT 'call-' || printf('%06d', n), 'intent-' || printf('%06d', n),
                'lead-' || printf('%06d', n), 'seller-a', n, n, 'answered', n FROM sequence`,
      );
    });

    const page = tenant.op('sales.analytics.calls', {
      from: '1970-01-01T00:00:00.000Z',
      to: '1970-01-02T00:00:00.000Z',
      page: 500,
      per_page: 200,
      seller_id: 'seller-a',
    });

    expect(page.total).toBe(100_000);
    expect(page.data).toHaveLength(200);
    expect(page.data[0]).toMatchObject({ id: 'call-000200', contact_name: 'Lead 200' });
    expect(page.data.at(-1)).toMatchObject({ id: 'call-000001', contact_name: 'Lead 1' });
  });
});
