import { z } from 'zod';
import { dateTimeSchema, idSchema, richTextSchema } from './common';

export const salesGroupModeSchema = z.enum(['round_robin', 'manual', 'queue']);
export const salesGroupMemberRoleSchema = z.enum(['seller', 'manager']);

export const salesGroupMemberInputSchema = z.strictObject({
  user_id: idSchema,
  member_role: salesGroupMemberRoleSchema,
  active: z.boolean().default(true),
  round_robin: z.boolean().default(true),
  position: z.number().int().min(0).max(10_000),
});

export const salesGroupMemberSchema = salesGroupMemberInputSchema.extend({
  name: z.string().nullable(),
});

const salesGroupFields = {
  name: z.string().trim().min(1).max(100),
  mode: salesGroupModeSchema,
  time_zone: z.string().trim().min(1).max(64),
  enabled: z.boolean(),
  round_robin_after_user_id: idSchema.nullable(),
  members: z.array(salesGroupMemberSchema).max(100),
  version: z.number().int().positive(),
};

export const salesGroupSchema = z.object({
  id: idSchema,
  ...salesGroupFields,
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
});

export const createSalesGroupSchema = z
  .strictObject({
    name: salesGroupFields.name,
    mode: salesGroupModeSchema,
    time_zone: salesGroupFields.time_zone.optional(),
    enabled: z.boolean().optional(),
    members: z.array(salesGroupMemberInputSchema).max(100),
  })
  .superRefine((group, ctx) => {
    const ids = new Set<string>();
    group.members.forEach((member, index) => {
      if (ids.has(member.user_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['members', index, 'user_id'],
          message: 'duplicate member',
        });
      }
      ids.add(member.user_id);
    });
  });

export const updateSalesGroupSchema = z
  .strictObject({
    name: salesGroupFields.name.optional(),
    mode: salesGroupModeSchema.optional(),
    time_zone: salesGroupFields.time_zone.optional(),
    enabled: z.boolean().optional(),
    members: z.array(salesGroupMemberInputSchema).max(100).optional(),
    version: z.number().int().positive(),
  })
  .superRefine((group, ctx) => {
    const ids = new Set<string>();
    group.members?.forEach((member, index) => {
      if (ids.has(member.user_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['members', index, 'user_id'],
          message: 'duplicate member',
        });
      }
      ids.add(member.user_id);
    });
  });

export const salesSettingsSchema = z.object({
  enabled: z.boolean(),
  default_group_id: idSchema.nullable(),
  time_zone: z.string(),
  recordings_enabled: z.boolean(),
  recordings_policy_reference: z.string().nullable(),
  recordings_retention_days: z.number().int().min(1).max(365),
  version: z.number().int().nonnegative(),
});

export const updateSalesSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  default_group_id: idSchema.nullable().optional(),
  time_zone: z.string().trim().min(1).max(64).optional(),
  recordings_enabled: z.boolean().optional(),
  recordings_policy_reference: z.string().trim().min(4).max(200).nullable().optional(),
  recordings_retention_days: z.number().int().min(1).max(365).optional(),
  version: z.number().int().nonnegative(),
});

export const salesIntakeSourceSchema = z.enum([
  'manual',
  'form',
  'tag',
  'booking',
  'import',
  'api',
  'automation',
]);

export const createSalesIntakeSchema = z.strictObject({
  source_key: z.string().trim().min(1).max(255),
  source_type: salesIntakeSourceSchema,
  source_label: z.string().trim().min(1).max(120),
  contact_id: idSchema,
  pipeline_id: idSchema.optional(),
  stage_id: idSchema.optional(),
  interest_key: z.string().trim().min(1).max(128),
  opportunity_title: z.string().trim().min(1).max(255),
  group_id: idSchema.nullable().optional(),
  assignee_id: idSchema.nullable().optional(),
  first_task_title: z.string().trim().min(1).max(255).optional(),
  first_task_due_at: dateTimeSchema.nullable().optional(),
});

