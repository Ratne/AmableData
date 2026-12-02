import { z } from 'zod';
import type { JsonObject } from '../catalog';
import {
  canReadEmailReference,
  emailReference,
  emailReferenceItems,
  EMAIL_REFERENCE_TITLE,
} from '../reference/email';
import { text, type McpTool } from '../tools';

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
