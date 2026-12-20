import { describe, expect, it } from 'vitest';
import { commerceWorld } from '../commerce/helpers';
import type { BookInput } from '../../src/booking/bookings';
import { nextMonday, seedBooking, SOURCE } from '../booking/helpers';

const admin = {
  type: 'user' as const,
  id: 'admin-1',
  role: 'admin' as const,
  canReadSensitive: true,
};

const seller = (id: string) => ({
  type: 'user' as const,
  id,
  role: 'sales' as const,
  canReadSensitive: false,
});

describe('sales data across contact merges', () => {
  it('requires an owner choice and moves sales history, work, email, audio and first payment', () => {
    const world = commerceWorld();
    const t = world.t;
    const sellerA = seller('seller-a');
    const sellerB = seller('seller-b');
    const group = t.op('sales.groups.create', {
      name: 'Sales',
      mode: 'round_robin',
      members: [
        {
          user_id: sellerA.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
        {
          user_id: sellerB.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    const target = t.op('contacts.update', {
      id: world.contactId,
      data: { owner_id: sellerA.id },
    });
    const source = t.op('contacts.create', {
      given_name: 'Ada',
      family_name: 'Source',
      owner_id: sellerB.id,
      emails: [{ email: 'source@example.com' }],
    });
    t.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    const pipeline = t.op('pipelines.create', { name: 'Sales pipeline' });
    const targetDeal = t.op('opportunities.create', {
      title: 'Target sale',
      pipeline_id: pipeline.id,
      contact_id: target.id,
      owner_id: sellerA.id,
    });
    const sourceDeal = t.op('opportunities.create', {
      title: 'Source sale',
      pipeline_id: pipeline.id,
      contact_id: source.id,
      owner_id: sellerB.id,
    });
    const targetTask = t.op('tasks.create', {
      title: 'Target follow-up',
      contact_id: target.id,
      opportunity_id: targetDeal.id,
      assigned_to: sellerA.id,
    });
    const sourceTask = t.op('tasks.create', {
      title: 'Source follow-up',
      contact_id: source.id,
      opportunity_id: sourceDeal.id,
      assigned_to: sellerB.id,
    });
    const callIntent = t.op(
      'sales.calls.intent.create',
      {
        intent_key: 'merge-call',
        contact_id: source.id,
        opportunity_id: sourceDeal.id,
      },
      sellerB,
    );
    const call = t.op(
      'sales.calls.record',
      {
        id: callIntent.id,
        version: callIntent.version,
        started_at: callIntent.started_at,
        outcome: 'answered',
        duration_seconds: 90,
        note: 'Keep this call history.',
      },
      sellerB,
    ).call;

    const targetOrder = t.op('orders.create', {
      contact_id: target.id,
      items: [{ product_id: world.course }],
    });
    const sourceOrder = t.op('orders.create', {
      contact_id: source.id,
      items: [{ product_id: world.course }],
    });
    t.op('payments.record', {
      orderId: targetOrder.id,
      data: {
        amount_minor: 10_000,
        method: 'cash',
        transaction_id: 'target-payment',
        paid_at: '2026-10-15T12:00:00.000Z',
      },
    });
    const sourcePayment = t.op('payments.record', {
      orderId: sourceOrder.id,
      data: {
        amount_minor: 2_000,
        method: 'cash',
        transaction_id: 'source-deposit',
        paid_at: '2026-10-14T12:00:00.000Z',
      },
    });

    const tokenHash = 'a'.repeat(64);
    t.db.run(
      `INSERT INTO crm_sales_email_aliases
        (token_hash, request_key, request_id, contact_id, reply_address, expires_at, created_at)
       VALUES (?, 'merge-email', 'request-1', ?, 'reply@example.com', ?, ?)`,
      tokenHash,
      source.id,
      t.clock.now + 86_400_000,
      t.clock.now,
    );
    t.db.run(
      `INSERT INTO crm_sales_email_replies
        (id, token_hash, contact_id, message_id, from_email, subject, body_text, received_at, created_at)
       VALUES ('reply-1', ?, ?, '<reply-1>', 'lead@example.com', 'Question', 'Email reply body', ?, ?)`,
      tokenHash,
      source.id,
      t.clock.now,
      t.clock.now,
    );
    t.db.run(
      `INSERT INTO crm_sales_email_drafts
        (id, contact_id, seller_id, subject, body_json, version, created_at, updated_at)
       VALUES ('draft-target', ?, ?, 'Target', '{"type":"doc"}', 1, 1, 10)`,
      target.id,
      sellerA.id,
    );
    t.db.run(
      `INSERT INTO crm_sales_email_drafts
        (id, contact_id, seller_id, subject, body_json, version, created_at, updated_at)
       VALUES ('draft-source', ?, ?, 'Latest source draft', '{"type":"doc"}', 4, 2, 20)`,
      source.id,
      sellerA.id,
    );
    t.db.run(
      `INSERT INTO crm_sales_recordings
        (id, call_id, contact_id, seller_id, object_key, content_type, size_bytes, sha256,
         state, expires_at, created_at, updated_at)
       VALUES ('recording-1', ?, ?, ?, 'sales-recordings/object-1', 'audio/wav', 48, ?, 'ready', ?, ?, ?)`,
      call.id,
      source.id,
      sellerB.id,
      'b'.repeat(64),
      t.clock.now + 86_400_000,
      t.clock.now,
      t.clock.now,
    );
    t.db.run(
      `INSERT INTO crm_sales_assignment_requests
        (id, source_key, source_type, source_label, contact_id, opportunity_id, group_id, state,
         received_at, created_at, updated_at)
       VALUES ('request-row', 'source-form-1', 'form', 'Demo form', ?, ?, ?, 'waiting', ?, ?, ?)`,
      source.id,
      sourceDeal.id,
      group.id,
      t.clock.now,
      t.clock.now,
      t.clock.now,
    );

    expect(() =>
      t.op('contacts.merge', { targetId: target.id, sourceIds: [source.id] }, admin),
    ).toThrow(/different sales owners/);
    expect(t.op('contacts.get', { id: source.id }).deleted_at).toBeNull();

    t.op(
      'contacts.merge',
      {
        targetId: target.id,
        sourceIds: [source.id],
        salesOwnerId: sellerA.id,
      },
      admin,
    );

    expect(t.op('contacts.get', { id: target.id }).owner_id).toBe(sellerA.id);
    expect(
      t.db.all<{ owner_id: string }>(
        `SELECT owner_id FROM crm_opportunities WHERE id IN (?, ?) ORDER BY id`,
        targetDeal.id,
        sourceDeal.id,
      ),
    ).toEqual([{ owner_id: sellerA.id }, { owner_id: sellerA.id }]);
    expect(
      t.db.all<{ id: string; assigned_to: string | null }>(
        `SELECT id, assigned_to FROM crm_tasks WHERE id IN (?, ?) ORDER BY id`,
        targetTask.id,
        sourceTask.id,
      ),
    ).toEqual([
      { id: targetTask.id, assigned_to: sellerA.id },
      { id: sourceTask.id, assigned_to: sellerA.id },
    ]);
    expect(
      t.db.all<{ contact_id: string; note: string }>(
        `SELECT contact_id, note FROM crm_sales_calls WHERE id = ?`,
        call.id,
      ),
    ).toEqual([{ contact_id: target.id, note: 'Keep this call history.' }]);
    expect(
      t.db.all<{ contact_id: string; object_key: string }>(
        `SELECT contact_id, object_key FROM crm_sales_recordings WHERE id = 'recording-1'`,
      ),
    ).toEqual([{ contact_id: target.id, object_key: 'sales-recordings/object-1' }]);
    expect(
      t.db.all<{ contact_id: string; body_text: string }>(
        `SELECT contact_id, body_text FROM crm_sales_email_replies WHERE id = 'reply-1'`,
      ),
    ).toEqual([{ contact_id: target.id, body_text: 'Email reply body' }]);
    expect(
      t.db.all<{ subject: string; version: number }>(
        `SELECT subject, version FROM crm_sales_email_drafts WHERE contact_id = ? AND seller_id = ?`,
        target.id,
        sellerA.id,
      ),
    ).toEqual([{ subject: 'Latest source draft', version: 4 }]);
    expect(
      t.db.all<{ state: string; assigned_to: string | null }>(
        `SELECT state, assigned_to FROM crm_sales_assignment_requests WHERE id = 'request-row'`,
      ),
    ).toEqual([{ state: 'assigned', assigned_to: sellerA.id }]);
    expect(
      t.db.all<{ contact_id: string; payment_id: string; amount_minor: number }>(
        `SELECT contact_id, payment_id, amount_minor FROM crm_sales_first_payments`,
      ),
    ).toEqual([{ contact_id: target.id, payment_id: sourcePayment.id, amount_minor: 2_000 }]);
    expect(
      t.db.all<{ contact_id: string }>(
        `SELECT contact_id FROM crm_orders WHERE id = ?`,
        sourceOrder.id,
      ),
    ).toEqual([{ contact_id: target.id }]);
    expect(
      t.db.all<{ contact_id: string }>(
        `SELECT contact_id FROM crm_payments WHERE order_id = ? ORDER BY created_at LIMIT 1`,
        sourceOrder.id,
      ),
    ).toEqual([{ contact_id: target.id }]);
    expect(
      t.db.all<{ user_id: string; active: number }>(
        `SELECT user_id, CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END AS active
         FROM crm_sales_assignment_history WHERE contact_id = ? AND ended_at IS NULL`,
        target.id,
      ),
    ).toEqual([{ user_id: sellerA.id, active: 1 }]);
  });

  it('keeps delegated and booking-host tasks with their assignees when contacts merge', () => {
    const world = commerceWorld();
    const t = world.t;
    const sellerA = seller('seller-a');
    const sellerB = seller('seller-b');
    const group = t.op('sales.groups.create', {
      name: 'Booking merge sales',
      mode: 'round_robin',
      members: [
        {
          user_id: sellerA.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 0,
        },
        {
          user_id: sellerB.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
        },
      ],
    });
    t.op('contacts.update', { id: world.contactId, data: { owner_id: sellerA.id } });
    const source = t.op('contacts.update', {
      id: world.otherContactId,
      data: { owner_id: sellerB.id, emails: [{ email: 'source@example.com' }] },
    });
    t.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
    t.op('pipelines.create', { name: 'Booking merge pipeline' });
    const delegated = t.op('tasks.create', {
      title: 'Delegated follow-up',
      contact_id: source.id,
      assigned_to: 'sales-assistant',
    });
    const { eventType } = seedBooking(t);
    const start = nextMonday(t.clock.now, 9);
    const input: BookInput = {
      eventTypeId: eventType.id,
      start,
      timeZone: 'Europe/Rome',
      locale: 'it',
      invitee: {
        given_name: 'Grace',
        family_name: 'Hopper',
        email: 'source@example.com',
        phone: '',
      },
      answers: { topic: 'Sales' },
      source: SOURCE,
      visitorId: null,
      manageTokenHash: `merge-booking-${String(start)}`,
      externalBusy: {},
      channel: 'staff',
    };
    const booked = t.op('booking.book', input);
    expect(booked.booking.contact_id).toBe(source.id);
    const hostTaskId = t.db.all<{ task_id: string }>(
      `SELECT task_id FROM crm_sales_booking_tasks WHERE booking_id = ?`,
      booked.booking.id,
    )[0]?.task_id;
    expect(hostTaskId).toBeTruthy();
    expect(t.op('tasks.get', { id: hostTaskId ?? '' }).assigned_to).toBe(
      booked.booking.host_user_id,
    );

    t.op(
      'contacts.merge',
      { targetId: world.contactId, sourceIds: [source.id], salesOwnerId: sellerA.id },
      admin,
    );

    expect(t.op('tasks.get', { id: delegated.id }).assigned_to).toBe('sales-assistant');
    expect(t.op('tasks.get', { id: hostTaskId ?? '' })).toMatchObject({
      contact_id: world.contactId,
      assigned_to: booked.booking.host_user_id,
    });
  });

  it('canonicalizes first-payment rows while the sales workspace is disabled', () => {
    const world = commerceWorld();
    const t = world.t;
    const targetOrder = t.op('orders.create', {
      contact_id: world.contactId,
      items: [{ product_id: world.course }],
    });
    const sourceOrder = t.op('orders.create', {
      contact_id: world.otherContactId,
      items: [{ product_id: world.course }],
    });
    t.op('payments.record', {
      orderId: targetOrder.id,
      data: {
        amount_minor: 10_000,
        method: 'cash',
        transaction_id: 'merge-disabled-target-payment',
        paid_at: '2026-10-15T12:00:00.000Z',
      },
    });
    const sourcePayment = t.op('payments.record', {
      orderId: sourceOrder.id,
      data: {
        amount_minor: 2_000,
        method: 'cash',
        transaction_id: 'merge-disabled-source-deposit',
        paid_at: '2026-10-14T12:00:00.000Z',
      },
    });

    t.op('contacts.merge', { targetId: world.contactId, sourceIds: [world.otherContactId] }, admin);

    expect(
      t.db.all<{ contact_id: string; payment_id: string }>(
        `SELECT contact_id, payment_id FROM crm_sales_first_payments ORDER BY contact_id`,
      ),
    ).toEqual([{ contact_id: world.contactId, payment_id: sourcePayment.id }]);
  });
});