export const salesIntakeResultSchema = z.object({
  state: z.enum(['assigned', 'waiting']),
  opportunity_id: idSchema,
  assignment_request_id: idSchema,
  assigned_to: idSchema.nullable(),
  task_id: idSchema.nullable(),
  existing: z.boolean(),
});

export const salesOpportunityStageUpdateSchema = z.strictObject({
  stage_id: idSchema,
  reopen_reason: z.string().trim().max(500).optional(),
});
export type SalesOpportunityStageUpdateInput = z.infer<typeof salesOpportunityStageUpdateSchema>;

export const salesPoolQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
  group_id: idSchema.optional(),
});

export const salesPoolTicketSchema = z.object({
  id: idSchema,
  group_id: idSchema.nullable(),
  source_type: salesIntakeSourceSchema,
  received_at: z.iso.datetime({ offset: true }),
  age_minutes: z.number().int().nonnegative(),
  version: z.number().int().positive(),
});

export const salesPoolPageSchema = z.object({
  data: z.array(salesPoolTicketSchema),
  next_cursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
});

export const claimSalesPoolSchema = z.strictObject({ version: z.number().int().positive() });

export const claimSalesPoolResultSchema = z.object({
  assignment_request_id: idSchema,
  contact_id: idSchema,
  opportunity_id: idSchema,
  task_id: idSchema,
  assigned_to: idSchema,
});

export const transferSalesContactSchema = z.strictObject({
  transfer_key: z.string().trim().min(1).max(128),
  contact_id: idSchema,
  expected_owner_id: idSchema.nullable(),
  new_owner_id: idSchema,
  group_id: idSchema,
  reason: z.string().trim().min(1).max(500),
});

export const transferSalesContactResultSchema = z.object({
  transfer_id: idSchema,
  contact_id: idSchema,
  previous_owner_id: idSchema.nullable(),
  owner_id: idSchema,
  moved_opportunities: z.number().int().nonnegative(),
  moved_tasks: z.number().int().nonnegative(),
  cancelled_call_intents: z.number().int().nonnegative(),
  replayed: z.boolean(),
});

export const transferSalesBatchSchema = z.strictObject({
  batch_key: z.string().trim().min(1).max(64),
  new_owner_id: idSchema,
  group_id: idSchema,
  rows: z
    .array(
      z.strictObject({
        contact_id: idSchema,
        expected_owner_id: idSchema.nullable(),
        reason: z.string().trim().min(1).max(500),
      }),
    )
    .min(1)
    .max(100),
});

export const transferSalesBatchResultSchema = z.object({
  data: z.array(
    z.object({
      contact_id: idSchema,
      transfer_id: idSchema.nullable(),
      status: z.enum(['transferred', 'failed']),
      code: z.string().nullable(),
      message: z.string().nullable(),
      replayed: z.boolean(),
    }),
  ),
  total: z.number().int().nonnegative(),
  transferred: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});

export const salesCallOutcomeSchema = z.enum([
  'answered',
  'callback',
  'no_answer',
  'voicemail',
  'busy',
  'invalid_number',
]);

export const createSalesCallIntentSchema = z.strictObject({
  intent_key: z.string().trim().min(1).max(128),
  contact_id: idSchema,
  opportunity_id: idSchema.nullable().optional(),
  task_id: idSchema.nullable().optional(),
});

export const salesCallIntentSchema = z.object({
  id: idSchema,
  contact_id: idSchema,
  opportunity_id: idSchema.nullable(),
  task_id: idSchema.nullable(),
  started_at: z.iso.datetime({ offset: true }),
  status: z.enum(['open', 'recorded', 'cancelled']),
  version: z.number().int().positive(),
});

