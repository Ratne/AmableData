import type { AutomationEffect, AutomationGraph, StepType } from '@amable/api-types';
import { CrmError, type ErrorDetail } from '../crm/errors';
import type { AgentPolicy } from '../mcp/policy';

const effects = {
  delay: ['internal', 'Wait for a duration'],
  wait_until: ['internal', 'Wait until a calendar time'],
  field_timer: ['internal', 'Wait relative to a contact date'],
  send_email: ['outbound', 'Queue an email for the contact'],
  apply_tag: ['outbound', 'Apply contact tags and emit CRM events'],
  remove_tag: ['outbound', 'Remove contact tags and emit CRM events'],
  add_note: ['outbound', 'Add a contact note and emit a CRM event'],
  create_task: ['outbound', 'Create a CRM task and emit a CRM event'],
  create_appointment: ['outbound', 'Create a CRM appointment and emit a CRM event'],
  set_field: ['outbound', 'Update a contact field and emit CRM events'],
  assign_owner: ['outbound', 'Assign a contact owner and emit CRM events'],
  create_opportunity: ['outbound', 'Create an opportunity and emit a CRM event'],
  start_sales: ['outbound', 'Create or assign a sales opportunity and follow-up task'],
  move_opportunity_stage: ['outbound', 'Move an open opportunity and emit CRM events'],
  create_order: ['irreversible', 'Create a commerce order'],
  cancel_subscription: ['money', 'Cancel matching subscriptions'],
  javascript: ['admin', 'Run JavaScript with approved automation resources'],
  http_request: ['admin', 'Send data to an external HTTP endpoint'],
  app_action: ['admin', 'Invoke an installed app action'],
  add_to_sequence: ['outbound', 'Enter a sequence in a published automation'],
  remove_from_sequence: ['internal', 'Remove the contact from an automation or sequence'],
  send_signature_request: ['outbound', 'Send a signature request'],
  end: ['internal', 'End the enrollment'],
} as const satisfies Record<StepType, readonly [AutomationEffect['kind'], string]>;

export function automationStepEffect(type: StepType): AutomationEffect['kind'] {
  return effects[type][0];
}

export function automationEffects(graph: AutomationGraph): AutomationEffect[] {
  return graph.nodes.flatMap((node) =>
    node.type === 'sequence'
      ? node.steps.map((step) => {
          const [kind, summary] = effects[step.type];
          return { kind, summary, node_id: node.id, step_id: step.id, step_type: step.type };
        })
      : [],
  );
}

export type PublishPolicy = NonNullable<AgentPolicy>;
type PublishClass = keyof PublishPolicy;

// Bound the refusal so that an oversize draft still returns actionable MCP JSON.
const MAX_DENIED_EFFECT_DETAILS = 100;

export function requirePublishEffects(
  policy: PublishPolicy,
  versions: Iterable<{ path: string; effects: readonly AutomationEffect[] }>,
): void {
  const reason = (kind: PublishClass) =>
    `${kind} ${policy[kind] === 'confirm' ? 'requires confirmation' : 'is disabled'}`;
  if (policy.publish !== 'allow') throw new CrmError('forbidden', reason('publish'));

  const missing = new Set<PublishClass>();
  const details: ErrorDetail[] = [];
  let blocked = 0;
  for (const version of versions) {
    for (const effect of version.effects) {
      if (effect.kind === 'internal') continue;
      // The more specific class is required as well as outbound for externally visible steps.
      const required: PublishClass[] =
        effect.kind === 'outbound' ? ['outbound'] : [effect.kind, 'outbound'];
      const denied = required.filter((kind) => policy[kind] !== 'allow');
      if (denied.length === 0) continue;
      blocked += 1;
      for (const kind of denied) missing.add(kind);
      if (details.length < MAX_DENIED_EFFECT_DETAILS) {
        details.push({
          path: `${version.path}.${effect.node_id}.${effect.step_id}`,
          message: `${effect.step_type}: ${denied.map(reason).join(', ')}`,
        });
      }
    }
  }
  if (blocked === 0) return;
  const omitted =
    blocked > details.length ? ` Showing ${details.length} of ${blocked} blocked steps.` : '';
  throw new CrmError(
    'forbidden',
    `Publication blocked: ${[...missing].map(reason).join(', ')}.${omitted}`,
    details,
  );
}
