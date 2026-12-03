import type { AutomationEffect, AutomationGraph, StepType } from '@amable/api-types';

const effects = {
  delay: ['internal', 'Wait for a duration'],
  wait_until: ['internal', 'Wait until a calendar time'],
  field_timer: ['internal', 'Wait relative to a contact date'],
  send_email: ['outbound', 'Queue an email for the contact'],
  apply_tag: ['internal', 'Apply contact tags'],
  remove_tag: ['internal', 'Remove contact tags'],
  add_note: ['internal', 'Add a contact note'],
  create_task: ['internal', 'Create a CRM task'],
  create_appointment: ['internal', 'Create a CRM appointment'],
  set_field: ['internal', 'Update a contact field'],
  assign_owner: ['internal', 'Assign a contact owner'],
  create_opportunity: ['internal', 'Create an opportunity'],
  move_opportunity_stage: ['internal', 'Move an open opportunity'],
  create_order: ['irreversible', 'Create a commerce order'],
  cancel_subscription: ['money', 'Cancel matching subscriptions'],
  http_request: ['admin', 'Send data to an external HTTP endpoint'],
  app_action: ['admin', 'Invoke an installed app action'],
  add_to_sequence: ['internal', 'Enter a sequence in a published automation'],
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
