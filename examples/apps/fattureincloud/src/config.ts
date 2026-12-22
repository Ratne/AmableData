import { z } from 'zod';
import type { Catalog } from './catalog';
import rates from './rates.json';

const token = z
  .string()
  .trim()
  .regex(/^[!-~]{1,2048}$/);
const id = z.int().nonnegative();
const revision = z.uuid();
const mapping = z.strictObject({
  method: id,
  account: id,
  code: z.string().regex(/^MP(0[1-9]|1\d|2[0-3])$/),
});
const issuerTimezone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
const settings = z.strictObject({
  payments: z.partialRecord(
    z.enum(['card', 'bank_transfer', 'paypal', 'cash', 'check', 'direct_debit', 'other']),
    mapping,
  ),
  vat: z.record(z.string().regex(/^([A-Z]{2}|EU_B2B|EXTRA_B2B)$/), id),
  template: id.nullable(),
  autoSendSdi: z.boolean().default(false),
  foreignRulesConfirmed: z.boolean().default(false),
  issuerTimezone: issuerTimezone.default('Europe/Rome'),
});
export type Settings = z.infer<typeof settings>;
export const stored = z.strictObject({
  token,
  company: z.strictObject({ id, name: z.string(), vat: z.string() }),
  settings,
  revision,
});
export const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('verify'), token }),
  z.strictObject({
    action: z.literal('connect'),
    token,
    company: id,
    revision: revision.nullable(),
  }),
  z.strictObject({ action: z.literal('save'), revision, settings }),
  z.strictObject({ action: z.literal('disconnect'), revision }),
]);
export function selectionsMatch(selection: Settings, catalog: Catalog) {
  if (selection.autoSendSdi && catalog.eInvoice !== true) return false;
  if (selection.template !== null && !catalog.templates.some((t) => t.id === selection.template))
    return false;
  for (const p of Object.values(selection.payments)) {
    if (
      !catalog.methods.some((m) => m.id === p.method) ||
      !catalog.accounts.some((a) => a.id === p.account)
    )
      return false;
  }
  for (const [key, value] of Object.entries(selection.vat)) {
    const type = catalog.vats.find((v) => v.id === value);
    if (!type) return false;
    const rate = rates[key as keyof typeof rates]?.[0];
    if (rate !== undefined && type.rate !== Number(rate)) return false;
    if (
      (key === 'EU_B2B' || key === 'EXTRA_B2B') &&
      (type.rate !== 0 || !/^N[1-7](?:\.\d)?$/.test(type.nature))
    )
      return false;
    if (
      !['EU_B2B', 'EXTRA_B2B'].includes(key) &&
      !catalog.countries.some((country) => country.id === key)
    )
      return false;
  }
  return true;
}

/** CRM receives only the chosen IDs and the rates returned by Fatture in Cloud. */
export function crmConfig(settings: Settings, catalog: Catalog) {
  const vat: Record<string, { type_id: number; rate_bps: number; nature: string }> = {};
  for (const [country, typeId] of Object.entries(settings.vat)) {
    if (!settings.foreignRulesConfirmed && country !== 'IT') continue;
    const type = catalog.vats.find((item) => item.id === typeId);
    if (type === undefined) continue;
    vat[country] = {
      type_id: type.id,
      rate_bps: Math.round(type.rate * 100),
      nature: type.nature,
    };
  }
  if (settings.autoSendSdi && catalog.eInvoice !== true)
    throw new Error('automatic SdI submission is unavailable on this Fatture in Cloud plan');
  const payments = Object.fromEntries(
    Object.entries(settings.payments).filter(
      ([, mapping]) =>
        catalog.methods.some((method) => method.id === mapping.method) &&
        catalog.accounts.some((account) => account.id === mapping.account),
    ),
  );
  return {
    payments,
    vat,
    template: settings.template,
    auto_send_sdi: settings.autoSendSdi,
    issuer_timezone: settings.issuerTimezone,
  };
}
