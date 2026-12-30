import type { FattureInCloudDocument, FattureInCloudStatus, Page } from '@amable/api-types';
import { z } from 'zod';
import type { CrmContext } from '../crm/context';
import { CrmError, invalid, notFound } from '../crm/errors';
import { readOutboundHold } from '../crm/outbound-hold';
import { decodeCursor, encodeCursor, toIso } from '../crm/util';
import { getOrderRow } from './rows';

const paymentKind = z.enum([
  'card',
  'bank_transfer',
  'paypal',
  'cash',
  'check',
  'direct_debit',
  'other',
]);
const paymentMapping = z.strictObject({
  method: z.number().int().nonnegative(),
  account: z.number().int().nonnegative(),
  code: z.string().regex(/^MP(0[1-9]|1\d|2[0-3])$/),
});
const vatCode = z.string().regex(/^([A-Z]{2}|EU_B2B|EXTRA_B2B)$/);
const protectedJobMarkers = new Set([
  'create_uncertain',
  'uncertain_create_no_match',
  'duplicate_remote_documents',
  'sdi_send_uncertain',
]);
const explicitReconciliationMarkers = new Set([
  'uncertain_create_no_match',
  'duplicate_remote_documents',
  'sdi_send_uncertain',
]);
const erasedPdfR2KeyPrefix = 'erased:';
const vatRule = z.strictObject({
  type_id: z.number().int().nonnegative(),
  rate_bps: z.number().int().min(0).max(10_000),
  nature: z.string().max(16),
});
export const fattureInCloudConfigSchema = z
  .strictObject({
    payments: z.partialRecord(paymentKind, paymentMapping),
    vat: z.record(vatCode, vatRule),
    template: z.number().int().nonnegative().nullable(),
    auto_send_sdi: z.boolean().default(false),
    issuer_timezone: z
      .string()
      .default('Europe/Rome')
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }),
  })
  .superRefine((config, issue) => {
    for (const key of ['EU_B2B', 'EXTRA_B2B'] as const) {
      const rule = config.vat[key];
      if (rule !== undefined && (rule.rate_bps !== 0 || !/^N[1-7](?:\.\d)?$/.test(rule.nature))) {
        issue.addIssue({
          code: 'custom',
          path: ['vat', key],
          message: 'B2B reverse-charge rules require a zero-rate VAT type with a nature code',
        });
      }
    }
  });
export type FattureInCloudConfig = z.infer<typeof fattureInCloudConfigSchema>;

const EU_VAT_COUNTRIES = new Set([
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
]);

export function isEuVatCountry(country: string): boolean {
  return EU_VAT_COUNTRIES.has(country);
}

const publishSchema = z.strictObject({
  appId: z.literal('fattureincloud'),
  revision: z.uuid(),
  companyId: z.number().int().positive(),
  config: fattureInCloudConfigSchema,
});

interface ConfigRow {
  revision: string;
  company_id: number;
  config_json: string;
}

