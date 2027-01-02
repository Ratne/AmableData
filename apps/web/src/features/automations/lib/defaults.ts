import type {
  GoalTrigger,
  AutomationValueSource,
  GoalTriggerType,
  GraphNode,
  Step,
  StepOf,
  StepType,
} from '@amable/api-types';
import { uniqueId } from './ids';

/**
 * Starting values for new canvas items. Required lists start empty: the local
 * check flags them inline until the user picks something.
 */

export const GOAL_TYPES: readonly GoalTriggerType[] = [
  'tag_applied',
  'tag_removed',
  'contact_created',
  'form_submitted',
  'product_purchased',
  'order_paid',
  'checkout_abandoned',
  'email_opened',
  'email_clicked',
  'lead_score',
  'api',
  'web_goal',
  'appointment_booked',
  'opportunity_stage_changed',
  'date_anniversary',
  'app_event',
  'document_completed',
  'document_declined',
  'course_started',
  'lesson_completed',
  'course_completed',
  'lesson_published',
  'video_played',
  'video_moment_reached',
  'video_percent_reached',
  'video_completed',
  'video_cta_clicked',
];

export function defaultTrigger(type: GoalTriggerType): GoalTrigger {
  switch (type) {
    case 'tag_applied':
    case 'tag_removed':
      return { type, tag_ids: [] };
    case 'contact_created':
      return { type };
    case 'form_submitted':
      return { type };
    case 'product_purchased':
      return { type };
    case 'order_paid':
      return { type };
    case 'checkout_abandoned':
      return { type };
    case 'email_opened':
      return { type };
    case 'email_clicked':
      return { type };
    case 'lead_score':
      return { type, threshold: 50, direction: 'reaches' };
    case 'api':
      return { type, call_name: 'my.goal' };
    case 'web_goal':
      return { type, goal_name: '' };
    case 'appointment_booked':
      return { type };
    case 'opportunity_stage_changed':
      return { type };
    case 'date_anniversary':
      return { type, field: 'birthday', offset_days: 0, time: '09:00' };
    case 'app_event':
      return { type, app_id: '', key: '' };
    case 'document_completed':
    case 'document_declined':
    case 'course_started':
    case 'lesson_completed':
    case 'course_completed':
    case 'lesson_published':
    case 'video_played':
    case 'video_moment_reached':
    case 'video_completed':
    case 'video_cta_clicked':
      return { type };
    case 'video_percent_reached':
      return { type, percent: 50 };
  }
}

/** Step palette, grouped as in the sequence editor. */
export const STEP_GROUPS: ReadonlyArray<{
  id: 'timers' | 'messages' | 'crm' | 'commerce' | 'flow';
  types: readonly StepType[];
}> = [
  { id: 'timers', types: ['delay', 'wait_until', 'field_timer'] },
  { id: 'messages', types: ['send_email', 'send_signature_request', 'http_request', 'app_action'] },
  {
    id: 'crm',
    types: [
      'apply_tag',
      'remove_tag',
      'add_note',
      'create_task',
      'create_appointment',
      'set_field',
      'assign_owner',
      'create_opportunity',
      'start_sales',
      'move_opportunity_stage',
    ],
  },
  { id: 'commerce', types: ['create_order', 'cancel_subscription'] },
  { id: 'flow', types: ['javascript', 'add_to_sequence', 'remove_from_sequence', 'end'] },
];

const EMPTY_DOC = { type: 'doc' as const, content: [{ type: 'paragraph' }] };

function tomorrow(): string {
  const date = new Date(Date.now() + 86_400_000);
  return date.toISOString().slice(0, 10);
}

/** The step with a template to choose: the subject and text written in the step stay behind. */
export function emailFromTemplate(step: StepOf<'send_email'>): StepOf<'send_email'> {
  const { subject: _s, preheader: _p, body: _b, ...rest } = step;
  return { ...rest, template_id: '' };
}

