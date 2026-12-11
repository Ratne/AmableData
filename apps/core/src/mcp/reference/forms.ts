import { CONNECTOR_TYPES } from '@amable/api-types';
import type { Permission } from '@amable/core';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  CONDITION_OPS,
  CONTACT_MAP_TARGETS,
  FIELD_KINDS,
  collectsValue,
  formCrmSchema,
  formSettingsSchema,
  formStyleSchema,
  type FieldErrorCode,
  type FieldKind,
  type FormDefinitionInput,
  type FormFieldInput,
  type SubmissionValue,
} from '@amable/forms';

export const FORM_TOPICS = [
  'logic',
  'crm',
  'settings',
  'style',
  'connections',
  'embed',
  'recipes',
] as const;
type Topic = (typeof FORM_TOPICS)[number];

interface FieldReference {
  readonly keys: readonly (keyof FormFieldInput)[];
  readonly format: string;
  readonly errors?: readonly FieldErrorCode[];
  readonly example?: Omit<Partial<FormFieldInput>, 'kind' | 'id' | 'key'>;
  readonly sample?: SubmissionValue;
}

const options = [
  { label: 'Option A', value: 'a' },
  { label: 'Option B', value: 'b' },
];
const textKeys = ['placeholder', 'max_length'] as const;
const linkKeys = ['link_url', 'link_text'] as const;
const fieldRegistry: Record<FieldKind, FieldReference> = {
  text: {
    keys: textKeys,
    format: 'Trimmed string, at most 255 characters by default.',
    errors: ['too_long'],
    sample: 'Sample name',
  },
  email: {
    keys: textKeys,
    format: 'Email string, at most 254 characters.',
    errors: ['invalid_email', 'too_long'],
    sample: 'lead@example.test',
  },
  phone: {
    keys: textKeys,
    format:
      'Phone string with at least three digits, up to 30 characters. Include the country calling code.',
    errors: ['invalid_phone', 'too_long'],
    sample: '+1 202 555 0100',
  },
  textarea: {
    keys: textKeys,
    format: 'Multiline string, at most 5,000 characters by default.',
    errors: ['too_long'],
    sample: 'Sample message',
  },
  number: {
    keys: ['placeholder', 'min', 'max'],
    format: 'Finite number. Numeric strings can use a decimal comma.',
    errors: ['invalid_number', 'too_small', 'too_large'],
    example: { min: 0 },
    sample: 42,
  },
  date: {
    keys: ['max_length'],
    format: 'Date string in YYYY-MM-DD. Numeric min and max do not constrain dates.',
    errors: ['invalid_date', 'too_long'],
    sample: '2030-01-02',
  },
  country: {
    keys: textKeys,
    format: 'ISO 3166-1 alpha-2 country code, normalized to uppercase.',
    errors: ['invalid_option', 'too_long'],
    sample: 'IT',
  },
  select: {
    keys: [...textKeys, 'options'],
    format: 'One exact option value. Supply at least one option.',
    errors: ['invalid_option', 'too_long'],
    example: { options },
    sample: 'a',
  },
  radio: {
    keys: ['options', 'max_length'],
    format: 'One exact option value. Supply at least one option.',
    errors: ['invalid_option', 'too_long'],
    example: { options },
    sample: 'a',
  },
  multicheck: {
    keys: ['options'],
    format: 'Array of distinct option values. Comma-separated input is normalized to an array.',
    errors: ['invalid_option'],
    example: { options },
    sample: ['a', 'b'],
  },
  checkbox: { keys: linkKeys, format: 'True when checked. Omitted otherwise.', sample: true },
  rating: {
    keys: ['max_rating'],
    format: 'Integer from 1 through max_rating (default 5).',
    errors: ['invalid_number', 'invalid_value'],
    sample: 4,
  },
  consent: {
    keys: [...linkKeys, 'marketing'],
    format: 'True when checked. With marketing true, checked consent grants single opt-in.',
    sample: true,
  },
  hidden: {
    keys: ['max_length', 'default_value', 'prefill_param'],
    format:
      'String, at most 1,000 characters by default. The URL parameter wins over the default. Required is ignored.',
    errors: ['too_long'],
    example: { default_value: 'organic', prefill_param: 'campaign' },
    sample: 'organic',
  },
  heading: {
    keys: ['label', 'description', 'visible_if'],
    format: 'Display heading and description. Collects no value.',
  },
  html: {
    keys: ['html', 'visible_if'],
    format: 'Static content sanitized before rendering. Collects no value.',
    example: { html: '<p>Thank you for visiting.</p>' },
  },
  page_break: { keys: ['label'], format: 'Starts a new step with this label. Collects no value.' },
  file: {
    keys: ['multiple', 'max_files', 'max_file_mb', 'accept'],
    format:
      'Files uploaded by the visitor with the hosted or embedded form (not through the API). accept lists format ids (pdf, word, excel, powerpoint, opendocument, rtf, txt, csv, jpg, png, gif, webp, heic, mp3, wav, m4a, mp4, mov, webm, zip); empty accepts all. One file unless multiple is true (then up to max_files, at most 10). max_file_mb is 1 to 25; one submission takes at most 50 MB. The value lists { id, name, size, type }; files are private and download only from the CRM. Cannot have map_to.',
    errors: ['too_many_files', 'file_too_large', 'invalid_file_type'],
    example: { multiple: true, max_files: 3, accept: ['pdf', 'word'] },
    sample: [{ id: '01J0000000000000000000FILE', name: 'cv.pdf', size: 182_000, type: 'application/pdf' }],
  },
};

