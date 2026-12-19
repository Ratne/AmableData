/** Read-only, opt-in. Write only anonymous, allowlisted example fields, never raw API responses. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Fixture } from '@amable/app-sdk/testing';
import { provider } from '../src/catalog';

const token = process.env['FIC_TOKEN'];
const company = Number(process.env['FIC_COMPANY_ID']);
if (!token || !Number.isSafeInteger(company) || company <= 0)
  throw new Error('Set FIC_TOKEN and FIC_COMPANY_ID');
const api = provider(token, fetch);
if (!(await api.companies()).some((c) => c.id === company)) throw new Error('Company unavailable');
const data = await api.catalog(company);
const out = join(process.cwd(), '.wrangler', 'fixtures', 'fattureincloud');
mkdirSync(out, { recursive: true });
function record(file: string, path: string, body: unknown) {
  const fixture: Fixture = {
    provider: 'fattureincloud',
    source: 'live',
    recorded_at: new Date().toISOString().slice(0, 10),
    description: 'Anonymized projection of ' + file,
    request: { method: 'GET', url: 'https://api-v2.fattureincloud.it' + path, match_query: true },
    response: { status: 200, body: { data: body } },
  };
  writeFileSync(join(out, file + '.json'), JSON.stringify(fixture, null, 2) + '\n');
}
record('companies', '/user/companies', {
  companies: [{ id: 12345, name: 'Studio Commercialista', vat_number: '3881520161' }],
});
record('info', '/c/12345/company/info', {
  id: 12345,
  fic_plan_name: data.plan,
  plan_info: { functions: { e_invoice: data.eInvoice } },
});
record('invoice', '/c/12345/issued_documents/info?type=invoice', {
  payment_methods_list: data.methods.map((m, i) => ({
    id: 123321 + i,
    name: 'Method ' + i,
    ei_payment_method: m.code,
  })),
  payment_accounts_list: data.accounts.map((_, i) => ({ id: 21 + i, name: 'Account ' + i })),
  templates_list: data.templates.map((_, i) => ({ id: 680 + i, name: 'Model ' + i })),
  vat_types_list: data.vats.map((v, i) => ({
    id: i + 1,
    value: v.rate,
    ei_type: v.nature,
    description: 'VAT ' + i,
  })),
});
console.log('Review the anonymized fixtures in ' + out + ' before replacing test data.');