export function defaultStep(type: StepType, id: string): Step {
  switch (type) {
    case 'javascript':
      return {
        id,
        type,
        inputs: {},
        code: 'const { hour } = time.now("Europe/Rome");\nreturn { hour, open: hour >= 9 && hour < 18 };',
        outputs: [
          { path: ['hour'], type: 'number' },
          { path: ['open'], type: 'boolean' },
        ],
      };
    case 'delay':
      return { id, type, duration: { amount: 1, unit: 'days' } };
    case 'wait_until':
      return { id, type, date: tomorrow(), time: '09:00' };
    case 'field_timer':
      return { id, type, field: 'birthday', time: '09:00', yearly: true };
    case 'send_email':
      return { id, type, body: EMPTY_DOC };
    case 'apply_tag':
    case 'remove_tag':
      return { id, type, tag_ids: [] };
    case 'add_note':
      return { id, type, body: EMPTY_DOC };
    case 'create_task':
      return {
        id,
        type,
        title: 'Follow up',
        due_in: { amount: 1, unit: 'days' },
        assign_to: 'contact_owner',
      };
    case 'create_appointment':
      return {
        id,
        type,
        title: 'Call',
        start_in: { amount: 1, unit: 'days' },
        duration_minutes: 30,
      };
    case 'set_field':
      return { id, type, field: 'score_value', value: 10, mode: 'increment' };
    case 'assign_owner':
      return { id, type, user_ids: [], strategy: 'round_robin' };
    case 'create_opportunity':
      return { id, type, title: 'New deal' };
    case 'start_sales':
      return {
        id,
        type,
        title: 'New sales lead',
        interest_key: 'default',
        first_task_title: 'Prima telefonata',
        due_in: { amount: 1, unit: 'hours' },
      };
    case 'move_opportunity_stage':
      return { id, type, pipeline_id: '', stage_id: '', if_missing: 'skip' };
    case 'create_order':
      return { id, type, items: [] };
    case 'cancel_subscription':
      return { id, type, at_period_end: true };
    case 'http_request':
      return { id, type, method: 'POST', url: 'https://example.com/webhook', payload: 'contact' };
    case 'app_action':
      return { id, type, app_id: '', action_key: '', input: {} };
    case 'add_to_sequence':
      return { id, type, automation_id: '', node_id: '' };
    case 'remove_from_sequence':
      return { id, type, automation_id: '' };
    case 'send_signature_request':
      return { id, type, template_id: '' };
    case 'end':
      return { id, type };
  }
}

export type PaletteItem =
  | { kind: 'goal'; trigger: GoalTriggerType }
  | { kind: 'sequence' }
  | { kind: 'decision' }
  | { kind: 'note' };

/** A new graph node for a palette item at a canvas position. */
export function createNode(
  item: PaletteItem,
  position: { x: number; y: number },
  taken: ReadonlySet<string>,
): GraphNode {
  const at = { x: Math.round(position.x), y: Math.round(position.y) };
  switch (item.kind) {
    case 'goal':
      return {
        id: uniqueId('goal', taken),
        type: 'goal',
        position: at,
        triggers: [defaultTrigger(item.trigger)],
      };
    case 'sequence':
      return { id: uniqueId('seq', taken), type: 'sequence', position: at, steps: [] };
    case 'decision': {
      const ids = new Set(taken);
      const id = uniqueId('dec', ids);
      ids.add(id);
      return {
        id,
        type: 'decision',
        position: at,
        branches: [
          {
            id: uniqueId('b', ids),
            label: 'Yes',
            filter: { type: 'group', op: 'and', conditions: [] },
          },
        ],
      };
    }
    case 'note':
      return {
        id: uniqueId('note', taken),
        type: 'note',
        position: at,
        text: '',
        width: 220,
        height: 120,
      };
  }
}

/** Copy of a node with fresh ids (node, steps, branches), offset on the canvas. */
export function duplicateNode(node: GraphNode, taken: ReadonlySet<string>): GraphNode {
  const ids = new Set(taken);
  const fresh = (prefix: string): string => {
    const id = uniqueId(prefix, ids);
    ids.add(id);
    return id;
  };
  const position = { x: node.position.x + 40, y: node.position.y + 40 };
  switch (node.type) {
    case 'goal':
      return { ...node, id: fresh('goal'), position };
    case 'sequence': {
      const stepIds = new Map(node.steps.map((step) => [step.id, fresh('st')]));
      const remap = (source: AutomationValueSource): AutomationValueSource =>
        source.type === 'output'
          ? { ...source, step_id: stepIds.get(source.step_id) ?? source.step_id }
          : source;
      return {
        ...node,
        id: fresh('seq'),
        position,
        steps: node.steps.map((step) => ({
          ...step,
          id: stepIds.get(step.id)!,
          ...('inputs' in step && step.inputs
            ? {
                inputs: Object.fromEntries(
                  Object.entries(step.inputs).map(([name, value]) => [name, remap(value)]),
                ),
              }
            : {}),
          ...(step.type === 'set_field' && step.value_from
            ? { value_from: remap(step.value_from) }
            : {}),
        })),
      };
    }
    case 'decision':
      return {
        ...node,
        id: fresh('dec'),
        position,
        branches: node.branches.map((branch) => ({ ...branch, id: fresh('b') })),
      };
    case 'note':
      return { ...node, id: fresh('note'), position };
  }
}
