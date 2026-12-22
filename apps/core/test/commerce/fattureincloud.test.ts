import { describe, expect, it } from 'vitest';
import type { CrmContext } from '../../src/crm/context';
import { appTenantOps } from '../../src/apps/tenant-ops';
import { beginOutboundHoldRestore } from '../../src/crm/outbound-hold';
import { eraseFattureInCloudPrivateData } from '../../src/commerce/fattureincloud';
import { commerceWorld } from './helpers';

function ficOp<T>(
  w: ReturnType<typeof commerceWorld>,
  op: keyof typeof appTenantOps,
  input: unknown,
): T {
  const operation = appTenantOps[op] as unknown as (ctx: CrmContext, input: unknown) => unknown;
  return operation(w.t.ctx(), input) as T;
}

function eraseFicPrivateData(w: ReturnType<typeof commerceWorld>, generation: number) {
  return eraseFattureInCloudPrivateData(w.t.ctx(), {
    contactId: w.contactId,
    pdfErasureGeneration: generation,
  });
}

function invoiceJob(
  w: ReturnType<typeof commerceWorld>,
  transactionId = crypto.randomUUID(),
): string {
  const order = w.t.op('orders.create', {
    contact_id: w.contactId,
    items: [{ product_id: w.course }],
  });
  const revision = crypto.randomUUID();
  w.t.db.run(
    `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
     VALUES (?, 123, '{"payments":{},"vat":{},"template":null,"auto_send_sdi":false}', ?)`,
    revision,
    w.t.clock.now,
  );
  w.t.db.run(
    `INSERT INTO crm_fic_order_profiles (order_id, config_revision, tax_country, customer_type, created_at)
     VALUES (?, ?, 'IT', 'private', ?)`,
    order.id,
    revision,
    w.t.clock.now,
  );
  w.t.op('payments.record', {
    orderId: order.id,
    data: { amount_minor: order.total_minor, method: 'card', transaction_id: transactionId },
  });
  const document = w.t.db.all<{ id: string }>(
    `SELECT id FROM crm_fic_documents WHERE order_id = ? AND kind = 'invoice'`,
    order.id,
  )[0];
  if (document === undefined) throw new Error('Fatture in Cloud invoice job missing');
  return document.id;
}

