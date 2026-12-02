import { z } from 'zod';
import { idSchema, richTextSchema } from '../crm/common';

const options = {
  contact_id: idSchema
    .optional()
    .describe('Render with this contact; requires contacts:read. Defaults to sample data.'),
  parts: z
    .array(z.enum(['text', 'html']))
    .min(1)
    .max(2)
    .default(['text'])
    .describe(
      'Returned body formats. HTML may make the tool response much larger. Defaults to text.',
    ),
};

export const emailPreviewInputSchema = z.union([
  z.strictObject({
    ...options,
    template_id: idSchema.describe('Render a saved email template.'),
  }),
  z.strictObject({
    ...options,
    broadcast_id: idSchema.describe('Render the effective content of a saved broadcast.'),
  }),
  z.strictObject({
    ...options,
    subject: z.string().max(300).describe('Subject for the inline document. Liquid is supported.'),
    body: richTextSchema.describe(
      'Inline email document in the format described by describe_email_builder.',
    ),
  }),
]);
export type EmailPreviewInput = z.infer<typeof emailPreviewInputSchema>;

const previewPart = z.enum(['subject', 'preheader', 'text', 'html']);

export const emailPreviewIssueSchema = z.object({
  code: z.string(),
  severity: z.enum(['error', 'warning', 'info']),
  path: z.array(z.number().int().nonnegative()),
  message: z.string(),
  part: previewPart.optional(),
  line: z.number().int().positive().nullable().optional(),
  column: z.number().int().positive().nullable().optional(),
});

export const emailPreviewSchema = z.object({
  ok: z.boolean().describe('True when the document rendered without errors.'),
  subject: z.string(),
  preheader: z.string(),
  text: z.string().nullable(),
  html: z.string().nullable(),
  html_bytes: z.number().int().nonnegative(),
  issues: z.array(emailPreviewIssueSchema),
  variables: z.array(z.string()),
  unknown: z.array(z.string()),
  missing: z.array(z.string()),
  links: z.array(z.string()),
  contact_id: idSchema.nullable(),
});
export type EmailPreview = z.infer<typeof emailPreviewSchema>;
