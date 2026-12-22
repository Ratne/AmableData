import type { Migration } from '../types';

/** Durable hold and append-only evidence for Stripe refunds that later fail. */
export const t0067FattureInCloudRefundReconciliation: Migration = {
  id: 67,
  name: 'fattureincloud_refund_reconciliation',
  statements: [
    `ALTER TABLE crm_fic_documents ADD COLUMN reconciliation_error TEXT`,
    `CREATE TABLE crm_fic_refund_reconciliation_events (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES crm_fic_documents (id),
      refund_id TEXT NOT NULL REFERENCES crm_refunds (id),
      stripe_refund_id TEXT NOT NULL,
      payment_id TEXT NOT NULL REFERENCES crm_payments (id),
      currency TEXT NOT NULL,
      provider_reason TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE (document_id, stripe_refund_id)
    )`,
    `CREATE TRIGGER crm_fic_refund_reconciliation_immutable_update
       BEFORE UPDATE ON crm_fic_refund_reconciliation_events
       BEGIN SELECT RAISE(ABORT, 'fattureincloud refund reconciliation events are immutable'); END`,
    `CREATE TRIGGER crm_fic_refund_reconciliation_immutable_delete
       BEFORE DELETE ON crm_fic_refund_reconciliation_events
       WHEN NOT EXISTS (
         SELECT 1 FROM tenant_meta authorization
         JOIN tenant_meta restore_epoch ON restore_epoch.key = 'booking.effects-restore-epoch'
         JOIN tenant_meta outbound_hold ON outbound_hold.key = 'mcp.outbound_hold'
         WHERE authorization.key = 'fattureincloud.restore_authorized'
           AND authorization.value = restore_epoch.value
           AND CASE WHEN json_valid(outbound_hold.value)
             THEN CAST(json_extract(outbound_hold.value, '$.restoring') AS TEXT)
             ELSE NULL END = restore_epoch.value
       )
       BEGIN SELECT RAISE(ABORT, 'fattureincloud refund reconciliation events are immutable'); END`,
  ],
};
