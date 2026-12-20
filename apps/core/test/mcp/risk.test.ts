import { describe, expect, it, vi } from 'vitest';
import { buildCatalog, catalog } from '../../src/mcp/catalog';
import {
  RISK_ENTRIES,
  riskAnnotations,
  riskClassFor,
  riskOf,
  type RiskEntry,
} from '../../src/mcp/risk';
import { buildTools } from '../../src/mcp/tools';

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

  it('classifies the current catalog and restricts every session step-up operation', () => {
    const operations = catalog().operations;
    expect(operations.length).toBeGreaterThanOrEqual(503);
    const unclassified = operations
      .filter((op) => riskOf(op.id) === undefined)
      .map((op) => `${op.id} ${op.method} ${op.path}`);
    expect(unclassified).toEqual([]);
    for (const op of operations) {
      if (op.stepUp !== false) {
        expect(['admin', 'irreversible', 'secret'], op.id).toContain(riskOf(op.id)?.class);
      }
    }
  });

  it.each([
    ['crm.post_contacts_id_merge', 'irreversible'],
    ['crm.post_tags_id_apply', 'irreversible'],
    ['crm.delete_custom_fields_entity_id', 'irreversible'],
    ['crm.delete_appointments_id', 'outbound'],
    ['crm.post_conversations_id_messages', 'outbound'],
    ['crm.post_automations_id_enrollments', 'outbound'],
    ['crm.post_automations_id_signing_secret_rotate', 'admin'],
    ['crm.get_automations_id_signing_secret', 'secret'],
    ['crm.post_automations_id_publish', 'publish'],
    ['crm.delete_automations_id', 'irreversible'],
    ['crm.post_orders_id_finalize', 'irreversible'],
    ['crm.post_orders_id_refunds', 'money'],
    ['crm.post_orders_id_payments', 'irreversible'],
    ['crm.post_subscriptions_id_resume', 'money'],
    ['crm.put_commerce_stripe', 'admin'],
    ['crm.delete_checkouts_id', 'irreversible'],
    ['crm.patch_checkouts_id', 'publish'],
    ['email.post_contacts_id_emails', 'outbound'],
    ['email.post_sales_contacts_id_emails', 'outbound'],
    ['crm.post_sales_transfers_batch', 'admin'],
    ['crm.post_sales_calls_intents_id_record', 'write'],
    ['crm.post_sales_pool_id_claim', 'write'],
    ['crm.patch_sales_groups_id', 'admin'],
    ['email.post_broadcasts_id_schedule', 'outbound'],
    ['email.delete_email_snippets_id', 'irreversible'],
    ['email.post_email_templates_id_test', 'outbound'],
    ['publishing.post_forms_form_id_connections_connection_id_test', 'outbound'],
    ['publishing.delete_forms_form_id_submissions_submission_id', 'irreversible'],
    ['publishing.post_bookings_booking_id_cancel', 'outbound'],
    ['publishing.post_esign_requests_request_id_signers_signer_id_link', 'secret'],
    ['publishing.delete_media_id', 'irreversible'],
    ['analytics.post_analytics_suppressions', 'irreversible'],
    ['analytics.post_analytics_outbound_id_resend', 'outbound'],
    ['webhooks.post_webhooks_deliveries_delivery_id_replay', 'outbound'],
    ['domains.delete_domains_id', 'irreversible'],
  ] as const)('uses the expected class for %s', (id, classification) => {
    expect(riskOf(id)?.class).toBe(classification);
  });

  it('hides an unclassified curated operation and declines either way of calling it', async () => {
    const source = catalog();
    const original = source.byId.get('crm.post_contacts')!;
    const unknown = { ...original, id: 'crm.post_unclassified_contact' };
    const registry = {
      ...source,
      operations: source.operations.map((op) => (op === original ? unknown : op)),
      byId: new Map([...source.byId, [unknown.id, unknown]]),
    };
    const tools = buildTools(registry);
    const curated = tools.find((tool) => tool.definition.name === 'create_contact')!;
    const generic = tools.find((tool) => tool.definition.name === 'call_operation')!;
    expect(curated.visibleTo(new Set(['contacts:write']))).toBe(false);
    const fetcher = vi.fn<() => Promise<Response>>();
    const ctx = {
      catalog: registry,
      caller: null,
      edgeOrigin: 'http://localhost',
      target: {
        fetcher,
        origin: 'http://localhost',
        slug: 'acme',
        authorization: '',
        requestId: null,
      },
    };
    for (const result of [await curated.run({}, ctx), await generic.run({ id: unknown.id }, ctx)]) {
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toEqual({
        error: 'operation_unavailable',
        id: unknown.id,
      });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('raises the risk of a page update when the request sets a path or host', () => {
    const entry = riskOf('publishing.patch_pages_id')!;
    expect(riskClassFor(entry, { name: 'Updated page' })).toBe('write');
    expect(riskClassFor(entry, { path: '/news' })).toBe('publish');
    expect(riskClassFor(entry, { host: null })).toBe('publish');
    expect(
      riskAnnotations(entry, { readOnly: false, idempotent: false, destructive: false }),
    ).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
  });

  it('treats confirmed address changes of landing pages like a publish', () => {
    for (const id of [
      'publishing.post_page_folders_move_items',
      'publishing.patch_page_folders_id',
    ]) {
      const entry = riskOf(id)!;
      expect(riskClassFor(entry, { ids: ['p1'], folder_id: null }), id).toBe('write');
      expect(riskClassFor(entry, { confirm_address_change: 'abc' }), id).toBe('publish');
    }
    expect(riskOf('publishing.patch_page_folders_id_address')?.class).toBe('publish');
  });

  it('lowers order creation risk only for an explicit draft', () => {
    const entry = riskOf('crm.post_orders')!;
    expect(riskClassFor(entry, {})).toBe('irreversible');
    expect(riskClassFor(entry, { status: 'draft' })).toBe('write');
    expect(riskClassFor(entry, { status: 'final' })).toBe('irreversible');
    expect(
      riskAnnotations(entry, { readOnly: false, idempotent: false, destructive: false })
        .destructiveHint,
    ).toBe(true);
  });

  it('distinguishes a secret read from operations that create or delete protected data', () => {
    const source = catalog();
    const signingSecret = source.byId.get('crm.get_automations_id_signing_secret')!;
    const signerLink = source.byId.get(
      'publishing.post_esign_requests_request_id_signers_signer_id_link',
    )!;
    const clipboard = source.byId.get('publishing.delete_builder_clipboard')!;
    expect(riskAnnotations(riskOf(signingSecret.id), signingSecret)).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    for (const mutation of [signerLink, clipboard]) {
      expect(riskAnnotations(riskOf(mutation.id), mutation)).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      });
    }
  });

  it('keeps the destructive hint for recoverable deletions and removing associations', () => {
    const source = catalog();
    for (const id of ['crm.delete_contacts_id', 'crm.delete_contacts_id_tags_tag_id']) {
      const operation = source.byId.get(id)!;
      const risk = riskOf(id);
      expect(risk?.class).toBe('write');
      expect(riskAnnotations(risk, operation)).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
    }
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
