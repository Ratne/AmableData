import { z } from 'zod';
export * from './preview';
import {
  dateSchema,
  dateTimeSchema,
  idSchema,
  optText,
  pageOf,
  pageQuerySchema,
  richTextSchema,
  timestampSchema,
} from '../crm/common';
import { folderFilterQuery } from '../folders/index';

/**
 * Email marketing REST v2 schemas: templates, Dynamic Content snippets,
 * suppressions, messages, email settings and broadcasts.
 * Inputs are strict (unknown fields rejected), outputs use snake_case.
 */

const emailAddressSchema = z.email().max(254);

// ------------------------------------------------------------- templates

export const createEmailTemplateSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).describe('Template name shown in the workspace.'),
  subject: z.string().trim().max(300).default('').describe('Subject line; supports Liquid.'),
  body: richTextSchema.describe(
    'Tiptap email document. See describe_email_builder for supported nodes.',
  ),
  from_name: optText(100).describe(
    'Display name for this template. Null uses the workspace default.',
  ),
  reply_to: emailAddressSchema
    .nullable()
    .optional()
    .describe('Reply-to address for this template. Null uses the workspace default.'),
  folder_id: idSchema
    .nullable()
    .optional()
    .describe('Folder of the new template. Omitted or null: unfiled.'),
});
export type CreateEmailTemplateInput = z.infer<typeof createEmailTemplateSchema>;

export const updateEmailTemplateSchema = z.strictObject({
  if_unused: z
    .boolean()
    .optional()
    .describe('Require proof the resource has no active or queued uses before changing it.'),
  name: createEmailTemplateSchema.shape.name.optional(),
  subject: z.string().trim().max(300).optional().describe('New subject line; supports Liquid.'),
  body: richTextSchema
    .optional()
    .describe('Replacement Tiptap document. Omit to keep the current body.'),
  from_name: createEmailTemplateSchema.shape.from_name,
  reply_to: createEmailTemplateSchema.shape.reply_to,
});
export type UpdateEmailTemplateInput = z.infer<typeof updateEmailTemplateSchema>;