export function formFieldReference(kind: FieldKind) {
  const { keys, format, errors = [], example, sample } = fieldRegistry[kind];
  const identity = ['id', 'kind', 'key'] as const;
  const common = [
    'label',
    'description',
    'required',
    'default_value',
    'prefill_param',
    'width',
    'visible_if',
    'map_to',
    'sensitive',
  ] as const;
  const applicable = !collectsValue(kind)
    ? []
    : kind === 'hidden'
      ? (['visible_if', 'map_to', 'sensitive'] as const)
      : kind === 'file'
        ? (['label', 'description', 'required', 'width', 'visible_if', 'sensitive'] as const)
      : common.filter(
          (key) => key !== 'default_value' || (kind !== 'checkbox' && kind !== 'consent'),
        );
  const canBeRequired = collectsValue(kind) && kind !== 'hidden';
  const genericErrors = ['number', 'rating', 'checkbox', 'consent', 'multicheck'].includes(kind)
    ? []
    : ['invalid_value'];
  return {
    kind,
    keys: [...new Set([...identity, ...applicable, ...keys])],
    format,
    errors: collectsValue(kind)
      ? [...new Set([...errors, ...genericErrors, ...(canBeRequired ? ['required'] : [])])]
      : [],
    example: {
      id: `f_${kind}`,
      kind,
      key: `example_${kind}`,
      label: 'Example',
      ...example,
    } satisfies FormFieldInput,
    ...(sample === undefined ? {} : { sample }),
  };
}

const emailField = {
  id: 'f_email',
  kind: 'email',
  key: 'email',
  label: 'Email',
  required: true,
  map_to: 'email',
} as const;
const recipes = {
  contact: {
    definition: {
      fields: [
        {
          id: 'f_name',
          kind: 'text',
          key: 'first_name',
          label: 'First name',
          map_to: 'given_name',
        },
        emailField,
      ],
      settings: {},
      style: {},
      crm: {},
    },
    sample_values: { first_name: 'Sample', email: 'contact@example.test' },
  },
  quote: {
    definition: {
      fields: [
        emailField,
        {
          id: 'f_role',
          kind: 'select',
          key: 'role',
          label: 'You are',
          options: [
            { label: 'Company', value: 'company' },
            { label: 'Individual', value: 'individual' },
          ],
        },
        { id: 'f_step', kind: 'page_break', key: 'step_two', label: 'Your project' },
        {
          id: 'f_company',
          kind: 'text',
          key: 'company',
          label: 'Company',
          map_to: 'company_name',
          visible_if: [{ field_key: 'role', op: 'equals', value: 'company' }],
        },
        { id: 'f_notes', kind: 'textarea', key: 'notes', label: 'Project details' },
      ],
      settings: {},
      style: {},
      crm: {},
    },
    sample_values: {
      email: 'quote@example.test',
      role: 'company',
      company: 'Sample Company',
      notes: 'Sample project',
    },
  },
  newsletter: {
    definition: {
      fields: [
        emailField,
        {
          id: 'f_news',
          kind: 'consent',
          key: 'newsletter',
          label: 'Send me the newsletter',
          required: true,
          marketing: true,
        },
      ],
      settings: {},
      style: {},
      crm: {},
    },
    sample_values: { email: 'newsletter@example.test', newsletter: true },
  },
} satisfies Record<
  string,
  { definition: FormDefinitionInput; sample_values: Record<string, SubmissionValue> }
>;

function overview() {
  return {
    sections: ['fields', 'settings', 'style', 'crm'],
    fields: FIELD_KINDS,
    topics: FORM_TOPICS,
    workflow:
      'Create inactive, validate the full definition with sample values, activate when approved and then get the embed. Send all four sections when replacing a saved definition.',
    unavailable_kinds: ['signature', 'payment', 'time', 'url', 'matrix'],
    example: recipes.contact.definition,
  };
}