/** Publishes a non-secret, immutable settings snapshot used by checkout and payment workers. */
export function publishFattureInCloudConfig(ctx: CrmContext, input: unknown): { revision: string } {
  const parsed = publishSchema.safeParse(input);
  if (!parsed.success) {
    throw invalid(
      'config',
      parsed.error.issues[0]?.message ?? 'invalid Fatture in Cloud configuration',
    );
  }
  const value = parsed.data;
  const configJson = JSON.stringify(value.config);
  const existing = ctx.db.all<ConfigRow>(
    `SELECT revision, company_id, config_json FROM crm_fic_config_revisions WHERE revision = ?`,
    value.revision,
  )[0];
  if (existing !== undefined) {
    if (existing.company_id !== value.companyId || existing.config_json !== configJson) {
      throw new CrmError('conflict', 'configuration revision already exists with different values');
    }
  } else {
    ctx.db.run(
      `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      value.revision,
      value.companyId,
      configJson,
      ctx.actor.id,
      ctx.now(),
    );
  }
  ctx.db.run(
    `INSERT INTO crm_fic_config (id, revision, updated_by, updated_at) VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET revision = excluded.revision,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    value.revision,
    ctx.actor.id,
    ctx.now(),
  );
  return { revision: value.revision };
}

/** Retires the current pointer while preserving all historical revisions and fiscal documents. */
export function disableFattureInCloudConfig(ctx: CrmContext): { disabled: true } {
  ctx.db.run(`DELETE FROM crm_fic_config WHERE id = 1`);
  return { disabled: true };
}

export function currentFattureInCloudConfig(
  ctx: CrmContext,
): (ConfigRow & { config: FattureInCloudConfig }) | null {
  const row = ctx.db.all<ConfigRow>(
    `SELECT r.revision, r.company_id, r.config_json
     FROM crm_fic_config c JOIN crm_fic_config_revisions r ON r.revision = c.revision
     WHERE c.id = 1`,
  )[0];
  if (row === undefined) return null;
  const config = fattureInCloudConfigSchema.safeParse(JSON.parse(row.config_json));
  if (!config.success)
    throw new CrmError('conflict', 'saved Fatture in Cloud configuration is invalid');
  return { ...row, config: config.data };
}

/** Published settings and documents of the link; the state of the app itself is in the registry (D1). */
export function fattureInCloudStatus(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): Pick<FattureInCloudStatus, 'settings' | 'documents'> {
  const current = currentFattureInCloudConfig(ctx);
  const updatedAt = ctx.db.all<{ updated_at: number }>(
    `SELECT updated_at FROM crm_fic_config WHERE id = 1`,
  )[0]?.updated_at;
  const count = ctx.db.all<{
    pending: number | null;
    created: number | null;
    attention: number | null;
    last_created_at: number | null;
  }>(
    `SELECT SUM(status IN ('pending', 'claimed')) AS pending, SUM(status = 'created') AS created,
       SUM(status IN ('failed', 'uncertain', 'held')) AS attention,
       MAX(CASE WHEN status = 'created' THEN updated_at END) AS last_created_at
     FROM crm_fic_documents`,
  )[0];
  const lastError = ctx.db.all<{ message: string | null }>(
    `SELECT IFNULL(reconciliation_error, last_error) AS message FROM crm_fic_documents
     WHERE status IN ('failed', 'uncertain', 'held') ORDER BY updated_at DESC, id DESC LIMIT 1`,
  )[0];
  return {
    settings:
      current === null
        ? null
        : {
            company_id: current.company_id,
            auto_send_sdi: current.config.auto_send_sdi,
            issuer_timezone: current.config.issuer_timezone,
            payment_methods: Object.keys(current.config.payments).sort(),
            vat_rules: Object.keys(current.config.vat).sort(),
            updated_at: toIso(updatedAt ?? 0),
          },
    documents: {
      pending: count?.pending ?? 0,
      created: count?.created ?? 0,
      attention: count?.attention ?? 0,
      last_created_at: toIso(count?.last_created_at ?? null),
      last_error: lastError?.message ?? null,
    },
  };
}

export function fattureInCloudConfigAtRevision(
  ctx: CrmContext,
  revision: string,
): FattureInCloudConfig | null {
  const row = ctx.db.all<{ config_json: string }>(
    `SELECT config_json FROM crm_fic_config_revisions WHERE revision = ?`,
    revision,
  )[0];
  if (row === undefined) return null;
  const config = fattureInCloudConfigSchema.safeParse(JSON.parse(row.config_json));
  if (!config.success)
    throw new CrmError('conflict', 'saved Fatture in Cloud configuration is invalid');
  return config.data;
}

/** Provisional checkout rate: EU B2B is repriced after VIES verifies the zero-rate case. */
export function checkoutVatRateBps(
  config: FattureInCloudConfig,
  input: { country: string; customerType: 'private' | 'business' },
): number | undefined {
  const key =
    input.customerType === 'business' &&
    input.country !== 'IT' &&
    !EU_VAT_COUNTRIES.has(input.country)
      ? 'EXTRA_B2B'
      : input.country;
  return config.vat[key]?.rate_bps;
}

/** Every checkout country rule must be mapped before checkout billing is enabled for its buyer type. */
export function checkoutVatMappingComplete(
  config: FattureInCloudConfig,
  input: { country: string; customerType: 'private' | 'business' },
): boolean {
  if (
    input.customerType === 'business' &&
    input.country !== 'IT' &&
    !isEuVatCountry(input.country)
  ) {
    const extraEu = config.vat.EXTRA_B2B;
    return (
      extraEu !== undefined && extraEu.rate_bps === 0 && /^N[1-7](?:\.\d)?$/.test(extraEu.nature)
    );
  }
  if (config.vat[input.country] === undefined) return false;
  if (
    input.customerType === 'business' &&
    input.country !== 'IT' &&
    isEuVatCountry(input.country)
  ) {
    const reverseCharge = config.vat.EU_B2B;
    return (
      reverseCharge !== undefined &&
      reverseCharge.rate_bps === 0 &&
      /^N[1-7](?:\.\d)?$/.test(reverseCharge.nature)
    );
  }
  return true;
}

/** Adds one durable invoice job for each successful, positive payment on a billed checkout. */
export function enqueueFattureInCloudInvoice(
  ctx: CrmContext,
  input: { orderId: string; paymentId: string; amountMinor: number; currency: string },
): void {
  if (input.amountMinor <= 0) return;
  const profile = ctx.db.all<{
    config_revision: string;
    tax_country: string;
    customer_type: 'private' | 'business';
  }>(
    `SELECT config_revision, tax_country, customer_type FROM crm_fic_order_profiles WHERE order_id = ?`,
    input.orderId,
  )[0];
  if (profile === undefined) return;
  const needsVies =
    profile.customer_type === 'business' &&
    profile.tax_country !== 'IT' &&
    isEuVatCountry(profile.tax_country);
  const pdfErasureGeneration = readPdfErasureGeneration(ctx, input.orderId);
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_fic_documents
       (id, kind, order_id, payment_id, config_revision, vies_status, payment_amount_minor, amount_minor,
        currency, status, next_attempt_at, created_at, updated_at, pdf_erasure_generation)
     VALUES (?, 'invoice', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    ctx.newId(),
    input.orderId,
    input.paymentId,
    profile.config_revision,
    needsVies ? 'pending' : 'not_required',
    input.amountMinor,
    input.amountMinor,
    input.currency,
    now,
    now,
    now,
    pdfErasureGeneration,
  );
}

function readPdfErasureGeneration(ctx: CrmContext, orderId: string): number {
  const row = ctx.db.all<{ generation: number }>(
    `SELECT c.fic_pdf_erasure_generation AS generation
     FROM crm_orders o JOIN crm_contacts c ON c.id = o.contact_id
     WHERE o.id = ?`,
    orderId,
  )[0];
  if (row === undefined)
    throw new CrmError('conflict', 'Fatture in Cloud order contact disappeared');
  return row.generation;
}

/** Persists refund shares and one credit-note job per affected payment invoice. */
export function enqueueFattureInCloudCreditNotes(
  ctx: CrmContext,
  input: {
    refundId: string;
    orderId: string;
    allocations: readonly { paymentId: string; amountMinor: number }[];
  },
): void {
  const profile = ctx.db.all<{ config_revision: string }>(
    `SELECT config_revision FROM crm_fic_order_profiles WHERE order_id = ?`,
    input.orderId,
  )[0];
  if (profile === undefined) return;
  const pdfErasureGeneration = readPdfErasureGeneration(ctx, input.orderId);
  const now = ctx.now();
  for (const allocation of input.allocations) {
    ctx.db.run(
      `INSERT INTO crm_fic_refund_allocations (refund_id, payment_id, order_id, amount_minor, currency, created_at)
       SELECT ?, ?, ?, ?, currency, ? FROM crm_payments WHERE id = ?`,
      input.refundId,
      allocation.paymentId,
      input.orderId,
      allocation.amountMinor,
      now,
      allocation.paymentId,
    );
  }
  for (const allocation of input.allocations) {
    const invoice = ctx.db.all<{
      vies_status: string;
      vies_checked_at: number | null;
      vat_rate_bps: number | null;
      vat_type_id: number | null;
      vat_reason: string | null;
    }>(
      `SELECT vies_status, vies_checked_at, vat_rate_bps, vat_type_id, vat_reason
       FROM crm_fic_documents WHERE kind = 'invoice' AND payment_id = ?`,
      allocation.paymentId,
    )[0];
    const payment = ctx.db.all<{ amount_minor: number; currency: string }>(
      `SELECT amount_minor, currency FROM crm_payments WHERE id = ?`,
      allocation.paymentId,
    )[0];
    if (payment === undefined) throw new CrmError('conflict', 'refund payment disappeared');
    const retryVies = invoice?.vies_status === 'pending' || invoice?.vies_status === 'unavailable';
    ctx.db.run(
      `INSERT INTO crm_fic_documents
         (id, kind, order_id, payment_id, refund_id, config_revision, vies_status, vies_checked_at,
          vat_rate_bps, vat_type_id, vat_reason, payment_amount_minor, amount_minor, currency,
          status, next_attempt_at, created_at, updated_at, pdf_erasure_generation)
       VALUES (?, 'credit_note', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      ctx.newId(),
      input.orderId,
      allocation.paymentId,
      input.refundId,
      profile.config_revision,
      retryVies ? 'pending' : (invoice?.vies_status ?? 'pending'),
      retryVies ? null : (invoice?.vies_checked_at ?? null),
      invoice?.vat_rate_bps ?? null,
      invoice?.vat_type_id ?? null,
      invoice?.vat_reason ?? null,
      payment.amount_minor,
      allocation.amountMinor,
      payment.currency,
      now,
      now,
      now,
      pdfErasureGeneration,
    );
  }
}

/** Holds unissued credit notes and retains evidence when a successful Stripe refund later fails. */
export function reconcileFattureInCloudStripeRefundFailure(
  ctx: CrmContext,
  input: {
    refundId: string;
    paymentId: string;
    currency: string;
    providerReason: string | null;
  },
): { reconciled: boolean } {
  const refund = ctx.db.all<{ id: string; order_id: string }>(
    `SELECT id, order_id FROM crm_refunds
     WHERE transaction_id = ? AND payment_id = ?`,
    `stripe:${input.refundId}`,
    input.paymentId,
  )[0];
  if (refund === undefined) return { reconciled: false };
  const documents = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_fic_documents
     WHERE kind = 'credit_note' AND refund_id = ? AND payment_id = ?`,
    refund.id,
    input.paymentId,
  );
  if (documents.length === 0) return { reconciled: false };
  const now = ctx.now();
  const error = 'stripe_refund_failed_after_success';
  for (const document of documents) {
    ctx.db.run(
      `INSERT OR IGNORE INTO crm_fic_refund_reconciliation_events
         (id, document_id, refund_id, stripe_refund_id, payment_id, currency, provider_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ctx.newId(),
      document.id,
      refund.id,
      input.refundId,
      input.paymentId,
      input.currency,
      input.providerReason?.slice(0, 500) ?? null,
      now,
    );
    ctx.db.run(
      `UPDATE crm_fic_documents SET reconciliation_error = ?,
         status = CASE WHEN status = 'created' THEN status ELSE 'held' END,
         last_error = CASE WHEN status = 'created' THEN last_error ELSE ? END,
         next_attempt_at = CASE WHEN status = 'created' THEN next_attempt_at ELSE ? END,
         lease_token = NULL, lease_until = NULL, updated_at = ?
       WHERE id = ? AND kind = 'credit_note' AND refund_id = ? AND payment_id = ?`,
      error,
      error,
      now + 365 * 24 * 60 * 60_000,
      now,
      document.id,
      refund.id,
      input.paymentId,
    );
  }
  return { reconciled: true };
}

export interface FattureInCloudDocumentJob {
  document: {
    id: string;
    kind: 'invoice' | 'credit_note';
    order_id: string;
    payment_id: string;
    refund_id: string | null;
    config_revision: string;
    vies_status: string;
    vies_checked_at: number | null;
    vat_rate_bps: number | null;
    vat_type_id: number | null;
    vat_reason: string | null;
    payment_amount_minor: number;
    amount_minor: number;
    currency: string;
    status: string;
    previous_status: string;
    attempts: number;
    last_error: string | null;
    lease_token: string;
    remote_company_id: number | null;
    remote_document_id: number | null;
    remote_number: string | null;
    remote_numeration: string | null;
    remote_year: number | null;
    sdi_status: string | null;
    pdf_r2_key: string | null;
    private_pdf_erased: boolean;
    remote_identity_confirmed: boolean;
  };
  company_id: number;
  config: FattureInCloudConfig;
  profile: {
    country: string;
    customer_type: 'private' | 'business';
    ad_key: string | null;
    protected_data: string | null;
  };
  order: {
    id: string;
    number: string;
    contact_id: string;
    items: Array<{
      name: string;
      description: string | null;
      tax_rate_bps: number;
      total_minor: number;
    }>;
  };
  payment: { method: z.infer<typeof paymentKind>; paid_at: number };
  refund: { refunded_at: number } | null;
  original_invoice: {
    status: string;
    last_error: string | null;
    remote_company_id: number | null;
    remote_document_id: number | null;
    remote_number: string | null;
    remote_numeration: string | null;
    remote_year: number | null;
  } | null;
}

interface FattureInCloudOrderDocumentRow {
  id: string;
  kind: FattureInCloudDocument['kind'];
  payment_id: string;
  refund_id: string | null;
  status: FattureInCloudDocument['status'];
  amount_minor: number;
  currency: string;
  vies_status: FattureInCloudDocument['vies_status'];
  vies_checked_at: number | null;
  vat_rate_bps: number | null;
  remote_number: string | null;
  remote_numeration: string | null;
  remote_year: number | null;
  sdi_status: string | null;
  pdf_r2_key: string | null;
  pdf_erased_at: number | null;
  remote_identity_confirmed: number;
  attempts: number;
  next_attempt_at: number;
  last_error: string | null;
  reconciliation_error: string | null;
  created_at: number;
  updated_at: number;
}

export function listFattureInCloudOrderDocuments(
  ctx: CrmContext,
  input: { orderId: string; limit: number; cursor?: string },
): Page<FattureInCloudDocument> {
  getOrderRow(ctx, input.orderId);
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const at = cursor === null ? null : Number(cursor.v);
  const rows = ctx.db.all<FattureInCloudOrderDocumentRow>(
    `SELECT id, kind, payment_id, refund_id, status, amount_minor, currency, vies_status,
              vies_checked_at, vat_rate_bps, remote_number, remote_numeration, remote_year, sdi_status, pdf_r2_key,
              pdf_erased_at,
            attempts, next_attempt_at, last_error, reconciliation_error, created_at, updated_at
     FROM crm_fic_documents WHERE order_id = ?
       AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    input.orderId,
    at,
    at,
    at,
    cursor?.id ?? null,
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    data: page.map((row) => ({
      id: row.id,
      kind: row.kind,
      payment_id: row.payment_id,
      refund_id: row.refund_id,
      status: row.status,
      amount_minor: row.amount_minor,
      currency: row.currency,
      vies_status: row.vies_status,
      vies_checked_at: toIso(row.vies_checked_at),
      vat_rate_bps: row.vat_rate_bps,
      remote_number: row.remote_number,
      remote_numeration: row.remote_numeration,
      remote_year: row.remote_year,
      sdi_status: row.sdi_status,
      pdf_available:
        row.status === 'created' && row.pdf_r2_key !== null && row.pdf_erased_at === null,
      attempts: row.attempts,
      next_attempt_at: toIso(row.next_attempt_at),
      last_error: row.last_error,
      reconciliation_error: row.reconciliation_error,
      created_at: toIso(row.created_at),
      updated_at: toIso(row.updated_at),
    })),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.created_at, id: last.id })
        : null,
  };
}

export function getFattureInCloudOrderPdf(
  ctx: CrmContext,
  input: { orderId: string; documentId: string },
): { key: string; filename: string } {
  getOrderRow(ctx, input.orderId);
  const row = ctx.db.all<{ pdf_r2_key: string | null }>(
    `SELECT pdf_r2_key FROM crm_fic_documents
     WHERE id = ? AND order_id = ? AND status = 'created' AND pdf_erased_at IS NULL`,
    input.documentId,
    input.orderId,
  )[0];
  if (row === undefined || row.pdf_r2_key === null)
    throw notFound('Fatture in Cloud PDF', input.documentId);
  return { key: row.pdf_r2_key, filename: `fattureincloud-${input.documentId}.pdf` };
}

export function retryFattureInCloudOrderDocument(
  ctx: CrmContext,
  input: {
    orderId: string;
    documentId: string;
    confirmNoMatch: boolean;
    confirmRemoteCorrection?: boolean;
  },
): { scheduled: true } {
  getOrderRow(ctx, input.orderId);
  const row = ctx.db.all<{
    status: string;
    last_error: string | null;
    reconciliation_error: string | null;
    kind: string;
    remote_document_id: number | null;
  }>(
    `SELECT status, last_error, reconciliation_error, kind, remote_document_id
     FROM crm_fic_documents WHERE id = ? AND order_id = ?`,
    input.documentId,
    input.orderId,
  )[0];
  if (row === undefined) throw notFound('Fatture in Cloud document', input.documentId);
  if (row.reconciliation_error !== null) {
    throw new CrmError('conflict', 'Fatture in Cloud document requires refund reconciliation');
  }
  if (!['pending', 'failed', 'held', 'uncertain'].includes(row.status)) {
    throw new CrmError(
      'conflict',
      'Fatture in Cloud document cannot be retried in its current state',
    );
  }
  if (row.last_error === 'duplicate_remote_documents') {
    throw new CrmError('conflict', 'duplicate remote documents require manual reconciliation');
  }
  const requiresConfirmation = row.last_error === 'uncertain_create_no_match';
  if (requiresConfirmation !== input.confirmNoMatch) {
    throw invalid(
      'confirmNoMatch',
      requiresConfirmation
        ? 'confirm that no matching document exists in Fatture in Cloud before creating it again'
        : 'confirmation is only accepted after an uncertain create with no remote match',
    );
  }
  const confirmRemoteCorrection = input.confirmRemoteCorrection === true;
  const correctionEligible =
    row.status === 'held' &&
    row.kind === 'invoice' &&
    row.remote_document_id !== null &&
    (row.last_error === 'sdi_xml_invalid' || row.last_error === 'remote_document_mismatch');
  if (confirmRemoteCorrection && (input.confirmNoMatch || !correctionEligible)) {
    throw invalid(
      'confirmRemoteCorrection',
      'confirmation is only accepted for a held invoice linked to a corrected remote document',
    );
  }
  const status = input.confirmNoMatch || confirmRemoteCorrection ? 'pending' : row.status;
  const lastError = input.confirmNoMatch || confirmRemoteCorrection ? null : row.last_error;
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET status = ?, last_error = ?,
       remote_identity_confirmed = CASE WHEN ? THEN 1 ELSE remote_identity_confirmed END,
       next_attempt_at = ?,
       updated_at = ?, lease_token = NULL, lease_until = NULL
     WHERE id = ? AND order_id = ? AND status IN ('pending', 'failed', 'held', 'uncertain')
     RETURNING id`,
    status,
    lastError,
    Number(confirmRemoteCorrection),
    ctx.now(),
    ctx.now(),
    input.documentId,
    input.orderId,
  )[0];
  if (updated === undefined)
    throw new CrmError('conflict', 'Fatture in Cloud document changed during retry');
  return { scheduled: true };
}

export function refreshFattureInCloudOrderSdi(
  ctx: CrmContext,
  input: { orderId: string; documentId: string },
): { scheduled: true } {
  getOrderRow(ctx, input.orderId);
  const row = ctx.db.all<{
    status: string;
    remote_document_id: number | null;
    country: string | null;
    reconciliation_error: string | null;
  }>(
    `SELECT d.status, d.remote_document_id, d.reconciliation_error, p.tax_country AS country
     FROM crm_fic_documents d LEFT JOIN crm_fic_order_profiles p ON p.order_id = d.order_id
     WHERE d.id = ? AND d.order_id = ? AND d.kind = 'invoice'`,
    input.documentId,
    input.orderId,
  )[0];
  if (row === undefined) throw notFound('Fatture in Cloud invoice', input.documentId);
  if (
    row.status !== 'created' ||
    row.remote_document_id === null ||
    row.country !== 'IT' ||
    row.reconciliation_error !== null
  ) {
    throw new CrmError('conflict', 'Fatture in Cloud SdI status cannot be refreshed');
  }
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET last_error = 'sdi_refresh_requested', next_attempt_at = ?,
       updated_at = ? WHERE id = ? AND order_id = ? AND status = 'created'
       AND remote_document_id IS NOT NULL AND reconciliation_error IS NULL
     RETURNING id`,
    ctx.now(),
    ctx.now(),
    input.documentId,
    input.orderId,
  )[0];
  if (updated === undefined)
    throw new CrmError('conflict', 'Fatture in Cloud document changed during SdI refresh');
  return { scheduled: true };
}

