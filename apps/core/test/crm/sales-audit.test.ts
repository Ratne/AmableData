import { describe, expect, it } from 'vitest';
import { auditSalesOwnership } from '../../src/crm/sales-audit';
import { createTestTenant } from './helpers';

describe('sales ownership inventory', () => {
  it('reports inactive and inconsistent owners without writing data', () => {
    const tenant = createTestTenant();
    const t = tenant;
    const inactive = t.op('contacts.create', { given_name: 'Inactive owner', owner_id: 'retired' });
    const contact = t.op('contacts.create', { given_name: 'Owned contact', owner_id: 'seller-a' });
    const mergedSource = t.op('contacts.create', {
      given_name: 'Merged source',
      owner_id: 'seller-b',
    });
    const mergedTarget = t.op('contacts.create', {
      given_name: 'Merged target',
      owner_id: 'seller-a',
    });
    const pipeline = t.op('pipelines.create', { name: 'Sales audit' });
    const mismatch = t.op('opportunities.create', {
      title: 'Owner mismatch',
      pipeline_id: pipeline.id,
      contact_id: contact.id,
      owner_id: 'seller-b',
    });
    const noContact = t.op('opportunities.create', {
      title: 'No contact',
      pipeline_id: pipeline.id,
      owner_id: 'retired',
    });
    t.db.run(
      `UPDATE crm_contacts SET deleted_at = 1, merged_into_id = ? WHERE id = ?`,
      mergedTarget.id,
      mergedSource.id,
    );
    const before = t.db.all<{ n: number }>('SELECT total_changes() AS n')[0]!.n;

    const first = auditSalesOwnership(t.db, ['seller-a', 'seller-b']);
    const second = auditSalesOwnership(t.db, ['seller-a', 'seller-b']);

    expect(first).toEqual(second);
    expect(first).toEqual(
      expect.arrayContaining([
        { kind: 'contact_owner_inactive', contact_id: inactive.id, owner_id: 'retired' },
        {
          kind: 'opportunity_owner_mismatch',
          opportunity_id: mismatch.id,
          contact_id: contact.id,
          opportunity_owner_id: 'seller-b',
          contact_owner_id: 'seller-a',
        },
        { kind: 'opportunity_owner_inactive', opportunity_id: noContact.id, owner_id: 'retired' },
        { kind: 'opportunity_without_contact', opportunity_id: noContact.id, owner_id: 'retired' },
        {
          kind: 'merged_contact_owner_mismatch',
          source_contact_id: mergedSource.id,
          target_contact_id: mergedTarget.id,
          source_owner_id: 'seller-b',
          target_owner_id: 'seller-a',
        },
      ]),
    );
    expect(t.db.all<{ n: number }>('SELECT total_changes() AS n')[0]!.n).toBe(before);
  });
});