describe('Fatture in Cloud document jobs', () => {
  it('blocks PDF uploads during privacy erasure and allows documents created after it', () => {
    const w = commerceWorld();
    const order = w.t.op('orders.create', {
      contact_id: w.contactId,
      items: [{ product_id: w.course }],
    });
    const revision = crypto.randomUUID();
    w.t.db.run(
      `INSERT INTO crm_fic_config_revisions (revision, company_id, config_json, created_at)
       VALUES (?, 123, '{"payments":{},"vat":{},"template":null,"auto_send_sdi":false}', ?)`,
      revision,
      w.t.clock.now,
    );
    w.t.db.run(
      `INSERT INTO crm_fic_order_profiles (order_id, config_revision, tax_country, customer_type, created_at)
       VALUES (?, ?, 'IT', 'private', ?)`,
      order.id,
      revision,
      w.t.clock.now,
    );
    const recordPayment = (transactionId: string) =>
      w.t.op('payments.record', {
        orderId: order.id,
        data: { amount_minor: 100, method: 'card', transaction_id: transactionId },
      });
    const firstPayment = recordPayment('privacy-first');
    const firstDocument = w.t.db.all<{ id: string }>(
      'SELECT id FROM crm_fic_documents WHERE payment_id = ?',
      firstPayment.id,
    )[0]?.id;
    if (firstDocument === undefined) throw new Error('Fatture in Cloud invoice job missing');
    const [firstJob] = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    if (firstJob === undefined) throw new Error('Fatture in Cloud invoice job was not claimed');
    const firstKey = `tenants/tenant_test/fattureincloud/${firstDocument}/private.pdf`;
    expect(
      ficOp(w, 'fic.jobs.pdfReserve', {
        id: firstDocument,
        leaseToken: firstJob.document.lease_token,
        pdfR2Key: firstKey,
      }),
    ).toEqual({ key: firstKey, erased: false });

    const erasure = ficOp<{ keys: string[]; generation: number }>(
      w,
      'fic.privacy.beginPdfErasure',
      { contactId: w.contactId },
    );
    expect(erasure.keys).toEqual([firstKey]);
    const latePayment = recordPayment('privacy-during');
    const lateDocument = w.t.db.all<{ id: string }>(
      'SELECT id FROM crm_fic_documents WHERE payment_id = ?',
      latePayment.id,
    )[0]?.id;
    if (lateDocument === undefined) throw new Error('Late Fatture in Cloud invoice job missing');
    const jobs = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    const lateJob = jobs.find((job) => job.document.id === lateDocument);
    if (lateJob === undefined) throw new Error('Late Fatture in Cloud invoice job was not claimed');
    const lateKey = `tenants/tenant_test/fattureincloud/${lateDocument}/private.pdf`;
    expect(
      ficOp(w, 'fic.jobs.pdfReserve', {
        id: lateDocument,
        leaseToken: lateJob.document.lease_token,
        pdfR2Key: lateKey,
      }),
    ).toEqual({ key: null, erased: true });
    expect(
      ficOp(w, 'fic.privacy.preparePdfErasure', {
        contactId: w.contactId,
        generation: erasure.generation,
      }),
    ).toEqual({ keys: [firstKey] });
    expect(eraseFicPrivateData(w, erasure.generation)).toMatchObject({ erased: 0 });
    expect(
      w.t.db.all<{ pdf_erased_at: number | null }>(
        'SELECT pdf_erased_at FROM crm_fic_documents WHERE id = ?',
        lateDocument,
      )[0]?.pdf_erased_at,
    ).not.toBeNull();

    const afterPayment = recordPayment('privacy-after');
    const afterDocument = w.t.db.all<{ id: string }>(
      'SELECT id FROM crm_fic_documents WHERE payment_id = ?',
      afterPayment.id,
    )[0]?.id;
    if (afterDocument === undefined)
      throw new Error('Post-erasure Fatture in Cloud invoice job missing');
    const afterJobs = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    const afterJob = afterJobs.find((job) => job.document.id === afterDocument);
    if (afterJob === undefined)
      throw new Error('Post-erasure Fatture in Cloud invoice job was not claimed');
    const afterKey = `tenants/tenant_test/fattureincloud/${afterDocument}/private.pdf`;
    expect(
      ficOp(w, 'fic.jobs.pdfReserve', {
        id: afterDocument,
        leaseToken: afterJob.document.lease_token,
        pdfR2Key: afterKey,
      }),
    ).toEqual({ key: afterKey, erased: false });
  });

  it('does not let a stale erasure finish a newer privacy request', () => {
    const w = commerceWorld();
    const first = ficOp<{ generation: number }>(w, 'fic.privacy.beginPdfErasure', {
      contactId: w.contactId,
    });
    const second = ficOp<{ generation: number }>(w, 'fic.privacy.beginPdfErasure', {
      contactId: w.contactId,
    });

    expect(second.generation).toBeGreaterThan(first.generation);
    expect(() => eraseFicPrivateData(w, first.generation)).toThrow('erasure generation changed');
    expect(
      w.t.db.all<{ fic_pdf_erasure_active: number; fic_pdf_erasure_generation: number }>(
        'SELECT fic_pdf_erasure_active, fic_pdf_erasure_generation FROM crm_contacts WHERE id = ?',
        w.contactId,
      ),
    ).toEqual([{ fic_pdf_erasure_active: 1, fic_pdf_erasure_generation: second.generation }]);
    expect(eraseFicPrivateData(w, second.generation)).toMatchObject({ erased: 0 });
    expect(
      w.t.db.all<{ fic_pdf_erasure_active: number; fic_pdf_erasure_generation: number }>(
        'SELECT fic_pdf_erasure_active, fic_pdf_erasure_generation FROM crm_contacts WHERE id = ?',
        w.contactId,
      ),
    ).toEqual([{ fic_pdf_erasure_active: 0, fic_pdf_erasure_generation: second.generation + 1 }]);
  });

  it('erases private PDFs while preserving the immutable created-document ledger', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const key = `tenants/tenant_test/fattureincloud/${documentId}/lease-token-copy.pdf`;
    const orderId = w.t.db.all<{ order_id: string }>(
      'SELECT order_id FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0]?.order_id;
    if (orderId === undefined) throw new Error('Fatture in Cloud order profile missing');
    w.t.db.run(
      `INSERT INTO crm_fic_order_private_data (order_id, ad_key, protected_data, created_at)
       VALUES (?, 'test-key', 'encrypted-billing', ?)`,
      orderId,
      w.t.clock.now,
    );
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'created', remote_company_id = 123,
         remote_document_id = 456, vat_rate_bps = 2200, vat_type_id = 1,
         vat_reason = 'vat_taxable', pdf_r2_key = ? WHERE id = ?`,
      key,
      documentId,
    );

    const erasure = ficOp<{ keys: string[]; generation: number }>(
      w,
      'fic.privacy.beginPdfErasure',
      { contactId: w.contactId },
    );
    expect(erasure.keys).toEqual([key]);
    const erasedAt = w.t.db.all<{ pdf_erased_at: number | null }>(
      'SELECT pdf_erased_at FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0]?.pdf_erased_at;
    expect(erasedAt).not.toBeNull();
    expect(
      w.t.op('fattureincloud.orderDocuments', { orderId, limit: 10 }).data[0]?.pdf_available,
    ).toBe(false);
    expect(() => w.t.op('fattureincloud.orderPdf', { orderId, documentId })).toThrow();
    expect(eraseFicPrivateData(w, erasure.generation)).toEqual({ erased: 1 });
    expect(
      w.t.db.all<{ pdf_r2_key: string | null; pdf_erased_at: number | null }>(
        'SELECT pdf_r2_key, pdf_erased_at FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ pdf_r2_key: key, pdf_erased_at: erasedAt }]);
  });

  it('prevents an in-flight job from attaching or restoring a PDF after privacy erasure', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const [job] = ficOp<Array<{ document: { lease_token: string } & Record<string, unknown> }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    if (job === undefined) throw new Error('Fatture in Cloud invoice job was not claimed');

    const erasure = ficOp<{ keys: string[]; generation: number }>(
      w,
      'fic.privacy.beginPdfErasure',
      { contactId: w.contactId },
    );
    expect(erasure.keys).toEqual([]);
    const erasedAt = w.t.db.all<{ pdf_erased_at: number | null }>(
      'SELECT pdf_erased_at FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0]?.pdf_erased_at;
    expect(erasedAt).not.toBeNull();
    const key = `tenants/tenant_test/fattureincloud/${documentId}/late.pdf`;
    expect(
      ficOp(w, 'fic.jobs.pdf', {
        id: documentId,
        leaseToken: job.document.lease_token,
        pdfR2Key: key,
      }),
    ).toEqual({ attached: false, erased: true });
    ficOp(w, 'fic.jobs.finish', {
      id: documentId,
      leaseToken: job.document.lease_token,
      status: 'held',
      nextAttemptAt: w.t.clock.now,
      pdfR2Key: key,
    });

    expect(
      w.t.db.all<{ pdf_r2_key: string | null; pdf_erased_at: number | null }>(
        'SELECT pdf_r2_key, pdf_erased_at FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ pdf_r2_key: null, pdf_erased_at: erasedAt }]);
  });

  it('finishes a created invoice without exposing a PDF when erasure blocks the upload', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const [job] = ficOp<Array<{ document: { lease_token: string } }>>(w, 'fic.jobs.claim', {
      appId: 'fattureincloud',
    });
    if (job === undefined) throw new Error('Fatture in Cloud invoice job was not claimed');

    const erasure = ficOp<{ generation: number }>(w, 'fic.privacy.beginPdfErasure', {
      contactId: w.contactId,
    });
    w.t.db.run(
      `UPDATE crm_fic_documents SET remote_company_id = 123, remote_document_id = 456,
         vat_rate_bps = 2200, vat_type_id = 1, vat_reason = 'vat_taxable' WHERE id = ?`,
      documentId,
    );

    expect(
      ficOp(w, 'fic.jobs.finish', {
        id: documentId,
        leaseToken: job.document.lease_token,
        status: 'created',
        sdiStatus: 'not_sent',
        nextAttemptAt: w.t.clock.now,
      }),
    ).toEqual({ status: 'created' });

    const document = w.t.db.all<{
      status: string;
      pdf_r2_key: string | null;
      pdf_erased_at: number | null;
    }>(
      'SELECT status, pdf_r2_key, pdf_erased_at FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0];
    expect(document).toMatchObject({ status: 'created', pdf_r2_key: `erased:${documentId}` });
    expect(document?.pdf_erased_at).not.toBeNull();

    const orderId = w.t.db.all<{ order_id: string }>(
      'SELECT order_id FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0]?.order_id;
    if (orderId === undefined) throw new Error('Fatture in Cloud order profile missing');
    expect(
      w.t.op('fattureincloud.orderDocuments', { orderId, limit: 10 }).data[0]?.pdf_available,
    ).toBe(false);
    expect(() => w.t.op('fattureincloud.orderPdf', { orderId, documentId })).toThrow();
    expect(
      ficOp(w, 'fic.privacy.preparePdfErasure', {
        contactId: w.contactId,
        generation: erasure.generation,
      }),
    ).toEqual({ keys: [] });
    expect(eraseFicPrivateData(w, erasure.generation)).toEqual({ erased: 0 });
  });

  it('erases an active PDF upload reservation and denies any late upload', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const [job] = ficOp<Array<{ document: { lease_token: string } }>>(w, 'fic.jobs.claim', {
      appId: 'fattureincloud',
    });
    if (job === undefined) throw new Error('Fatture in Cloud invoice job was not claimed');
    const key = `tenants/tenant_test/fattureincloud/${documentId}/private.pdf`;

    expect(
      ficOp(w, 'fic.jobs.pdfReserve', {
        id: documentId,
        leaseToken: job.document.lease_token,
        pdfR2Key: key,
      }),
    ).toEqual({ key, erased: false });
    const erasure = ficOp<{ keys: string[]; generation: number }>(
      w,
      'fic.privacy.beginPdfErasure',
      { contactId: w.contactId },
    );
    expect(erasure.keys).toEqual([key]);
    expect(
      ficOp(w, 'fic.privacy.preparePdfErasure', {
        contactId: w.contactId,
        generation: erasure.generation,
      }),
    ).toEqual({
      keys: [key],
    });
    expect(eraseFicPrivateData(w, erasure.generation)).toMatchObject({ erased: 0 });
    expect(
      w.t.db.all<{ pdf_upload_r2_key: string | null }>(
        'SELECT pdf_upload_r2_key FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ pdf_upload_r2_key: null }]);
    expect(
      ficOp(w, 'fic.jobs.pdfAuthorize', {
        id: documentId,
        leaseToken: job.document.lease_token,
        pdfR2Key: key,
      }),
    ).toEqual({ authorized: false, erased: true });
    expect(
      ficOp(w, 'fic.jobs.pdf', {
        id: documentId,
        leaseToken: job.document.lease_token,
        pdfR2Key: key,
      }),
    ).toEqual({ attached: false, erased: true });
  });

  it('requires explicit operator confirmation before retrying a corrected remote invoice', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const orderId = w.t.db.all<{ order_id: string }>(
      'SELECT order_id FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0]?.order_id;
    if (orderId === undefined) throw new Error('Fatture in Cloud order profile missing');
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'held', last_error = 'remote_document_mismatch',
         remote_company_id = 123, remote_document_id = 456, remote_number = '42', remote_year = 2026
       WHERE id = ?`,
      documentId,
    );

    expect(
      w.t.op('fattureincloud.retryDocument', {
        orderId,
        documentId,
        confirmNoMatch: false,
        confirmRemoteCorrection: true,
      } as never),
    ).toEqual({ scheduled: true });
    expect(
      w.t.db.all<{ remote_identity_confirmed: number; status: string }>(
        'SELECT remote_identity_confirmed, status FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ remote_identity_confirmed: 1, status: 'pending' }]);
    const [claimed] = ficOp<Array<{ document: { remote_identity_confirmed: boolean } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    expect(claimed?.document.remote_identity_confirmed).toBe(true);
  });

  it('returns a replacement PDF target only for the active job lease', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const key = `tenants/tenant_test/fattureincloud/${documentId}/existing.pdf`;
    const leaseToken = crypto.randomUUID();
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'claimed', lease_token = ?, lease_until = ?, pdf_r2_key = ?
       WHERE id = ?`,
      leaseToken,
      w.t.clock.now + 300_000,
      key,
      documentId,
    );

    expect(ficOp(w, 'fic.jobs.pdfTarget', { id: documentId, leaseToken })).toEqual({ key });
    expect(() => ficOp(w, 'fic.jobs.pdfTarget', { id: documentId, leaseToken: 'stale' })).toThrow();
  });

  it('keeps the Fatture in Cloud numeration suffix in the durable job ledger', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const leaseToken = crypto.randomUUID();
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'claimed', lease_token = ?, lease_until = ? WHERE id = ?`,
      leaseToken,
      w.t.clock.now + 300_000,
      documentId,
    );

    expect(
      ficOp(w, 'fic.jobs.link', {
        id: documentId,
        leaseToken,
        companyId: 123,
        documentId: 456,
        number: '42',
        numeration: '/A',
        year: 2026,
      }),
    ).toEqual({ linked: true });
    expect(
      w.t.db.all<{ remote_number: string; remote_numeration: string; remote_year: number }>(
        'SELECT remote_number, remote_numeration, remote_year FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ remote_number: '42', remote_numeration: '/A', remote_year: 2026 }]);
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'pending', lease_token = NULL, lease_until = NULL WHERE id = ?`,
      documentId,
    );
    const [claimed] = ficOp<Array<{ document: { remote_numeration: string | null } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    expect(claimed?.document.remote_numeration).toBe('/A');
  });

  it('records an uncertain SdI send before the worker calls the provider', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const leaseToken = crypto.randomUUID();
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'claimed', lease_token = ?, lease_until = ?,
         remote_company_id = 123, remote_document_id = 456, sdi_status = 'not_sent'
       WHERE id = ?`,
      leaseToken,
      w.t.clock.now + 300_000,
      documentId,
    );

    expect(ficOp(w, 'fic.jobs.sdiStarted', { id: documentId, leaseToken })).toEqual({
      marked: true,
    });
    expect(
      w.t.db.all<{ sdi_status: string }>(
        'SELECT sdi_status FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ sdi_status: 'uncertain' }]);
  });

  it('keeps an uncertain create marker across temporary holds and accepts explicit reconciliation', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const leaseToken = crypto.randomUUID();
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'claimed', lease_token = ?, lease_until = ?,
         last_error = 'create_uncertain' WHERE id = ?`,
      leaseToken,
      w.t.clock.now + 300_000,
      documentId,
    );

    ficOp(w, 'fic.jobs.finish', {
      id: documentId,
      leaseToken,
      status: 'held',
      errorCode: 'currency_mapping_missing',
      nextAttemptAt: w.t.clock.now + 60_000,
    });
    expect(
      w.t.db.all<{ last_error: string }>(
        'SELECT last_error FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ last_error: 'create_uncertain' }]);

    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'claimed', lease_token = ?, lease_until = ? WHERE id = ?`,
      leaseToken,
      w.t.clock.now + 300_000,
      documentId,
    );
    ficOp(w, 'fic.jobs.finish', {
      id: documentId,
      leaseToken,
      status: 'held',
      errorCode: 'uncertain_create_no_match',
      nextAttemptAt: w.t.clock.now + 60_000,
    });
    expect(
      w.t.db.all<{ last_error: string }>(
        'SELECT last_error FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ last_error: 'uncertain_create_no_match' }]);
  });

  it('blocks job claims and create or SdI markers during an outbound restore hold', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    invoiceJob(w);
    const leaseToken = crypto.randomUUID();
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'claimed', lease_token = ?, lease_until = ? WHERE id = ?`,
      leaseToken,
      w.t.clock.now + 300_000,
      documentId,
    );
    beginOutboundHoldRestore(w.t.ctx());

    expect(ficOp(w, 'fic.jobs.claim', { appId: 'fattureincloud' })).toEqual([]);
    expect(() => ficOp(w, 'fic.jobs.createStarted', { id: documentId, leaseToken })).toThrow();
    w.t.db.run(
      `UPDATE crm_fic_documents SET remote_company_id = 123, remote_document_id = 456,
         sdi_status = 'not_sent' WHERE id = ?`,
      documentId,
    );
    expect(() => ficOp(w, 'fic.jobs.sdiStarted', { id: documentId, leaseToken })).toThrow();
    expect(
      w.t.db.all<{ sdi_status: string }>(
        'SELECT sdi_status FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ sdi_status: 'not_sent' }]);
  });

  it('claims created documents with pending SdI status and explicit manual refreshes', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const row = w.t.db.all<{ order_id: string }>(
      'SELECT order_id FROM crm_fic_documents WHERE id = ?',
      documentId,
    )[0];
    if (row === undefined) throw new Error('Fatture in Cloud invoice job missing');
    w.t.db.run(
      `UPDATE crm_fic_documents SET status = 'created', remote_company_id = 123,
         remote_document_id = 456, remote_number = '42', remote_year = 2026,
         vies_status = 'not_required', vat_rate_bps = 2200, vat_type_id = 1,
         vat_reason = '', pdf_r2_key = 'private/document.pdf', sdi_status = 'pending',
         next_attempt_at = ? WHERE id = ?`,
      w.t.clock.now,
      documentId,
    );

    const polled = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    expect(polled).toHaveLength(1);
    expect(polled[0]?.document).toMatchObject({
      id: documentId,
      previous_status: 'created',
      sdi_status: 'pending',
    });
    expect(ficOp(w, 'fic.jobs.claim', { appId: 'fattureincloud' })).toEqual([]);
    ficOp(w, 'fic.jobs.finish', {
      id: documentId,
      leaseToken: polled[0]!.document.lease_token,
      status: 'created',
      sdiStatus: 'accepted',
      nextAttemptAt: w.t.clock.now,
    });

    expect(
      w.t.op('fattureincloud.refreshSdi', {
        orderId: row.order_id,
        documentId,
      }),
    ).toEqual({ scheduled: true });
    const refreshed = ficOp<Array<{ document: { id: string } }>>(w, 'fic.jobs.claim', {
      appId: 'fattureincloud',
    });
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]?.document).toMatchObject({
      id: documentId,
      previous_status: 'created',
      last_error: 'sdi_refresh_requested',
      sdi_status: 'accepted',
    });
  });

  it('retries a missing PDF from a failed invoice and only marks it created after attachment', () => {
    const w = commerceWorld();
    const documentId = invoiceJob(w);
    const [first] = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    if (first === undefined) throw new Error('Fatture in Cloud invoice job was not claimed');
    ficOp(w, 'fic.jobs.tax', {
      id: documentId,
      leaseToken: first.document.lease_token,
      viesStatus: 'not_required',
      viesCheckedAt: null,
      vatRateBps: 2200,
      vatTypeId: 1,
      vatReason: '',
    });
    ficOp(w, 'fic.jobs.link', {
      id: documentId,
      leaseToken: first.document.lease_token,
      companyId: 123,
      documentId: 456,
      number: '42',
      year: 2026,
    });
    ficOp(w, 'fic.jobs.finish', {
      id: documentId,
      leaseToken: first.document.lease_token,
      status: 'failed',
      errorCode: 'pdf_unavailable',
      sdiStatus: 'pending',
      nextAttemptAt: w.t.clock.now,
    });

    const [retried] = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    if (retried === undefined) throw new Error('Fatture in Cloud PDF retry was not claimed');
    expect(retried.document).toMatchObject({
      id: documentId,
      previous_status: 'failed',
      last_error: 'pdf_unavailable',
      sdi_status: 'pending',
      remote_document_id: 456,
    });
    const pdfKey = `tenants/tenant_test/fattureincloud/${documentId}/private.pdf`;
    expect(
      ficOp(w, 'fic.jobs.pdfReserve', {
        id: documentId,
        leaseToken: retried.document.lease_token,
        pdfR2Key: pdfKey,
      }),
    ).toEqual({ key: pdfKey, erased: false });
    expect(
      ficOp(w, 'fic.jobs.pdf', {
        id: documentId,
        leaseToken: retried.document.lease_token,
        pdfR2Key: pdfKey,
      }),
    ).toEqual({ attached: true });
    expect(
      ficOp(w, 'fic.jobs.finish', {
        id: documentId,
        leaseToken: retried.document.lease_token,
        status: 'created',
        sdiStatus: 'pending',
        nextAttemptAt: w.t.clock.now + 300_000,
      }),
    ).toEqual({ status: 'created' });

    expect(
      w.t.db.all<{ status: string; pdf_r2_key: string | null; sdi_status: string | null }>(
        'SELECT status, pdf_r2_key, sdi_status FROM crm_fic_documents WHERE id = ?',
        documentId,
      ),
    ).toEqual([{ status: 'created', pdf_r2_key: pdfKey, sdi_status: 'pending' }]);
  });

  it('lets a credit note use its linked invoice when only the private PDF failed', () => {
    const w = commerceWorld();
    const invoiceId = invoiceJob(w);
    const invoice = w.t.db.all<{ order_id: string; payment_id: string }>(
      'SELECT order_id, payment_id FROM crm_fic_documents WHERE id = ?',
      invoiceId,
    )[0];
    if (invoice === undefined) throw new Error('Fatture in Cloud invoice job missing');
    const [claimed] = ficOp<Array<{ document: { id: string; lease_token: string } }>>(
      w,
      'fic.jobs.claim',
      { appId: 'fattureincloud' },
    );
    if (claimed === undefined) throw new Error('Fatture in Cloud invoice job was not claimed');
    ficOp(w, 'fic.jobs.tax', {
      id: invoiceId,
      leaseToken: claimed.document.lease_token,
      viesStatus: 'not_required',
      viesCheckedAt: null,
      vatRateBps: 2200,
      vatTypeId: 1,
      vatReason: '',
    });
    ficOp(w, 'fic.jobs.link', {
      id: invoiceId,
      leaseToken: claimed.document.lease_token,
      companyId: 123,
      documentId: 456,
      number: '42',
      year: 2026,
    });
    ficOp(w, 'fic.jobs.finish', {
      id: invoiceId,
      leaseToken: claimed.document.lease_token,
      status: 'failed',
      errorCode: 'pdf_unavailable',
      sdiStatus: 'pending',
      nextAttemptAt: w.t.clock.now + 15_000,
    });
    w.t.op('refunds.record', {
      orderId: invoice.order_id,
      data: {
        amount_minor: 100,
        payment_id: invoice.payment_id,
        idempotency_key: '00000000-0000-4000-8000-000000000033',
      },
    });

    const [creditNote] = ficOp<
      Array<{ document: { kind: string; id: string }; original_invoice: unknown }>
    >(w, 'fic.jobs.claim', { appId: 'fattureincloud' });

    expect(creditNote).toMatchObject({
      document: { kind: 'credit_note' },
      original_invoice: {
        status: 'failed',
        last_error: 'pdf_unavailable',
        remote_company_id: 123,
        remote_document_id: 456,
      },
    });
    expect(
      w.t.db.all<{ vat_type_id: number | null; vat_rate_bps: number | null }>(
        'SELECT vat_type_id, vat_rate_bps FROM crm_fic_documents WHERE id = ?',
        creditNote!.document.id,
      ),
    ).toEqual([{ vat_type_id: 1, vat_rate_bps: 2200 }]);
  });

  it('holds a credit note when Stripe later marks its successful refund as failed', () => {
    const w = commerceWorld();
    const paymentIntentId = 'pi_refund_later_failed';
    const invoiceId = invoiceJob(w, paymentIntentId);
    const invoice = w.t.db.all<{ payment_id: string; order_id: string }>(
      'SELECT payment_id, order_id FROM crm_fic_documents WHERE id = ?',
      invoiceId,
    )[0];
    if (invoice === undefined) throw new Error('Fatture in Cloud invoice job missing');

    w.t.op('stripe.event', {
      type: 'refund',
      refundId: 're_refund_later_failed',
      paymentIntentId,
      currency: 'EUR',
      amountMinor: 1_000,
      status: 'succeeded',
      reason: 'requested_by_customer',
    });
    const creditNote = w.t.db.all<{ id: string }>(
      "SELECT id FROM crm_fic_documents WHERE kind = 'credit_note' AND payment_id = ?",
      invoice.payment_id,
    )[0];
    if (creditNote === undefined) throw new Error('Fatture in Cloud credit note job missing');

    w.t.op('stripe.event', {
      type: 'refund',
      refundId: 're_refund_later_failed',
      paymentIntentId,
      currency: 'EUR',
      amountMinor: 1_000,
      status: 'failed',
      reason: 'provider_reversed_refund',
    });

    expect(
      w.t.db.all<{ reconciliation_error: string; status: string; lease_token: string | null }>(
        'SELECT reconciliation_error, status, lease_token FROM crm_fic_documents WHERE id = ?',
        creditNote.id,
      ),
    ).toEqual([
      {
        reconciliation_error: 'stripe_refund_failed_after_success',
        status: 'held',
        lease_token: null,
      },
    ]);
    expect(
      w.t.db.all<{ currency: string; provider_reason: string | null }>(
        'SELECT currency, provider_reason FROM crm_fic_refund_reconciliation_events WHERE document_id = ?',
        creditNote.id,
      ),
    ).toEqual([{ currency: 'EUR', provider_reason: 'provider_reversed_refund' }]);

    const jobs = ficOp<Array<{ document: { id: string } }>>(w, 'fic.jobs.claim', {
      appId: 'fattureincloud',
    });
    expect(jobs.map((job) => job.document.id)).not.toContain(creditNote.id);
    expect(
      w.t.op('fattureincloud.orderDocuments', { orderId: invoice.order_id, limit: 10 }).data,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: creditNote.id,
          reconciliation_error: 'stripe_refund_failed_after_success',
        }),
      ]),
    );
    expect(() =>
      w.t.op('fattureincloud.retryDocument', {
        orderId: invoice.order_id,
        documentId: creditNote.id,
        confirmNoMatch: false,
      }),
    ).toThrow(/requires refund reconciliation/);
  });
});
