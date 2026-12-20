import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from './helpers';

const seller = {
  type: 'user' as const,
  id: 'timeline-seller',
  role: 'sales' as const,
  canReadSensitive: false,
};

function prepare() {
  const tenant = createTestTenant();
  const group = tenant.op('sales.groups.create', {
    name: 'Timeline',
    mode: 'queue',
    members: [
      {
        user_id: seller.id,
        member_role: 'seller',
        active: true,
        round_robin: true,
        position: 0,
      },
    ],
  });
  tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
  const contact = tenant.op('contacts.create', { given_name: 'Ada', owner_id: seller.id });
  return { tenant, contact };
}

describe('sales contact timeline', () => {
  it('merges notes and activity with stable keyset pagination and keeps note bodies scoped', () => {
    const { tenant, contact } = prepare();
    const first = tenant.op(
      'sales.contacts.note.create',
      {
        contact_id: contact.id,
        title: 'Prima chiamata',
        body_text: 'Richiamare lunedì.',
      },
      seller,
    );
    const second = tenant.op(
      'sales.contacts.note.create',
      {
        contact_id: contact.id,
        body_text: 'Ha chiesto la brochure.',
      },
      seller,
    );
    tenant.db.run('UPDATE crm_notes SET created_at = 100 WHERE id IN (?, ?)', first.id, second.id);
    tenant.db.run(
      `UPDATE crm_activities SET occurred_at = 1 WHERE contact_id = ? AND type NOT LIKE 'note.%'`,
      contact.id,
    );

    const page = tenant.op('sales.contacts.timeline', { contact_id: contact.id, limit: 1 }, seller);
    expect(page.data).toHaveLength(1);
    expect(page.data[0]?.kind).toBe('note');
    expect(page.data[0]?.body_text).toMatch(/Richiamare|brochure/);
    expect(page.next_cursor).not.toBeNull();
    const next = tenant.op(
      'sales.contacts.timeline',
      {
        contact_id: contact.id,
        limit: 1,
        cursor: page.next_cursor!,
      },
      seller,
    );
    expect(next.data).toHaveLength(1);
    expect(next.data[0]?.id).not.toBe(page.data[0]?.id);
    const last = tenant.op(
      'sales.contacts.timeline',
      {
        contact_id: contact.id,
        limit: 1,
        cursor: next.next_cursor!,
      },
      seller,
    );
    expect(last.data[0]?.kind).toBe('activity');
    const all = tenant.op('sales.contacts.timeline', { contact_id: contact.id, limit: 20 }, seller);
    const activityCount =
      tenant.db.all<{ n: number }>(
        `SELECT COUNT(*) AS n FROM crm_activities WHERE contact_id = ? AND type NOT LIKE 'note.%'`,
        contact.id,
      )[0]?.n ?? 0;
    expect(all.data).toHaveLength(2 + activityCount);
    expect(new Set(all.data.map(({ kind, id }) => `${kind}:${id}`)).size).toBe(all.data.length);

    const hidden = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      { ...seller, id: 'timeline-outsider' },
      'sales.contacts.timeline',
      { contact_id: contact.id, limit: 20 },
    );
    expect(hidden).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});