export const emailTemplateSchema = z.object({
  id: idSchema,
  name: z.string(),
  subject: z.string(),
  preheader: z.string(),
  body: richTextSchema,
  from_name: z.string().nullable(),
  reply_to: z.string().nullable(),
  /** Null: unfiled. Change it with `/emailTemplateFolders/moveItems`. */
  folder_id: idSchema.nullable(),
  /** True when the compiled HTML cache matches the current body. */
  compiled: z.boolean(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

const emailUsageSchema = z.object({
  broadcasts: z.array(z.object({ broadcast_id: idSchema, name: z.string() })),
  automations: z
    .array(z.object({ automation_id: idSchema, name: z.string() }))
    .optional()
    .describe('Included when the caller can read automations.'),
});

export const getEmailTemplateResponseSchema = emailTemplateSchema.extend({
  used_by: emailUsageSchema.describe(
    'Known uses in current broadcast and automation records. Pending queue entries are outside this lookup.',
  ),
});

export const emailTemplateSummarySchema = emailTemplateSchema.omit({ body: true });
export type EmailTemplateSummary = z.infer<typeof emailTemplateSummarySchema>;
export const emailTemplatePageSchema = pageOf(emailTemplateSummarySchema);
export const listEmailTemplatesQuerySchema = pageQuerySchema.extend(folderFilterQuery);
export type ListEmailTemplatesQuery = z.infer<typeof listEmailTemplatesQuerySchema>;

// ------------------------------------------------------------- snippets

/** Liquid partial name: usable as `{{ snippets.<key> }}`. */
export const snippetKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,62}$/, 'lowercase letters, digits and underscores')
  .describe('Permanent Liquid name, used as {{ snippets.<key> }}.');

export const createSnippetSchema = z.strictObject({
  if_unused: z
    .boolean()
    .optional()
    .describe('Require proof that no active or queued emails reference this key.'),
  key: snippetKeySchema,
  name: z.string().trim().min(1).max(200).describe('Display name of the snippet.'),
  body: z.string().max(20_000).describe('Liquid source rendered per recipient as escaped text.'),
});
export type CreateSnippetInput = z.infer<typeof createSnippetSchema>;

export const updateSnippetSchema = z.strictObject({
  if_unused: z
    .boolean()
    .optional()
    .describe('Require proof the resource has no active or queued uses before changing it.'),
  name: z.string().trim().min(1).max(200).optional().describe('New display name of the snippet.'),
  body: z
    .string()
    .max(20_000)
    .optional()
    .describe('New Liquid source rendered per recipient as escaped text.'),
});
export type UpdateSnippetInput = z.infer<typeof updateSnippetSchema>;

export const snippetSchema = z.object({
  id: idSchema,
  key: z.string(),
  name: z.string(),
  body: z.string(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type Snippet = z.infer<typeof snippetSchema>;
export const getSnippetResponseSchema = snippetSchema.extend({
  used_by: emailUsageSchema
    .extend({
      templates: z.array(z.object({ template_id: idSchema, name: z.string() })),
    })
    .describe(
      'Known uses in templates, current broadcasts and automations, including inline email content. Pending queue entries are outside this lookup.',
    ),
});
export const snippetListSchema = z.object({ data: z.array(snippetSchema) });

// ---------------------------------------------------------- suppressions

export const SUPPRESSION_REASONS = ['unsubscribe', 'bounce', 'complaint', 'manual'] as const;
export const suppressionReasonSchema = z.enum(SUPPRESSION_REASONS);
export type SuppressionReason = z.infer<typeof suppressionReasonSchema>;

export const suppressionSchema = z.object({
  email: z.string(),
  reason: suppressionReasonSchema,
  source: z.string().nullable(),
  contact_id: idSchema.nullable(),
  created_at: timestampSchema,
});
export type Suppression = z.infer<typeof suppressionSchema>;
export const suppressionPageSchema = pageOf(suppressionSchema);

export const listSuppressionsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe('Maximum suppressions per page.'),
  cursor: z.string().max(512).optional().describe('Cursor from the preceding page.'),
  q: z.string().max(254).optional().describe('Search suppressed email addresses.'),
  reason: suppressionReasonSchema.optional().describe('Filter by the recorded suppression reason.'),
});
export type ListSuppressionsQuery = z.infer<typeof listSuppressionsQuerySchema>;

export const addSuppressionSchema = z.strictObject({
  email: emailAddressSchema.describe('Email address to exclude from marketing sends.'),
  reason: z
    .enum(['manual', 'unsubscribe'])
    .default('manual')
    .describe('Reason for excluding the address.'),
});
export type AddSuppressionInput = z.infer<typeof addSuppressionSchema>;

// -------------------------------------------------------------- messages

export const EMAIL_MESSAGE_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'deferred',
  'bounced',
  'dropped',
  'complained',
  'skipped',
  'blocked',
  'failed',
] as const;
export const emailMessageStatusSchema = z.enum(EMAIL_MESSAGE_STATUSES);
export type EmailMessageStatus = z.infer<typeof emailMessageStatusSchema>;

export const emailMessageSchema = z.object({
  id: idSchema,
  contact_id: idSchema,
  email: z.string().nullable(),
  subject: z.string().nullable(),
  status: emailMessageStatusSchema,
  /** Why a message was skipped/blocked/failed (e.g. `suppressed`, `domain_not_verified`). */
  status_reason: z.string().nullable(),
  source_type: z.enum(['automation', 'broadcast', 'single', 'transactional', 'test']),
  broadcast_id: idSchema.nullable(),
  provider_message_id: z.string().nullable(),
  attempts: z.number().int(),
  open_count: z.number().int(),
  click_count: z.number().int(),
  sent_at: timestampSchema.nullable(),
  delivered_at: timestampSchema.nullable(),
  opened_at: timestampSchema.nullable(),
  clicked_at: timestampSchema.nullable(),
  bounced_at: timestampSchema.nullable(),
  unsubscribed_at: timestampSchema.nullable(),
  created_at: timestampSchema,
});
export type EmailMessage = z.infer<typeof emailMessageSchema>;
export const emailMessagePageSchema = pageOf(emailMessageSchema);

export const sendSingleEmailSchema = z.strictObject({
  template_id: idSchema.optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  body: richTextSchema.optional(),
});
export type SendSingleEmailInput = z.infer<typeof sendSingleEmailSchema>;

export const salesSendEmailSchema = sendSingleEmailSchema.extend({
  request_key: z.string().trim().min(1).max(128),
});
export type SalesSendEmailInput = z.infer<typeof salesSendEmailSchema>;

export const sendSingleEmailResponseSchema = z.object({
  request_id: idSchema,
  queued: z.literal(true),
});

export const salesSendEmailResponseSchema = sendSingleEmailResponseSchema.extend({
  reply_address: z.email(),
});

// -------------------------------------------------------------- settings

export const SENDING_STATES = ['verified', 'unverified', 'dev_override'] as const;

/** Longest template or snippet body, as JSON. */
export const EMAIL_BODY_MAX_CHARS = 512 * 1024;

/** Fonts that mail clients have installed: web fonts do not load in most of them. */
export const EMAIL_BRAND_FONTS = [
  'system',
  'arial',
  'verdana',
  'trebuchet',
  'georgia',
  'times',
] as const;

const brandColor = (description: string) =>
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional()
    .describe(`${description} Six-digit hex.`);

/** Look of every email of the workspace; an omitted or null field keeps the default. */
export const emailBrandSchema = z.strictObject({
  primary_color: brandColor('Links and blocks colored `primary`.'),
  soft_color: brandColor('Blocks colored `soft`, a light background.'),
  button_color: brandColor('Button background.'),
  button_text_color: brandColor('Button text.'),
  button_radius: z
    .number()
    .int()
    .min(0)
    .max(40)
    .nullable()
    .optional()
    .describe('Button corner radius in pixels.'),
  page_color: brandColor('Background around the email.'),
  text_color: brandColor('Text.'),
  font: z.enum(EMAIL_BRAND_FONTS).nullable().optional(),
  logo_url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .regex(/^[^{}]*$/, 'no Liquid')
    .nullable()
    .optional()
    .describe('Public image address, for images with `logo: true`.'),
  logo_width: z
    .number()
    .int()
    .min(24)
    .max(536)
    .nullable()
    .optional()
    .describe('Logo width in pixels.'),
});
export type EmailBrandInput = z.infer<typeof emailBrandSchema>;

export const emailSettingsSchema = z.object({
  from_name: z.string().nullable(),
  from_email: z.string().nullable(),
  reply_to: z.string().nullable(),
  physical_address: z.string().nullable(),
  brand: emailBrandSchema.nullable(),
  timezone: z.string(),
  rate_per_minute: z.number().int(),
  /** The managed plan sets `rate_per_minute` (its hourly cap / 60); updates of it are rejected with 422 `rate_managed`. */
  rate_managed: z.boolean(),
  /** Managed: the rate comes from capacity the customer bought (shown); otherwise the shared plan rate stays internal. */
  rate_dedicated: z.boolean(),
  sending: z.object({
    state: z.enum(SENDING_STATES),
    domains: z.array(z.object({ hostname: z.string(), kind: z.string(), status: z.string() })),
    tracking_origin: z.string(),
    can_send: z.boolean(),
    block_reason: z.string().nullable(),
  }),
  warmup: z.object({
    started_at: timestampSchema.nullable(),
    day: z.number().int(),
    daily_cap: z.number().int().nullable(),
    sent_today: z.number().int(),
  }),
  suspension: z.object({
    suspended: z.boolean(),
    reason: z.string().nullable(),
    at: timestampSchema.nullable(),
  }),
  /**
   * Sending limit reached (provider capacity full, or the plan caps): sends wait
   * in the queue until `until`. Never carries the plan or the numbers.
   */
  capacity: z.object({
    limited: z.boolean(),
    window: z.enum(['hour', 'day']).nullable(),
    until: timestampSchema.nullable(),
  }),
  health: z.object({
    window_days: z.number().int(),
    sent: z.number().int(),
    bounce_rate: z.number(),
    complaint_rate: z.number(),
  }),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export const updateEmailSettingsSchema = z.strictObject({
  from_name: optText(100).describe('Default sender display name.'),
  from_email: emailAddressSchema
    .nullable()
    .optional()
    .describe('Default sender address, on a verified sending domain.'),
  reply_to: emailAddressSchema.nullable().optional().describe('Default address for replies.'),
  physical_address: optText(500).describe('Postal address printed in the marketing email footer.'),
  brand: emailBrandSchema
    .nullable()
    .optional()
    .describe(
      'Replaces the whole email style; null restores the defaults. Applies at once, also to scheduled and automatic emails.',
    ),
  timezone: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('IANA time zone used for scheduling and rendering dates.'),
  rate_per_minute: z
    .number()
    .int()
    .min(1)
    .max(10_000)
    .optional()
    .describe(
      'Sending rate per minute for self-hosted workspaces. Managed plans set this automatically.',
    ),
});
export type UpdateEmailSettingsInput = z.infer<typeof updateEmailSettingsSchema>;

export const previewContextQuerySchema = z.object({ contact_id: idSchema });
export const previewContextSchema = z.object({
  context: z.record(z.string(), z.unknown()),
  /** Default zone of the Liquid `date` filter (the tenant timezone), as when sending. */
  timezone: z.string(),
});

// ------------------------------------------------------------ broadcasts

export const broadcastSegmentSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('saved_search'),
    saved_search_id: idSchema.describe('ID of a shared contact saved search.'),
  }),
  z.strictObject({
    type: z.literal('tags'),
    match: z.enum(['any', 'all', 'none']).describe('Match any, all, or none of the selected tags.'),
    tag_ids: z.array(idSchema).min(1).max(50).describe('IDs of the tags to match.'),
  }),
  /**
   * Contacts with the included tags (`tag_match` any/all) or in any included
   * saved search, minus contacts with any excluded tag or in any excluded
   * saved search. No include at all = nobody.
   */
  z.strictObject({
    type: z.literal('audience'),
    include_tag_ids: z.array(idSchema).max(50).describe('Tags that include contacts.'),
    tag_match: z.enum(['any', 'all']).describe('Match any or all included tags.'),
    include_saved_search_ids: z
      .array(idSchema)
      .max(10)
      .describe('Shared contact searches that include contacts.'),
    exclude_tag_ids: z.array(idSchema).max(50).describe('Any of these tags excludes the contact.'),
    exclude_saved_search_ids: z
      .array(idSchema)
      .max(10)
      .describe('Shared contact searches that exclude contacts.'),
  }),
]);
export type BroadcastSegment = z.infer<typeof broadcastSegmentSchema>;
export type BroadcastAudience = Extract<BroadcastSegment, { type: 'audience' }>;