interface ClaimedDocumentRow {
  id: string;
  kind: 'invoice' | 'credit_note';
  order_id: string;
  payment_id: string;
  refund_id: string | null;
  config_revision: string;
  vies_status: string;
  vies_checked_at: number | null;
  vat_rate_bps: number | null;
  vat_type_id: number | null;
  vat_reason: string | null;
  payment_amount_minor: number;
  amount_minor: number;
  currency: string;
  status: string;
  lease_token: string;
  remote_company_id: number | null;
  remote_document_id: number | null;
  remote_number: string | null;
  remote_numeration: string | null;
  remote_year: number | null;
  sdi_status: string | null;
  pdf_r2_key: string | null;
  pdf_erased_at: number | null;
  remote_identity_confirmed: number;
  attempts: number;
  last_error: string | null;
  company_id: number;
  config_json: string;
  tax_country: string;
  customer_type: 'private' | 'business';
  ad_key: string | null;
  protected_data: string | null;
  order_number: string;
  contact_id: string;
  payment_method: z.infer<typeof paymentKind>;
  paid_at: number;
  refunded_at: number | null;
  original_status: string | null;
  original_last_error: string | null;
  original_vies_status: string | null;
  original_vies_checked_at: number | null;
  original_vat_rate_bps: number | null;
  original_vat_type_id: number | null;
  original_vat_reason: string | null;
  original_remote_company_id: number | null;
  original_remote_document_id: number | null;
  original_remote_number: string | null;
  original_remote_numeration: string | null;
  original_remote_year: number | null;
}