const topicReference = {
  logic: () => ({
    rule: '{field_key, op, value}. Every rule must hold. Reference another value-collecting field, never a cycle.',
    operators: CONDITION_OPS,
    hidden_source:
      'Rules see an empty value for a hidden source. An empty or not_equals condition can still show the dependent field.',
    steps:
      'page_break starts the next step. Its label is the step title. Visibility conditions on the break are ignored.',
  }),
  crm: () => ({
    targets: CONTACT_MAP_TARGETS,
    custom:
      'Map to custom.<key> of a contact field. Define sensitive inputs with sensitive: true and map them only to custom fields marked sensitive.',
    sensitive_mapping_example: {
      fields: [
        { id: 'f_email', key: 'email', kind: 'email', label: 'Email', required: true, map_to: 'email' },
        {
          id: 'f_private',
          key: 'private_note',
          kind: 'textarea',
          label: 'Private note',
          sensitive: true,
          map_to: 'custom.private_note',
        },
      ],
      sample_values: { email: 'contact@example.test', private_note: 'Synthetic note' },
    },
    defaults: formCrmSchema.parse({}),
    identity:
      'Map an ordinary email or phone to create or match a contact before applying other fields. Use workspace IDs for tag_ids, lead_source_id and owner_id.',
    updates:
      'fill_empty preserves existing values and overwrite replaces mapped values. A checked marketing consent grants single opt-in.',
  }),
  settings: () => ({
    defaults: formSettingsSchema.parse({}),
    redirect:
      'Set redirect_url when using redirect mode. Use only a destination approved by the user.',
    redirect_rules:
      'Redirect mode only: ordered { when: visibility rules (AND), url }. The first rule whose conditions all hold sends the visitor to its url; otherwise redirect_url. Rules without conditions or url are ignored. A settings object sent without redirect_rules keeps the saved rules; send [] to remove them. Omitting settings resets every setting, rules included.',
    spam: 'Turnstile requires an installation with Turnstile configured. Set allowed_domains to hostnames, without a scheme or path.',
  }),
  style: () => ({
    defaults: formStyleSchema.parse({}),
    custom_css: 'Extra CSS scoped to the form widget. Use approved assets and destinations.',
  }),
  connections: () => ({
    types: CONNECTOR_TYPES,
    credentials:
      'Configure connection credentials in the web app. Webhook signing secrets are generated. Google Sheets, DocuSeal and ad conversions require supplied credentials.',
    test: 'The REST connection test delivers a real request and requires outbound. Use validate_form for a simulation that only computes the CRM mapping.',
    conditions:
      'Optional conditions: { match: "all" | "any", rules: [{ field_key, op, value }] } with the field visibility operators, on value fields of the form. Null or no rules: runs for every submission. When they do not hold the delivery is recorded as skipped ("connection conditions not met") and never retried automatically. Reprocess takes conditions "respect" (default, evaluates them again) or "ignore" (sends to every connection); successful deliveries are never repeated.',
  }),
  embed: () => ({
    operation:
      'get_form_embed returns the widget snippet, hosted form URL and public configuration URL.',
    page: 'Use the form widget in a landing page document with the form ID. The form must be active to accept submissions.',
    html: 'For plain HTML, POST a URL-encoded form to the hosted URL with input names matching field keys. The JavaScript widget implements conditional visibility, multiple steps and Turnstile.',
  }),
  recipes: () => recipes,
} satisfies Record<Topic, () => object>;

export function formReference(args: { topic?: Topic; field?: FieldKind } = {}) {
  if (args.field !== undefined)
    return { section: 'field', details: formFieldReference(args.field) };
  if (args.topic !== undefined)
    return { section: args.topic, details: topicReference[args.topic]() };
  return { section: 'overview', details: overview() };
}

const formPermissions: readonly Permission[] = [
  'forms:read',
  'forms:write',
  'forms:submissions_read',
  'forms:connections_manage',
];

export function canReadFormReference(granted: ReadonlySet<Permission>): boolean {
  return formPermissions.some((permission) => granted.has(permission));
}

const resourceRoot = 'amable://reference/forms';
const resources = [
  { uri: resourceRoot, title: 'Form builder', args: {} },
  ...FORM_TOPICS.map((topic) => ({
    uri: `${resourceRoot}/${topic}`,
    title: `Form builder: ${topic}`,
    args: { topic },
  })),
  ...FIELD_KINDS.map((field) => ({
    uri: `${resourceRoot}/fields/${field}`,
    title: `Form field: ${field}`,
    args: { field },
  })),
];

export function registerFormResources(server: McpServer, granted: ReadonlySet<Permission>): void {
  if (!canReadFormReference(granted)) return;
  for (const { uri, title, args } of resources) {
    const mimeType = 'application/json';
    server.registerResource(title, uri, { mimeType }, () => ({
      contents: [{ uri, mimeType, text: JSON.stringify(formReference(args)) }],
    }));
  }
}
