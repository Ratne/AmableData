import {
  automationContactFieldSchema,
  isAutomationJson,
  type AutomationJson,
} from '@amable/api-types';
import { getContact } from '../crm/contacts';
import type { CrmContext } from '../crm/context';
import { loadFieldDefs } from '../crm/custom-fields/repo';
import { invalid } from '../crm/errors';

/** Select explicitly mapped fields inside the CRM transaction that checks their current sensitivity. */
export function automationContactInputs(
  ctx: CrmContext,
  input: { id: string; fields: string[] },
): Record<string, AutomationJson> {
  const values: Record<string, AutomationJson> = {};
  const allowedCustom = new Set(
    input.fields.some((f) => f.startsWith('custom.'))
      ? loadFieldDefs(ctx, 'contact')
          .filter((def) => !def.sensitive)
          .map((def) => def.key)
      : [],
  );
  const contact = getContact(
    { ...ctx, actor: { ...ctx.actor, canReadSensitive: false } },
    { id: input.id },
  );
  for (const field of input.fields) {
    if (
      !automationContactFieldSchema.safeParse(field).success ||
      (field.startsWith('custom.') && !allowedCustom.has(field.slice(7)))
    )
      throw invalid('field', 'Unavailable automation contact field.');
    const value = field.startsWith('custom.')
      ? (contact.custom_fields[field.slice(7)] ?? null)
      : field === 'email'
        ? ((contact.emails.find((e) => e.is_primary) ?? contact.emails[0])?.email ?? null)
        : field === 'phone'
          ? (contact.phones[0]?.number ?? null)
          : contact[field as keyof typeof contact];
    if (!isAutomationJson(value)) throw invalid('field', 'Invalid automation contact value.');
    values[field] = value;
  }
  return values;
}