export const recordSalesCallSchema = z
  .strictObject({
    version: z.number().int().positive(),
    started_at: dateTimeSchema,
    outcome: salesCallOutcomeSchema,
    duration_seconds: z.number().int().min(0).max(43_200).nullable().optional(),
    note: z.string().trim().max(4_000).nullable().optional(),
    next_task: z
      .strictObject({
        title: z.string().trim().min(1).max(255),
        due_at: dateTimeSchema.nullable().optional(),
        type: z.enum(['todo', 'call', 'email', 'meeting', 'other']).optional(),
      })
      .nullable()
      .optional(),
  })
  .superRefine((input, ctx) => {
    if (!['answered', 'callback'].includes(input.outcome) && input.duration_seconds != null) {
      ctx.addIssue({
        code: 'custom',
        path: ['duration_seconds'],
        message: 'technical outcomes cannot have a talk duration',
      });
    }
  });

export const salesCallSchema = z.object({
  id: idSchema,
  intent_id: idSchema,
  contact_id: idSchema,
  opportunity_id: idSchema.nullable(),
  task_id: idSchema.nullable(),
  seller_id: idSchema,
  group_id: idSchema.nullable(),
  started_at: z.iso.datetime({ offset: true }),
  recorded_at: z.iso.datetime({ offset: true }),
  outcome: salesCallOutcomeSchema,
  duration_seconds: z.number().int().nonnegative().nullable(),
  note: z.string().nullable(),
  recording: z.lazy(() => salesRecordingSchema).nullable(),
});

export const salesCallsPageSchema = z.object({
  data: z.array(salesCallSchema),
  next_cursor: z.string().nullable(),
});

export const salesFollowUpRuleSchema = z.strictObject({
  pipeline_id: idSchema,
  outcome: salesCallOutcomeSchema,
  enabled: z.boolean(),
  task_title: z.string().trim().min(1).max(255),
  task_type: z.enum(['todo', 'call', 'email', 'meeting', 'other']),
  delay_minutes: z.number().int().min(0).max(525_600),
  version: z.number().int().positive(),
});

export const salesFollowUpRulesPageSchema = z.object({
  data: z.array(salesFollowUpRuleSchema),
  schedule: z.strictObject({
    working_days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    day_start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    day_end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    holidays: z.array(z.iso.date()).max(500),
  }),
  version: z.number().int().nonnegative(),
});

export const updateSalesFollowUpRulesSchema = z.strictObject({
  rules: z.array(salesFollowUpRuleSchema.omit({ version: true })).max(600),
  schedule: salesFollowUpRulesPageSchema.shape.schedule,
  version: z.number().int().nonnegative(),
});

export const salesFollowUpSuggestionQuerySchema = z.strictObject({
  opportunity_id: idSchema,
  outcome: salesCallOutcomeSchema,
});

export const salesFollowUpSuggestionSchema = z.object({
  suggestion: z
    .strictObject({
      title: z.string(),
      type: z.enum(['todo', 'call', 'email', 'meeting', 'other']),
      due_at: z.iso.datetime({ offset: true }),
    })
    .nullable(),
  time_zone: z.string(),
});

export const salesAnalyticsQuerySchema = z.strictObject({
  from: dateTimeSchema,
  to: dateTimeSchema,
  cohort_days: z.coerce.number().int().min(7).max(90).default(30),
  seller_id: idSchema.optional(),
  group_id: idSchema.optional(),
});

