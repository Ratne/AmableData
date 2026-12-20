import { describe, expect, it } from 'vitest';
import { tenantMigrations } from '@amable/db';
import { commerceWorld } from '../commerce/helpers';

describe('sales first-payment conversion', () => {
  it('converts on the first successful deposit once and keeps conversion after a refund', () => {
    const world = commerceWorld();
    const sellerId = 'seller-a';
    world.t.op('contacts.update', {
      id: world.contactId,
      data: { owner_id: sellerId },
    });
    world.t.op('sales.settings.update', { version: 0, enabled: true });
    const order = world.t.op('orders.create', {
      contact_id: world.contactId,
      items: [{ product_id: world.course }],
    });
    world.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 2_000, method: 'cash', status: 'failed' },
    });
    expect(world.t.db.all('SELECT contact_id FROM crm_sales_first_payments')).toEqual([]);

    const deposit = world.t.op('payments.record', {
      orderId: order.id,
      data: {
        amount_minor: 2_000,
        method: 'cash',
        transaction_id: 'deposit-001',
        paid_at: '2026-10-15T12:00:00.000Z',
      },
    });
    const first = world.t.db.all<{
      contact_id: string;
      payment_id: string;
      amount_minor: number;
      seller_id: string | null;
      paid_at: number;
    }>(
      'SELECT contact_id, payment_id, amount_minor, seller_id, paid_at FROM crm_sales_first_payments',
    )[0];
    expect(first).toMatchObject({
      contact_id: world.contactId,
      payment_id: deposit.id,
      amount_minor: 2_000,
      seller_id: sellerId,
      paid_at: Date.parse('2026-10-15T12:00:00.000Z'),
    });
    world.t.op('payments.record', {
      orderId: order.id,
      data: {
        amount_minor: 2_000,
        method: 'cash',
        transaction_id: 'deposit-001',
        paid_at: '2026-10-15T12:00:00.000Z',
      },
    });
    world.t.op('payments.record', {
      orderId: order.id,
      data: {
        amount_minor: order.balance_minor - 2_000,
        method: 'cash',
        transaction_id: 'balance-001',
      },
    });
    world.t.op('refunds.record', {
      orderId: order.id,
      data: {
        payment_id: deposit.id,
        amount_minor: 500,
        reason: 'Partial refund',
        transaction_id: 'refund-001',
      },
    });
    expect(
      world.t.db.all<{ count: number }>(
        `SELECT COUNT(*) AS count FROM crm_sales_first_payments WHERE contact_id = ?`,
        world.contactId,
      )[0]?.count,
    ).toBe(1);
    expect(
      world.t.db.all<{ amount_minor: number }>(
        `SELECT amount_minor FROM crm_sales_first_payments WHERE contact_id = ?`,
        world.contactId,
      )[0]?.amount_minor,
    ).toBe(2_000);
    expect(
      world.t.db.all<{ count: number }>(
        `SELECT COUNT(*) AS count FROM crm_outbox WHERE type = 'sales.customer.converted'`,
      )[0]?.count,
    ).toBe(1);
  });

  it('backfills historical payments before a later payment can become first', () => {
    const world = commerceWorld();
    const order = world.t.op('orders.create', {
      contact_id: world.contactId,
      items: [{ product_id: world.course }],
    });
    const first = world.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 1_000, method: 'cash', paid_at: '2026-10-10T12:00:00.000Z' },
    });
    const second = world.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 1_000, method: 'cash', paid_at: '2026-10-11T12:00:00.000Z' },
    });
    world.t.db.raw.exec('DELETE FROM crm_sales_first_payments');
    const backfill = tenantMigrations.find(({ id }) => id === 63);
    expect(backfill).toBeDefined();
    world.t.db.raw.exec(backfill!.statements[0]!);
    world.t.op('payments.record', {
      orderId: order.id,
      data: { amount_minor: 1_000, method: 'cash', paid_at: '2026-10-12T12:00:00.000Z' },
    });

    expect(
      world.t.db.all<{ payment_id: string; paid_at: number }>(
        'SELECT payment_id, paid_at FROM crm_sales_first_payments WHERE contact_id = ?',
        world.contactId,
      ),
    ).toEqual([{ payment_id: first.id, paid_at: Date.parse('2026-10-10T12:00:00.000Z') }]);
    expect(second.id).not.toBe(first.id);
  });
});
