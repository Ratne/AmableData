import type { Fetch } from '@amable/app-sdk';
import { z } from 'zod';

export class Failure extends Error {
  constructor(
    readonly status: number,
    code: string,
    readonly providerStatus: number | null = null,
  ) {
    super(code);
  }
}

const id = z.int().nonnegative();
const name = z.string().trim().min(1).max(500);
const entry = z.object({ id, name });
const company = entry.extend({ vat_number: z.union([z.string(), z.number()]).nullish() });
const companies = z.object({ companies: z.array(company) });
const countries = z.array(
  z.object({
    iso: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullish(),
    name: z.string().nullish(),
  }),
);
const profile = z.object({
  id,
  fic_plan_name: z.string().nullish(),
  plan_info: z
    .object({ functions: z.object({ e_invoice: z.boolean().nullish() }).nullish() })
    .nullish(),
});
const invoice = z.object({
  payment_accounts_list: z.array(entry),
  payment_methods_list: z.array(
    entry.extend({
      ei_payment_method: z.string().nullish(),
      default_payment_account: z.object({ id }).nullish(),
    }),
  ),
  templates_list: z.array(entry).nullish(),
  vat_types_list: z.array(
    z.object({
      id,
      value: z.number().min(0).max(100),
      description: z.string().nullish(),
      ei_type: z.string().nullish(),
      is_disabled: z.boolean().nullish(),
    }),
  ),
});
const issuedDocument = z.object({
  id,
  type: z.string().nullish(),
  number: z.union([z.number(), z.string()]),
  numeration: z.string().nullish(),
  year: z.number().int(),
  date: z.string().nullish(),
  subject: z.string().nullish(),
  url: z.string().url().nullish(),
  amount_net: z.number().nullish(),
  amount_vat: z.number().nullish(),
  amount_gross: z.number().nullish(),
  payment_method: z.object({ id }).nullish(),
  payments_list: z
    .array(
      z.object({
        amount: z.number(),
        status: z.string(),
        payment_account: z.object({ id }).nullish(),
      }),
    )
    .nullish(),
  currency: z.object({ id: z.string().length(3) }).nullish(),
  entity: z
    .object({
      name: z.string().nullish(),
      country: z.string().nullish(),
      email: z.string().nullish(),
      tax_code: z.string().nullish(),
      vat_number: z.string().nullish(),
    })
    .nullish(),
  e_invoice: z.boolean().nullish(),
  ei_status: z.string().max(32).nullish(),
});
const issuedDocumentsPage = z.object({
  current_page: z.number().int().positive(),
  last_page: z.number().int().positive(),
  data: z.array(issuedDocument),
});
const totals = z.object({
  amount_net: z.number(),
  amount_vat: z.number(),
  amount_gross: z.number(),
  amount_due: z.number().nullish(),
  payments_sum: z.number(),
});
const createdDocument = z.object({
  id,
  number: z.union([z.number(), z.string()]),
  numeration: z.string().nullish(),
  year: z.number().int(),
  date: z.string(),
  url: z.string().url().nullish(),
});
const verifiedEInvoice = z.object({
  success: z.boolean(),
  validation_result: z.array(z.string()).nullish(),
});
const viesResult = z.object({ valid: z.boolean() });
const currencies = z.array(
  z.object({
    id: z.string().regex(/^[A-Z]{2,3}$/),
    symbol: z.string().min(1).max(16),
    exchange_rate: z.string().regex(/^\d+(?:\.\d+)?$/),
  }),
);
const API_BASE = 'https://api-v2.fattureincloud.it';

function apiError(response: Response): Failure {
  if (response.status === 401) return new Failure(422, 'token', response.status);
  if (response.status === 429 || (response.status === 403 && response.headers.has('retry-after')))
    return new Failure(429, 'quota', response.status);
  if (response.status === 403) return new Failure(403, 'permission', response.status);
  return response.status >= 500
    ? new Failure(502, 'unavailable', response.status)
    : new Failure(422, 'rejected', response.status);
}