export const salesAnalyticsSchema = z.object({
  time_zone: z.string(),
  range: z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }),
  activity: z.object({
    attempts: z.number().int().nonnegative(),
    answered: z.number().int().nonnegative(),
    response_rate: z.number().nullable(),
    durations: z.number().int().nonnegative(),
    duration_missing: z.number().int().nonnegative(),
    duration_seconds_total: z.number().int().nonnegative(),
    duration_seconds_average: z.number().nullable(),
    first_call_after_assignment: z.object({
      count: z.number().int().nonnegative(),
      average_seconds: z.number().nonnegative().nullable(),
    }),
  }),
  conversion: z.object({
    cohort_days: z.number().int(),
    contacts: z.number().int().nonnegative(),
    converted: z.number().int().nonnegative(),
    conversion_rate: z.number().nullable(),
    mature_contacts: z.number().int().nonnegative(),
    mature_converted: z.number().int().nonnegative(),
    mature_conversion_rate: z.number().nullable(),
    new_customers: z.number().int().nonnegative(),
    lead_to_customer: z.object({
      measured: z.number().int().nonnegative(),
      origin_missing: z.number().int().nonnegative(),
      average_seconds: z.number().nonnegative().nullable(),
    }),
  }),
  won_opportunities: z.number().int().nonnegative(),
});

export const salesCallReportQuerySchema = z.strictObject({
  from: dateTimeSchema,
  to: dateTimeSchema,
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  per_page: z.coerce.number().int().min(1).max(200).default(50),
  seller_id: idSchema.optional(),
  group_id: idSchema.optional(),
  outcome: z
    .enum(['answered', 'callback', 'no_answer', 'voicemail', 'busy', 'invalid_number'])
    .optional(),
});

export const salesCallReportRowSchema = z.object({
  id: idSchema,
  contact_id: idSchema,
  contact_name: z.string(),
  opportunity_id: idSchema.nullable(),
  seller_id: idSchema,
  group_id: idSchema.nullable(),
  started_at: z.iso.datetime({ offset: true }),
  outcome: z.enum(['answered', 'callback', 'no_answer', 'voicemail', 'busy', 'invalid_number']),
  duration_seconds: z.number().int().nonnegative().nullable(),
});

export const salesCallReportPageSchema = z.object({
  data: z.array(salesCallReportRowSchema),
  page: z.number().int().positive(),
  per_page: z.number().int().positive(),
  total: z.number().int().nonnegative(),
});

export const salesBookingOutcomeTypeSchema = z.enum(['attended', 'no_show', 'reschedule']);

export const salesHostBookingSchema = z.object({
  id: idSchema,
  event_title: z.string(),
  starts_at: z.iso.datetime({ offset: true }),
  ends_at: z.iso.datetime({ offset: true }),
  invitee_name: z.string(),
  invitee_email: z.email(),
  outcome: salesBookingOutcomeTypeSchema.nullable(),
  outcome_version: z.number().int().positive().nullable(),
});

export const salesHostBookingsPageSchema = z.object({
  data: z.array(salesHostBookingSchema),
  next_cursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
});

export const recordSalesBookingOutcomeSchema = z.strictObject({
  expected_version: z.number().int().nonnegative(),
  outcome: salesBookingOutcomeTypeSchema,
  note: z.string().trim().max(4_000).nullable().optional(),
});

export const salesBookingOutcomeResultSchema = z.object({
  booking_id: idSchema,
  outcome: salesBookingOutcomeTypeSchema,
  version: z.number().int().positive(),
  reported_at: z.iso.datetime({ offset: true }),
  owner_task_id: idSchema.nullable(),
  notified_owner: z.boolean(),
  replayed: z.boolean(),
});

export const salesTimelineItemSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(['activity', 'note']),
  type: z.string().min(1).max(100),
  occurred_at: z.iso.datetime({ offset: true }),
  actor_user_id: idSchema.nullable(),
  actor_name: z.string().nullable(),
  title: z.string().nullable(),
  body_text: z.string().nullable(),
});

export const salesTimelinePageSchema = z.object({
  data: z.array(salesTimelineItemSchema),
  next_cursor: z.string().nullable(),
});

export const createSalesNoteSchema = z.strictObject({
  title: z.string().trim().max(255).nullable().optional(),
  body_text: z.string().trim().min(1).max(20_000),
});

