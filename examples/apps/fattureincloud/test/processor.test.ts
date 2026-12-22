import type { AppContext, Fetch } from '@amable/app-sdk';
import { describe, expect, it, vi } from 'vitest';
import { processJob } from '../src/processor';

const job = {
  document: {
    id: 'document-1',
    kind: 'invoice',
    order_id: 'order-1',
    payment_id: 'payment-1',
    refund_id: null,
    config_revision: '00000000-0000-4000-8000-000000000001',
    vies_status: 'not_required',
    vies_checked_at: null,
    vat_rate_bps: null,
    vat_type_id: null,
    vat_reason: null,
    payment_amount_minor: 10_000,
    amount_minor: 10_000,
    currency: 'EUR',
    status: 'claimed',
    previous_status: 'uncertain',
    attempts: 2,
    last_error: 'create_uncertain',
    lease_token: 'lease-1',
    remote_company_id: null,
    remote_document_id: null,
    remote_number: null,
    remote_numeration: null,
    remote_year: null,
    sdi_status: null,
    pdf_r2_key: null,
    private_pdf_erased: false,
    remote_identity_confirmed: false,
  },
  company_id: 123,
  config: { payments: {}, vat: {}, template: null, auto_send_sdi: false },
  profile: { country: 'IT', customer_type: 'private' },
  private_data: {
    billing: {
      customer_type: 'private',
      company_name: '',
      tax_code: 'RSSMRA80A01H501U',
      vat_number: '',
      fiscal_id: '',
      delivery_method: 'sdi',
      pec: '',
      sdi_code: '',
    },
    buyer: {
      given_name: 'Ada',
      family_name: 'Lovelace',
      email: 'ada@example.test',
      company_name: '',
      address: {
        line1: 'Via Roma 1',
        line2: '',
        city: 'Roma',
        postal_code: '00100',
        region: 'RM',
        country: 'IT',
      },
    },
  },
  order: { id: 'order-1', number: 'ORD-1', contact_id: 'contact-1', items: [] },
  payment: { method: 'card', paid_at: 1_798_000_000_000 },
  refund: null,
  original_invoice: null,
};
const paymentDate = new Date(job.payment.paid_at).toISOString().slice(0, 10);
const validRemoteInvoiceFields = {
  type: 'invoice',
  amount_net: 81.97,
  amount_vat: 18.03,
  amount_gross: 100,
  payment_method: { id: 1 },
  payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 1 } }],
  currency: { id: 'EUR' },
  entity: {
    name: 'Ada Lovelace',
    country: 'Italia',
    email: 'ada@example.test',
    tax_code: 'RSSMRA80A01H501U',
  },
};

