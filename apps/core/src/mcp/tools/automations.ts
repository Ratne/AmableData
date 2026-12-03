import {
  automationEffectSchema,
  automationGraphSchema,
  automationIdParamSchema,
  automationSettingsSchema,
  nodeIdSchema,
  triggerApiGoalResultSchema,
  validateAutomationGraphSchema,
  validationResultSchema,
} from '@amable/api-types';
import { z } from 'zod';
import type { JsonObject } from '../catalog';
import { dispatch } from '../dispatch';
import { maskCredentialText } from '../result';
import { MAX_RESULT_CHARS, text, type McpTool } from '../tools';

const validateArgs = z.union([automationIdParamSchema.strict(), validateAutomationGraphSchema]);
const compactGraphSchema = automationGraphSchema.extend({
  nodes: z
    .array(
      z.looseObject({
        id: nodeIdSchema,
        type: z.enum(['goal', 'sequence', 'decision', 'note']),
        position: z.object({ x: z.number(), y: z.number() }),
      }),
    )
    .max(500)
    .describe(
      'Node properties depend on type. Call describe_automation_builder for node, trigger and step examples.',
    ),
});
const validateInput = z.union([
  automationIdParamSchema.strict(),
  z.strictObject({ graph: compactGraphSchema, settings: automationSettingsSchema.optional() }),
]);
const validateRestOutput = validationResultSchema.extend({
  draft_revision: z.number().int().positive().optional(),
});
const validateOutput = validateRestOutput.extend({
  effects: z.array(automationEffectSchema.extend({ node_id: z.string(), step_id: z.string() })),
});
const validateTitle = 'Validate an automation';

export const validateAutomationTool: McpTool = {
  definition: {
    name: 'validate_automation',
    title: validateTitle,
    description:
      'Check the saved draft by ID or pass an inline graph with optional settings. Returns validation issues and predicted effects. Requires automations:read.',
    inputSchema: { ...(z.toJSONSchema(validateInput) as JsonObject), type: 'object' },
    outputSchema: z.toJSONSchema(validateOutput) as JsonObject,
    annotations: {
      title: validateTitle,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  outputValidator: validateOutput,
  operation: null,
  visibleTo: (granted) => granted.has('automations:read'),
  async run(args, ctx) {
    const parsed = validateArgs.safeParse(args);
    if (!parsed.success)
      return text(
        { error: 'invalid_arguments', message: 'Pass either id or graph with optional settings.' },
        true,
      );
    const input = parsed.data;
    const path = 'id' in input ? '/automations/{id}/validate' : '/automations/validate';
    const op = ctx.catalog.operations.find(
      (candidate) => candidate.method === 'POST' && candidate.path === path,
    );
    if (op === undefined) throw new Error(`mcp: missing POST ${path}`);
    const result = await dispatch(
      ctx.target,
      op,
      'id' in input ? { pathParams: input } : { body: input },
    );
    if (ctx.callDetails !== undefined) {
      ctx.callDetails.operation = op.id;
      ctx.callDetails.status = result.status;
    }
    if (!result.ok) return text({ status: result.status, ...(result.data as object) }, true);
    const output = validateRestOutput.parse(result.data);
    const serialized = maskCredentialText(JSON.stringify(output));
    if (serialized.length > MAX_RESULT_CHARS) {
      return text(
        {
          error: 'result_too_large',
          message: 'Validate a smaller inline graph to review its issues and effects.',
        },
        true,
      );
    }
    return {
      ...text(serialized),
      structuredContent: validateOutput.parse(JSON.parse(serialized)),
    };
  },
};

export function automationGoalGuidance(data: unknown): unknown {
  const parsed = triggerApiGoalResultSchema.safeParse(data);
  if (!parsed.success || parsed.data.matched.length > 0) return data;
  return {
    ...parsed.data,
    possible_reasons: parsed.data.duplicate
      ? ['An event with this event_id was already processed.']
      : [
          'No active automation has an API goal with this exact call name.',
          'The goal accepts only contacts already enrolled.',
          'The contact already achieved the goal or re-entry is disabled after a previous enrollment.',
        ],
  };
}
