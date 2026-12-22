import type { Migration } from '../types';

/** Durable tenant ledger for Fatture in Cloud; app D1 may be removed on uninstall. */
export const t0066FattureInCloud: Migration = {
  id: 66,
  name: 'fattureincloud',
  statements: [
    `CREATE TABLE crm_fic_config_revisions (
      revision TEXT PRIMARY KEY,
      company_id INTEGER NOT NULL,
      config_json TEXT NOT NULL,
      created_by TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX crm_fic_config_revision_company ON crm_fic_config_revisions (revision, company_id)`,
    `CREATE TRIGGER crm_fic_config_revisions_no_replace
       BEFORE INSERT ON crm_fic_config_revisions
       WHEN EXISTS (SELECT 1 FROM crm_fic_config_revisions WHERE revision = NEW.revision)
       BEGIN SELECT RAISE(ABORT, 'fattureincloud config revisions are immutable'); END`,
    `CREATE TRIGGER crm_fic_config_revisions_immutable_update
       BEFORE UPDATE ON crm_fic_config_revisions
       BEGIN SELECT RAISE(ABORT, 'fattureincloud config revisions are immutable'); END`,
    `CREATE TRIGGER crm_fic_config_revisions_immutable_delete
       BEFORE DELETE ON crm_fic_config_revisions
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
       BEGIN SELECT RAISE(ABORT, 'fattureincloud config revisions are immutable'); END`,
    `CREATE TABLE crm_fic_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision TEXT NOT NULL REFERENCES crm_fic_config_revisions (revision),
      updated_by TEXT,
      updated_at INTEGER NOT NULL
    )`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN billing_country TEXT`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN billing_customer_type TEXT CHECK (billing_customer_type IN ('private', 'business'))`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN billing_config_revision TEXT REFERENCES crm_fic_config_revisions (revision)`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN billing_ad_key TEXT`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN billing_protected_data TEXT`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN payment_attempt_lock TEXT`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN payment_attempt_lock_until INTEGER`,
    `ALTER TABLE crm_checkout_sessions ADD COLUMN payment_attempt_fingerprint TEXT`,
    `ALTER TABLE crm_payments ADD COLUMN idempotency_key TEXT`,
    `ALTER TABLE crm_payments ADD COLUMN idempotency_paid_at_provided INTEGER NOT NULL DEFAULT 0 CHECK (idempotency_paid_at_provided IN (0, 1))`,
    `CREATE UNIQUE INDEX crm_payments_idempotency ON crm_payments (idempotency_key) WHERE idempotency_key IS NOT NULL`,
    `ALTER TABLE crm_refunds ADD COLUMN idempotency_key TEXT`,
    `ALTER TABLE crm_refunds ADD COLUMN idempotency_requested_amount_minor INTEGER`,
    `ALTER TABLE crm_refunds ADD COLUMN idempotency_requested_payment_id TEXT`,
    `ALTER TABLE crm_refunds ADD COLUMN idempotency_requested_reason TEXT`,
    `ALTER TABLE crm_refunds ADD COLUMN idempotency_expected_refundable_minor INTEGER`,
    `ALTER TABLE crm_refunds ADD COLUMN idempotency_refunded_at_provided INTEGER NOT NULL DEFAULT 0 CHECK (idempotency_refunded_at_provided IN (0, 1))`,
    `CREATE UNIQUE INDEX crm_refunds_idempotency ON crm_refunds (idempotency_key) WHERE idempotency_key IS NOT NULL`,
    `CREATE TABLE crm_stripe_refund_requests (
      idempotency_key TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      payment_id TEXT,
      requested_amount_minor INTEGER,
      expected_refundable_minor INTEGER,
      reason TEXT,
      currency TEXT NOT NULL,
      parts_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE INDEX idx_crm_stripe_refund_requests_order ON crm_stripe_refund_requests (order_id)`,
    `ALTER TABLE crm_orders ADD COLUMN prices_include_vat INTEGER NOT NULL DEFAULT 0 CHECK (prices_include_vat IN (0, 1))`,
    `ALTER TABLE crm_subscriptions ADD COLUMN prices_include_vat INTEGER NOT NULL DEFAULT 0 CHECK (prices_include_vat IN (0, 1))`,
    `CREATE TABLE crm_fic_order_profiles (
      order_id TEXT PRIMARY KEY REFERENCES crm_orders (id),
      config_revision TEXT NOT NULL REFERENCES crm_fic_config_revisions (revision),
      tax_country TEXT NOT NULL CHECK (tax_country GLOB '[A-Z][A-Z]'),
      customer_type TEXT NOT NULL CHECK (customer_type IN ('private', 'business')),
      created_at INTEGER NOT NULL,
      UNIQUE (order_id, config_revision)
    )`,
    `CREATE TABLE crm_fic_order_private_data (
      order_id TEXT PRIMARY KEY REFERENCES crm_fic_order_profiles (order_id),
      ad_key TEXT NOT NULL,
      protected_data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TRIGGER crm_fic_order_private_data_no_replace
       BEFORE INSERT ON crm_fic_order_private_data
       WHEN EXISTS (SELECT 1 FROM crm_fic_order_private_data WHERE order_id = NEW.order_id)
       BEGIN SELECT RAISE(ABORT, 'fattureincloud order private data already exists'); END`,
    `CREATE TRIGGER crm_fic_order_private_data_immutable_update
       BEFORE UPDATE ON crm_fic_order_private_data
       BEGIN SELECT RAISE(ABORT, 'fattureincloud order private data is immutable'); END`,
    `CREATE TRIGGER crm_fic_order_profiles_no_replace
       BEFORE INSERT ON crm_fic_order_profiles
       WHEN EXISTS (SELECT 1 FROM crm_fic_order_profiles WHERE order_id = NEW.order_id)
       BEGIN SELECT RAISE(ABORT, 'fattureincloud order profiles are immutable'); END`,
    `CREATE TRIGGER crm_fic_order_profiles_immutable_update
       BEFORE UPDATE ON crm_fic_order_profiles
       BEGIN SELECT RAISE(ABORT, 'fattureincloud order profiles are immutable'); END`,
    `CREATE TRIGGER crm_fic_order_profiles_immutable_delete
       BEFORE DELETE ON crm_fic_order_profiles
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
       BEGIN SELECT RAISE(ABORT, 'fattureincloud order profiles are immutable'); END`,
    `CREATE TABLE crm_fic_subscription_profiles (
      subscription_id TEXT PRIMARY KEY REFERENCES crm_subscriptions (id),
      config_revision TEXT NOT NULL REFERENCES crm_fic_config_revisions (revision),
      tax_country TEXT NOT NULL CHECK (tax_country GLOB '[A-Z][A-Z]'),
      customer_type TEXT NOT NULL CHECK (customer_type IN ('private', 'business')),
      created_at INTEGER NOT NULL
    )`,
    `CREATE TRIGGER crm_fic_subscription_profiles_no_replace
       BEFORE INSERT ON crm_fic_subscription_profiles
       WHEN EXISTS (SELECT 1 FROM crm_fic_subscription_profiles WHERE subscription_id = NEW.subscription_id)
       BEGIN SELECT RAISE(ABORT, 'fattureincloud subscription profiles are immutable'); END`,
    `CREATE TRIGGER crm_fic_subscription_profiles_immutable_update
       BEFORE UPDATE ON crm_fic_subscription_profiles
       BEGIN SELECT RAISE(ABORT, 'fattureincloud subscription profiles are immutable'); END`,
    `CREATE TRIGGER crm_fic_subscription_profiles_immutable_delete
       BEFORE DELETE ON crm_fic_subscription_profiles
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
       BEGIN SELECT RAISE(ABORT, 'fattureincloud subscription profiles are retained'); END`,
    `CREATE TABLE crm_fic_subscription_private_data (
      subscription_id TEXT PRIMARY KEY REFERENCES crm_fic_subscription_profiles (subscription_id),
      ad_key TEXT NOT NULL,
      protected_data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE UNIQUE INDEX crm_payments_fic_order_currency ON crm_payments (id, order_id, currency)`,
    `CREATE UNIQUE INDEX crm_payments_fic_invoice ON crm_payments (id, order_id, amount_minor, currency)`,
    `CREATE UNIQUE INDEX crm_refunds_fic_order_currency ON crm_refunds (id, order_id, currency)`,
    `CREATE TABLE crm_fic_refund_allocations (
      refund_id TEXT NOT NULL,
      payment_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      currency TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (refund_id, payment_id),
      FOREIGN KEY (refund_id, order_id, currency) REFERENCES crm_refunds (id, order_id, currency),
      FOREIGN KEY (payment_id, order_id, currency) REFERENCES crm_payments (id, order_id, currency)
    )`,
    `CREATE TRIGGER crm_fic_refund_allocations_no_replace
       BEFORE INSERT ON crm_fic_refund_allocations
       WHEN EXISTS (
         SELECT 1 FROM crm_fic_refund_allocations
         WHERE refund_id = NEW.refund_id AND payment_id = NEW.payment_id
       )
       BEGIN SELECT RAISE(ABORT, 'fattureincloud refund allocations are immutable'); END`,
    `CREATE UNIQUE INDEX crm_fic_refund_allocation_document ON crm_fic_refund_allocations (refund_id, payment_id, order_id, amount_minor, currency)`,
    `CREATE TRIGGER crm_fic_refund_allocation_limit
       BEFORE INSERT ON crm_fic_refund_allocations
       BEGIN
         SELECT CASE
           WHEN (SELECT payment_id FROM crm_refunds WHERE id = NEW.refund_id) IS NOT NULL
             AND (SELECT payment_id FROM crm_refunds WHERE id = NEW.refund_id) IS NOT NEW.payment_id
           THEN RAISE(ABORT, 'fattureincloud allocation does not match refund payment')
         END;
         SELECT CASE
           WHEN COALESCE((SELECT SUM(amount_minor) FROM crm_fic_refund_allocations WHERE refund_id = NEW.refund_id), 0) + NEW.amount_minor
             > (SELECT amount_minor FROM crm_refunds WHERE id = NEW.refund_id)
           THEN RAISE(ABORT, 'fattureincloud refund allocations exceed refund amount')
         END;
         SELECT CASE
           WHEN COALESCE((SELECT SUM(amount_minor) FROM crm_fic_refund_allocations WHERE payment_id = NEW.payment_id), 0) + NEW.amount_minor
             > (SELECT amount_minor FROM crm_payments WHERE id = NEW.payment_id)
           THEN RAISE(ABORT, 'fattureincloud refund allocations exceed payment amount')
         END;
       END`,
    `CREATE TRIGGER crm_fic_refund_allocations_immutable_update
       BEFORE UPDATE ON crm_fic_refund_allocations
       BEGIN SELECT RAISE(ABORT, 'fattureincloud refund allocations are immutable'); END`,
    `CREATE TRIGGER crm_fic_refund_allocations_immutable_delete
       BEFORE DELETE ON crm_fic_refund_allocations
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
       BEGIN SELECT RAISE(ABORT, 'fattureincloud refund allocations are immutable'); END`,
    `CREATE TABLE crm_fic_documents (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
      order_id TEXT NOT NULL REFERENCES crm_orders (id),
      payment_id TEXT NOT NULL REFERENCES crm_payments (id),
      refund_id TEXT,
      config_revision TEXT NOT NULL,
      vies_status TEXT NOT NULL DEFAULT 'not_required' CHECK (vies_status IN ('not_required', 'pending', 'valid', 'invalid', 'unavailable')),
      vies_checked_at INTEGER,
      vat_rate_bps INTEGER CHECK (vat_rate_bps BETWEEN 0 AND 10000),
      vat_type_id INTEGER,
      vat_reason TEXT,
      payment_amount_minor INTEGER NOT NULL CHECK (payment_amount_minor > 0),
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      currency TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'created', 'uncertain', 'failed', 'held')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT,
      lease_until INTEGER,
      remote_company_id INTEGER,
      remote_document_id INTEGER,
      remote_number TEXT,
      remote_numeration TEXT,
      remote_year INTEGER,
      sdi_status TEXT,
      pdf_r2_key TEXT,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      CHECK (
        (kind = 'invoice' AND refund_id IS NULL) OR
        (kind = 'credit_note' AND refund_id IS NOT NULL)
      ),
      CHECK (kind <> 'invoice' OR amount_minor = payment_amount_minor),
      CHECK (
        (vies_status IN ('not_required', 'pending') AND vies_checked_at IS NULL) OR
        (vies_status IN ('valid', 'invalid', 'unavailable') AND vies_checked_at IS NOT NULL)
      ),
      CHECK (remote_document_id IS NULL OR remote_company_id IS NOT NULL),
      CHECK (status <> 'created' OR (remote_document_id IS NOT NULL AND remote_company_id IS NOT NULL
        AND vat_rate_bps IS NOT NULL AND vat_type_id IS NOT NULL AND vat_reason IS NOT NULL
        AND pdf_r2_key IS NOT NULL AND vies_status IN ('not_required', 'valid', 'invalid'))),
      CHECK (
        (status = 'claimed' AND lease_token IS NOT NULL AND lease_until IS NOT NULL) OR
        (status = 'created' AND ((lease_token IS NULL AND lease_until IS NULL) OR
          (lease_token IS NOT NULL AND lease_until IS NOT NULL))) OR
        (status NOT IN ('claimed', 'created') AND lease_token IS NULL AND lease_until IS NULL)
      ),
      FOREIGN KEY (payment_id, order_id, payment_amount_minor, currency)
        REFERENCES crm_payments (id, order_id, amount_minor, currency),
      FOREIGN KEY (order_id, config_revision)
        REFERENCES crm_fic_order_profiles (order_id, config_revision),
      FOREIGN KEY (config_revision, remote_company_id)
        REFERENCES crm_fic_config_revisions (revision, company_id),
      FOREIGN KEY (refund_id, payment_id, order_id, amount_minor, currency)
        REFERENCES crm_fic_refund_allocations (refund_id, payment_id, order_id, amount_minor, currency)
    )`,
    `CREATE TRIGGER crm_fic_documents_no_replace
       BEFORE INSERT ON crm_fic_documents
       WHEN EXISTS (
         SELECT 1 FROM crm_fic_documents
         WHERE id = NEW.id
           OR (kind = NEW.kind AND payment_id = NEW.payment_id AND (refund_id IS NEW.refund_id))
           OR (NEW.remote_company_id IS NOT NULL AND NEW.remote_document_id IS NOT NULL
             AND remote_company_id = NEW.remote_company_id AND remote_document_id = NEW.remote_document_id)
       )
       BEGIN SELECT RAISE(ABORT, 'fattureincloud documents are immutable on insert'); END`,
    `CREATE TRIGGER crm_fic_documents_payment_succeeded
       BEFORE INSERT ON crm_fic_documents
       WHEN (SELECT status FROM crm_payments WHERE id = NEW.payment_id) <> 'succeeded'
       BEGIN SELECT RAISE(ABORT, 'fattureincloud document requires a successful payment'); END`,
    `CREATE TRIGGER crm_fic_credit_note_full_allocation
       BEFORE INSERT ON crm_fic_documents
       WHEN NEW.kind = 'credit_note'
         AND COALESCE((SELECT SUM(amount_minor) FROM crm_fic_refund_allocations WHERE refund_id = NEW.refund_id), 0)
           <> (SELECT amount_minor FROM crm_refunds WHERE id = NEW.refund_id)
       BEGIN SELECT RAISE(ABORT, 'fattureincloud credit notes require complete refund allocation'); END`,
    `CREATE TRIGGER crm_fic_documents_identity_immutable
       BEFORE UPDATE ON crm_fic_documents
       WHEN OLD.id IS NOT NEW.id
         OR OLD.kind IS NOT NEW.kind
         OR OLD.order_id IS NOT NEW.order_id
         OR OLD.payment_id IS NOT NEW.payment_id
         OR OLD.refund_id IS NOT NEW.refund_id
         OR OLD.config_revision IS NOT NEW.config_revision
         OR OLD.payment_amount_minor IS NOT NEW.payment_amount_minor
         OR OLD.amount_minor IS NOT NEW.amount_minor
         OR OLD.currency IS NOT NEW.currency
         OR OLD.created_at IS NOT NEW.created_at
         OR (OLD.vat_type_id IS NOT NULL AND (OLD.vat_type_id IS NOT NEW.vat_type_id
           OR OLD.vat_rate_bps IS NOT NEW.vat_rate_bps OR OLD.vat_reason IS NOT NEW.vat_reason))
         OR (OLD.remote_company_id IS NOT NULL AND OLD.remote_company_id IS NOT NEW.remote_company_id)
         OR (OLD.remote_document_id IS NOT NULL AND OLD.remote_document_id IS NOT NEW.remote_document_id)
         OR (OLD.remote_number IS NOT NULL AND OLD.remote_number IS NOT NEW.remote_number)
         OR (OLD.remote_numeration IS NOT NULL AND OLD.remote_numeration IS NOT NEW.remote_numeration)
         OR (OLD.remote_year IS NOT NULL AND OLD.remote_year IS NOT NEW.remote_year)
       BEGIN SELECT RAISE(ABORT, 'fattureincloud document identity is immutable'); END`,
    `CREATE TRIGGER crm_fic_documents_remote_unique_update
       BEFORE UPDATE OF remote_company_id, remote_document_id ON crm_fic_documents
       WHEN NEW.remote_company_id IS NOT NULL AND NEW.remote_document_id IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM crm_fic_documents
           WHERE id <> OLD.id
             AND remote_company_id = NEW.remote_company_id
             AND remote_document_id = NEW.remote_document_id
         )
       BEGIN SELECT RAISE(ABORT, 'fattureincloud remote document is already linked'); END`,
    `CREATE TRIGGER crm_fic_documents_created_terminal
       BEFORE UPDATE OF status ON crm_fic_documents
       WHEN OLD.status = 'created' AND NEW.status <> 'created'
       BEGIN SELECT RAISE(ABORT, 'fattureincloud created documents are terminal'); END`,
    `CREATE TRIGGER crm_fic_documents_immutable_delete
       BEFORE DELETE ON crm_fic_documents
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
       BEGIN SELECT RAISE(ABORT, 'fattureincloud documents are retained in the ledger'); END`,
    `CREATE UNIQUE INDEX crm_fic_invoice_payment ON crm_fic_documents (payment_id)
       WHERE kind = 'invoice'`,
    `CREATE UNIQUE INDEX crm_fic_credit_refund_payment ON crm_fic_documents (refund_id, payment_id)
       WHERE kind = 'credit_note'`,
    `CREATE INDEX crm_fic_documents_order ON crm_fic_documents (order_id, created_at, id)`,
    `CREATE UNIQUE INDEX crm_fic_documents_remote ON crm_fic_documents (remote_company_id, remote_document_id)
       WHERE remote_company_id IS NOT NULL AND remote_document_id IS NOT NULL`,
    `CREATE INDEX crm_fic_documents_jobs ON crm_fic_documents (status, created_at, id)
       WHERE status IN ('pending', 'failed', 'held', 'uncertain')`,
    `CREATE INDEX crm_fic_documents_due_jobs ON crm_fic_documents (next_attempt_at, created_at, id)
       WHERE status IN ('pending', 'failed', 'held', 'uncertain')`,
    `CREATE INDEX crm_fic_documents_sdi_poll ON crm_fic_documents (next_attempt_at, created_at, id)
       WHERE status = 'created' AND (last_error IN ('sdi_refresh_requested', 'sdi_refresh_failed')
         OR sdi_status IN ('attempt', 'pending', 'processing'))`,
    `CREATE INDEX crm_fic_documents_expired_lease ON crm_fic_documents (lease_until, id)
       WHERE status = 'claimed' AND lease_until IS NOT NULL`,
  ],
};
