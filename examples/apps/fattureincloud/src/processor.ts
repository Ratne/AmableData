import { AmableApiError, type AppContext, type Fetch } from '@amable/app-sdk';
import { currencyExponent } from '@amable/api-types/currencies';
import { z } from 'zod';
import { Failure, provider } from './catalog';

const id = z.number().int().positive();
const mappedId = z.number().int().nonnegative();
const vatRule = z.object({
  type_id: mappedId,
  rate_bps: z.number().int().min(0).max(10_000),
  nature: z.string().max(16),
});
const privateData = z.object({
  billing: z.object({
    customer_type: z.enum(['private', 'business']),
    company_name: z.string().max(200),
    tax_code: z.string().max(32),
    vat_number: z.string().max(32),
    vat_country: z
      .string()
      .regex(/^(?:[A-Z]{2})?$/)
      .default(''),
    fiscal_id: z.string().max(64),
    delivery_method: z.enum(['pec', 'sdi']),
    pec: z.string().max(254),
    sdi_code: z.string().max(7),
  }),
  buyer: z.object({
    given_name: z.string().max(100),
    family_name: z.string().max(100),
    email: z.string().max(254),
    company_name: z.string().max(200),
    address: z.object({
      line1: z.string().max(200),
      line2: z.string().max(200),
      city: z.string().max(100),
      postal_code: z.string().max(20),
      region: z.string().max(100),
      country: z.string().max(2),
    }),
  }),
});
const jobSchema = z.object({
  document: z.object({
    id: z.string().min(1).max(64),
    kind: z.enum(['invoice', 'credit_note']),
    order_id: z.string().min(1).max(64),
    payment_id: z.string().min(1).max(64),
    refund_id: z.string().nullable(),
    config_revision: z.string().uuid(),
    vies_status: z.enum(['not_required', 'pending', 'valid', 'invalid', 'unavailable']),
    vies_checked_at: z.number().int().nullable(),
    vat_rate_bps: z.number().int().nullable(),
    vat_type_id: z.number().int().nullable(),
    vat_reason: z.string().nullable(),
    payment_amount_minor: z.number().int().positive(),
    amount_minor: z.number().int().positive(),
    currency: z.string().length(3),
    status: z.string(),
    previous_status: z.string(),
    attempts: z.number().int().nonnegative(),
    last_error: z.string().nullable(),
    lease_token: z.string().min(1).max(64),
    remote_company_id: z.number().int().nullable(),
    remote_document_id: z.number().int().nullable(),
    remote_number: z.string().nullable(),
    remote_numeration: z.string().nullable(),
    remote_year: z.number().int().nullable(),
    sdi_status: z.string().nullable(),
    pdf_r2_key: z.string().nullable(),
    private_pdf_erased: z.boolean(),
    remote_identity_confirmed: z.boolean(),
  }),
  company_id: id,
  config: z.object({
    payments: z.record(
      z.string(),
      z.object({ method: mappedId, account: mappedId, code: z.string() }),
    ),
    vat: z.record(z.string(), vatRule),
    template: mappedId.nullable(),
    auto_send_sdi: z.boolean(),
    issuer_timezone: z.string().default('Europe/Rome'),
  }),
  profile: z.object({
    country: z.string().regex(/^[A-Z]{2}$/),
    customer_type: z.enum(['private', 'business']),
  }),
  private_data: privateData,
  order: z.object({
    id: z.string(),
    number: z.string(),
    contact_id: z.string(),
    items: z.array(
      z.object({
        name: z.string(),
        description: z.string().nullable(),
        tax_rate_bps: z.number().int().min(0).max(10_000),
        total_minor: z.number().int(),
      }),
    ),
  }),
  payment: z.object({ method: z.string(), paid_at: z.number().int() }),
  refund: z.object({ refunded_at: z.number().int() }).nullable(),
  original_invoice: z
    .object({
      status: z.string(),
      last_error: z.string().nullable(),
      remote_company_id: z.number().int().nullable(),
      remote_document_id: z.number().int().nullable(),
      remote_number: z.string().nullable(),
      remote_numeration: z.string().nullable(),
      remote_year: z.number().int().nullable(),
    })
    .nullable(),
});
type Job = z.infer<typeof jobSchema>;
type JobStatus = 'created' | 'failed' | 'held' | 'uncertain';
type PaymentMapping = { method: number; account: number; code: string };
const EU_COUNTRIES = new Set([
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
const now = () => Date.now();
const majorAmount = (minor: number, currency: string) => minor / 10 ** currencyExponent(currency);
const minorAmount = (major: number, currency: string) =>
  Math.round(major * 10 ** currencyExponent(currency));
const day = (ms: number, timeZone = 'UTC') => {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) throw new HoldJob('invalid_payment_date', 86_400_000);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    if (!values.year || !values.month || !values.day) throw new Error('incomplete date parts');
    return [values.year, values.month, values.day].join('-');
  } catch {
    throw new HoldJob('issuer_timezone_invalid', 365 * 24 * 60 * 60_000);
  }
};

