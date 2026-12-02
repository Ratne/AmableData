import type { SearchQuery } from '@amable/api-types';
import { beforeAll, describe, expect, it } from 'vitest';
import { companiesByIds } from '../../src/crm/companies';
import { contactsByIds } from '../../src/crm/contacts';
import { createTestTenant } from './helpers';

describe('CRM with the Durable Object SQL parameter limit', () => {
  const t = createTestTenant();
  const contactIds: string[] = [];
  const companyIds: string[] = [];
  let tagId: string;

  beforeAll(() => {
    tagId = t.op('tags.create', { name: 'Batch tag' }).id;
    t.op('pipelines.create', { name: 'Batch pipeline' });
    t.op('customFields.create', {
      entity: 'contact',
      data: { key: 'batch', label: 'Batch', type: 'TEXT' },
    });
    for (let i = 0; i < 200; i += 1) {
      const name = `Batch ${i}`;
      contactIds.push(
        t.op('contacts.create', {
          given_name: name,
          score_value: i,
          emails: [{ email: `batch-${i}@example.test` }],
          custom_fields: { batch: name },
        }).id,
      );
      companyIds.push(t.op('companies.create', { name }).id);
      t.op('opportunities.create', { title: name });
    }
  });

  it('hydrates a page of 200 contacts and keeps their requested ID order', () => {
    const page = t.op('contacts.list', { limit: 200 });
    expect(page.data.map(({ id }) => id).sort()).toEqual([...contactIds].sort());
    expect(
      contactsByIds(t.ctx(), contactIds).map(({ id, emails, custom_fields }) => ({
        id,
        email: emails[0]?.email,
        batch: custom_fields['batch'],
      })),
    ).toEqual(
      contactIds.map((id, i) => ({
        id,
        email: `batch-${i}@example.test`,
        batch: `Batch ${i}`,
      })),
    );
  });

  it('hydrates 200 companies in requested ID order', () => {
    expect(companiesByIds(t.ctx(), companyIds).map(({ id }) => id)).toEqual(companyIds);
  });

  it('hydrates child records once even when a contact ID repeats across chunks', () => {
    const firstId = contactIds[0]!;
    const result = contactsByIds(t.ctx(), [...contactIds, firstId]);
    expect(result.map(({ id }) => id)).toEqual([...contactIds, firstId]);
    const email = { email: 'batch-0@example.test', label: null, is_primary: true };
    expect(result[0]?.emails).toEqual([email]);
    expect(result.at(-1)?.emails).toEqual([email]);
  });

  it('returns a page of 200 opportunities', () => {
    expect(
      t
        .op('opportunities.list', { limit: 200 })
        .data.map(({ title }) => title)
        .sort(),
    ).toEqual(Array.from({ length: 200 }, (_, i) => `Batch ${i}`).sort());
  });

  it('applies and removes the tag on 150 contacts', () => {
    const input = { tagId, contactIds: contactIds.slice(0, 150) };
    expect(t.op('tags.apply', input)).toMatchObject({ changed: 150, missing_contact_ids: [] });
    expect(t.op('tags.remove', input)).toMatchObject({ changed: 150, missing_contact_ids: [] });
  });

  it('sorts and paginates typed matches beyond the first 100 values of IN filters', () => {
    const names = Array.from({ length: 200 }, (_, i) => (i >= 198 ? `batch ${i}` : `Other ${i}`));
    const scores = Array.from({ length: 200 }, (_, i) => (i >= 198 ? i : 200 + i));
    const query: SearchQuery = {
      entity: 'contact',
      columns: ['given_name', 'score_value'],
      filter: {
        type: 'group',
        op: 'and',
        conditions: [
          { type: 'field', field: 'given_name', operator: 'in', value: names },
          { type: 'field', field: 'score_value', operator: 'in', value: scores },
        ],
      },
      sort: { field: 'given_name', direction: 'asc' },
      limit: 1,
      include_total: true,
    };
    const first = t.op('search.query', query);
    expect(first.total).toBe(2);
    expect(first.data).toEqual([
      { id: contactIds[198], given_name: 'Batch 198', score_value: 198 },
    ]);
    expect(first.next_cursor).not.toBeNull();
    const second = t.op('search.query', { ...query, cursor: first.next_cursor ?? '' });
    expect(second.total).toBe(2);
    expect(second.data).toEqual([
      { id: contactIds[199], given_name: 'Batch 199', score_value: 199 },
    ]);
    expect(second.next_cursor).toBeNull();
  });

  it('uses the same numeric precision for IN and NOT IN as scalar numeric filters', () => {
    const tenant = createTestTenant();
    const value = Number('1000000000000000100');
    tenant.op('customFields.create', {
      entity: 'contact',
      data: { key: 'amount', label: 'Amount', type: 'DECIMAL_NUMBER' },
    });
    const { id } = tenant.op('contacts.create', {
      given_name: 'Large Amount',
      custom_fields: { amount: value },
    });
    const search = (operator: 'equals' | 'in' | 'not_in', operand: number | number[]) =>
      tenant.op('search.query', {
        entity: 'contact',
        columns: ['id'],
        filter: {
          type: 'group',
          op: 'and',
          conditions: [{ type: 'field', field: 'custom.amount', operator, value: operand }],
        },
      }).data;
    expect(search('equals', value)).toEqual([{ id }]);
    expect(search('in', [value])).toEqual([{ id }]);
    expect(search('not_in', [value])).toEqual([]);
  });
});
