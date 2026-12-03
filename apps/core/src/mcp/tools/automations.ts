import {
  automationEffectSchema,
  GOAL_TRIGGER_TYPES,
  STEP_TYPES,
  automationGraphSchema,
  automationIdParamSchema,
  automationSchema,
  automationSettingsSchema,
  automationStatsSchema,
  automationVersionSchema,
  enrollmentSchema,
  nodeIdSchema,
  pageOf,
  triggerApiGoalResultSchema,
  validateAutomationGraphSchema,
  validationResultSchema,
  type StepType,
} from '@amable/api-types';
import { z } from 'zod';
import type { CatalogOperation, JsonObject } from '../catalog';
import { dispatch } from '../dispatch';
import { canReadAutomationReference } from '../reference/automation-resources';
import {
  automationOverview,
  automationStepReference,
  automationTopicReference,
  automationTopics,
  automationTriggerReference,
} from '../reference/automations';
import { maskCredentialText } from '../result';
import { agentPolicy, operationDenial, riskClassFor, riskOf } from '../risk';
import {
  fitToolList,
  MAX_RESULT_CHARS,
  text,
  toolTextFits,
  type CuratedSpec,
  type McpTool,
  type ToolContext,
} from '../tools';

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

const publishedVersionRef = automationSchema.pick({ published_version: true });

async function publishedGraph(id: string, ctx: ToolContext) {
  const { caller } = ctx;
  if (caller === null) return null;
  const policy = agentPolicy(caller.auth);
  const canRead = (op: CatalogOperation | undefined): op is CatalogOperation => {
    if (op === undefined || !op.readOnly) return false;
    const risk = riskOf(op.id, ctx.catalog);
    return (
      risk !== undefined &&
      riskClassFor(risk, undefined) === 'read' &&
      operationDenial(op, risk, caller.tenant.permissions, policy, 'read') === null
    );
  };
  const get = ctx.catalog.byId.get('crm.get_automations_id');
  const version = ctx.catalog.byId.get('crm.get_automations_id_versions_version_id');
  if (!canRead(get) || !canRead(version)) return null;

  const automation = await dispatch(ctx.target, get, { pathParams: { id } });
  if (!automation.ok) return null;
  const reference = publishedVersionRef.safeParse(automation.data);
  if (!reference.success || reference.data.published_version === null) return null;
  const detail = await dispatch(ctx.target, version, {
    pathParams: { id, versionId: reference.data.published_version.id },
  });
  if (!detail.ok) return null;
  const parsed = automationVersionSchema.safeParse(detail.data);
  return parsed.success ? parsed.data.graph : null;
}

async function projectAutomationStats(
  data: unknown,
  _args: Record<string, unknown>,
  ctx: ToolContext,
) {
  const counters = automationStatsSchema.safeParse(data);
  if (!counters.success) return data;
  const { nodes, ...summary } = counters.data;
  const graph = await publishedGraph(summary.automation_id, ctx);
  const publishedNodes = new Map(graph?.nodes.map((node) => [node.id, node]));
  const publishedSteps = new Map<string, Map<string, StepType>>();
  for (const node of publishedNodes.values()) {
    if (node.type === 'sequence') {
      publishedSteps.set(node.id, new Map(node.steps.map((step) => [step.id, step.type])));
    }
  }
  const enriched = nodes.map((counter) => {
    const node = publishedNodes.get(counter.node_id);
    return {
      ...counter,
      node_label: node === undefined || node.type === 'note' ? null : (node.label ?? null),
      step_type:
        counter.step_id === null
          ? null
          : (publishedSteps.get(counter.node_id)?.get(counter.step_id) ?? null),
    };
  });
  const output = { ...summary, nodes: enriched };
  if (maskCredentialText(JSON.stringify(output)).length <= MAX_RESULT_CHARS) return output;
  enriched.sort((a, b) => b.errors - a.errors || b.active - a.active);
  return fitToolList(output, 'nodes');
}

const enrollmentPage = pageOf(enrollmentSchema).loose();

function projectAutomationEnrollments(data: unknown): unknown {
  if (toolTextFits(data)) return data;
  const page = enrollmentPage.safeParse(data);
  if (!page.success) return data;
  const enrollments = page.data.data.map(({ positions, ...enrollment }) => ({
    ...enrollment,
    positions_omitted: positions.length,
  }));
  return {
    ...page.data,
    data: enrollments,
    positions_omitted: enrollments.reduce((total, row) => total + row.positions_omitted, 0),
    note: 'Read omitted positions and the execution log with call_operation: crm.get_automations_id_enrollments_enrollment_id.',
  };
}

export const automationMonitoringSpecs = [
  {
    name: 'list_automation_enrollments',
    operation: 'GET /automations/{id}/enrollments',
    title: 'List automation enrollments',
    hint: 'Filter by status, node_id or contact_id. Use scope: visited to find enrollments that left a node. Read execution logs and email delivery outcomes with call_operation: crm.get_automations_id_enrollments_enrollment_id and email.get_contacts_id_emails.',
    mapOutput: projectAutomationEnrollments,
  },
  {
    name: 'get_automation_stats',
    operation: 'GET /automations/{id}/stats',
    title: 'Read automation statistics',
    hint: 'Counts with labels and step types from the current published version when available. Large results prioritize errors and active positions, retain enrollment totals, and report omitted rows in nodes_omitted.',
    mapOutput: projectAutomationStats,
  },
] satisfies readonly CuratedSpec[];

const describeArgs = z.strictObject({
  topic: z
    .enum(automationTopics)
    .optional()
    .describe('Read filters, validation, email_step or recipes.'),
  trigger: z
    .enum(GOAL_TRIGGER_TYPES)
    .optional()
    .describe('Read one goal trigger and its input schema.'),
  step: z.enum(STEP_TYPES).optional().describe('Read one step, its input schema and effect.'),
});
const describeTitle = 'Automation builder reference';

export const describeAutomationTool: McpTool = {
  definition: {
    name: 'describe_automation_builder',
    title: describeTitle,
    description:
      'Read automation graph semantics, valid trigger and step types with examples, decision filters, validation fixes, email content or recipes. Omit arguments for the overview. Requires any automations permission.',
    inputSchema: { ...(z.toJSONSchema(describeArgs) as JsonObject), maxProperties: 1 },
    annotations: {
      title: describeTitle,
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  operation: null,
  visibleTo: canReadAutomationReference,
  async run(args) {
    const parsed = describeArgs.safeParse(args);
    if (!parsed.success || Object.keys(args).length > 1) {
      return text(
        {
          error: 'invalid_arguments',
          message: 'Pass one topic, one trigger, one step, or omit all three.',
          topics: automationTopics,
          triggers: GOAL_TRIGGER_TYPES,
          steps: STEP_TYPES,
        },
        true,
      );
    }
    const { topic, trigger, step } = parsed.data;
    if (topic !== undefined) return text(automationTopicReference(topic));
    if (trigger !== undefined) return text(automationTriggerReference(trigger));
    if (step !== undefined) return text(automationStepReference(step));
    return text(automationOverview());
  },
};
