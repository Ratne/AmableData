import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from './helpers';

const salesActor = (id: string) => ({
  type: 'user' as const,
  id,
  role: 'sales' as const,
  canReadSensitive: false,
});

describe('sales claim queue', () => {
  it('hides contact details, deduplicates tickets by contact and assigns all open interests to the first seller', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Coda',
      mode: 'queue',
      members: ['seller-a', 'seller-b'].map((user_id, position) => ({
        user_id,
        member_role: 'seller' as const,
        active: true,
        round_robin: true,
        position,
      })),
    });
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Coda' });
    const contact = tenant.op('contacts.create', {
      given_name: 'Irene',
      family_name: 'Rossi',
      emails: [{ email: 'irene@example.test', is_primary: true }],
      owner_id: null,
    });
    const first = tenant.op('sales.intake.create', {
      source_key: 'form:irene:one',
      source_type: 'form',
      source_label: 'Richiesta uno',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'one',
      opportunity_title: 'Prodotto uno',
    });
    tenant.op('sales.intake.create', {
      source_key: 'form:irene:two',
      source_type: 'form',
      source_label: 'Richiesta due',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'two',
      opportunity_title: 'Prodotto due',
    });

    const sellerA = salesActor('seller-a');
    const sellerB = salesActor('seller-b');
    const queue = tenant.op('sales.pool.list', { limit: 50 }, sellerA);
    expect(queue.total).toBe(1);
    expect(queue.data).toHaveLength(1);
    expect(JSON.stringify(queue)).not.toContain('Irene');
    expect(JSON.stringify(queue)).not.toContain('irene@example.test');
    expect(queue.data[0]).not.toHaveProperty('contact_id');
    expect(queue.data[0]).not.toHaveProperty('opportunity_id');

    const claimed = tenant.op(
      'sales.pool.claim',
      { id: first.assignment_request_id, version: queue.data[0]!.version },
      sellerA,
    );
    expect(claimed).toMatchObject({
      assignment_request_id: first.assignment_request_id,
      contact_id: contact.id,
      opportunity_id: first.opportunity_id,
      assigned_to: 'seller-a',
    });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBe('seller-a');
    expect(
      tenant.db.all<{ owner_id: string | null }>(
        `SELECT owner_id FROM crm_opportunities WHERE contact_id = ? ORDER BY title`,
        contact.id,
      ),
    ).toEqual([{ owner_id: 'seller-a' }, { owner_id: 'seller-a' }]);
    expect(
      tenant.db.all<{ assigned_to: string | null; status: string }>(
        `SELECT assigned_to, status FROM crm_tasks WHERE contact_id = ? ORDER BY opportunity_id`,
        contact.id,
      ),
    ).toEqual([
      { assigned_to: 'seller-a', status: 'open' },
      { assigned_to: 'seller-a', status: 'open' },
    ]);
    expect(
      tenant.db.all<{ state: string; assigned_to: string | null }>(
        `SELECT state, assigned_to FROM crm_sales_assignment_requests WHERE contact_id = ? ORDER BY received_at`,
        contact.id,
      ),
    ).toEqual([
      { state: 'assigned', assigned_to: 'seller-a' },
      { state: 'assigned', assigned_to: 'seller-a' },
    ]);
    expect(tenant.op('sales.pool.list', { limit: 50 }, sellerB).total).toBe(0);

    const replay = tenant.op(
      'sales.pool.claim',
      { id: first.assignment_request_id, version: queue.data[0]!.version },
      sellerA,
    );
    expect(replay).toEqual(claimed);
    const loser = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      sellerB,
      'sales.pool.claim',
      { id: first.assignment_request_id, version: queue.data[0]!.version },
    );
    expect(loser).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('hides groups outside the seller membership and rejects stale queue versions without claiming', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Solo',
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
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Solo' });
    const contact = tenant.op('contacts.create', { given_name: 'Lead', owner_id: null });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'form:lead',
      source_type: 'form',
      source_label: 'Modulo',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'primary',
      opportunity_title: 'Vendita',
    });
    const stranger = salesActor('seller-outside');
    const invisible = tenant.op('sales.pool.list', { limit: 50 }, stranger);
    expect(invisible).toMatchObject({ total: 0, data: [] });
    const hiddenTicket = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      stranger,
      'sales.pool.claim',
      { id: intake.assignment_request_id, version: 1 },
    );
    expect(hiddenTicket).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const stale = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      salesActor('seller-a'),
      'sales.pool.claim',
      { id: intake.assignment_request_id, version: 2 },
    );
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBeNull();
    expect(
      tenant.db.all<{ owner_id: string | null }>(
        `SELECT owner_id FROM crm_opportunities WHERE id = ?`,
        intake.opportunity_id,
      )[0]?.owner_id,
    ).toBeNull();
    expect(
      tenant.db.all<{ count: number }>('SELECT COUNT(*) AS count FROM crm_tasks')[0]?.count,
    ).toBe(0);
  });

  it('does not expose or allow claiming requests from a manual-assignment group', () => {
    const tenant = createTestTenant();
    const group = tenant.op('sales.groups.create', {
      name: 'Assegnazione manuale',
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
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: group.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Manuale' });
    const contact = tenant.op('contacts.create', { given_name: 'Privato', owner_id: null });
    const intake = tenant.op('sales.intake.create', {
      source_key: 'form:manual-lead',
      source_type: 'form',
      source_label: 'Richiesta form',
      contact_id: contact.id,
      pipeline_id: pipeline.id,
      interest_key: 'primary',
      opportunity_title: 'Vendita manuale',
    });
    tenant.op('sales.groups.update', {
      id: group.id,
      version: group.version,
      mode: 'manual',
    });
    const seller = salesActor('seller-a');

    expect(tenant.op('sales.pool.list', { limit: 50 }, seller)).toMatchObject({
      data: [],
      total: 0,
    });
    expect(
      runCrmOp({ db: tenant.db, searchMode: tenant.mode }, seller, 'sales.pool.claim', {
        id: intake.assignment_request_id,
        version: 1,
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(tenant.op('contacts.get', { id: contact.id }).owner_id).toBeNull();
  });
});