async function boundedPdf(response: Response): Promise<Uint8Array> {
  if (response.body === null) throw new Failure(502, 'pdf_unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.byteLength;
    if (length > 8_000_000) {
      void reader.cancel();
      throw new Failure(413, 'pdf_too_large');
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-')
    throw new Failure(502, 'invalid_pdf');
  return bytes;
}

// Only projected fields are returned. The original payload can include tokens and bank details.
export function provider(token: string, fetcher: Fetch) {
  // Workers on the app's 2026-10-01 compatibility date reject redirect: 'error' before sending.
  const request = async (url: string, init: RequestInit) => {
    const response = await fetcher(url, { ...init, redirect: 'manual' }).catch(() => null);
    // A redirect on a write leaves its outcome unknown. Never follow it or replay the request.
    if (response && response.status >= 300 && response.status < 400) return null;
    return response;
  };
  const get = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await request(API_BASE + path, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (response === null) throw new Failure(502, 'unavailable');
    if (response.status === 401) throw new Failure(422, 'token');
    if (response.status === 429 || (response.status === 403 && response.headers.has('retry-after')))
      throw new Failure(429, 'quota');
    if (response.status === 403) throw new Failure(403, 'permission');
    if (!response.ok) throw apiError(response);
    const result = z.object({ data: schema }).safeParse(await response.json().catch(() => null));
    if (!result.success) throw new Failure(502, 'unexpected');
    return result.data.data as T;
  };
  const post = async <T>(
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
    uncertainOnFailure = false,
  ): Promise<T> => {
    const response = await request(API_BASE + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (response === null) throw new Failure(502, uncertainOnFailure ? 'uncertain' : 'unavailable');
    if (!response.ok) {
      const error = apiError(response);
      throw response.status >= 500 && uncertainOnFailure
        ? new Failure(error.status, 'uncertain')
        : error;
    }
    const result = z.object({ data: schema }).safeParse(await response.json().catch(() => null));
    if (!result.success) throw new Failure(502, uncertainOnFailure ? 'uncertain' : 'unexpected');
    return result.data.data as T;
  };
  const raw = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await request(API_BASE + path, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (response === null) throw new Failure(502, 'unavailable');
    if (!response.ok) throw apiError(response);
    const result = schema.safeParse(await response.json().catch(() => null));
    if (!result.success) throw new Failure(502, 'unexpected');
    return result.data as T;
  };
  const countryCatalog = async () => {
    const data = await get('/info/detailed_countries', countries);
    return data
      .filter(
        (country): country is { iso: string; name: string | null | undefined } =>
          country.iso != null,
      )
      .map((country) => ({ id: country.iso, name: country.name ?? country.iso }));
  };
  return {
    async companies() {
      const data = await get('/user/companies', companies);
      return data.companies.map((c) => ({
        id: c.id,
        name: c.name,
        vat: String(c.vat_number ?? ''),
      }));
    },
    async catalog(companyId: number) {
      const prefix = '/c/' + companyId;
      const [info, countryData] = await Promise.all([
        get(prefix + '/company/info', profile),
        countryCatalog(),
      ]);
      if (info.id !== companyId) throw new Failure(502, 'unexpected');
      const data = await get(prefix + '/issued_documents/info?type=invoice', invoice);
      return {
        plan: info.fic_plan_name ?? null,
        eInvoice: info.plan_info?.functions?.e_invoice ?? null,
        countries: countryData.sort((a, b) => a.name.localeCompare(b.name)),
        accounts: data.payment_accounts_list,
        methods: data.payment_methods_list.map((m) => ({
          id: m.id,
          name: m.name,
          code: m.ei_payment_method ?? null,
          account: m.default_payment_account?.id ?? null,
        })),
        templates: data.templates_list ?? [],
        vats: data.vat_types_list
          .filter((v) => !v.is_disabled)
          .map((v) => ({
            id: v.id,
            rate: v.value,
            description: v.description ?? '',
            nature: v.ei_type ?? '',
          })),
      };
    },
    countries: countryCatalog,
    async currencies() {
      // Fatture in Cloud also lists two-letter IDs such as SR. CRM orders use three letters.
      const data = await get('/info/currencies', currencies);
      return data.filter((entry) => entry.id.length === 3);
    },
    async totals(companyId: number, data: Record<string, unknown>) {
      return post('/c/' + companyId + '/issued_documents/totals', { data }, totals);
    },
    async createDocument(companyId: number, data: Record<string, unknown>) {
      return post('/c/' + companyId + '/issued_documents', { data }, createdDocument, true);
    },
    async getDocument(companyId: number, documentId: number) {
      const query = new URLSearchParams({ fieldset: 'detailed' });
      return get(`/c/${companyId}/issued_documents/${documentId}?${query}`, issuedDocument);
    },
    async findDocuments(companyId: number, kind: 'invoice' | 'credit_note', marker: string) {
      const found: z.infer<typeof issuedDocument>[] = [];
      for (let page = 1; page <= 3; page += 1) {
        const query = new URLSearchParams({
          type: kind,
          fieldset: 'detailed',
          fields:
            'id,type,number,year,date,subject,url,amount_net,amount_vat,amount_gross,payment_method,payments_list,currency,entity,e_invoice,ei_status',
          per_page: '100',
          page: String(page),
          q: `any_subject='${marker}'`,
        });
        const response = await raw(
          `/c/${companyId}/issued_documents?${query}`,
          issuedDocumentsPage,
        );
        found.push(...response.data.filter((document) => document.subject === marker));
        if (response.current_page >= response.last_page) break;
      }
      return found;
    },
    async sendEInvoice(companyId: number, documentId: number) {
      await post(
        `/c/${companyId}/issued_documents/${documentId}/e_invoice/send`,
        { data: {}, options: { dry_run: false } },
        z.unknown(),
        true,
      );
    },
    async verifyEInvoice(companyId: number, documentId: number) {
      return get(
        `/c/${companyId}/issued_documents/${documentId}/e_invoice/xml_verify`,
        verifiedEInvoice,
      );
    },
    async downloadPdf(url: string) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Failure(502, 'pdf_unavailable');
      }
      if (
        parsed.protocol !== 'https:' ||
        (parsed.hostname !== 'fattureincloud.it' &&
          !parsed.hostname.endsWith('.fattureincloud.it') &&
          !(
            parsed.hostname === 's3.eu-west-1.amazonaws.com' &&
            parsed.pathname.startsWith('/fattureincloud/userdata/')
          ))
      )
        throw new Failure(502, 'pdf_unavailable');
      const response = await request(parsed.toString(), {
        signal: AbortSignal.timeout(15000),
      });
      if (response === null || !response.ok) throw new Failure(502, 'pdf_unavailable');
      return boundedPdf(response);
    },
    async checkVies(country: string, vat: string) {
      const countryCode = country === 'GR' ? 'EL' : country;
      if (!/^[A-Z]{2}$/.test(countryCode)) throw new Failure(422, 'invalid_vat');
      let vatNumber = vat.replace(/[^A-Za-z0-9]/g, '');
      for (const prefix of [countryCode, country]) {
        if (vatNumber.toUpperCase().startsWith(prefix)) {
          vatNumber = vatNumber.slice(prefix.length);
          break;
        }
      }
      if (vatNumber === '') throw new Failure(422, 'invalid_vat');
      const response = await request(
        'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number',
        {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ countryCode, vatNumber }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (response === null || !response.ok) throw new Failure(503, 'vies_unavailable');
      const result = viesResult.safeParse(await response.json().catch(() => null));
      if (!result.success) throw new Failure(503, 'vies_unavailable');
      return result.data.valid;
    },
  };
}
export type Catalog = Awaited<ReturnType<ReturnType<typeof provider>['catalog']>>;
export type Company = Awaited<ReturnType<ReturnType<typeof provider>['companies']>>[number];
