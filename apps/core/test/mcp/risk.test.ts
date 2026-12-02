import { describe, expect, it } from 'vitest';
import { buildCatalog, catalog } from '../../src/mcp/catalog';
import {
  RISK_ENTRIES,
  riskAnnotations,
  riskClassFor,
  riskOf,
  type RiskEntry,
} from '../../src/mcp/risk';

describe('MCP risk classification', () => {
  it('defaults known read-only operations to read and leaves unclassified writes closed', () => {
    expect(riskOf('crm.get_contacts')?.class).toBe('read');
    expect(riskOf('crm.post_search')?.class).toBe('read');
    const registry = buildCatalog({
      paths: {
        '/newOperation': { post: {}, get: { 'x-amable-step-up': true } },
      },
    });
    expect(registry.byId.get('crm.post_new_operation')?.method).toBe('POST');
    expect(riskOf('crm.post_new_operation', registry)).toBeUndefined();
    expect(registry.byId.get('crm.get_new_operation')?.stepUp).toBe(true);
    expect(riskOf('crm.get_new_operation', registry)).toBeUndefined();
    expect(riskOf('crm.get_unknown')).toBeUndefined();
  });

  it('does not default a read with session step-up to read', () => {
    expect(riskOf('crm.get_automations_id_signing_secret')?.class).toBe('secret');
  });

  it('registers overrides for existing operation ids', () => {
    for (const id of Object.keys(RISK_ENTRIES)) expect(catalog().byId.has(id), id).toBe(true);
  });

  it('raises the risk of a page update when the request sets a path or host', () => {
    const entry = riskOf('publishing.patch_pages_id')!;
    expect(riskClassFor(entry, { name: 'Updated page' })).toBe('write');
    expect(riskClassFor(entry, { path: '/news' })).toBe('publish');
    expect(riskClassFor(entry, { host: null })).toBe('publish');
    expect(riskAnnotations(entry, false)).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
  });

  it('lowers order creation risk only for an explicit draft', () => {
    const entry = riskOf('crm.post_orders')!;
    expect(riskClassFor(entry, {})).toBe('irreversible');
    expect(riskClassFor(entry, { status: 'draft' })).toBe('write');
    expect(riskClassFor(entry, { status: 'final' })).toBe('irreversible');
    expect(riskAnnotations(entry, false).destructiveHint).toBe(true);
  });

  it('uses the first matching condition and lowers risk only for matching field types', () => {
    const entry: RiskEntry = {
      class: 'outbound',
      reason: 'Reaches people.',
      when: [
        { field: 'schedule', is: 'present', class: 'outbound' },
        { field: 'recipientIds', is: 'absent', class: 'write' },
        { field: 'recipientIds', is: { maxItems: 1 }, class: 'write' },
      ],
    };
    expect(riskClassFor(entry, { schedule: true })).toBe('outbound');
    expect(riskClassFor(entry, undefined)).toBe('write');
    expect(riskClassFor(entry, { recipientIds: ['one'] })).toBe('write');
    expect(riskClassFor(entry, { recipientIds: ['one', 'two'] })).toBe('outbound');
    expect(riskClassFor(entry, { recipientIds: 'one' })).toBe('outbound');
    expect(riskClassFor(entry, { recipientIds: null })).toBe('outbound');
    expect(riskClassFor(entry, null)).toBe('outbound');
    expect(riskClassFor(entry, [])).toBe('outbound');
  });
});