class HoldJob extends Error {
  constructor(
    readonly code: string,
    readonly delayMs: number,
  ) {
    super(code);
  }
}

async function finish(
  ctx: AppContext,
  job: Job,
  status: JobStatus,
  errorCode?: string,
  sdiStatus?: string,
  delayMs = 0,
) {
  await ctx.api.request(
    'POST',
    `/apps/fattureincloud/jobs/${encodeURIComponent(job.document.id)}/finish`,
    {
      leaseToken: job.document.lease_token,
      status,
      nextAttemptAt: now() + delayMs,
      ...(errorCode === undefined ? {} : { errorCode }),
      ...(sdiStatus === undefined ? {} : { sdiStatus }),
    },
  );
}

function retryDelay(attempts: number): number {
  return Math.min(6 * 60 * 60_000, 15_000 * 2 ** Math.min(10, Math.max(0, attempts - 1)));
}

async function applyTax(ctx: AppContext, job: Job, fic: ReturnType<typeof provider>) {
  const { document, config, profile, private_data } = job;
  const isEuBusiness =
    profile.customer_type === 'business' &&
    profile.country !== 'IT' &&
    EU_COUNTRIES.has(profile.country);
  let viesStatus = document.vies_status;
  let checkedAt = document.vies_checked_at;
  if (isEuBusiness && viesStatus !== 'valid' && viesStatus !== 'invalid') {
    try {
      const valid = await fic.checkVies(
        private_data.billing.vat_country || profile.country,
        private_data.billing.vat_number,
      );
      viesStatus = valid ? 'valid' : 'invalid';
      checkedAt = now();
    } catch (error) {
      if (!(error instanceof Failure) || error.message !== 'vies_unavailable') throw error;
      viesStatus = 'unavailable';
      checkedAt = now();
      await ctx.api.request(
        'POST',
        `/apps/fattureincloud/jobs/${encodeURIComponent(document.id)}/tax`,
        {
          leaseToken: document.lease_token,
          viesStatus,
          viesCheckedAt: checkedAt,
        },
      );
      throw new HoldJob('vies_unavailable', 10 * 60_000);
    }
  } else if (!isEuBusiness) {
    viesStatus = 'not_required';
    checkedAt = null;
  }

  const vatKey =
    profile.customer_type === 'business' &&
    profile.country !== 'IT' &&
    !EU_COUNTRIES.has(profile.country)
      ? 'EXTRA_B2B'
      : isEuBusiness && viesStatus === 'valid'
        ? 'EU_B2B'
        : profile.country;
  const rule = config.vat[vatKey];
  await ctx.api.request(
    'POST',
    `/apps/fattureincloud/jobs/${encodeURIComponent(document.id)}/tax`,
    {
      leaseToken: document.lease_token,
      viesStatus,
      viesCheckedAt: checkedAt,
      ...(rule === undefined
        ? {}
        : { vatRateBps: rule.rate_bps, vatTypeId: rule.type_id, vatReason: rule.nature }),
    },
  );
  if (rule === undefined) throw new HoldJob('vat_mapping_missing', 6 * 60 * 60_000);
  if (isEuBusiness && viesStatus === 'unavailable')
    throw new HoldJob('vies_unavailable', 10 * 60_000);
  return rule;
}