export const broadcastScheduleSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('now').describe('Start immediately.') }),
  z.strictObject({
    mode: z.literal('at'),
    at: dateTimeSchema.describe('Absolute start time with UTC offset. A past date starts now.'),
  }),
  /** Same local wall-clock time in each contact's timezone (fallback: tenant timezone). */
  z.strictObject({
    mode: z.literal('contact_tz'),
    local_date: dateSchema.describe('Calendar day in the contact timezone.'),
    local_time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM')
      .describe('24-hour local time. Uses the workspace timezone when the contact has none.'),
  }),
]);
export type BroadcastSchedule = z.infer<typeof broadcastScheduleSchema>;

export const BROADCAST_STATUSES = [
  'draft',
  'scheduled',
  'sending',
  'paused',
  'sent',
  'cancelled',
] as const;
export const broadcastStatusSchema = z.enum(BROADCAST_STATUSES);
export type BroadcastStatus = z.infer<typeof broadcastStatusSchema>;

export const createBroadcastSchema = z.strictObject({
  name: z.string().trim().min(1).max(200).describe('Name of the broadcast draft.'),
  segment: broadcastSegmentSchema
    .nullable()
    .optional()
    .describe('Target audience. Use shared saved searches.'),
  template_id: idSchema
    .nullable()
    .optional()
    .describe('Template used when no inline body is present.'),
  subject: z.string().trim().max(300).optional().describe('Subject line. Liquid is supported.'),
  body: richTextSchema
    .nullable()
    .optional()
    .describe('Inline Tiptap email document. Takes precedence over template_id.'),
  from_name: optText(100).describe('Optional sender display name.'),
  reply_to: emailAddressSchema.nullable().optional().describe('Optional reply-to address.'),
  throttle_per_hour: z
    .number()
    .int()
    .min(10)
    .max(1_000_000)
    .nullable()
    .optional()
    .describe('Requested enqueue rate per hour. Null uses the workspace limit.'),
  track_opens: z
    .boolean()
    .optional()
    .describe('Include an open pixel. Defaults to true; click tracking is separate.'),
});
export type CreateBroadcastInput = z.infer<typeof createBroadcastSchema>;

