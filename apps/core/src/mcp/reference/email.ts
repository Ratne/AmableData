import {
  broadcastScheduleSchema,
  broadcastSegmentSchema,
  createEmailTemplateSchema,
  type BroadcastSchedule,
  type BroadcastSegment,
} from '@amable/api-types';
import { EMAIL_ALLOWED_TAGS, EMAIL_CSS_PROPERTIES } from '@amable/auth/security';
import { DEFAULT_EMAIL_THEME, EMAIL_DOCUMENT_REFERENCE } from '@amable/email-render';
import type { Permission } from '@amable/core';
import { z } from 'zod';
import { liquidContextSchema } from '../../email/liquid';

export const EMAIL_REFERENCE_URI = 'amable://reference/email';
export const EMAIL_REFERENCE_TITLE = 'Email builder reference';

const permissions: readonly Permission[] = [
  'broadcasts:read',
  'templates:write',
  'broadcasts:write',
  'emails:send_single',
];

export function canReadEmailReference(granted: ReadonlySet<Permission>): boolean {
  return permissions.some((permission) => granted.has(permission));
}

const { nodes, marks, conditionOperators } = EMAIL_DOCUMENT_REFERENCE;
const { fields, filters, tags, limits } = liquidContextSchema({
  customFields: [],
  snippets: [],
  canReadSensitive: false,
});

const segmentExamples = {
  saved_search: {
    description: 'Contacts matching a shared saved search.',
    input: { type: 'saved_search', saved_search_id: 'saved-contacts-id' },
  },
  tags: {
    description: 'Match any, all, or none of the given tag IDs.',
    input: { type: 'tags', match: 'any', tag_ids: ['newsletter-id'] },
  },
  audience: {
    description:
      'Union of included contacts, minus excluded contacts. Empty inclusions match nobody.',
    input: {
      type: 'audience',
      tag_match: 'any',
      include_tag_ids: ['newsletter-id'],
      include_saved_search_ids: [],
      exclude_tag_ids: ['hold-id'],
      exclude_saved_search_ids: [],
    },
  },
} satisfies Record<BroadcastSegment['type'], { description: string; input: BroadcastSegment }>;

const scheduleExamples = {
  now: { description: 'Start now.', input: { mode: 'now' } },
  at: {
    description: 'Start at an absolute ISO timestamp with offset. A past timestamp starts now.',
    input: { mode: 'at', at: '2099-10-25T09:00:00Z' },
  },
  contact_tz: {
    description: 'Use each contact’s local clock, falling back to the workspace timezone.',
    input: { mode: 'contact_tz', local_date: '2099-10-25', local_time: '09:00' },
  },
} satisfies Record<BroadcastSchedule['mode'], { description: string; input: BroadcastSchedule }>;

const minimalExample = {
  name: 'Welcome',
  subject: 'Hello {{ contact.first_name }}',
  body: nodes.doc.example,
};

const main = {
  envelope: {
    subject: z.toJSONSchema(createEmailTemplateSchema.shape.subject),
    from_name: 'Optional display name; the sender address comes from workspace email settings.',
    reply_to: 'Optional reply-to address.',
    preheader: 'In a template or preview, place inbox preview text in a top-level emailPreheader node inside body.content.',
    fixed: 'Language and sender address come from the workspace or renderer. No attachments.',
    style:
      'The workspace brand (email settings) applies to every email. Prefer the color names primary, soft and button to literal colors.',
  },
  document: {
    root: '{ "type": "doc", "content": [...] }',
    nodes: Object.fromEntries(Object.entries(nodes).map(([name, entry]) => [name, entry.purpose])),
    marks: Object.keys(marks),
    details:
      'Call describe_email_builder with item set to the node or mark name for attributes and examples.',
  },
  merge_fields: {
    standard: fields.map(({ path }) => path),
    workspace: 'Read email.get_liquid_schema for custom contact fields and workspace snippets.',
    syntax: 'Use liquidVariable nodes in the document. Output tags in ordinary text are literal.',
  },
  liquid: {
    details: ['variables', 'conditions', 'raw_html'],
    filters: 'One filter per variable node, with optional fallback.',
    limits,
  },
  rendering: {
    width_px: DEFAULT_EMAIL_THEME.width,
    body_json_max_characters: 512 * 1024,
    images: 'Use publicly accessible HTTPS images. Prefer workspace media assets.',
    links: 'HTTP(S) links can be rewritten for tracking.',
    footer: 'Marketing emails get an unsubscribe footer when one is absent.',
  },
  minimal_example: minimalExample,
  common_mistakes: [
    'Unknown nodes or marks and empty text nodes can prevent the editor from opening the document.',
    'Keep the preheader, header and footer at the top level and use two or three columns.',
    'Do not chain filters in a variable node or use Liquid in an image alt attribute.',
    'Use absolute image URLs. Assign a subject and use shared saved searches.',
    'When both body and template_id are present on a broadcast, body takes precedence.',
  ],
  workflow: {
    template: [
      'describe_email_builder',
      'preview_email',
      'create_email_template',
      'send_test_email',
    ],
    broadcast: ['create_broadcast', 'validate_broadcast', 'send_test_email', 'schedule_broadcast'],
    rest_operations: [
      'email.get_liquid_schema',
      'email.post_email_snippets',
      'email.get_suppressions',
      'email.get_email_settings',
      'email.post_broadcasts_id_resume',
    ],
  },
};

const detail = {
  ...nodes,
  ...marks,
  variables: { standard: fields, filters, tags, limits },
  conditions: {
    operators: conditionOperators,
    node: nodes.liquidCondition,
    branch: nodes.liquidBranch,
  },
  raw_html: {
    node: nodes.liquidRaw,
    allowed_tags: EMAIL_ALLOWED_TAGS,
    allowed_css: [...EMAIL_CSS_PROPERTIES],
    notes: 'HTML is sanitized after Liquid renders. A raw block is a fragment inside the document.',
  },
  segment: { schema: z.toJSONSchema(broadcastSegmentSchema), variants: segmentExamples },
  schedule: { schema: z.toJSONSchema(broadcastScheduleSchema), variants: scheduleExamples },
  full_example: {
    ...minimalExample,
    body: {
      type: 'doc',
      content: [
        ...(nodes.emailPreheader.example.content ?? []),
        ...(nodes.emailHeader.example.content ?? []),
        ...(nodes.heading.example.content ?? []),
        ...(nodes.liquidVariable.example.content ?? []),
        ...(nodes.emailButton.example.content ?? []),
        ...(nodes.emailSection.example.content ?? []),
        ...(nodes.emailColumns.example.content ?? []),
        ...(nodes.liquidCondition.example.content ?? []),
        ...(nodes.emailFooter.example.content ?? []),
      ],
    },
  },
};

export const emailReferenceItems = Object.keys(detail);
const entries: Readonly<Record<string, object>> = detail;

export const emailReferenceOverview = { item: null, reference: main };

export function emailReference(item: string | null = null) {
  if (item === null) return emailReferenceOverview;
  if (!Object.hasOwn(entries, item)) return null;
  return { item, reference: entries[item]! };
}
