import {
  emailTemplateSchema,
  idSchema,
  testSendResponseSchema,
  testSendSchema,
} from '@amable/api-types';
import { z } from 'zod';
import type { JsonObject } from '../catalog';
import {
  canReadEmailReference,
  emailReference,
  emailReferenceItems,
  EMAIL_REFERENCE_TITLE,
} from '../reference/email';
import { runOperation, text, type McpTool } from '../tools';

const referenceArgs = z.strictObject({
  item: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'Node or mark name, variables, conditions, raw_html, segment, schedule or full_example. Omit for the overview.',
    ),
});
const referenceOutput = z.object({
  item: z.string().nullable().describe('Requested detail name, or null for the overview.'),
  reference: z
    .record(z.string(), z.unknown())
    .describe('Authoring overview, or the schema and example for the selected item.'),
});

export const emailReferenceTool: McpTool = {
  definition: {
    name: 'describe_email_builder',
    title: EMAIL_REFERENCE_TITLE,
    description:
      'Reference for writing email templates, broadcasts and automation emails. Omit item for the workflow, document and merge field index. Pass one item for its attributes, format and examples.',
    inputSchema: z.toJSONSchema(referenceArgs) as JsonObject,
    outputSchema: z.toJSONSchema(referenceOutput) as JsonObject,
    annotations: {
      title: EMAIL_REFERENCE_TITLE,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  outputValidator: referenceOutput,
  operation: null,
  visibleTo: canReadEmailReference,
  async run(args) {
    const parsed = referenceArgs.safeParse(args);
    if (!parsed.success)
      return text({ error: 'invalid_arguments', message: 'Pass one item name or omit it.' }, true);
    const reference = emailReference(parsed.data.item);
    if (reference === null) {
      return text(
        { error: 'unknown_item', item: parsed.data.item, items: emailReferenceItems },
        true,
      );
    }
    return { ...text(reference), structuredContent: reference };
  },
};

export const previewEmailSpec = {
  name: 'preview_email',
  operation: 'POST /email/preview',
  title: 'Preview an email',
  hint: 'Use before saving or sending a draft. Request text by default and HTML when needed. For an agent without outbound permission, embedded resources outside the workspace are removed.',
};

export const validateBroadcastSpec = {
  name: 'validate_broadcast',
  operation: 'GET /broadcasts/{id}/estimate',
  title: 'Validate a draft broadcast',
  hint: 'Check the eligible audience, exclusions, quota, all blockers and content warnings before sending. If the diagnostic list exceeds the output budget, checks_omitted reports how many entries were left out. This tool does not queue or deliver email.',
};

export const broadcastDeliverySpecs = [
  {
    name: 'schedule_broadcast',
    operation: 'POST /broadcasts/{id}/schedule',
    title: 'Schedule a broadcast',
    hint: 'Call validate_broadcast and send a test first. Requires outbound. The schedule can start now, at an absolute time, or in each recipient timezone. A past time starts now. Once scheduled, the broadcast cannot return to draft. Use an idempotency_key for safe retries.',
  },
  {
    name: 'pause_broadcast',
    operation: 'POST /broadcasts/{id}/pause',
    title: 'Pause a broadcast',
    hint: 'Pause a scheduled or sending broadcast. Resume through email.post_broadcasts_id_resume, which requires outbound.',
  },
  {
    name: 'cancel_broadcast',
    operation: 'POST /broadcasts/{id}/cancel',
    title: 'Cancel a broadcast permanently',
    hint: 'Stop the remaining deliveries. Cancellation is final and requires the irreversible class.',
  },
] as const;

const editWarning =
  'Edits can change messages in active automations or scheduled broadcasts. On HTTP 423, stop and tell the user who holds the edit lock.';
const compiledWarning =
  'A compiled template can still have Liquid errors; call preview_email first.';

export const emailTemplateSpecs = [
  {
    name: 'list_email_templates',
    operation: 'GET /emailTemplates',
    title: 'List email templates',
    hint: 'Returns template metadata. Follow next_cursor for more or use get_email_template for the document.',
  },
  {
    name: 'get_email_template',
    operation: 'GET /emailTemplates/{id}',
    title: 'Get an email template',
    hint: 'By default returns the document and metadata. Select fields to keep the result small.',
    responseFields: Object.keys(emailTemplateSchema.shape),
  },
  {
    name: 'create_email_template',
    operation: 'POST /emailTemplates',
    title: 'Create an email template',
    hint: `Use describe_email_builder for the document format. ${compiledWarning} Returns template metadata.`,
    omitResponseFields: ['body'],
  },
  {
    name: 'update_email_template',
    operation: 'PATCH /emailTemplates/{id}',
    title: 'Update an email template',
    hint: `${editWarning} ${compiledWarning} Returns template metadata.`,
    omitResponseFields: ['body'],
  },
] as const;


export const emailBroadcastSpecs = [
  {
    name: 'get_broadcast',
    operation: 'GET /broadcasts/{id}',
    title: 'Get an email broadcast',
    hint: 'Returns the broadcast document, segment, progress, next_send_at and status.',
  },
  {
    name: 'create_broadcast',
    operation: 'POST /broadcasts',
    title: 'Create a draft broadcast',
    hint: 'Use describe_email_builder for the document and segment format. Prefer body and an audience segment, with shared saved searches. Returns draft metadata.',
    omitResponseFields: ['body'],
  },
  {
    name: 'update_broadcast',
    operation: 'PATCH /broadcasts/{id}',
    title: 'Update a draft broadcast',
    hint: 'Only drafts can be edited. Prefer body and an audience segment with shared saved searches. On HTTP 423, stop and tell the user who holds the edit lock. Returns draft metadata.',
    omitResponseFields: ['body'],
  },
] as const;

const testEmailOptions = {
  ...testSendSchema.shape,
  idempotency_key: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('Reuse the same key to retry without sending a second test email.'),
};
const testEmailArgs = z
  .strictObject({
    ...testEmailOptions,
    template_id: idSchema.optional().describe('Template to send as a test.'),
    broadcast_id: idSchema.optional().describe('Broadcast to send as a test.'),
  })
  .refine(
    ({ template_id, broadcast_id }) => (template_id === undefined) !== (broadcast_id === undefined),
  );
const testEmailTitle = 'Send a test email';

export const sendTestEmailTool: McpTool = {
  definition: {
    name: 'send_test_email',
    title: testEmailTitle,
    description:
      'Send an email marked [Test] for a template or broadcast. Omit user_ids to test only in the key creator’s inbox. Explicit recipients must be workspace members and require outbound; contact_id requires contacts:read. If delivery is uncertain, check the inbox before starting another test.',
    inputSchema: {
      ...(z.toJSONSchema(testEmailArgs) as JsonObject),
      oneOf: [{ required: ['template_id'] }, { required: ['broadcast_id'] }],
    },
    outputSchema: z.toJSONSchema(testSendResponseSchema) as JsonObject,
    annotations: {
      title: testEmailTitle,
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  outputValidator: testSendResponseSchema,
  operation: null,
  visibleTo: (granted) => granted.has('templates:write') || granted.has('broadcasts:write'),
  async run(args, ctx) {
    const parsed = testEmailArgs.safeParse(args);
    if (!parsed.success) {
      return text(
        { error: 'invalid_arguments', message: 'Provide either template_id or broadcast_id.' },
        true,
      );
    }
    const { user_ids, contact_id, idempotency_key } = parsed.data;
    const { template_id, broadcast_id } = parsed.data;
    const id = template_id ?? broadcast_id!;
    const operationId =
      template_id !== undefined
        ? 'email.post_email_templates_id_test'
        : 'email.post_broadcasts_id_test';
    const operation = ctx.catalog.byId.get(operationId);
    if (operation === undefined) throw new Error(`mcp: missing ${operationId}`);
    const result = await runOperation(
      operation,
      {
        pathParams: { id },
        body: {
          ...(user_ids === undefined ? {} : { user_ids }),
          ...(contact_id === undefined ? {} : { contact_id }),
        },
        idempotencyKey: idempotency_key,
      },
      ctx,
    );
    if (result.isError) return result;
    return {
      ...result,
      structuredContent: testSendResponseSchema.parse(JSON.parse(result.content[0]!.text)),
    };
  },
};