export const updateBroadcastSchema = createBroadcastSchema.partial();
export type UpdateBroadcastInput = z.infer<typeof updateBroadcastSchema>;

export const broadcastSchema = z.object({
  id: idSchema,
  name: z.string(),
  status: broadcastStatusSchema,
  segment: broadcastSegmentSchema.nullable(),
  template_id: idSchema.nullable(),
  subject: z.string(),
  body: richTextSchema.nullable(),
  from_name: z.string().nullable(),
  reply_to: z.string().nullable(),
  throttle_per_hour: z.number().int().nullable(),
  track_opens: z.boolean(),
  schedule: broadcastScheduleSchema.nullable(),
  progress: z.object({
    recipients: z.number().int(),
    pending: z.number().int(),
    enqueued: z.number().int(),
    cancelled: z.number().int(),
  }),
  next_send_at: timestampSchema.nullable(),
  created_by: z.string().nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
  started_at: timestampSchema.nullable(),
  completed_at: timestampSchema.nullable(),
});
export type Broadcast = z.infer<typeof broadcastSchema>;

export const broadcastSummarySchema = broadcastSchema.omit({ body: true }).extend({
  stats: z.object({
    sent: z.number().int(),
    opened: z.number().int(),
    clicked: z.number().int(),
  }),
});
export type BroadcastSummary = z.infer<typeof broadcastSummarySchema>;
export const broadcastPageSchema = pageOf(broadcastSummarySchema);

