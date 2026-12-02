import { fieldKindSchema } from '@amable/forms';
import { z } from 'zod';
import type { JsonObject } from '../catalog';
import { canReadFormReference, formReference, FORM_TOPICS } from '../reference/forms';
import { text, type McpTool } from '../tools';

const title = 'Form builder reference';
const input = z.strictObject({
  topic: z.enum(FORM_TOPICS).optional().describe('Read one authoring topic. Omit for an overview.'),
  field: fieldKindSchema
    .optional()
    .describe('Field kind to document, including effective keys, example and value format.'),
});
const output = z.object({
  section: z.enum(['overview', 'field', ...FORM_TOPICS]),
  details: z
    .record(z.string(), z.unknown())
    .describe('Authoring facts and examples for the selected section.'),
});

export const formBuilderTool: McpTool = {
  definition: {
    name: 'describe_form_builder',
    title,
    description:
      'Read the form document overview, a field kind or an authoring topic. Topics cover conditional logic, CRM mapping, settings, style, connections, embedding and complete recipes. Requires any forms permission.',
    inputSchema: z.toJSONSchema(input) as JsonObject,
    outputSchema: z.toJSONSchema(output) as JsonObject,
    annotations: {
      title,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  outputValidator: output,
  operation: null,
  visibleTo: canReadFormReference,
  async run(args) {
    const parsed = input.safeParse(args);
    if (!parsed.success || (parsed.data.topic !== undefined && parsed.data.field !== undefined)) {
      return text(
        {
          error: 'invalid_arguments',
          message: 'Pass one topic or one field, or omit both for the overview.',
        },
        true,
      );
    }
    const reference = formReference(parsed.data);
    return { ...text(reference), structuredContent: reference };
  },
};