function invoiceEntity(job: Job, countryName: string) {
  const { billing } = job.private_data;
  const { buyer } = job.private_data;
  const italian = job.profile.country === 'IT';
  const business = billing.customer_type === 'business';
  const name = business ? billing.company_name : `${buyer.given_name} ${buyer.family_name}`.trim();
  const entity: Record<string, unknown> = {
    name: name || buyer.email,
    address_street: buyer.address.line1,
    address_extra: buyer.address.line2,
    address_postal_code: buyer.address.postal_code,
    address_city: buyer.address.city,
    address_province: buyer.address.region,
    country: countryName,
    email: buyer.email,
  };
  const taxCode = business && !italian ? billing.fiscal_id : billing.tax_code;
  if (taxCode !== '') entity['tax_code'] = taxCode;
  if (billing.vat_number !== '') entity['vat_number'] = billing.vat_number;
  if (italian) {
    entity['e_invoice'] = true;
    entity['ei_code'] = business ? billing.sdi_code || '0000000' : '0000000';
    if (business && billing.delivery_method === 'pec') entity['certified_email'] = billing.pec;
  }
  return entity;
}

function normalizedIdentity(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function includedVatMinor(amountMinor: number, rateBps: number): number {
  const numerator = BigInt(amountMinor) * BigInt(rateBps);
  const denominator = 10_000n + BigInt(rateBps);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

function totalsMatch(
  totals: Awaited<ReturnType<ReturnType<typeof provider>['totals']>>,
  job: Job,
  rule: z.infer<typeof vatRule>,
): boolean {
  const gross = Math.abs(minorAmount(totals.amount_gross, job.document.currency));
  const net = Math.abs(minorAmount(totals.amount_net, job.document.currency));
  const vat = Math.abs(minorAmount(totals.amount_vat, job.document.currency));
  const expectedVat = includedVatMinor(job.document.amount_minor, rule.rate_bps);
  const due =
    totals.amount_due == null
      ? null
      : Math.abs(minorAmount(totals.amount_due, job.document.currency));
  if (
    gross !== job.document.amount_minor ||
    net + vat !== gross ||
    net !== job.document.amount_minor - expectedVat ||
    vat !== expectedVat ||
    due !== gross
  ) {
    return false;
  }
  if (job.document.kind === 'credit_note') return totals.payments_sum === 0;
  return minorAmount(totals.payments_sum, job.document.currency) === job.document.amount_minor;
}

function matchesExpectedDocument(
  remote: ReturnType<ReturnType<typeof provider>['getDocument']> extends Promise<infer T>
    ? T
    : never,
  job: Job,
  date: string,
  currency: { id: string },
  countryName: string,
  rule: z.infer<typeof vatRule>,
  paymentMapping: PaymentMapping | undefined,
  allowCorrectedIdentity = false,
): boolean {
  const gross =
    remote.amount_gross == null
      ? null
      : Math.abs(minorAmount(remote.amount_gross, job.document.currency));
  const net =
    remote.amount_net == null
      ? null
      : Math.abs(minorAmount(remote.amount_net, job.document.currency));
  const vat =
    remote.amount_vat == null
      ? null
      : Math.abs(minorAmount(remote.amount_vat, job.document.currency));
  const expectedVat = includedVatMinor(job.document.amount_minor, rule.rate_bps);
  if (
    remote.type !== job.document.kind ||
    remote.date !== date ||
    remote.currency?.id !== currency.id ||
    gross !== job.document.amount_minor ||
    net !== job.document.amount_minor - expectedVat ||
    vat !== expectedVat
  ) {
    return false;
  }
  if (
    job.document.kind === 'invoice' &&
    (remote.payments_list?.length !== 1 ||
      remote.payments_list[0]?.status !== 'paid' ||
      minorAmount(remote.payments_list[0]?.amount ?? Number.NaN, job.document.currency) !==
        job.document.amount_minor ||
      paymentMapping === undefined ||
      remote.payment_method?.id !== paymentMapping.method ||
      remote.payments_list[0]?.payment_account?.id !== paymentMapping.account)
  ) {
    return false;
  }
  if (job.profile.country === 'IT' && remote.e_invoice !== true) return false;
  const expected = invoiceEntity(job, countryName);
  const actual = remote.entity;
  if (actual == null) return false;
  if (
    typeof actual.country !== 'string' ||
    normalizedIdentity(actual.country) !== normalizedIdentity(String(expected['country'] ?? ''))
  ) {
    return false;
  }
  if (allowCorrectedIdentity) return true;
  for (const field of ['name', 'email', 'tax_code', 'vat_number'] as const) {
    const wanted = expected[field];
    if (typeof wanted === 'string' && wanted !== '') {
      const received = actual[field];
      if (
        typeof received !== 'string' ||
        normalizedIdentity(received) !== normalizedIdentity(wanted)
      )
        return false;
    }
  }
  return true;
}

function baseDocument(
  job: Job,
  countryName: string,
  date: string,
  currency: { id: string; symbol: string; exchange_rate: string },
  vatTypeId: number,
  name: string,
  details: string,
  paymentMapping: PaymentMapping | undefined,
): Record<string, unknown> {
  const italian = job.profile.country === 'IT';
  const marker =
    job.document.kind === 'invoice'
      ? `AMABLE-FIC:${job.document.id}`
      : `AMABLE-FIC-CN:${job.document.id}`;
  const line = {
    name,
    description: details.slice(0, 2000),
    qty: 1,
    gross_price: majorAmount(job.document.amount_minor, job.document.currency),
    discount: 0,
    vat: { id: vatTypeId },
  };
  if (italian && paymentMapping === undefined)
    throw new HoldJob('payment_mapping_missing', 6 * 60 * 60_000);
  const italianFields = italian
    ? { e_invoice: true, ei_data: { payment_method: paymentMapping?.code ?? '' } }
    : {};
  return {
    type: job.document.kind,
    entity: invoiceEntity(job, countryName),
    date,
    subject: marker,
    visible_subject:
      `Ordine ${job.order.number} · ${job.document.kind === 'invoice' ? 'pagamento' : 'rimborso'} ${date}`.slice(
        0,
        200,
      ),
    items_list: [line],
    use_gross_prices: true,
    currency,
    ...(job.config.template === null ? {} : { template: { id: job.config.template } }),
    ...italianFields,
    ...(job.document.kind === 'invoice'
      ? {
          payment_method: { id: paymentMapping?.method },
          payments_list: [
            {
              amount: majorAmount(job.document.amount_minor, job.document.currency),
              due_date: date,
              paid_date: date,
              status: 'paid',
              payment_account: { id: paymentMapping?.account },
            },
          ],
        }
      : {}),
  };
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + 32_768, bytes.length)),
    );
  }
  return btoa(binary);
}