/** Claims due jobs with a lease; expired workers can be reclaimed without losing document identity. */
export function claimFattureInCloudDocuments(
  ctx: CrmContext,
  input: { appId: 'fattureincloud'; limit?: number },
): FattureInCloudDocumentJob[] {
  if (input.appId !== 'fattureincloud') throw new CrmError('forbidden', 'invalid app');
  if (readOutboundHold(ctx).held) return [];
  const limit = Math.min(10, Math.max(1, input.limit ?? 1));
  const now = ctx.now();
  const candidates = ctx.db.all<{ id: string; status: string }>(
    `SELECT id, status FROM crm_fic_documents
     WHERE reconciliation_error IS NULL AND (
       (status IN ('pending', 'failed', 'held', 'uncertain') AND next_attempt_at <= ?)
        OR (status = 'created' AND next_attempt_at <= ? AND
            (last_error IN ('sdi_refresh_requested', 'sdi_refresh_failed') OR
             sdi_status IN ('attempt', 'pending', 'processing')) AND
            (lease_token IS NULL OR lease_until <= ?))
        OR (status = 'claimed' AND lease_until <= ?))
     ORDER BY next_attempt_at, created_at, id LIMIT ?`,
    now,
    now,
    now,
    now,
    limit,
  );
  const jobs: FattureInCloudDocumentJob[] = [];
  for (const candidate of candidates) {
    const leaseToken = ctx.newId();
    const claimed = ctx.db.all<{ id: string }>(
      `UPDATE crm_fic_documents SET status = CASE WHEN status = 'created' THEN 'created' ELSE 'claimed' END,
         attempts = attempts + 1,
         lease_token = ?, lease_until = ?, updated_at = ?
       WHERE id = ? AND reconciliation_error IS NULL AND (
         (status IN ('pending', 'failed', 'held', 'uncertain') AND next_attempt_at <= ?) OR
         (status = 'created' AND next_attempt_at <= ? AND
           (last_error IN ('sdi_refresh_requested', 'sdi_refresh_failed') OR
            sdi_status IN ('attempt', 'pending', 'processing')) AND
           (lease_token IS NULL OR lease_until <= ?)) OR
         (status = 'claimed' AND lease_until <= ?)
       ) RETURNING id`,
      leaseToken,
      now + 300_000,
      now,
      candidate.id,
      now,
      now,
      now,
      now,
    )[0];
    if (claimed === undefined) continue;
    const row = ctx.db.all<ClaimedDocumentRow>(
      `SELECT d.*, r.company_id, r.config_json, p.tax_country, p.customer_type,
              private.ad_key, private.protected_data, o.number AS order_number, o.contact_id,
              payment.method AS payment_method, payment.paid_at, refund.refunded_at,
              original.status AS original_status,
              original.last_error AS original_last_error,
              original.vies_status AS original_vies_status,
              original.vies_checked_at AS original_vies_checked_at,
              original.vat_rate_bps AS original_vat_rate_bps,
              original.vat_type_id AS original_vat_type_id,
              original.vat_reason AS original_vat_reason,
              original.remote_company_id AS original_remote_company_id,
              original.remote_document_id AS original_remote_document_id,
              original.remote_number AS original_remote_number,
              original.remote_numeration AS original_remote_numeration,
              original.remote_year AS original_remote_year
       FROM crm_fic_documents d
       JOIN crm_fic_config_revisions r ON r.revision = d.config_revision
       LEFT JOIN crm_fic_documents original ON original.payment_id = d.payment_id AND original.kind = 'invoice'
       JOIN crm_fic_order_profiles p ON p.order_id = d.order_id
       LEFT JOIN crm_fic_order_private_data private ON private.order_id = d.order_id
       JOIN crm_orders o ON o.id = d.order_id
       JOIN crm_payments payment ON payment.id = d.payment_id
       LEFT JOIN crm_refunds refund ON refund.id = d.refund_id
       WHERE d.id = ? AND d.lease_token = ?`,
      candidate.id,
      leaseToken,
    )[0];
    if (row === undefined)
      throw new CrmError('conflict', 'claimed Fatture in Cloud job disappeared');
    if (
      row.kind === 'credit_note' &&
      row.original_remote_document_id !== null &&
      (row.original_status === 'created' || row.original_last_error?.startsWith('pdf_') === true) &&
      row.vat_type_id === null &&
      row.original_vat_type_id !== null &&
      row.original_vat_rate_bps !== null &&
      row.original_vat_reason !== null &&
      row.original_vies_status !== null
    ) {
      const copied = ctx.db.all<{ id: string }>(
        `UPDATE crm_fic_documents SET vies_status = ?, vies_checked_at = ?, vat_rate_bps = ?,
           vat_type_id = ?, vat_reason = ?, updated_at = ?
         WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ?
           AND kind = 'credit_note' AND vat_type_id IS NULL RETURNING id`,
        row.original_vies_status,
        row.original_vies_checked_at,
        row.original_vat_rate_bps,
        row.original_vat_type_id,
        row.original_vat_reason,
        now,
        row.id,
        leaseToken,
        now,
      )[0];
      if (copied === undefined)
        throw new CrmError('conflict', 'credit note VAT could not be copied from its invoice');
      row.vies_status = row.original_vies_status;
      row.vies_checked_at = row.original_vies_checked_at;
      row.vat_rate_bps = row.original_vat_rate_bps;
      row.vat_type_id = row.original_vat_type_id;
      row.vat_reason = row.original_vat_reason;
    }
    let rawConfig: unknown;
    try {
      rawConfig = JSON.parse(row.config_json) as unknown;
    } catch {
      throw new CrmError('conflict', 'saved Fatture in Cloud configuration is invalid');
    }
    const parsedConfig = fattureInCloudConfigSchema.safeParse(rawConfig);
    if (!parsedConfig.success)
      throw new CrmError('conflict', 'saved Fatture in Cloud configuration is invalid');
    const items = ctx.db.all<{
      name: string;
      description: string | null;
      tax_rate_bps: number;
      total_minor: number;
    }>(
      `SELECT name, description, tax_rate_bps, total_minor
       FROM crm_order_items WHERE order_id = ? ORDER BY position, id`,
      row.order_id,
    );
    jobs.push({
      document: {
        id: row.id,
        kind: row.kind,
        order_id: row.order_id,
        payment_id: row.payment_id,
        refund_id: row.refund_id,
        config_revision: row.config_revision,
        vies_status: row.vies_status,
        vies_checked_at: row.vies_checked_at,
        vat_rate_bps: row.vat_rate_bps,
        vat_type_id: row.vat_type_id,
        vat_reason: row.vat_reason,
        payment_amount_minor: row.payment_amount_minor,
        amount_minor: row.amount_minor,
        currency: row.currency,
        status: row.status,
        previous_status: candidate.status,
        attempts: row.attempts,
        last_error: row.last_error,
        lease_token: leaseToken,
        remote_company_id: row.remote_company_id,
        remote_document_id: row.remote_document_id,
        remote_number: row.remote_number,
        remote_numeration: row.remote_numeration,
        remote_year: row.remote_year,
        sdi_status: row.sdi_status,
        pdf_r2_key: row.pdf_erased_at === null ? row.pdf_r2_key : null,
        private_pdf_erased: row.pdf_erased_at !== null,
        remote_identity_confirmed: row.remote_identity_confirmed === 1,
      },
      company_id: row.company_id,
      config: parsedConfig.data,
      profile: {
        country: row.tax_country,
        customer_type: row.customer_type,
        ad_key: row.ad_key,
        protected_data: row.protected_data,
      },
      order: { id: row.order_id, number: row.order_number, contact_id: row.contact_id, items },
      payment: { method: row.payment_method, paid_at: row.paid_at },
      refund: row.refunded_at === null ? null : { refunded_at: row.refunded_at },
      original_invoice:
        row.original_remote_document_id === null
          ? null
          : {
              status: row.original_status ?? 'pending',
              last_error: row.original_last_error,
              remote_company_id: row.original_remote_company_id,
              remote_document_id: row.original_remote_document_id,
              remote_number: row.original_remote_number,
              remote_numeration: row.original_remote_numeration,
              remote_year: row.original_remote_year,
            },
    });
  }
  return jobs;
}