export const salesRecordingSchema = z.object({
  id: idSchema,
  call_id: idSchema,
  content_type: z.enum(['audio/mpeg', 'audio/mp4', 'audio/wav']),
  size_bytes: z.number().int().positive().max(26_214_400),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  expires_at: z.iso.datetime({ offset: true }),
  archived_at: z.iso.datetime({ offset: true }).nullable(),
});

export const beginSalesRecordingSchema = z.strictObject({
  size_bytes: z.number().int().positive().max(26_214_400),
  content_type: z.enum(['audio/mpeg', 'audio/mp4', 'audio/wav']),
});

export const beginSalesRecordingResultSchema = z.object({
  recording: salesRecordingSchema.nullable(),
  recording_id: idSchema.nullable(),
  object_key: z.string().nullable(),
  replayed: z.boolean(),
});

export const createSalesEmailAliasSchema = z.strictObject({
  contact_id: idSchema,
  token_hash: z.string().regex(/^[a-f0-9]{64}$/),
  request_key: z.string().trim().min(1).max(128),
  request_id: idSchema,
  reply_address: z.email().max(254),
});

export const salesEmailDraftSchema = z.object({
  contact_id: idSchema,
  subject: z.string().max(300),
  body: richTextSchema,
  version: z.number().int().nonnegative(),
  updated_at: z.iso.datetime({ offset: true }).nullable(),
});

export const saveSalesEmailDraftSchema = z.strictObject({
  subject: z.string().max(300),
  body: richTextSchema,
  expected_version: z.number().int().nonnegative(),
});

export const salesEmailAliasSchema = z.object({
  reply_address: z.email(),
  request_id: idSchema,
  expires_at: z.iso.datetime({ offset: true }),
  replayed: z.boolean(),
});

export const receiveSalesEmailReplySchema = z.strictObject({
  token_hash: z.string().regex(/^[a-f0-9]{64}$/),
  from_email: z.email().max(254),
  message_id: z.string().trim().max(998).nullable(),
  subject: z.string().max(998).nullable(),
  body_text: z.string().max(500_000),
  has_attachments: z.boolean().default(false),
  received_at: dateTimeSchema,
});

export const salesEmailReplySchema = z.object({
  id: idSchema,
  contact_id: idSchema,
  from_email: z.email(),
  message_id: z.string().nullable(),
  subject: z.string().nullable(),
  body_text: z.string(),
  has_attachments: z.boolean(),
  received_at: z.iso.datetime({ offset: true }),
});

export const salesEmailReplyPageSchema = z.object({
  data: z.array(salesEmailReplySchema),
  next_cursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
});

export const receiveSalesEmailReplyResultSchema = z.object({
  contact_id: idSchema,
  reply_id: idSchema.nullable(),
  accepted: z.boolean(),
  duplicate: z.boolean(),
});

export const salesCallRecordResultSchema = z.object({
  call: salesCallSchema,
  completed_task_id: idSchema.nullable(),
  next_task_id: idSchema.nullable(),
  replayed: z.boolean(),
});