describe('Fatture in Cloud job processing', () => {
  it('uses the current payment mapping when the pinned config had none', async () => {
    const calls: string[] = [];
    const createPayloads: Array<Record<string, unknown>> = [];
    const request = vi.fn(async () => ({}));
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/info/currencies'))
        return Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: '1' }] });
      if (url.includes('/issued_documents?'))
        return Response.json({ current_page: 1, last_page: 1, data: [] });
      if (url.endsWith('/issued_documents/totals'))
        return Response.json({
          data: {
            amount_net: 81.97,
            amount_vat: 18.03,
            amount_gross: 100,
            amount_due: 100,
            payments_sum: 100,
          },
        });
      if (url.endsWith('/issued_documents') && init?.method === 'POST') {
        createPayloads.push(
          (JSON.parse(String(init.body)) as { data: Record<string, unknown> }).data,
        );
        return Response.json({
          data: { id: 42, number: '42', year: 2026, date: paymentDate, url: null },
        });
      }
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            payment_method: { id: 7 },
            payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 9 } }],
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      {
        ...job,
        document: {
          ...job.document,
          previous_status: 'pending',
          last_error: null,
          pdf_r2_key: 'private/document.pdf',
        },
        config: {
          payments: {},
          vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
          template: null,
          auto_send_sdi: false,
        },
      },
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      {
        token: 'test-token',
        companyId: 123,
        settings: {
          autoSendSdi: false,
          payments: { card: { method: 7, account: 9, code: 'MP08' } },
        },
      },
    );

    expect(calls).toContain('POST https://api-v2.fattureincloud.it/c/123/issued_documents');
    expect(createPayloads[0]).toMatchObject({
      payment_method: { id: 7 },
      ei_data: { payment_method: 'MP08' },
    });
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'created' }),
    );
  });

  it('does not drop a job whose provider mapping and template IDs are zero', async () => {
    const request = vi.fn(async () => ({}));
    const fetcher: Fetch = async (input) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            payment_method: { id: 0 },
            payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 0 } }],
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      {
        ...job,
        document: {
          ...job.document,
          previous_status: 'pending',
          last_error: null,
          remote_company_id: 123,
          remote_document_id: 42,
          remote_number: '42',
          remote_year: 2026,
          sdi_status: 'not_sent',
          pdf_r2_key: 'private/document.pdf',
        },
        config: {
          payments: { card: { method: 0, account: 0, code: 'MP08' } },
          vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
          template: 0,
          auto_send_sdi: false,
        },
      },
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'created' }),
    );
  });

  it.each([
    { label: 'positive VAT', rule: { type_id: 1, rate_bps: 2200, nature: '' } },
    { label: 'zero VAT', rule: { type_id: 2, rate_bps: 0, nature: 'N4' } },
  ])('holds mixed product VAT classes with $label', async ({ rule }) => {
    const request = vi.fn(async () => ({}));
    const currencyFor = vi.fn(async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }));
    const fetcher: Fetch = async () => {
      throw new Error('mixed VAT classes must stop before any remote document request');
    };
    await processJob(
      { api: { request } } as unknown as AppContext,
      {
        ...job,
        document: { ...job.document, previous_status: 'pending', last_error: null },
        order: {
          ...job.order,
          items: [
            { name: 'Course', description: null, tax_rate_bps: 2200, total_minor: 5000 },
            { name: 'Book', description: null, tax_rate_bps: 1000, total_minor: 5000 },
          ],
        },
        config: {
          payments: { card: { method: 1, account: 1, code: 'MP08' } },
          vat: { IT: rule },
          template: null,
          auto_send_sdi: false,
        },
      },
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      currencyFor,
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(currencyFor).not.toHaveBeenCalled();
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'mixed_product_vat_classes' }),
    );
  });

  it('holds mixed product VAT classes on retries after a valid EU B2B zero-rate update', async () => {
    let persistedItems = [
      { name: 'Course', description: null, tax_rate_bps: 2200, total_minor: 5000 },
      { name: 'Book', description: null, tax_rate_bps: 1000, total_minor: 5000 },
    ];
    const taxRequests: unknown[] = [];
    const finishStatuses: unknown[] = [];
    const request = vi.fn(async (_method: string, path: string, body: unknown) => {
      if (path.endsWith('/tax')) {
        taxRequests.push(body);
        persistedItems = persistedItems.map((item) => ({ ...item, tax_rate_bps: 0 }));
      }
      if (path.endsWith('/finish')) finishStatuses.push(body);
      return {};
    });
    const fetcher: Fetch = async () => {
      throw new Error('mixed VAT classes must stop before any remote document request');
    };
    const run = async () =>
      processJob(
        { api: { request } } as unknown as AppContext,
        {
          ...job,
          document: {
            ...job.document,
            previous_status: 'held',
            last_error: 'mixed_product_vat_classes',
            vies_status: 'valid',
          },
          profile: { country: 'DE', customer_type: 'business' },
          private_data: {
            ...job.private_data,
            billing: {
              ...job.private_data.billing,
              customer_type: 'business',
              company_name: 'Example GmbH',
              vat_number: 'DE123',
              vat_country: 'DE',
            },
          },
          order: { ...job.order, items: persistedItems.map((item) => ({ ...item })) },
          config: {
            payments: { card: { method: 1, account: 1, code: 'MP08' } },
            vat: { EU_B2B: { type_id: 2, rate_bps: 0, nature: 'N2.1' } },
            template: null,
            auto_send_sdi: false,
          },
        },
        fetcher,
        async () => [{ id: 'DE', name: 'Germany' }],
        async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
        { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
      );

    await run();
    await run();

    expect(taxRequests).toEqual([]);
    expect(finishStatuses).toEqual([
      expect.objectContaining({ status: 'held', errorCode: 'mixed_product_vat_classes' }),
      expect.objectContaining({ status: 'held', errorCode: 'mixed_product_vat_classes' }),
    ]);
  });

  it('checks VIES with the VAT-ID country when residence is a different EU country', async () => {
    const viesBodies: Array<Record<string, unknown>> = [];
    const request = vi.fn(async () => ({}));
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/check-vat-number')) {
        viesBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ valid: true });
      }
      if (url.includes('/issued_documents?'))
        return Response.json({ current_page: 1, last_page: 1, data: [] });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      {
        ...job,
        document: {
          ...job.document,
          previous_status: 'uncertain',
          last_error: 'create_uncertain',
        },
        profile: { country: 'DE', customer_type: 'business' },
        private_data: {
          ...job.private_data,
          billing: {
            ...job.private_data.billing,
            customer_type: 'business',
            company_name: 'Example GmbH',
            vat_number: 'FR 123',
            vat_country: 'FR',
          },
          buyer: {
            ...job.private_data.buyer,
            address: { ...job.private_data.buyer.address, country: 'DE' },
          },
        },
        config: {
          payments: { card: { method: 1, account: 1, code: 'MP08' } },
          vat: {
            DE: { type_id: 1, rate_bps: 1900, nature: '' },
            EU_B2B: { type_id: 2, rate_bps: 0, nature: 'N2.1' },
          },
          template: null,
          auto_send_sdi: false,
        },
      },
      fetcher,
      async () => [{ id: 'DE', name: 'Germany' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(viesBodies).toEqual([{ countryCode: 'FR', vatNumber: '123' }]);
    expect(request).toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/tax',
      expect.objectContaining({ viesStatus: 'valid', vatRateBps: 0 }),
    );
  });

  it.each([
    {
      name: 'payment method',
      payment_method: { id: 99 },
      payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 1 } }],
    },
    {
      name: 'payment account',
      payment_method: { id: 1 },
      payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 99 } }],
    },
  ])('holds a recovered invoice with the wrong $name mapping', async (remotePayment) => {
    const calls: string[] = [];
    const request = vi.fn(async () => ({}));
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/issued_documents?'))
        return Response.json({
          current_page: 1,
          last_page: 1,
          data: [
            {
              ...validRemoteInvoiceFields,
              ...remotePayment,
              id: 42,
              number: '42',
              year: 2026,
              date: '2026-12-20',
              subject: 'AMABLE-FIC:document-1',
              e_invoice: true,
            },
          ],
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      {
        ...job,
        payment: { method: 'card', paid_at: Date.parse('2026-12-20T12:00:00Z') },
        document: { ...job.document, previous_status: 'pending', last_error: null },
        config: {
          payments: { card: { method: 1, account: 1, code: 'MP08' } },
          vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
          template: null,
          auto_send_sdi: false,
          issuer_timezone: 'UTC',
        },
      },
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'remote_document_mismatch' }),
    );
    const listCall = calls.find((call) => call.includes('/issued_documents?'));
    expect(listCall).toBeDefined();
    expect(new URL(listCall?.slice('GET '.length) ?? '').searchParams.get('fields')).toContain(
      'payment_method',
    );
  });

  it.each([
    ['net amount', { amount_net: 80 }],
    ['VAT amount', { amount_vat: 20 }],
    ['document amount due', { amount_due: 99 }],
    ['recorded payment', { payments_sum: 99 }],
  ])('holds an invoice when Fatture in Cloud returns a mismatched %s', async (_label, change) => {
    const calls: string[] = [];
    const totals = {
      amount_net: 81.97,
      amount_vat: 18.03,
      amount_gross: 100,
      amount_due: 100,
      payments_sum: 100,
      ...change,
    };
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/info/currencies'))
        return Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: '1' }] });
      if (url.includes('/issued_documents?'))
        return Response.json({ current_page: 1, last_page: 1, data: [] });
      if (url.endsWith('/issued_documents/totals')) return Response.json({ data: totals });
      if (url.endsWith('/issued_documents') && init?.method === 'POST')
        return Response.json({
          data: { id: 42, number: '42', year: 2026, date: paymentDate, url: null },
        });
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const pending = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      pending,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(
      calls.some((call) => call === 'POST https://api-v2.fattureincloud.it/c/123/issued_documents'),
    ).toBe(false);
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'document_totals_mismatch' }),
    );
  });

  it.each([
    ['card', '2026-12-20T23:30:00Z', '2026-12-21'],
    ['bank_transfer', '2026-12-20T23:30:00Z', '2026-12-20'],
  ])('uses the correct issuer date for a %s payment', async (method, paidAt, expectedDate) => {
    const calls: string[] = [];
    const date = expectedDate;
    const createPayloads: Array<Record<string, unknown>> = [];
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/info/currencies'))
        return Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: '1' }] });
      if (url.includes('/issued_documents?'))
        return Response.json({ current_page: 1, last_page: 1, data: [] });
      if (url.endsWith('/issued_documents/totals'))
        return Response.json({
          data: {
            amount_net: 81.97,
            amount_vat: 18.03,
            amount_gross: 100,
            amount_due: 100,
            payments_sum: 100,
          },
        });
      if (url.endsWith('/issued_documents') && init?.method === 'POST') {
        createPayloads.push(
          (JSON.parse(String(init.body)) as { data: Record<string, unknown> }).data,
        );
        return Response.json({
          data: { id: 42, number: '42', year: 2026, date, url: null },
        });
      }
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            type: 'invoice',
            number: '42',
            year: 2026,
            date,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            amount_net: 81.97,
            amount_vat: 18.03,
            amount_gross: 100,
            payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 1 } }],
            currency: { id: 'EUR' },
            entity: {
              name: 'Ada Lovelace',
              country: 'Italia',
              email: 'ada@example.test',
              tax_code: 'RSSMRA80A01H501U',
            },
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const pending = {
      ...job,
      payment: { method, paid_at: new Date(paidAt).getTime() },
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      config: {
        payments: { [method]: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
        issuer_timezone: 'Europe/Rome',
      },
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      pending,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(calls).toContain('POST https://api-v2.fattureincloud.it/c/123/issued_documents/totals');
    expect(calls).toContain('POST https://api-v2.fattureincloud.it/c/123/issued_documents');
    expect(createPayloads[0]).toMatchObject({ date });
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'created' }),
    );
  });

  it('rechecks a linked remote invoice before copying its PDF or sending it to SdI', async () => {
    const calls: string[] = [];
    const date = new Date(job.payment.paid_at).toISOString().slice(0, 10);
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/info/currencies'))
        return Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: '1' }] });
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            type: 'invoice',
            number: '42',
            year: 2026,
            date,
            subject: 'AMABLE-FIC:document-1',
            url: 'https://fattureincloud.it/document.pdf',
            amount_net: 80,
            amount_vat: 20,
            amount_gross: 100,
            payments_list: [{ amount: 100, status: 'paid', payment_account: { id: 1 } }],
            currency: { id: 'EUR' },
            entity: {
              name: 'Ada Lovelace',
              country: 'Italia',
              email: 'ada@example.test',
              tax_code: 'RSSMRA80A01H501U',
            },
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      if (url === 'https://fattureincloud.it/document.pdf')
        return new Response('%PDF-1.4 test document', {
          headers: { 'content-type': 'application/pdf' },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const pending = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'held',
        last_error: 'document_totals_mismatch',
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        pdf_r2_key: null,
        remote_identity_confirmed: true,
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      pending,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(calls.some((call) => call === 'GET https://fattureincloud.it/document.pdf')).toBe(false);
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'remote_document_mismatch' }),
    );
  });

  it('sends to SdI when the PDF is unavailable and retries the PDF without another send', async () => {
    let sendCalls = 0;
    let pdfCalls = 0;
    let documentReads = 0;
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?')) {
        documentReads += 1;
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: 'https://fattureincloud.it/document.pdf',
            e_invoice: true,
            ei_status: documentReads === 2 ? 'pending' : 'not_sent',
          },
        });
      }
      if (url.endsWith('/issued_documents/42/e_invoice/xml_verify'))
        return Response.json({ data: { success: true } });
      if (url.endsWith('/issued_documents/42/e_invoice/send') && init?.method === 'POST') {
        sendCalls += 1;
        return Response.json({ data: {} });
      }
      if (url === 'https://fattureincloud.it/document.pdf') {
        pdfCalls += 1;
        return pdfCalls === 1
          ? new Response('temporarily unavailable', { status: 503 })
          : new Response('%PDF-1.4 test document', {
              headers: { 'content-type': 'application/pdf' },
            });
      }
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const ctx = { api: { request } } as unknown as AppContext;
    const country = async () => [{ id: 'IT', name: 'Italia' }];
    const currency = async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' });
    const first = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: 'not_sent',
        pdf_r2_key: null,
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: true,
      },
    };
    const connection = { token: 'test-token', companyId: 123, settings: { autoSendSdi: true } };

    await processJob(ctx, first, fetcher, country, currency, connection);
    expect(sendCalls).toBe(1);
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({
        status: 'failed',
        errorCode: 'pdf_unavailable',
        sdiStatus: 'pending',
      }),
    );

    await processJob(
      ctx,
      {
        ...first,
        document: {
          ...first.document,
          previous_status: 'failed',
          last_error: 'pdf_unavailable',
          sdi_status: 'pending',
          attempts: 2,
        },
      },
      fetcher,
      country,
      currency,
      connection,
    );

    expect(sendCalls).toBe(1);
    expect(pdfCalls).toBe(2);
    expect(request).toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/pdf',
      expect.objectContaining({ leaseToken: 'lease-1' }),
    );
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'created', sdiStatus: 'pending' }),
    );
  });

  it('keeps polling a locally pending SdI submission when Fatture in Cloud temporarily reports not_sent', async () => {
    const fetcher: Fetch = async (input) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async (..._args: unknown[]) => ({}));
    const locallyPending = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'created',
        last_error: null,
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: 'pending',
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      locallyPending,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({
        status: 'created',
        sdiStatus: 'pending',
        nextAttemptAt: expect.any(Number),
      }),
    );
    const finish = request.mock.calls.at(-1)?.[2] as { nextAttemptAt: number } | undefined;
    expect(finish?.nextAttemptAt).toBeGreaterThan(Date.now() + 4 * 60_000);
  });

  it('keeps the existing PDF error code when a provider PDF exceeds the size limit', async () => {
    const fetcher: Fetch = async (input) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: 'https://fattureincloud.it/document.pdf',
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      if (url === 'https://fattureincloud.it/document.pdf')
        return new Response(new Uint8Array(8_000_001), {
          headers: { 'content-type': 'application/pdf' },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const pending = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: 'not_sent',
        pdf_r2_key: null,
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: false,
      },
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      pending,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      {
        token: 'test-token',
        companyId: 123,
        settings: {
          autoSendSdi: false,
          payments: { card: { method: 1, account: 1, code: 'MP08' } },
        },
      },
    );

    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'pdf_too_large' }),
    );
  });

  it.each([false, true])(
    'accepts a confirmed remote identity correction with private PDF erased = $0',
    async (privatePdfErased) => {
      const calls: string[] = [];
      const date = new Date(job.payment.paid_at).toISOString().slice(0, 10);
      const fetcher: Fetch = async (input, init) => {
        const url = String(input);
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (url.includes('/issued_documents/42?'))
          return Response.json({
            data: {
              ...validRemoteInvoiceFields,
              id: 42,
              number: '42',
              year: 2026,
              date,
              subject: 'AMABLE-FIC:document-1',
              url: 'https://fattureincloud.it/document.pdf',
              e_invoice: true,
              ei_status: 'not_sent',
              entity: {
                name: 'Ada L. Lovelace',
                country: 'Italia',
                email: 'billing@example.test',
                tax_code: 'RSSMRA80A01H501U',
              },
            },
          });
        if (url === 'https://fattureincloud.it/document.pdf')
          return new Response('%PDF-1.4 corrected invoice', {
            headers: { 'content-type': 'application/pdf' },
          });
        throw new Error(`unexpected Fatture in Cloud request: ${url}`);
      };
      const request = vi.fn(async () => ({}));
      const confirmed = {
        ...job,
        document: {
          ...job.document,
          previous_status: 'held',
          last_error: 'sdi_xml_invalid',
          remote_company_id: 123,
          remote_document_id: 42,
          remote_number: '42',
          remote_year: 2026,
          pdf_r2_key: privatePdfErased
            ? null
            : 'tenants/test/fattureincloud/document-1/private.pdf',
          private_pdf_erased: privatePdfErased,
          remote_identity_confirmed: true,
        },
        config: {
          payments: { card: { method: 1, account: 1, code: 'MP08' } },
          vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
          template: null,
          auto_send_sdi: false,
        },
      };

      await processJob(
        { api: { request } } as unknown as AppContext,
        confirmed,
        fetcher,
        async () => [{ id: 'IT', name: 'Italia' }],
        async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
        { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
      );

      expect(calls.includes('GET https://fattureincloud.it/document.pdf')).toBe(!privatePdfErased);
      if (privatePdfErased) {
        expect(request).not.toHaveBeenCalledWith(
          'POST',
          '/apps/fattureincloud/jobs/document-1/pdf',
          expect.anything(),
        );
      } else {
        expect(request).toHaveBeenCalledWith(
          'POST',
          '/apps/fattureincloud/jobs/document-1/pdf',
          expect.objectContaining({ replace_existing: true }),
        );
      }
      expect(request).toHaveBeenLastCalledWith(
        'POST',
        '/apps/fattureincloud/jobs/document-1/finish',
        expect.objectContaining({ status: 'created' }),
      );
    },
  );

  it('references the original invoice when creating a foreign credit note', async () => {
    const refundDate = '2026-12-20';
    const originalDate = '2026-11-02';
    const createPayloads: Array<Record<string, unknown>> = [];
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/info/currencies'))
        return Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: '1' }] });
      if (url.includes('/issued_documents/41?'))
        return Response.json({
          data: {
            id: 41,
            type: 'invoice',
            number: '7',
            numeration: '/A',
            year: 2026,
            date: originalDate,
            subject: 'AMABLE-FIC:original-invoice',
            url: null,
          },
        });
      if (url.includes('/issued_documents?'))
        return Response.json({ current_page: 1, last_page: 1, data: [] });
      if (url.endsWith('/issued_documents/totals'))
        return Response.json({
          data: {
            amount_net: 84.03,
            amount_vat: 15.97,
            amount_gross: 100,
            amount_due: 100,
            payments_sum: 0,
          },
        });
      if (url.endsWith('/issued_documents') && init?.method === 'POST') {
        const payload = JSON.parse(String(init.body)) as { data: Record<string, unknown> };
        createPayloads.push(payload.data);
        return Response.json({
          data: { id: 42, number: '8', year: 2026, date: refundDate, url: null },
        });
      }
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            id: 42,
            type: 'credit_note',
            number: '8',
            year: 2026,
            date: refundDate,
            subject: 'AMABLE-FIC-CN:document-1',
            url: null,
            amount_net: 84.03,
            amount_vat: 15.97,
            amount_gross: 100,
            currency: { id: 'EUR' },
            entity: {
              name: 'Ada Lovelace',
              country: 'Germania',
              email: 'ada@example.test',
              tax_code: 'RSSMRA80A01H501U',
            },
            e_invoice: false,
          },
        });
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const pending = {
      ...job,
      document: {
        ...job.document,
        kind: 'credit_note' as const,
        refund_id: 'refund-1',
        amount_minor: 10_000,
        vat_rate_bps: 1900,
        vat_type_id: 2,
        vat_reason: '',
        previous_status: 'pending',
        last_error: null,
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      profile: { country: 'DE', customer_type: 'private' as const },
      private_data: {
        ...job.private_data,
        buyer: {
          ...job.private_data.buyer,
          address: { ...job.private_data.buyer.address, country: 'DE' },
        },
      },
      refund: { refunded_at: new Date(`${refundDate}T12:00:00Z`).getTime() },
      original_invoice: {
        status: 'failed',
        last_error: 'pdf_unavailable',
        remote_company_id: 123,
        remote_document_id: 41,
        remote_number: '7',
        remote_numeration: '/A',
        remote_year: 2026,
      },
      config: { payments: {}, vat: {}, template: null, auto_send_sdi: false },
    };

    await processJob(
      { api: { request } } as unknown as AppContext,
      pending,
      fetcher,
      async () => [{ id: 'DE', name: 'Germania' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(createPayloads[0]).toEqual(
      expect.objectContaining({
        notes: expect.stringContaining('fattura n. 7/A/2026 del 2026-11-02'),
      }),
    );
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'created' }),
    );
  });

  it('preserves an uncertain create marker when the selected company changed', async () => {
    const request = vi.fn(async () => ({}));
    const ctx = { api: { request } } as unknown as AppContext;
    const fetcher: Fetch = async () => new Response(null);
    const countriesFor = vi.fn(async () => []);
    const currencyFor = vi.fn(async () => null);

    await processJob(ctx, job, fetcher, countriesFor, currencyFor, {
      token: 'test-token',
      companyId: 456,
      settings: { autoSendSdi: false },
    });

    expect(currencyFor).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'uncertain', errorCode: 'create_uncertain' }),
    );
  });

  it('does not repeat an SdI send when Fatture in Cloud still reports not_sent', async () => {
    let sendCalls = 0;
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/info/currencies'))
        return Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: '1' }] });
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      if (url.endsWith('/issued_documents/42/e_invoice/xml_verify'))
        return Response.json({ data: { success: true } });
      if (url.endsWith('/issued_documents/42/e_invoice/send') && init?.method === 'POST') {
        sendCalls += 1;
        return Response.json({ data: {} });
      }
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async () => ({}));
    const ctx = { api: { request } } as unknown as AppContext;
    const country = async () => [{ id: 'IT', name: 'Italia' }];
    const currency = async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' });
    const first = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: null,
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: true,
      },
    };
    const connection = { token: 'test-token', companyId: 123, settings: { autoSendSdi: true } };

    await processJob(ctx, first, fetcher, country, currency, connection);
    const retried = {
      ...first,
      document: {
        ...first.document,
        previous_status: 'held',
        last_error: 'sdi_send_uncertain',
        sdi_status: 'uncertain',
        attempts: 2,
      },
    };
    await processJob(ctx, retried, fetcher, country, currency, connection);

    expect(sendCalls).toBe(1);
    expect(request).toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/sdi-started',
      { leaseToken: 'lease-1' },
    );
    expect(request).toHaveBeenNthCalledWith(
      3,
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({
        status: 'held',
        errorCode: 'sdi_send_uncertain',
        sdiStatus: 'uncertain',
      }),
    );
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'sdi_send_uncertain' }),
    );
  });

  it.each([
    ['amount', { amount_gross: 99.99 }],
    [
      'customer',
      {
        entity: {
          name: 'Different Customer',
          country: 'Italia',
          email: 'ada@example.test',
          tax_code: 'RSSMRA80A01H501U',
        },
      },
    ],
    ['currency', { currency: { id: 'USD' } }],
    ['date', { date: '2026-12-19' }],
  ])('does not link a marker match with a different %s', async (_label, changes) => {
    const expectedDate = new Date(job.payment.paid_at).toISOString().slice(0, 10);
    const remote = {
      id: 99,
      type: 'invoice',
      number: '99',
      year: 2026,
      date: expectedDate,
      subject: 'AMABLE-FIC:document-1',
      url: 'https://fattureincloud.it/document.pdf',
      amount_gross: 100,
      currency: { id: 'EUR' },
      entity: {
        name: 'Ada Lovelace',
        country: 'Italia',
        email: 'ada@example.test',
        tax_code: 'RSSMRA80A01H501U',
      },
      e_invoice: true,
      ei_status: 'not_sent',
      ...changes,
    };
    const fetcher: Fetch = async () =>
      Response.json({ data: [remote], current_page: 1, last_page: 1 });
    const request = vi.fn(async () => ({}));
    const ctx = { api: { request } } as unknown as AppContext;

    await processJob(
      ctx,
      {
        ...job,
        config: {
          payments: { card: { method: 1, account: 1, code: 'MP08' } },
          vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
          template: null,
          auto_send_sdi: false,
        },
      },
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: false } },
    );

    expect(request).not.toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/remote',
      expect.anything(),
    );
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'remote_document_mismatch' }),
    );
  });

  it('refreshes a manually requested SdI status without sending and keeps polling pending states', async () => {
    let sendCalls = 0;
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: 'pending',
          },
        });
      if (url.endsWith('/issued_documents/42/e_invoice/send') && init?.method === 'POST') {
        sendCalls += 1;
        return Response.json({ data: {} });
      }
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async (..._args: unknown[]) => ({}));
    const ctx = { api: { request } } as unknown as AppContext;
    const manualRefresh = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'created',
        last_error: 'sdi_refresh_requested',
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: 'not_sent',
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: true,
      },
    };

    await processJob(
      ctx,
      manualRefresh,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: true } },
    );

    expect(sendCalls).toBe(0);
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({
        status: 'created',
        sdiStatus: 'pending',
        nextAttemptAt: expect.any(Number),
      }),
    );
    const finish = request.mock.calls.at(-1)?.[2] as { nextAttemptAt: number } | undefined;
    expect(finish?.nextAttemptAt).toBeGreaterThan(Date.now() + 4 * 60_000);
  });

  it('does not send an invalid e-invoice XML to the SdI', async () => {
    let sendCalls = 0;
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: 'https://fattureincloud.it/document.pdf',
            e_invoice: true,
            ei_status: 'not_sent',
          },
        });
      if (url.endsWith('/issued_documents/42/e_invoice/xml_verify'))
        return Response.json({ data: { success: false, validation_result: ['missing field'] } });
      if (url.endsWith('/issued_documents/42/e_invoice/send') && init?.method === 'POST') {
        sendCalls += 1;
        return Response.json({ data: {} });
      }
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async (..._args: unknown[]) => ({}));
    const ctx = { api: { request } } as unknown as AppContext;
    const unsent = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: 'not_sent',
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: true,
      },
    };

    await processJob(
      ctx,
      unsent,
      fetcher,
      async () => [{ id: 'IT', name: 'Italia' }],
      async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' }),
      { token: 'test-token', companyId: 123, settings: { autoSendSdi: true } },
    );

    expect(sendCalls).toBe(0);
    expect(request).not.toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/sdi-started',
      expect.anything(),
    );
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'sdi_xml_invalid' }),
    );
  });

  it('keeps an XML 422 out of uncertain SdI state and retries after the XML is fixed', async () => {
    let verificationCalls = 0;
    let sendCalls = 0;
    let xmlValid = false;
    let verificationHttpError: number | null = null;
    const fetcher: Fetch = async (input) => {
      const url = String(input);
      if (url.includes('/issued_documents/42?'))
        return Response.json({
          data: {
            ...validRemoteInvoiceFields,
            id: 42,
            number: '42',
            year: 2026,
            date: paymentDate,
            subject: 'AMABLE-FIC:document-1',
            url: null,
            e_invoice: true,
            ei_status: sendCalls === 0 ? 'not_sent' : 'pending',
          },
        });
      if (url.endsWith('/issued_documents/42/e_invoice/xml_verify')) {
        verificationCalls += 1;
        if (verificationHttpError !== null)
          return Response.json({ error: 'provider error' }, { status: verificationHttpError });
        if (!xmlValid) return Response.json({ error: 'invalid XML' }, { status: 422 });
        return Response.json({ data: { success: true } });
      }
      if (url.endsWith('/issued_documents/42/e_invoice/send')) {
        sendCalls += 1;
        return Response.json({ data: {} });
      }
      throw new Error(`unexpected Fatture in Cloud request: ${url}`);
    };
    const request = vi.fn(async (..._args: unknown[]) => ({}));
    const ctx = { api: { request } } as unknown as AppContext;
    const unsent = {
      ...job,
      document: {
        ...job.document,
        previous_status: 'pending',
        last_error: null,
        remote_company_id: 123,
        remote_document_id: 42,
        remote_number: '42',
        remote_year: 2026,
        sdi_status: 'not_sent',
        pdf_r2_key: 'tenants/test/document-1.pdf',
      },
      config: {
        payments: { card: { method: 1, account: 1, code: 'MP08' } },
        vat: { IT: { type_id: 1, rate_bps: 2200, nature: '' } },
        template: null,
        auto_send_sdi: true,
      },
    };
    const country = async () => [{ id: 'IT', name: 'Italia' }];
    const currency = async () => ({ id: 'EUR', symbol: '€', exchange_rate: '1' });
    const connection = { token: 'test-token', companyId: 123, settings: { autoSendSdi: true } };

    await processJob(ctx, unsent, fetcher, country, currency, connection);
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'sdi_xml_invalid' }),
    );
    expect((request.mock.calls.at(-1)?.[2] as { sdiStatus?: string }).sdiStatus).toBeUndefined();
    expect(request).not.toHaveBeenCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/sdi-started',
      expect.anything(),
    );
    expect(sendCalls).toBe(0);

    xmlValid = true;
    await processJob(
      ctx,
      {
        ...unsent,
        document: { ...unsent.document, previous_status: 'held', last_error: 'sdi_xml_invalid' },
      },
      fetcher,
      country,
      currency,
      connection,
    );

    expect(verificationCalls).toBe(2);
    expect(sendCalls).toBe(1);
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({
        status: 'created',
        sdiStatus: 'pending',
        nextAttemptAt: expect.any(Number),
      }),
    );

    sendCalls = 0;
    verificationHttpError = 401;
    await processJob(
      ctx,
      {
        ...unsent,
        document: { ...unsent.document, previous_status: 'held', last_error: null },
      },
      fetcher,
      country,
      currency,
      connection,
    );
    expect(request).toHaveBeenLastCalledWith(
      'POST',
      '/apps/fattureincloud/jobs/document-1/finish',
      expect.objectContaining({ status: 'held', errorCode: 'token' }),
    );
    expect(sendCalls).toBe(0);
  });
});