export const listBroadcastsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe('Maximum broadcasts per page.'),
  cursor: z.string().max(512).optional().describe('Cursor from the preceding page.'),
  status: broadcastStatusSchema.optional().describe('Filter broadcasts by delivery status.'),
});
export type ListBroadcastsQuery = z.infer<typeof listBroadcastsQuerySchema>;

export const quotaDecisionSchema = z.object({
  action: z.enum(['allow', 'deny', 'pause']),
  reason: z.string().nullable(),
});

const broadcastBlockCodeSchema = z.enum([
  'sending_suspended',
  'domain_not_verified',
  'missing_from_email',
  'from_domain_not_verified',
  'missing_physical_address',
  'invalid_content',
  'no_content',
  'not_found',
  'no_segment',
  'invalid_segment',
  'empty_segment',
  'quota_denied',
  'quota_paused',
  'capacity_paused',
]);
export type BroadcastBlockCode = z.infer<typeof broadcastBlockCodeSchema>;

export const broadcastEstimateSchema = z.object({
  segment_size: z.number().int(),
  eligible: z.number().int(),
  excluded: z.object({
    no_email: z.number().int(),
    suppressed: z.number().int(),
    unmarketable: z.number().int(),
  }),
  warmup: z.object({
    daily_cap: z.number().int().nullable(),
    remaining_today: z.number().int().nullable(),
  }),
  quota: quotaDecisionSchema,
  can_send: z.boolean(),
  block_reason: broadcastBlockCodeSchema
    .nullable()
    .describe('First blocker, in scheduling priority order.'),
  blockers: z
    .array(
      z.object({
        code: broadcastBlockCodeSchema,
        message: z.string(),
        saved_search_id: idSchema.optional(),
      }),
    )
    .describe('Every blocking condition known to the scheduler.'),
  checks: z
    .array(
      z.object({
        code: z.string(),
        severity: z.enum(['error', 'warning', 'info']),
        message: z.string(),
      }),
    )
    .describe('Authoring and preview checks for this broadcast.'),
});
export type BroadcastEstimate = z.infer<typeof broadcastEstimateSchema>;

export const scheduleBucketSchema = z.object({
  time_zone: z.string(),
  send_at: timestampSchema,
  count: z.number().int(),
});
export type ScheduleBucket = z.infer<typeof scheduleBucketSchema>;

export const scheduleBroadcastResponseSchema = z.object({
  broadcast: broadcastSchema,
  buckets: z.array(scheduleBucketSchema),
});

export const testSendSchema = z.strictObject({
  /** Tenant members to send to (default: the caller). Only members of the tenant are allowed. */
  user_ids: z.array(idSchema).min(1).max(10).optional(),
  /** Contact whose data fills the Liquid fields (default: sample data). */
  contact_id: idSchema.optional(),
});
export type TestSendInput = z.infer<typeof testSendSchema>;

export const testSendResponseSchema = z.object({
  sent: z.array(z.object({ email: z.string(), message_id: z.string() })),
});

export const broadcastStatsSchema = z.object({
  broadcast_id: idSchema,
  status: broadcastStatusSchema,
  /** Messages and clicks moved to the R2 archive: numbers are the totals frozen before. */
  archived: z.boolean(),
  /** Some of its messages are in the archive (`GET /broadcasts/{id}/archive.csv`). */
  messages_archived: z.boolean(),
  totals: z.object({
    recipients: z.number().int(),
    sent: z.number().int(),
    delivered: z.number().int(),
    opened: z.number().int(),
    clicked: z.number().int(),
    bounced: z.number().int(),
    complained: z.number().int(),
    unsubscribed: z.number().int(),
    failed: z.number().int(),
    skipped: z.number().int(),
  }),
  rates: z.object({
    delivery: z.number(),
    open: z.number(),
    click: z.number(),
    bounce: z.number(),
    unsubscribe: z.number(),
  }),
  links: z.array(
    z.object({
      url: z.string(),
      position: z.number().int(),
      clicks: z.number().int(),
      unique_clicks: z.number().int(),
    }),
  ),
  progress: broadcastSchema.shape.progress,
});
export type BroadcastStats = z.infer<typeof broadcastStatsSchema>;

export * from './liquid';