export type SalesGroupMode = z.infer<typeof salesGroupModeSchema>;
export type SalesGroupMember = z.infer<typeof salesGroupMemberSchema>;
export type CreateSalesGroupInput = z.infer<typeof createSalesGroupSchema>;
export type UpdateSalesGroupInput = z.infer<typeof updateSalesGroupSchema>;
export type SalesGroup = z.infer<typeof salesGroupSchema>;
export type SalesSettings = z.infer<typeof salesSettingsSchema>;
export type UpdateSalesSettingsInput = z.infer<typeof updateSalesSettingsSchema>;
export type CreateSalesIntakeInput = z.infer<typeof createSalesIntakeSchema>;
export type SalesIntakeResult = z.infer<typeof salesIntakeResultSchema>;
export type SalesPoolQuery = z.infer<typeof salesPoolQuerySchema>;
export type SalesPoolQueryInput = z.input<typeof salesPoolQuerySchema>;
export type SalesPoolTicket = z.infer<typeof salesPoolTicketSchema>;
export type SalesPoolPage = z.infer<typeof salesPoolPageSchema>;
export type ClaimSalesPoolInput = z.infer<typeof claimSalesPoolSchema>;
export type ClaimSalesPoolResult = z.infer<typeof claimSalesPoolResultSchema>;
export type TransferSalesContactInput = z.infer<typeof transferSalesContactSchema>;
export type TransferSalesContactResult = z.infer<typeof transferSalesContactResultSchema>;
export type TransferSalesBatchInput = z.infer<typeof transferSalesBatchSchema>;
export type TransferSalesBatchResult = z.infer<typeof transferSalesBatchResultSchema>;
export type CreateSalesCallIntentInput = z.infer<typeof createSalesCallIntentSchema>;
export type SalesCallIntent = z.infer<typeof salesCallIntentSchema>;
export type RecordSalesCallInput = z.infer<typeof recordSalesCallSchema>;
export type SalesCall = z.infer<typeof salesCallSchema>;
export type SalesCallsPage = z.infer<typeof salesCallsPageSchema>;
export type SalesFollowUpRule = z.infer<typeof salesFollowUpRuleSchema>;
export type SalesFollowUpRulesPage = z.infer<typeof salesFollowUpRulesPageSchema>;
export type UpdateSalesFollowUpRulesInput = z.infer<typeof updateSalesFollowUpRulesSchema>;
export type SalesFollowUpSuggestion = z.infer<typeof salesFollowUpSuggestionSchema>;
export type SalesAnalyticsQuery = z.infer<typeof salesAnalyticsQuerySchema>;
export type SalesAnalytics = z.infer<typeof salesAnalyticsSchema>;
export type SalesCallReportQuery = z.infer<typeof salesCallReportQuerySchema>;
export type SalesCallReportPage = z.infer<typeof salesCallReportPageSchema>;
export type SalesBookingOutcomeType = z.infer<typeof salesBookingOutcomeTypeSchema>;
export type SalesHostBooking = z.infer<typeof salesHostBookingSchema>;
export type SalesHostBookingsPage = z.infer<typeof salesHostBookingsPageSchema>;
export type RecordSalesBookingOutcomeInput = z.infer<typeof recordSalesBookingOutcomeSchema>;
export type SalesBookingOutcomeResult = z.infer<typeof salesBookingOutcomeResultSchema>;
export type SalesTimelineItem = z.infer<typeof salesTimelineItemSchema>;
export type SalesTimelinePage = z.infer<typeof salesTimelinePageSchema>;
export type CreateSalesNoteInput = z.infer<typeof createSalesNoteSchema>;
export type SalesRecording = z.infer<typeof salesRecordingSchema>;
export type BeginSalesRecordingInput = z.infer<typeof beginSalesRecordingSchema>;
export type BeginSalesRecordingResult = z.infer<typeof beginSalesRecordingResultSchema>;
export type SalesCallRecordResult = z.infer<typeof salesCallRecordResultSchema>;
export type SalesCallOutcome = z.infer<typeof salesCallOutcomeSchema>;
export type CreateSalesEmailAliasInput = z.infer<typeof createSalesEmailAliasSchema>;
export type SalesEmailDraft = z.infer<typeof salesEmailDraftSchema>;
export type SaveSalesEmailDraftInput = z.infer<typeof saveSalesEmailDraftSchema>;
export type SalesEmailAlias = z.infer<typeof salesEmailAliasSchema>;
export type ReceiveSalesEmailReplyInput = z.infer<typeof receiveSalesEmailReplySchema>;
export type SalesEmailReply = z.infer<typeof salesEmailReplySchema>;
export type SalesEmailReplyPage = z.infer<typeof salesEmailReplyPageSchema>;
export type ReceiveSalesEmailReplyResult = z.infer<typeof receiveSalesEmailReplyResultSchema>;
