import {
  automationEffectSchema,
  GOAL_TRIGGER_TYPES,
  STEP_TYPES,
  automationGraphSchema,
  automationIdParamSchema,
  automationSchema,
  automationSettingsSchema,
  automationSimulationResultSchema,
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
import { PERMISSIONS, placeMissingAutomationNodes, type Permission } from '@amable/core';
import { z } from 'zod';
import type { Catalog, CatalogOperation, JsonObject } from '../catalog';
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
  curatedTool,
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

const graphWithoutPositions = compactGraphSchema.extend({
  nodes: z
    .array(compactGraphSchema.shape.nodes.element.partial({ position: true }))
    .max(500)
    .describe(
      'Omit position to lay out the node automatically. Use describe_automation_builder for node details.',
    ),
});

function prepareDraftGraph(input: unknown) {
  const outline = graphWithoutPositions.safeParse(input);
  if (!outline.success) return outline;
  const missing = new Set(
    outline.data.nodes.filter(({ position }) => position === undefined).map(({ id }) => id),
  );
  const result = automationGraphSchema.safeParse({
    ...outline.data,
    nodes: outline.data.nodes.map((node) => ({
      ...node,
      position: node.position ?? { x: 0, y: 0 },
    })),
  });
  if (!result.success || missing.size === 0) return result;
  return {
    success: true as const,
    data: placeMissingAutomationNodes(result.data, missing),
  };
}

function compactAutomationReceipt(data: unknown): unknown {
  if (typeof data !== 'object' || data === null || !('draft_graph' in data) || toolTextFits(data))
    return data;
  const { draft_graph: _graph, ...receipt } = data;
  return { ...receipt, draft_graph_omitted: true };
}

export function capSimulationResult(data: unknown): unknown {
  if (toolTextFits(data)) return data;
  const parsed = automationSimulationResultSchema.safeParse(data);
  if (!parsed.success) return data;
  const { path, ...result } = parsed.data;
  let subjects_omitted = 0;
  const projected = path.map((entry) => {
    if (entry.content?.subject === undefined) return entry;
    const { subject: _subject, ...content } = entry.content;
    subjects_omitted += 1;
    return { ...entry, content };
  });
  return fitToolList({ ...result, subjects_omitted, path: projected }, 'path');
}

function draftTool(base: McpTool, summary: boolean): McpTool {
  const properties = { ...(base.definition.inputSchema['properties'] as JsonObject) };
  delete properties['fields'];
  properties['graph'] = z.toJSONSchema(graphWithoutPositions) as JsonObject;
  return {
    ...base,
    definition: {
      ...base.definition,
      inputSchema: { ...base.definition.inputSchema, properties },
    },
    async run(args, ctx) {
      // Let the base issue its usual permission error before validating or laying out a graph.
      if (
        ctx.caller !== null &&
        !base.visibleTo(ctx.caller.tenant.permissions, agentPolicy(ctx.caller.auth))
      ) return base.run({}, ctx);
      if (Object.hasOwn(args, 'fields'))
        return text(
          { error: 'invalid_arguments', message: 'fields is not a tool argument.' },
          true,
        );
      if (args['graph'] === undefined) return base.run(args, ctx);
      const graph = prepareDraftGraph(args['graph']);
      if (!graph.success)
        return text(
          {
            status: 422,
            error: 'validation_failed',
            details: graph.error.issues.map(({ path, message }) => ({
              path: path.join('.'),
              message,
            })),
          },
          true,
        );
      return base.run(
        { ...args, graph: graph.data, ...(summary ? { fields: 'validation' } : {}) },
        ctx,
      );
    },
  };
}

export function automationDefinitionTools(catalog: Catalog): McpTool[] {
  const create = curatedTool(
    {
      name: 'create_automation',
      operation: 'POST /automations',
      title: 'Create an automation draft',
      hint: 'Call describe_automation_builder before authoring a graph. Node positions are optional.',
      mapOutput: compactAutomationReceipt,
    },
    catalog,
  );
  const save = curatedTool(
    {
      name: 'save_automation_draft',
      operation: 'PUT /automations/{id}/draft',
      title: 'Save an automation draft',
      hint: 'Call describe_automation_builder first. Returns the new draft revision, issues from the catalogs you can read and the editor link. On 409, reread and reapply your changes.',
      mapOutput: (data) => fitToolList(data, 'issues'),
    },
    catalog,
  );
  return [
    curatedTool(
      {
        name: 'get_automation',
        operation: 'GET /automations/{id}',
        title: 'Get an automation draft',
        hint: 'Set fields to metadata to omit the graph.',
      },
      catalog,
    ),
    draftTool(create, false),
    curatedTool(
      {
        name: 'update_automation',
        operation: 'PATCH /automations/{id}',
        title: 'Update an automation',
        hint: 'Providing settings replaces the whole settings object. The settings take effect on the next publication.',
        mapOutput: compactAutomationReceipt,
      },
      catalog,
    ),
    draftTool(save, true),
  ];
}
export const automationPublicationSpecs = [
  {
    name: 'publish_automation',
    operation: 'POST /automations/{id}/publish',
    title: 'Publish an automation',
    hint: 'Use validate_automation first and pass its draft_revision as expected_revision. Agent keys need permission for every draft effect and every effect in pinned versions that resume.',
  },
  {
    name: 'unpublish_automation',
    operation: 'POST /automations/{id}/unpublish',
    title: 'Stop an automation',
  },
] satisfies readonly CuratedSpec[];

export function simulationTool(catalog: Catalog): McpTool {
  const tool = curatedTool(
    {
      name: 'simulate_automation',
      operation: 'POST /automations/{id}/simulate',
      title: 'Simulate an automation',
      hint: 'Returns predicted positions and planned actions with times and a stopping reason. Protected filters need explicit branch_choices. No steps or sends are performed.',
    },
    catalog,
  );
  const schema = tool.definition.inputSchema;
  return {
    ...tool,
    definition: {
      ...tool.definition,
      inputSchema: {
        ...schema,
        properties: {
          ...(schema['properties'] as JsonObject),
          graph: z.toJSONSchema(compactGraphSchema) as JsonObject,
        },
      },
    },
  };
}