const jobLease = z.strictObject({
  id: z.string().min(1).max(64),
  leaseToken: z.string().min(1).max(64),
});

function assertFattureInCloudLease(
  ctx: CrmContext,
  input: z.infer<typeof jobLease>,
  allowCreated = false,
): void {
  const lease = ctx.db.all<{ status: string }>(
    `SELECT status FROM crm_fic_documents
     WHERE id = ? AND lease_token = ? AND lease_until > ?
       AND (status = 'claimed' OR (? = 1 AND status = 'created' AND remote_document_id IS NOT NULL))`,
    input.id,
    input.leaseToken,
    ctx.now(),
    allowCreated ? 1 : 0,
  )[0];
  if (lease === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
}

export function resolveFattureInCloudDocumentTax(
  ctx: CrmContext,
  input: z.infer<typeof jobLease> & {
    viesStatus: 'not_required' | 'valid' | 'invalid' | 'unavailable';
    viesCheckedAt: number | null;
    vatRateBps?: number;
    vatTypeId?: number;
    vatReason?: string;
  },
): { updated: true } {
  assertFattureInCloudLease(ctx, input);
  if (
    (input.viesStatus === 'not_required' && input.viesCheckedAt !== null) ||
    (input.viesStatus !== 'not_required' && input.viesCheckedAt === null)
  ) {
    throw invalid('viesStatus', 'VIES status and check date do not match');
  }
  const document = ctx.db.all<{
    kind: string;
    order_id: string;
    vies_status: string;
    vat_rate_bps: number | null;
  }>(
    `SELECT kind, order_id, vies_status, vat_rate_bps FROM crm_fic_documents WHERE id = ?`,
    input.id,
  )[0];
  if (document === undefined) throw notFound('Fatture in Cloud document job', input.id);
  const profile = ctx.db.all<{ tax_country: string; customer_type: string }>(
    `SELECT tax_country, customer_type FROM crm_fic_order_profiles WHERE order_id = ?`,
    document.order_id,
  )[0];
  const euBusinessReverseCharge =
    profile?.customer_type === 'business' &&
    profile.tax_country !== 'IT' &&
    isEuVatCountry(profile.tax_country);
  if (
    input.viesStatus === 'valid' &&
    euBusinessReverseCharge &&
    (input.vatRateBps !== 0 || input.vatTypeId === undefined)
  ) {
    throw invalid('vatRateBps', 'valid EU VIES status requires the configured zero-rate type');
  }
  if (
    document.kind === 'invoice' &&
    input.viesStatus === 'valid' &&
    euBusinessReverseCharge &&
    (document.vies_status !== 'valid' || document.vat_rate_bps !== 0)
  ) {
    const order = ctx.db.all<{ prices_include_vat: number }>(
      `SELECT prices_include_vat FROM crm_orders WHERE id = ?`,
      document.order_id,
    )[0];
    if (order?.prices_include_vat !== 1) {
      throw new CrmError('conflict', 'EU reverse-charge order is not using VAT-inclusive pricing');
    }
  }
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET vies_status = ?, vies_checked_at = ?,
       vat_rate_bps = ?, vat_type_id = ?, vat_reason = ?, updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ? RETURNING id`,
    input.viesStatus,
    input.viesCheckedAt,
    input.vatRateBps ?? null,
    input.vatTypeId ?? null,
    input.vatReason ?? null,
    ctx.now(),
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (updated === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  if (
    document.kind === 'invoice' &&
    input.viesStatus === 'valid' &&
    euBusinessReverseCharge &&
    (document.vies_status !== 'valid' || document.vat_rate_bps !== 0)
  ) {
    ctx.db.run(
      `UPDATE crm_order_items SET tax_rate_bps = 0, tax_minor = 0,
         total_minor = subtotal_minor - discount_minor WHERE order_id = ?`,
      document.order_id,
    );
    ctx.db.run(
      `UPDATE crm_orders SET tax_minor = 0, updated_at = ? WHERE id = ?`,
      ctx.now(),
      document.order_id,
    );
  }
  return { updated: true };
}

export function linkFattureInCloudRemoteDocument(
  ctx: CrmContext,
  input: z.infer<typeof jobLease> & {
    companyId: number;
    documentId: number;
    number: string;
    numeration?: string | null;
    year: number;
  },
): { linked: true } {
  assertFattureInCloudLease(ctx, input);
  const linked = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET remote_company_id = ?, remote_document_id = ?, remote_number = ?, remote_numeration = ?, remote_year = ?,
       last_error = NULL, updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ?
       AND remote_document_id IS NULL
       AND (remote_document_id IS NULL OR remote_document_id = ?)
     RETURNING id`,
    input.companyId,
    input.documentId,
    input.number,
    input.numeration ?? null,
    input.year,
    ctx.now(),
    input.id,
    input.leaseToken,
    ctx.now(),
    input.documentId,
  )[0];
  if (linked === undefined)
    throw new CrmError('conflict', 'Fatture in Cloud remote document conflicts with ledger');
  return { linked: true };
}

/**
 * Persist that a remote create may have started before calling Fatture in Cloud.
 * If the worker disappears after the POST, the next lease reconciles the marker
 * and cannot blindly issue the same invoice again.
 */
