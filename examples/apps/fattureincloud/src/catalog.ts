import type { Fetch } from '@amable/app-sdk';
import { z } from 'zod';

export class Failure extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(code);
  }
}

const id = z.int().nonnegative();
const name = z.string().trim().min(1).max(500);
const entry = z.object({ id, name });
const company = entry.extend({ vat_number: z.union([z.string(), z.number()]).nullish() });
const companies = z.object({ companies: z.array(company) });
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

// Only projected fields are returned. The original payload can include tokens and bank details.
export function provider(token: string, fetcher: Fetch) {
  const get = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await fetcher('https://api-v2.fattureincloud.it' + path, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (response === null) throw new Failure(502, 'unavailable');
    if (response.status === 401) throw new Failure(422, 'token');
    if (response.status === 429 || (response.status === 403 && response.headers.has('retry-after')))
      throw new Failure(429, 'quota');
    if (response.status === 403) throw new Failure(403, 'permission');
    if (!response.ok) throw new Failure(502, 'unavailable');
    const result = z.object({ data: schema }).safeParse(await response.json().catch(() => null));
    if (!result.success) throw new Failure(502, 'unexpected');
    return result.data.data as T;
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
      const info = await get(prefix + '/company/info', profile);
      if (info.id !== companyId) throw new Failure(502, 'unexpected');
      const data = await get(prefix + '/issued_documents/info?type=invoice', invoice);
      return {
        plan: info.fic_plan_name ?? null,
        eInvoice: info.plan_info?.functions?.e_invoice ?? null,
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
  };
}
export type Catalog = Awaited<ReturnType<ReturnType<typeof provider>['catalog']>>;
export type Company = Awaited<ReturnType<ReturnType<typeof provider>['companies']>>[number];
