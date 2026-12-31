import {
  CHECKOUT_STRINGS,
  RESERVED_FIELD_KEYS,
  type CheckoutContact,
  type CheckoutDefinition,
  type CheckoutField,
  type CheckoutLocale,
} from '@amable/checkout';
import {
  formDefinitionSchema,
  formFieldSchema,
  type FormField,
  type FormFieldInput,
} from '@amable/forms';
import type { ErrorDetail } from '../crm/errors';

const ADDRESS_TARGETS = {
  address_line1: 'address.line1',
  address_line2: 'address.line2',
  address_city: 'address.locality',
  address_postal_code: 'address.postal_code',
  address_region: 'address.region',
  address_country: 'address.country_code',
} as const;

/** Built-in buyer fields as form fields: one validator and one contact mapping for everything. */
export function buyerFields(contact: CheckoutContact, locale: CheckoutLocale): FormField[] {
  const s = CHECKOUT_STRINGS[locale];
  const out: FormFieldInput[] = [
    { id: 'b_email', kind: 'email', key: 'email', label: s.email, required: true, map_to: 'email' },
  ];
  const add = (mode: CheckoutContact['name'], field: FormFieldInput): void => {
    if (mode !== 'hidden') out.push({ ...field, required: mode === 'required' });
  };
  add(contact.name, {
    id: 'b_given',
    kind: 'text',
    key: 'given_name',
    label: s.firstName,
    map_to: 'given_name',
    max_length: 100,
  });
  add(contact.name, {
    id: 'b_family',
    kind: 'text',
    key: 'family_name',
    label: s.lastName,
    map_to: 'family_name',
    max_length: 100,
  });
  add(contact.phone, {
    id: 'b_phone',
    kind: 'phone',
    key: 'phone',
    label: s.phone,
    map_to: 'phone',
  });
  add(contact.company, {
    id: 'b_company',
    kind: 'text',
    key: 'company_name',
    label: s.company,
    map_to: 'company_name',
    max_length: 200,
  });
  if (contact.address !== 'hidden') {
    const required = contact.address === 'required';
    out.push(
      {
        id: 'b_line1',
        kind: 'text',
        key: 'address_line1',
        label: s.addressLine1,
        required,
        map_to: ADDRESS_TARGETS.address_line1,
      },
      ...(contact.address_line2 === 'hidden'
        ? []
        : [
            {
              id: 'b_line2',
              kind: 'text' as const,
              key: 'address_line2',
              label: s.addressLine2,
              map_to: ADDRESS_TARGETS.address_line2,
            },
          ]),
      {
        id: 'b_city',
        kind: 'text',
        key: 'address_city',
        label: s.city,
        required,
        map_to: ADDRESS_TARGETS.address_city,
      },
      {
        id: 'b_zip',
        kind: 'text',
        key: 'address_postal_code',
        label: s.postalCode,
        required,
        map_to: ADDRESS_TARGETS.address_postal_code,
        max_length: 20,
      },
      {
        id: 'b_region',
        kind: 'text',
        key: 'address_region',
        label: s.region,
        map_to: ADDRESS_TARGETS.address_region,
      },
      {
        id: 'b_country',
        kind: 'text',
        key: 'address_country',
        label: s.country,
        required,
        map_to: ADDRESS_TARGETS.address_country,
        max_length: 2,
      },
    );
  }
  return out.map((f) => formFieldSchema.parse(f));
}

/** Custom fields may not write the attributes the buyer fields already write. */
export function customFields(d: CheckoutDefinition, builtins: FormField[]): CheckoutField[] {
  const taken = new Set(
    builtins.map((f) => f.map_to).filter((t): t is NonNullable<typeof t> => t !== null),
  );
  const reserved = new Set<string>(RESERVED_FIELD_KEYS);
  return d.fields
    .filter((f) => !reserved.has(f.key))
    .map((f) => (f.map_to !== null && taken.has(f.map_to) ? { ...f, map_to: null } : f));
}

/** Uses the same effective fields as a purchase. The checkout schema keeps all custom keys unique and unreserved. */
export function checkoutFieldIssues(d: CheckoutDefinition): ErrorDetail[] {
  const builtins = buyerFields(d.contact, 'en');
  const result = formDefinitionSchema.safeParse({
    fields: [...builtins, ...customFields(d, builtins)],
  });
  if (result.success) return [];
  return result.error.issues.map((issue) => {
    const [section, index, ...rest] = issue.path;
    const path =
      typeof index === 'number' ? [section, index - builtins.length, ...rest] : issue.path;
    return { path: ['definition', ...path].join('.'), message: issue.message };
  });
}