export function markFattureInCloudCreateStarted(
  ctx: CrmContext,
  input: z.infer<typeof jobLease>,
): { marked: true } {
  assertFattureInCloudLease(ctx, input);
  if (readOutboundHold(ctx).held)
    throw new CrmError('conflict', 'Workspace outbound hold is active.');
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET last_error = 'create_uncertain', updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ?
       AND remote_document_id IS NULL RETURNING id`,
    ctx.now(),
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (updated === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  return { marked: true };
}

/** Persist uncertainty before the non-idempotent SdI send request leaves the worker. */
export function markFattureInCloudSdiSendStarted(
  ctx: CrmContext,
  input: z.infer<typeof jobLease>,
): { marked: true } {
  assertFattureInCloudLease(ctx, input);
  if (readOutboundHold(ctx).held)
    throw new CrmError('conflict', 'Workspace outbound hold is active.');
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET sdi_status = 'uncertain', updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ?
       AND remote_document_id IS NOT NULL AND (sdi_status IS NULL OR sdi_status IN ('not_sent', 'uncertain'))
     RETURNING id`,
    ctx.now(),
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (updated === undefined)
    throw new CrmError('conflict', 'Fatture in Cloud SdI state changed before submission');
  return { marked: true };
}

export function attachFattureInCloudPdf(
  ctx: CrmContext,
  input: z.infer<typeof jobLease> & { pdfR2Key: string },
): { attached: true } | { attached: false; erased: true } {
  assertFattureInCloudLease(ctx, input);
  const document = ctx.db.all<{
    pdf_erasure_generation: number;
    pdf_erased_at: number | null;
    pdf_r2_key: string | null;
    pdf_upload_r2_key: string | null;
    fic_pdf_erasure_active: number;
    fic_pdf_erasure_generation: number;
  }>(
    `SELECT d.pdf_erasure_generation, d.pdf_erased_at, d.pdf_r2_key, d.pdf_upload_r2_key,
            c.fic_pdf_erasure_active, c.fic_pdf_erasure_generation
     FROM crm_fic_documents d
     JOIN crm_orders o ON o.id = d.order_id
     JOIN crm_contacts c ON c.id = o.contact_id
     WHERE d.id = ? AND d.lease_token = ? AND d.status = 'claimed' AND d.lease_until > ?`,
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (document === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  if (
    document.pdf_erased_at !== null ||
    document.fic_pdf_erasure_active !== 0 ||
    document.pdf_erasure_generation !== document.fic_pdf_erasure_generation
  ) {
    return { attached: false, erased: true };
  }
  if (document.pdf_upload_r2_key !== input.pdfR2Key && document.pdf_r2_key !== input.pdfR2Key) {
    throw new CrmError('conflict', 'Fatture in Cloud PDF upload was not reserved');
  }
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET pdf_r2_key = ?, pdf_upload_r2_key = NULL, updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ?
       AND pdf_erased_at IS NULL
       AND EXISTS (
         SELECT 1 FROM crm_orders o JOIN crm_contacts c ON c.id = o.contact_id
         WHERE o.id = crm_fic_documents.order_id AND c.fic_pdf_erasure_active = 0
           AND c.fic_pdf_erasure_generation = crm_fic_documents.pdf_erasure_generation
       )
       AND (pdf_upload_r2_key = ? OR pdf_r2_key = ?) RETURNING id`,
    input.pdfR2Key,
    ctx.now(),
    input.id,
    input.leaseToken,
    ctx.now(),
    input.pdfR2Key,
    input.pdfR2Key,
  )[0];
  if (updated === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  return { attached: true };
}

export function reserveFattureInCloudPdfUpload(
  ctx: CrmContext,
  input: z.infer<typeof jobLease> & { pdfR2Key: string },
): { key: string | null; erased: boolean } {
  assertFattureInCloudLease(ctx, input);
  const document = ctx.db.all<{
    pdf_erasure_generation: number;
    pdf_erased_at: number | null;
    pdf_upload_r2_key: string | null;
    fic_pdf_erasure_active: number;
    fic_pdf_erasure_generation: number;
  }>(
    `SELECT d.pdf_erasure_generation, d.pdf_erased_at, d.pdf_upload_r2_key,
            c.fic_pdf_erasure_active, c.fic_pdf_erasure_generation
     FROM crm_fic_documents d
     JOIN crm_orders o ON o.id = d.order_id
     JOIN crm_contacts c ON c.id = o.contact_id
     WHERE d.id = ? AND d.lease_token = ? AND d.status = 'claimed' AND d.lease_until > ?`,
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (document === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  if (
    document.pdf_erased_at !== null ||
    document.fic_pdf_erasure_active !== 0 ||
    document.pdf_erasure_generation !== document.fic_pdf_erasure_generation
  ) {
    return { key: null, erased: true };
  }
  const key = document.pdf_upload_r2_key ?? input.pdfR2Key;
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET pdf_upload_r2_key = ?, updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = 'claimed' AND lease_until > ?
       AND pdf_erased_at IS NULL
       AND EXISTS (
         SELECT 1 FROM crm_orders o JOIN crm_contacts c ON c.id = o.contact_id
         WHERE o.id = crm_fic_documents.order_id AND c.fic_pdf_erasure_active = 0
           AND c.fic_pdf_erasure_generation = crm_fic_documents.pdf_erasure_generation
       ) RETURNING id`,
    key,
    ctx.now(),
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (updated === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  return { key, erased: false };
}

export function authorizeFattureInCloudPdfUpload(
  ctx: CrmContext,
  input: z.infer<typeof jobLease> & { pdfR2Key: string },
): { authorized: true; erased: false } | { authorized: false; erased: true } {
  assertFattureInCloudLease(ctx, input);
  const document = ctx.db.all<{
    pdf_erasure_generation: number;
    pdf_erased_at: number | null;
    pdf_r2_key: string | null;
    pdf_upload_r2_key: string | null;
    fic_pdf_erasure_active: number;
    fic_pdf_erasure_generation: number;
  }>(
    `SELECT d.pdf_erasure_generation, d.pdf_erased_at, d.pdf_r2_key, d.pdf_upload_r2_key,
            c.fic_pdf_erasure_active, c.fic_pdf_erasure_generation
     FROM crm_fic_documents d
     JOIN crm_orders o ON o.id = d.order_id
     JOIN crm_contacts c ON c.id = o.contact_id
     WHERE d.id = ? AND d.lease_token = ? AND d.status = 'claimed' AND d.lease_until > ?`,
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (document === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  if (
    document.pdf_erased_at !== null ||
    document.fic_pdf_erasure_active !== 0 ||
    document.pdf_erasure_generation !== document.fic_pdf_erasure_generation
  ) {
    return { authorized: false, erased: true };
  }
  if (document.pdf_upload_r2_key !== input.pdfR2Key && document.pdf_r2_key !== input.pdfR2Key) {
    throw new CrmError('conflict', 'Fatture in Cloud PDF upload was not reserved');
  }
  return { authorized: true, erased: false };
}

export function releaseFattureInCloudPdfUpload(
  ctx: CrmContext,
  input: { id: string; pdfR2Key: string },
): { released: boolean } {
  const updated = ctx.db.all<{ id: string }>(
    `UPDATE crm_fic_documents SET pdf_upload_r2_key = NULL, updated_at = ?
     WHERE id = ? AND pdf_erased_at IS NOT NULL AND pdf_upload_r2_key = ? RETURNING id`,
    ctx.now(),
    input.id,
    input.pdfR2Key,
  )[0];
  return { released: updated !== undefined };
}

export function getFattureInCloudPdfTarget(
  ctx: CrmContext,
  input: z.infer<typeof jobLease>,
): { key: string | null } {
  assertFattureInCloudLease(ctx, input);
  const row = ctx.db.all<{
    pdf_r2_key: string | null;
    pdf_erased_at: number | null;
    pdf_erasure_generation: number;
    fic_pdf_erasure_active: number;
    fic_pdf_erasure_generation: number;
  }>(
    `SELECT d.pdf_r2_key, d.pdf_erased_at, d.pdf_erasure_generation,
            c.fic_pdf_erasure_active, c.fic_pdf_erasure_generation
     FROM crm_fic_documents d
     JOIN crm_orders o ON o.id = d.order_id
     JOIN crm_contacts c ON c.id = o.contact_id
     WHERE d.id = ? AND d.lease_token = ? AND d.status = 'claimed'`,
    input.id,
    input.leaseToken,
  )[0];
  if (row === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  return {
    key:
      row.pdf_erased_at === null &&
      row.fic_pdf_erasure_active === 0 &&
      row.pdf_erasure_generation === row.fic_pdf_erasure_generation
        ? row.pdf_r2_key
        : null,
  };
}

export function finishFattureInCloudDocument(
  ctx: CrmContext,
  input: z.infer<typeof jobLease> & {
    status: 'created' | 'failed' | 'held' | 'uncertain';
    nextAttemptAt: number;
    errorCode?: string;
    sdiStatus?: string;
    pdfR2Key?: string;
  },
): { status: string } {
  assertFattureInCloudLease(ctx, input, true);
  const existing = ctx.db.all<{ status: string; last_error: string | null }>(
    `SELECT status, last_error FROM crm_fic_documents
     WHERE id = ? AND lease_token = ? AND lease_until > ?
       AND (status = 'claimed' OR (status = 'created' AND remote_document_id IS NOT NULL))`,
    input.id,
    input.leaseToken,
    ctx.now(),
  )[0];
  if (existing === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  const leaseStatus = existing.status;
  if (leaseStatus === 'created' && input.status !== 'created') {
    throw new CrmError('conflict', 'created Fatture in Cloud documents are terminal');
  }
  const preserveMarker =
    input.status !== 'created' &&
    existing.last_error !== null &&
    protectedJobMarkers.has(existing.last_error) &&
    !explicitReconciliationMarkers.has(input.errorCode ?? '');
  const lastError = preserveMarker ? existing.last_error : (input.errorCode ?? null);
  const updated = ctx.db.all<{ status: string }>(
    `UPDATE crm_fic_documents SET status = ?, next_attempt_at = ?, last_error = ?,
       sdi_status = COALESCE(?, sdi_status),
       pdf_erased_at = CASE WHEN ? = 'created' AND NOT ${pdfUploadAllowedSql}
         THEN COALESCE(pdf_erased_at, ?) ELSE pdf_erased_at END,
       pdf_r2_key = CASE
         WHEN ? = 'created' AND (pdf_erased_at IS NOT NULL OR NOT ${pdfUploadAllowedSql})
           THEN COALESCE(pdf_r2_key, '${erasedPdfR2KeyPrefix}' || id)
         WHEN pdf_erased_at IS NULL AND ${pdfUploadAllowedSql}
           THEN COALESCE(?, pdf_r2_key)
         ELSE pdf_r2_key END,
       remote_identity_confirmed = CASE WHEN ? = 1 THEN 0 ELSE remote_identity_confirmed END,
       lease_token = NULL, lease_until = NULL, updated_at = ?
     WHERE id = ? AND lease_token = ? AND status = ? AND lease_until > ? RETURNING status`,
    input.status,
    input.nextAttemptAt,
    lastError,
    input.sdiStatus ?? null,
    input.status,
    ctx.now(),
    input.status,
    input.pdfR2Key ?? null,
    Number(input.status === 'created'),
    ctx.now(),
    input.id,
    input.leaseToken,
    leaseStatus,
    ctx.now(),
  )[0];
  if (updated === undefined) throw new CrmError('conflict', 'Fatture in Cloud job lease expired');
  return { status: updated.status };
}

const pdfUploadAllowedSql = `EXISTS (
  SELECT 1 FROM crm_orders o JOIN crm_contacts c ON c.id = o.contact_id
  WHERE o.id = crm_fic_documents.order_id AND c.fic_pdf_erasure_active = 0
    AND c.fic_pdf_erasure_generation = crm_fic_documents.pdf_erasure_generation
)`;

export interface FattureInCloudPrivateDataRow {
  order_id: string | null;
  subscription_id: string | null;
  ad_key: string;
  protected_data: string;
}

export interface FattureInCloudBillingProfile {
  revision: string;
  country: string;
  customerType: 'private' | 'business';
  adKey: string | null;
  protectedData: string | null;
}

function saveOrderBillingProfile(
  ctx: CrmContext,
  orderId: string,
  profile: FattureInCloudBillingProfile,
): void {
  const existing = ctx.db.all<{
    config_revision: string;
    tax_country: string;
    customer_type: string;
  }>(
    `SELECT config_revision, tax_country, customer_type FROM crm_fic_order_profiles WHERE order_id = ?`,
    orderId,
  )[0];
  if (existing !== undefined) {
    if (
      existing.config_revision !== profile.revision ||
      existing.tax_country !== profile.country ||
      existing.customer_type !== profile.customerType
    )
      throw new CrmError('conflict', 'the order already has a different Fatture in Cloud profile');
    return;
  }
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_fic_order_profiles (order_id, config_revision, tax_country, customer_type, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    orderId,
    profile.revision,
    profile.country,
    profile.customerType,
    now,
  );
  if (profile.adKey !== null && profile.protectedData !== null) {
    ctx.db.run(
      `INSERT INTO crm_fic_order_private_data (order_id, ad_key, protected_data, created_at)
       VALUES (?, ?, ?, ?)`,
      orderId,
      profile.adKey,
      profile.protectedData,
      now,
    );
  }
}

/** Saves the immutable tax classification and encrypted buyer details before an order is settled. */
export function saveCheckoutOrderBillingProfile(
  ctx: CrmContext,
  input: { orderId: string; profile: FattureInCloudBillingProfile | null },
): { saved: boolean } {
  if (input.profile === null) return { saved: false };
  saveOrderBillingProfile(ctx, input.orderId, input.profile);
  return { saved: true };
}

/** Attaches checkout tax identity to a recurring subscription, including a free trial with no order. */
export function saveCheckoutSubscriptionBillingProfile(
  ctx: CrmContext,
  input: { subscriptionId: string; profile: FattureInCloudBillingProfile | null },
): { saved: boolean } {
  if (input.profile === null) return { saved: false };
  const existing = ctx.db.all<{
    config_revision: string;
    tax_country: string;
    customer_type: string;
  }>(
    `SELECT config_revision, tax_country, customer_type FROM crm_fic_subscription_profiles WHERE subscription_id = ?`,
    input.subscriptionId,
  )[0];
  const profile = input.profile;
  if (existing !== undefined) {
    if (
      existing.config_revision !== profile.revision ||
      existing.tax_country !== profile.country ||
      existing.customer_type !== profile.customerType
    )
      throw new CrmError(
        'conflict',
        'the subscription already has a different Fatture in Cloud profile',
      );
    return { saved: true };
  }
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_fic_subscription_profiles (subscription_id, config_revision, tax_country, customer_type, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    input.subscriptionId,
    profile.revision,
    profile.country,
    profile.customerType,
    now,
  );
  if (profile.adKey !== null && profile.protectedData !== null) {
    ctx.db.run(
      `INSERT INTO crm_fic_subscription_private_data (subscription_id, ad_key, protected_data, created_at)
       VALUES (?, ?, ?, ?)`,
      input.subscriptionId,
      profile.adKey,
      profile.protectedData,
      now,
    );
  }
  return { saved: true };
}

/** Copies the original encrypted billing snapshot to a renewal order without reading or rewriting it. */
export function copySubscriptionBillingProfileToOrder(
  ctx: CrmContext,
  input: { subscriptionId: string; orderId: string },
): { copied: boolean } {
  const profile = ctx.db.all<{
    config_revision: string;
    tax_country: string;
    customer_type: 'private' | 'business';
  }>(
    `SELECT config_revision, tax_country, customer_type FROM crm_fic_subscription_profiles WHERE subscription_id = ?`,
    input.subscriptionId,
  )[0];
  if (profile === undefined) return { copied: false };
  const privateData = ctx.db.all<{ ad_key: string; protected_data: string }>(
    `SELECT ad_key, protected_data FROM crm_fic_subscription_private_data WHERE subscription_id = ?`,
    input.subscriptionId,
  )[0];
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_fic_order_profiles (order_id, config_revision, tax_country, customer_type, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    input.orderId,
    profile.config_revision,
    profile.tax_country,
    profile.customer_type,
    now,
  );
  if (privateData !== undefined) {
    ctx.db.run(
      `INSERT INTO crm_fic_order_private_data (order_id, ad_key, protected_data, created_at) VALUES (?, ?, ?, ?)`,
      input.orderId,
      privateData.ad_key,
      privateData.protected_data,
      now,
    );
  }
  return { copied: true };
}

/** Returns encrypted order billing profiles for the workspace privacy export. */
export function exportFattureInCloudPrivateData(
  ctx: CrmContext,
  input: { contactId: string },
): FattureInCloudPrivateDataRow[] {
  return ctx.db.all<FattureInCloudPrivateDataRow>(
    `SELECT d.order_id, NULL AS subscription_id, d.ad_key, d.protected_data
     FROM crm_fic_order_private_data d
     JOIN crm_orders o ON o.id = d.order_id
     WHERE o.contact_id = ?
     UNION ALL
     SELECT NULL AS order_id, d.subscription_id, d.ad_key, d.protected_data
     FROM crm_fic_subscription_private_data d
     JOIN crm_subscriptions s ON s.id = d.subscription_id
     WHERE s.contact_id = ?
     ORDER BY ad_key`,
    input.contactId,
    input.contactId,
  );
}

/** Starts a durable PDF erasure fence and returns already reserved R2 keys. */
export function beginFattureInCloudPdfErasure(
  ctx: CrmContext,
  input: { contactId: string },
): { keys: string[]; generation: number } {
  const started = ctx.db.all<{ generation: number }>(
    `UPDATE crm_contacts
     SET fic_pdf_erasure_generation = fic_pdf_erasure_generation + 1,
         fic_pdf_erasure_active = 1
     WHERE id = ? RETURNING fic_pdf_erasure_generation AS generation`,
    input.contactId,
  )[0];
  if (started === undefined) throw notFound('contact', input.contactId);
  return {
    ...prepareFattureInCloudPdfErasure(ctx, { ...input, generation: started.generation }),
    generation: started.generation,
  };
}

/** Marks private PDFs erased before returning keys for R2 deletion. */
export function prepareFattureInCloudPdfErasure(
  ctx: CrmContext,
  input: { contactId: string; generation: number },
): { keys: string[] } {
  assertFattureInCloudPdfErasure(ctx, input);
  ctx.db.run(
    `UPDATE crm_fic_documents SET pdf_erased_at = COALESCE(pdf_erased_at, ?), updated_at = ?
     WHERE pdf_erasure_generation <= ?
       AND order_id IN (SELECT id FROM crm_orders WHERE contact_id = ?)`,
    ctx.now(),
    ctx.now(),
    input.generation,
    input.contactId,
  );
  const documents = ctx.db.all<{
    pdf_r2_key: string | null;
    pdf_upload_r2_key: string | null;
  }>(
    `SELECT d.pdf_r2_key, d.pdf_upload_r2_key
       FROM crm_fic_documents d
       JOIN crm_orders o ON o.id = d.order_id
       JOIN crm_contacts c ON c.id = o.contact_id
       WHERE o.contact_id = ? AND c.fic_pdf_erasure_active = 1
         AND c.fic_pdf_erasure_generation = ?
         AND d.pdf_erasure_generation <= ?
         AND d.pdf_erased_at IS NOT NULL
       ORDER BY d.id`,
    input.contactId,
    input.generation,
    input.generation,
  );
  return {
    keys: [...new Set(documents.flatMap((row) => [row.pdf_r2_key, row.pdf_upload_r2_key]))].filter(
      (key): key is string => key !== null && !key.startsWith(erasedPdfR2KeyPrefix),
    ),
  };
}

/** Releases upload reservations only after the private R2 objects are deleted. */
export function completeFattureInCloudPdfErasure(
  ctx: CrmContext,
  input: { contactId: string; generation: number },
): { completed: true } {
  assertFattureInCloudPdfErasure(ctx, input);
  ctx.db.run(
    `UPDATE crm_fic_documents SET pdf_upload_r2_key = NULL, updated_at = ?
     WHERE pdf_erased_at IS NOT NULL AND pdf_erasure_generation <= ?
       AND order_id IN (SELECT id FROM crm_orders WHERE contact_id = ?)`,
    ctx.now(),
    input.generation,
    input.contactId,
  );
  const completed = ctx.db.all<{ id: string }>(
    `UPDATE crm_contacts
     SET fic_pdf_erasure_generation = fic_pdf_erasure_generation + 1, fic_pdf_erasure_active = 0
     WHERE id = ? AND fic_pdf_erasure_generation = ? AND fic_pdf_erasure_active = 1
     RETURNING id`,
    input.contactId,
    input.generation,
  )[0];
  if (completed === undefined)
    throw new CrmError('conflict', 'Fatture in Cloud PDF erasure generation changed');
  return { completed: true };
}

function assertFattureInCloudPdfErasure(
  ctx: CrmContext,
  input: { contactId: string; generation: number },
): void {
  const contact = ctx.db.all<{ generation: number; active: number }>(
    `SELECT fic_pdf_erasure_generation AS generation, fic_pdf_erasure_active AS active
     FROM crm_contacts WHERE id = ?`,
    input.contactId,
  )[0];
  if (contact?.generation !== input.generation || contact.active !== 1) {
    throw new CrmError('conflict', 'Fatture in Cloud PDF erasure generation changed');
  }
}

/** Erases CRM copies of billing identity while retaining fiscal document history. */
export function eraseFattureInCloudPrivateData(
  ctx: CrmContext,
  input: { contactId: string; pdfErasureGeneration?: number },
): { erased: number } {
  if (input.pdfErasureGeneration !== undefined) {
    assertFattureInCloudPdfErasure(ctx, {
      contactId: input.contactId,
      generation: input.pdfErasureGeneration,
    });
  }
  const count =
    ctx.db.all<{ count: number }>(
      `SELECT
         (SELECT COUNT(*) FROM crm_fic_order_private_data d
          JOIN crm_orders o ON o.id = d.order_id WHERE o.contact_id = ?) +
         (SELECT COUNT(*) FROM crm_fic_subscription_private_data d
          JOIN crm_subscriptions s ON s.id = d.subscription_id WHERE s.contact_id = ?) AS count`,
      input.contactId,
      input.contactId,
    )[0]?.count ?? 0;
  ctx.db.run(
    `DELETE FROM crm_fic_order_private_data
     WHERE order_id IN (SELECT id FROM crm_orders WHERE contact_id = ?)`,
    input.contactId,
  );
  ctx.db.run(
    `DELETE FROM crm_fic_subscription_private_data
     WHERE subscription_id IN (SELECT id FROM crm_subscriptions WHERE contact_id = ?)`,
    input.contactId,
  );
  ctx.db.run(
    `UPDATE crm_fic_documents SET pdf_erased_at = COALESCE(pdf_erased_at, ?), updated_at = ?
     WHERE order_id IN (SELECT id FROM crm_orders WHERE contact_id = ?)`,
    ctx.now(),
    ctx.now(),
    input.contactId,
  );
  ctx.db.run(
    `UPDATE crm_checkout_sessions SET billing_ad_key = NULL, billing_protected_data = NULL, updated_at = ?
     WHERE contact_id = ? AND billing_protected_data IS NOT NULL`,
    ctx.now(),
    input.contactId,
  );
  if (input.pdfErasureGeneration !== undefined) {
    completeFattureInCloudPdfErasure(ctx, {
      contactId: input.contactId,
      generation: input.pdfErasureGeneration,
    });
  }
  return { erased: count };
}
