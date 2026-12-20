import { describe, expect, it } from 'vitest';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from './helpers';

const seller = {
  type: 'user' as const,
  id: 'seller-a',
  role: 'sales' as const,
  canReadSensitive: false,
};

describe('sales contact scope', () => {
  it('scopes a manager by the contact assignment group when a seller belongs to two groups', () => {
    const tenant = createTestTenant();
    const managerA = { ...seller, id: 'manager-a' };
    const managerB = { ...seller, id: 'manager-b' };
    const sharedSeller = { ...seller, id: 'shared-seller' };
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
          user_id: sharedSeller.id,
          member_role: 'seller',
          active: true,
          round_robin: true,
          position: 1,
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
    tenant.op('sales.settings.update', {
      version: 0,
      enabled: true,
      default_group_id: groupA.id,
    });
    const pipeline = tenant.op('pipelines.create', { name: 'Scoped sales' });
    const contact = tenant.op('contacts.create', { given_name: 'Group B lead', owner_id: null });
    tenant.op('sales.intake.create', {
      source_key: 'group-b:lead',
      source_type: 'form',
      source_label: 'Group B form',
      contact_id: contact.id,
      interest_key: 'course',
      opportunity_title: 'Course',
      pipeline_id: pipeline.id,
      group_id: groupB.id,
    });

    const hidden = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      managerA,
      'sales.contacts.get',
      { id: contact.id },
    );
    expect(hidden).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(tenant.op('sales.contacts.list', { limit: 50 }, managerA)).toMatchObject({
      data: [],
      total: 0,
    });
    expect(tenant.op('sales.contacts.get', { id: contact.id }, managerB).id).toBe(contact.id);
  });

  it('intersects search, filters, totals, and direct IDs with the assigned owner', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    const own = tenant.op('contacts.create', {
      given_name: 'Own Contact',
      owner_id: seller.id,
    });
    const other = tenant.op('contacts.create', {
      given_name: 'Other Contact',
      owner_id: 'seller-b',
    });
    tenant.op('contacts.create', { given_name: 'Unassigned Contact' });

    const result = tenant.op(
      'sales.contacts.list',
      { limit: 50, q: 'contact', owner_id: 'seller-b' },
      seller,
    );
    expect(result).toMatchObject({ data: [], total: 0, next_cursor: null });

    const ownPage = tenant.op('sales.contacts.list', { limit: 50, q: 'own' }, seller);
    expect(ownPage.total).toBe(1);
    expect(ownPage.data.map(({ id }) => id)).toEqual([own.id]);

    const hidden = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      seller,
      'sales.contacts.get',
      { id: other.id },
    );
    expect(hidden).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const legacy = runCrmOp({ db: tenant.db, searchMode: tenant.mode }, seller, 'contacts.list', {
      limit: 50,
    });
    expect(legacy).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('paginates every open task assigned to the caller and hides other users’ tasks', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    const foreign = tenant.op('tasks.create', {
      title: 'Foreign task',
      assigned_to: 'seller-b',
    });
    for (let index = 0; index < 201; index += 1) {
      tenant.op('tasks.create', { title: `Task ${index}`, assigned_to: seller.id });
    }

    const first = tenant.op('sales.tasks.list', { limit: 200 }, seller);
    expect(first.total).toBe(201);
    expect(first.data).toHaveLength(200);
    expect(first.next_cursor).not.toBeNull();

    const second = tenant.op(
      'sales.tasks.list',
      {
        limit: 200,
        cursor: first.next_cursor ?? undefined,
      },
      seller,
    );
    expect(second.total).toBe(201);
    expect(second.data).toHaveLength(1);
    expect(new Set([...first.data, ...second.data].map(({ assigned_to }) => assigned_to))).toEqual(
      new Set([seller.id]),
    );

    const hidden = runCrmOp(
      { db: tenant.db, searchMode: tenant.mode },
      seller,
      'sales.tasks.complete',
      { id: foreign.id },
    );
    expect(hidden).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('orders dated tasks before no-date tasks and honors the due-time cursor', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    tenant.op('tasks.create', {
      title: 'No due date',
      assigned_to: seller.id,
    });
    tenant.op('tasks.create', {
      title: 'Later',
      assigned_to: seller.id,
      due_at: '2027-01-02T10:00:00.000Z',
    });
    tenant.op('tasks.create', {
      title: 'Earlier',
      assigned_to: seller.id,
      due_at: '2027-01-01T10:00:00.000Z',
    });

    const first = tenant.op('sales.tasks.list', { limit: 2 }, seller);
    expect(first.data.map(({ title }) => title)).toEqual(['Earlier', 'Later']);
    const second = tenant.op(
      'sales.tasks.list',
      {
        limit: 2,
        cursor: first.next_cursor ?? undefined,
      },
      seller,
    );
    expect(second.data.map(({ title }) => title)).toEqual(['No due date']);
  });

  it('uses priority before ID when task due times tie', () => {
    const tenant = createTestTenant();
    tenant.op('sales.settings.update', { version: 0, enabled: true });
    for (const [title, priority] of [
      ['Low', 'low'],
      ['Normal', 'normal'],
      ['High', 'high'],
    ] as const) {
      tenant.op('tasks.create', {
        title,
        assigned_to: seller.id,
        due_at: '2027-01-02T10:00:00.000Z',
        priority,
      });
    }

    const first = tenant.op('sales.tasks.list', { limit: 2 }, seller);
    expect(first.data.map(({ title }) => title)).toEqual(['High', 'Normal']);
    const second = tenant.op(
      'sales.tasks.list',
      {
        limit: 2,
        cursor: first.next_cursor ?? undefined,
      },
      seller,
    );
    expect(second.data.map(({ title }) => title)).toEqual(['Low']);
  });
});
