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
const settings = z.strictObject({
  payments: z.partialRecord(
    z.enum(['card', 'bank_transfer', 'paypal', 'cash', 'check', 'direct_debit', 'other']),
    mapping,
  ),
  vat: z.record(
    z
      .string()
      .refine((code) => Object.hasOwn(rates, code) || code === 'EU_B2B' || code === 'EXTRA_B2B'),
    id,
  ),
  template: id.nullable(),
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
    const rate = rates[key as keyof typeof rates]?.[0] ?? 0;
    if (!catalog.vats.some((v) => v.id === value && v.rate === rate)) return false;
  }
  return true;
}