export async function processJob(
  ctx: AppContext,
  input: unknown,
  outbound: Fetch,
  countriesFor: (companyId: number, token: string) => Promise<Array<{ id: string; name: string }>>,
  currencyFor: (
    currency: string,
    token: string,
  ) => Promise<{ id: string; symbol: string; exchange_rate: string } | null>,
  connection: {
    token: string;
    companyId: number;
    settings: { autoSendSdi: boolean; payments?: Partial<Record<string, PaymentMapping>> };
  },
): Promise<void> {
  const parsed = jobSchema.safeParse(input);
  if (!parsed.success) return;
  const job = parsed.data;
  const paymentMapping =
    job.config.payments[job.payment.method] ?? connection.settings.payments?.[job.payment.method];
  if (job.company_id !== connection.companyId) {
    const isSdiRefresh = job.document.previous_status === 'created';
    const protectedMarker = [
      'create_uncertain',
      'uncertain_create_no_match',
      'duplicate_remote_documents',
      'sdi_send_uncertain',
    ].includes(job.document.last_error ?? '');
    const status: JobStatus = isSdiRefresh
      ? 'created'
      : protectedMarker && job.document.last_error === 'create_uncertain'
        ? 'uncertain'
        : 'held';
    await finish(
      ctx,
      job,
      status,
      isSdiRefresh
        ? 'company_changed'
        : protectedMarker
          ? (job.document.last_error ?? 'company_changed')
          : 'company_changed',
      job.document.sdi_status ?? undefined,
      isSdiRefresh
        ? retryDelay(job.document.attempts)
        : protectedMarker
          ? retryDelay(job.document.attempts)
          : 365 * 24 * 60 * 60_000,
    );
    return;
  }
  if (
    job.document.previous_status === 'created' &&
    job.document.remote_document_id !== null &&
    (job.document.pdf_r2_key !== null || job.document.private_pdf_erased)
  ) {
    try {
      const remote = await provider(connection.token, outbound).getDocument(
        job.company_id,
        job.document.remote_document_id,
      );
      const remoteSdiStatus = remote.ei_status;
      const remoteNotSubmitted =
        remoteSdiStatus == null || remoteSdiStatus === '' || remoteSdiStatus === 'not_sent';
      const localSdiMayHaveBeenSent =
        job.document.sdi_status !== null &&
        job.document.sdi_status !== '' &&
        job.document.sdi_status !== 'not_sent';
      const sdiStatus =
        localSdiMayHaveBeenSent && remoteNotSubmitted
          ? (job.document.sdi_status ?? 'uncertain')
          : (remoteSdiStatus ?? 'not_sent');
      const delayMs = ['attempt', 'pending', 'processing'].includes(sdiStatus) ? 5 * 60_000 : 0;
      await finish(ctx, job, 'created', undefined, sdiStatus, delayMs);
    } catch {
      await finish(
        ctx,
        job,
        'created',
        'sdi_refresh_failed',
        job.document.sdi_status ?? undefined,
        retryDelay(job.document.attempts),
      );
    }
    return;
  }
  let stage: 'reconcile' | 'create' | 'send' | 'pdf' | 'verify' = 'reconcile';
  let createdButUnlinked = false;
  let sdiStatus = job.document.sdi_status ?? 'not_sent';
  const fic = provider(connection.token, outbound);
  try {
    if (
      job.document.kind === 'invoice' &&
      new Set(
        job.order.items.filter((item) => item.total_minor > 0).map((item) => item.tax_rate_bps),
      ).size > 1
    ) {
      throw new HoldJob('mixed_product_vat_classes', 6 * 60 * 60_000);
    }
    const currency = await currencyFor(job.document.currency, connection.token);
    if (currency === null) throw new HoldJob('currency_mapping_missing', 6 * 60 * 60_000);
    if (
      job.document.kind === 'credit_note' &&
      job.original_invoice?.status !== 'created' &&
      !(
        job.original_invoice?.remote_document_id !== null &&
        job.original_invoice?.last_error?.startsWith('pdf_') === true
      )
    ) {
      throw new HoldJob('original_invoice_pending', 10 * 60_000);
    }
    if (job.document.kind === 'invoice' && paymentMapping === undefined) {
      throw new HoldJob('payment_mapping_missing', 6 * 60 * 60_000);
    }
    let rule =
      job.document.kind === 'credit_note'
        ? job.document.vat_type_id === null ||
          job.document.vat_rate_bps === null ||
          job.document.vat_reason === null
          ? null
          : {
              type_id: job.document.vat_type_id,
              rate_bps: job.document.vat_rate_bps,
              nature: job.document.vat_reason,
            }
        : await applyTax(ctx, job, fic);
    if (rule === null) throw new HoldJob('original_vat_rule_missing', 6 * 60 * 60_000);
    const countries = await countriesFor(job.company_id, connection.token);
    const countryName = countries.find((country) => country.id === job.profile.country)?.name;
    if (countryName === undefined) throw new HoldJob('country_mapping_missing', 6 * 60 * 60_000);
    const date =
      job.document.kind === 'invoice' && job.payment.method === 'bank_transfer'
        ? day(job.payment.paid_at)
        : day(
            job.document.kind === 'invoice'
              ? job.payment.paid_at
              : (job.refund?.refunded_at ?? Number.NaN),
            job.config.issuer_timezone,
          );

    let remoteId = job.document.remote_document_id;
    let createdNow = false;
    if (remoteId === null) {
      const marker =
        job.document.kind === 'invoice'
          ? `AMABLE-FIC:${job.document.id}`
          : `AMABLE-FIC-CN:${job.document.id}`;
      const matches = await fic.findDocuments(job.company_id, job.document.kind, marker);
      if (matches.length > 1)
        throw new HoldJob('duplicate_remote_documents', 365 * 24 * 60 * 60_000);
      const existing = matches[0];
      if (existing !== undefined) {
        if (
          !matchesExpectedDocument(
            existing,
            job,
            date,
            currency,
            countryName,
            rule,
            paymentMapping,
            job.document.remote_identity_confirmed,
          )
        ) {
          throw new HoldJob('remote_document_mismatch', 365 * 24 * 60 * 60_000);
        }
        remoteId = existing.id;
        await ctx.api.request(
          'POST',
          `/apps/fattureincloud/jobs/${encodeURIComponent(job.document.id)}/remote`,
          {
            leaseToken: job.document.lease_token,
            companyId: job.company_id,
            documentId: existing.id,
            number: String(existing.number),
            numeration: existing.numeration ?? job.document.remote_numeration,
            year: existing.year,
          },
        );
      } else if (
        job.document.previous_status === 'uncertain' ||
        job.document.last_error === 'create_uncertain' ||
        job.document.last_error === 'uncertain_create_no_match' ||
        job.document.last_error === 'duplicate_remote_documents'
      ) {
        throw new HoldJob('uncertain_create_no_match', 365 * 24 * 60 * 60_000);
      } else {
        const method = job.document.kind === 'invoice' ? paymentMapping : undefined;
        const summary = job.order.items
          .map((item) => item.name)
          .filter(Boolean)
          .join(', ')
          .slice(0, 1000);
        const description = `Ordine ${job.order.number}${summary === '' ? '' : `: ${summary}`}`;
        const data = baseDocument(
          job,
          countryName,
          date,
          currency,
          rule.type_id,
          job.document.kind === 'invoice'
            ? `Incasso ordine ${job.order.number}`
            : `Storno ordine ${job.order.number}`,
          description,
          paymentMapping,
        );
        if (job.document.kind === 'invoice' && method === undefined) {
          throw new HoldJob('payment_mapping_missing', 6 * 60 * 60_000);
        }
        if (job.document.kind === 'credit_note') {
          const original = job.original_invoice;
          if (
            original?.remote_company_id !== job.company_id ||
            original.remote_document_id === null ||
            original.remote_number === null ||
            original.remote_year === null
          ) {
            throw new HoldJob('original_invoice_pending', 10 * 60_000);
          }
          const remote = await fic.getDocument(job.company_id, original.remote_document_id);
          if (remote.type !== 'invoice' || remote.date == null) {
            throw new HoldJob('original_invoice_reference_missing', 6 * 60 * 60_000);
          }
          const originalNumber = `${original.remote_number}${remote.numeration ?? original.remote_numeration ?? ''}`;
          data['notes'] =
            `Riferimento fattura n. ${originalNumber}/${original.remote_year} del ${remote.date}`;
          if (job.profile.country === 'IT') {
            if (paymentMapping === undefined)
              throw new HoldJob('payment_mapping_missing', 6 * 60 * 60_000);
            data['ei_data'] = {
              payment_method: paymentMapping.code,
              invoice_number: originalNumber,
              invoice_date: remote.date,
            };
          }
        }
        const totals = await fic.totals(job.company_id, data);
        if (!totalsMatch(totals, job, rule)) {
          throw new HoldJob('document_totals_mismatch', 365 * 24 * 60 * 60_000);
        }
        await ctx.api.request(
          'POST',
          `/apps/fattureincloud/jobs/${encodeURIComponent(job.document.id)}/create-started`,
          { leaseToken: job.document.lease_token },
        );
        stage = 'create';
        const created = await fic.createDocument(job.company_id, data);
        remoteId = created.id;
        createdNow = true;
        createdButUnlinked = true;
        await ctx.api.request(
          'POST',
          `/apps/fattureincloud/jobs/${encodeURIComponent(job.document.id)}/remote`,
          {
            leaseToken: job.document.lease_token,
            companyId: job.company_id,
            documentId: created.id,
            number: String(created.number),
            numeration: created.numeration ?? null,
            year: created.year,
          },
        );
        createdButUnlinked = false;
      }
    }

    if (remoteId === null) throw new HoldJob('remote_document_missing', 6 * 60 * 60_000);
    let remote = await fic.getDocument(job.company_id, remoteId);
    if (
      !matchesExpectedDocument(
        remote,
        job,
        date,
        currency,
        countryName,
        rule,
        paymentMapping,
        job.document.remote_identity_confirmed,
      )
    ) {
      throw new HoldJob('remote_document_mismatch', 365 * 24 * 60 * 60_000);
    }
    const isItalian = job.profile.country === 'IT';
    const manualSdiRefresh =
      job.document.previous_status === 'created' &&
      job.document.last_error === 'sdi_refresh_requested';
    const autoSendSdi =
      !manualSdiRefresh && job.config.auto_send_sdi && connection.settings.autoSendSdi;
    const remoteSdiStatus = remote.ei_status;
    const remoteNotSubmitted =
      remoteSdiStatus == null || remoteSdiStatus === '' || remoteSdiStatus === 'not_sent';
    const localSdiMayHaveBeenSent =
      job.document.sdi_status !== null &&
      job.document.sdi_status !== '' &&
      job.document.sdi_status !== 'not_sent';
    const remoteNeedsSubmission = !localSdiMayHaveBeenSent && remoteNotSubmitted;
    if (
      isItalian &&
      job.document.sdi_status === 'uncertain' &&
      remoteNotSubmitted &&
      !manualSdiRefresh
    ) {
      throw new HoldJob('sdi_send_uncertain', 365 * 24 * 60 * 60_000);
    }
    if (
      isItalian &&
      job.document.sdi_status !== 'uncertain' &&
      autoSendSdi &&
      remoteNeedsSubmission
    ) {
      if (remote.e_invoice !== true)
        throw new HoldJob('sdi_not_electronic', 365 * 24 * 60 * 60_000);
      stage = 'verify';
      let verified: Awaited<ReturnType<typeof fic.verifyEInvoice>>;
      try {
        verified = await fic.verifyEInvoice(job.company_id, remoteId);
      } catch (error) {
        if (error instanceof Failure && error.providerStatus === 422) {
          throw new HoldJob('sdi_xml_invalid', 365 * 24 * 60 * 60_000);
        }
        throw error;
      }
      if (!verified.success) {
        throw new HoldJob('sdi_xml_invalid', 365 * 24 * 60 * 60_000);
      }
      stage = 'send';
      await ctx.api.request(
        'POST',
        `/apps/fattureincloud/jobs/${encodeURIComponent(job.document.id)}/sdi-started`,
        { leaseToken: job.document.lease_token },
      );
      await fic.sendEInvoice(job.company_id, remoteId);
      remote = await fic.getDocument(job.company_id, remoteId);
      if (remote.ei_status == null || remote.ei_status === '' || remote.ei_status === 'not_sent') {
        throw new HoldJob('sdi_send_uncertain', 365 * 24 * 60 * 60_000);
      }
      sdiStatus = remote.ei_status;
    } else if (isItalian) {
      sdiStatus =
        localSdiMayHaveBeenSent && remoteNotSubmitted
          ? (job.document.sdi_status ?? 'uncertain')
          : (remoteSdiStatus ?? 'not_sent');
    }
    const sdiPollingDelay =
      isItalian && ['attempt', 'pending', 'processing'].includes(sdiStatus) ? 5 * 60_000 : 0;
    if (
      !job.document.private_pdf_erased &&
      (job.document.pdf_r2_key === null || job.document.remote_identity_confirmed)
    ) {
      stage = 'pdf';
      if (remote.url == null) throw new Failure(502, 'pdf_unavailable');
      const pdf = await fic.downloadPdf(remote.url);
      await ctx.api.request(
        'POST',
        `/apps/fattureincloud/jobs/${encodeURIComponent(job.document.id)}/pdf`,
        {
          leaseToken: job.document.lease_token,
          replace_existing: job.document.pdf_r2_key !== null,
          base64_pdf: toBase64(pdf),
        },
      );
    }
    await finish(ctx, job, 'created', undefined, sdiStatus, sdiPollingDelay);
  } catch (error) {
    if (createdButUnlinked) {
      await finish(
        ctx,
        job,
        'uncertain',
        'create_uncertain',
        undefined,
        retryDelay(job.document.attempts),
      );
      return;
    }
    if (error instanceof HoldJob) {
      await finish(
        ctx,
        job,
        'held',
        error.code,
        stage === 'send' ? 'uncertain' : undefined,
        error.delayMs,
      );
      return;
    }
    if (stage === 'pdf') {
      const retryable =
        error instanceof Failure
          ? ['pdf_unavailable', 'unavailable', 'quota'].includes(error.message)
          : error instanceof AmableApiError
            ? error.status >= 500 || error.status === 429
            : true;
      const code = retryable
        ? 'pdf_unavailable'
        : error instanceof Failure
          ? error.message.startsWith('pdf_')
            ? error.message
            : `pdf_${error.message === 'invalid_pdf' ? 'invalid' : error.message}`
          : 'pdf_rejected';
      await finish(
        ctx,
        job,
        retryable ? 'failed' : 'held',
        code,
        sdiStatus,
        retryable ? retryDelay(job.document.attempts) : 365 * 24 * 60 * 60_000,
      );
      return;
    }
    if (
      stage === 'reconcile' &&
      (job.document.previous_status === 'uncertain' ||
        job.document.last_error === 'create_uncertain')
    ) {
      await finish(
        ctx,
        job,
        'uncertain',
        'create_uncertain',
        undefined,
        retryDelay(job.document.attempts),
      );
      return;
    }
    if (
      stage === 'reconcile' &&
      (job.document.last_error === 'uncertain_create_no_match' ||
        job.document.last_error === 'duplicate_remote_documents' ||
        job.document.last_error === 'sdi_send_uncertain')
    ) {
      await finish(
        ctx,
        job,
        'held',
        job.document.last_error,
        job.document.sdi_status ?? undefined,
        retryDelay(job.document.attempts),
      );
      return;
    }
    if (error instanceof Failure && error.message === 'uncertain') {
      if (stage === 'send') {
        await finish(ctx, job, 'held', 'sdi_send_uncertain', 'uncertain', 365 * 24 * 60 * 60_000);
      } else {
        await finish(ctx, job, 'uncertain', 'create_uncertain', undefined, 5 * 60_000);
      }
      return;
    }
    if (error instanceof AmableApiError && error.status < 500 && error.status !== 429) {
      await finish(ctx, job, 'held', 'crm_rejected', undefined, 6 * 60 * 60_000);
      return;
    }
    const status: JobStatus = error instanceof Failure && error.status < 500 ? 'held' : 'failed';
    const code = error instanceof Failure ? error.message : 'temporary_failure';
    const delay =
      error instanceof Failure && error.status === 429 ? 60_000 : retryDelay(job.document.attempts);
    await finish(ctx, job, status, code.replace(/[^a-z0-9_]/g, '_').slice(0, 64), undefined, delay);
  }
}
