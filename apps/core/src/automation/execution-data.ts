import {
  isAutomationJson,
  safeAutomationKey,
  type AutomationCondition,
  type AutomationJson,
  type AutomationOutputField,
  type AutomationValueSource,
  type FilterGroup,
  type Step,
} from '@amable/api-types';
import type { SecretBox } from '@amable/auth/security';
import { CrmCallError, crmCall, type EnginePorts } from './ports';
import type { EngineEvent } from './goals';
import type { TokenRow } from './store';

export type DataRecord = Record<string, AutomationJson>;
export class AutomationDataError extends Error {}

export function dataPath(
  value: AutomationJson | undefined,
  path: readonly string[],
): AutomationJson | undefined {
  for (const key of path) {
    if (
      !safeAutomationKey(key) ||
      value === null ||
      typeof value !== 'object' ||
      !Object.hasOwn(value, key)
    )
      return undefined;
    if (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(key)) return undefined;
    value = (value as DataRecord)[key];
  }
  return value;
}

function isDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function matchesType(value: AutomationJson, type: AutomationOutputField['type']): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'list':
      return Array.isArray(value);
    case 'date':
      return isDate(value);
    case 'text':
      return typeof value === 'string';
    default:
      return typeof value === type;
  }
}

export function checkedOutput(value: unknown, fields: AutomationOutputField[]): AutomationJson {
  if (!isAutomationJson(value)) throw new AutomationDataError('The step returned invalid JSON.');
  const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
  if (bytes > 65536) throw new AutomationDataError('The step output exceeds 64 KiB.');
  for (const field of fields) {
    const data = dataPath(value, field.path);
    if (data === undefined ? !field.optional : !matchesType(data, field.type))
      throw new AutomationDataError('The result does not match the declared outputs.');
  }
  return value;
}

/** Persist only declared paths. For arrays, keep their original indices. */
export function declaredOutput(
  value: AutomationJson,
  fields: AutomationOutputField[],
): AutomationJson | undefined {
  const paths = fields
    .map((field) => field.path)
    .filter((path) => dataPath(value, path) !== undefined);
  function project(current: AutomationJson, remaining: string[][]): AutomationJson {
    if (remaining.some((path) => path.length === 0)) return current;
    const children = new Map<string, string[][]>();
    for (const [key, ...rest] of remaining) {
      if (key === undefined) continue;
      const tails = children.get(key) ?? [];
      tails.push(rest);
      children.set(key, tails);
    }
    if (Array.isArray(current)) {
      const arr: AutomationJson[] = [];
      for (const [key, paths] of children) {
        const index = Number(key);
        while (arr.length < index) arr.push(null);
        arr[index] = project(current[index]!, paths);
      }
      return arr;
    }
    const result: DataRecord = {};
    for (const [key, paths] of children)
      result[key] = project((current as DataRecord)[key]!, paths);
    return result;
  }
  return paths.length ? project(value, paths) : undefined;
}

export function stepSources(step: Step): AutomationValueSource[] {
  return step.type === 'set_field' && step.value_from
    ? [step.value_from]
    : 'inputs' in step
      ? Object.values(step.inputs ?? {})
      : [];
}

export function sourceMappings(step: Step): Record<string, AutomationValueSource> {
  if (step.type === 'set_field' && step.value_from) return { value: step.value_from };
  return ('inputs' in step && step.inputs) || {};
}

export function hasExecutionData(step: Step): boolean {
  return (
    step.type === 'javascript' ||
    (step.type === 'http_request' && step.capture !== undefined) ||
    stepSources(step).length > 0
  );
}

/** All metadata comes from trusted event producers. Only documented primitive fields cross into a script. */
const triggerFields: Readonly<Record<string, readonly string[]>> = {
  'contact.tag_applied': ['tagId'],
  'contact.tag_removed': ['tagId'],
  'form.submitted': ['formId', 'submissionId'],
  'order.paid': ['orderId', 'orderNumber', 'productIds', 'totalMinor', 'amountMinor', 'currency'],
  'checkout.abandoned': ['checkoutId'],
  'contact.score_changed': ['from', 'to'],
  'automation.api_goal': ['callName'],
  'analytics.goal': ['siteId', 'goalName'],
  'appointment.booked': ['bookingId', 'eventTypeId'],
  'appointment.created': ['eventTypeId'],
  'opportunity.stage_changed': ['pipelineId', 'fromStageId', 'toStageId'],
  'app.event': ['appId', 'key'],
  'esign.request_completed': ['templateId'],
  'esign.request_declined': ['templateId'],
  'course.started': ['courseId'],
  'course.completed': ['courseId'],
  'course.lesson_completed': ['courseId', 'moduleId', 'lessonId'],
  'course.lesson_published': ['courseId', 'moduleId', 'lessonId', 'publishedAt'],
  'video.play': ['videoId'],
  'video.moment_reached': ['videoId', 'momentId'],
  'video.percent_reached': ['videoId', 'percent'],
  'video.completed': ['videoId'],
  'video.cta_clicked': ['videoId', 'ctaId'],
};
export function eventValues(event: EngineEvent): DataRecord {
  const values: DataRecord = { id: event.id, type: event.type, occurred_at: event.occurredAt };
  for (const key of triggerFields[event.type] ?? []) {
    const v = event.payload[key];
    if (
      (typeof v === 'string' && v.length <= 2048) ||
      (typeof v === 'number' && Number.isFinite(v))
    )
      values[key] = v;
    else if (
      key === 'productIds' &&
      Array.isArray(v) &&
      v.length <= 128 &&
      v.every((i) => typeof i === 'string' && i.length <= 128)
    )
      values[key] = v;
  }
  return values;
}

async function boxFor(ports: EnginePorts): Promise<SecretBox> {
  const box = await ports.secretBox?.();
  if (!box) throw new AutomationDataError('Encryption is unavailable for automation data.');
  return box;
}

export async function sealData(
  ports: EnginePorts,
  aad: string,
  data: DataRecord,
  maxBytes: number,
): Promise<string> {
  const serialized = JSON.stringify(data);
  if (new TextEncoder().encode(serialized).length > maxBytes)
    throw new AutomationDataError('Automation data exceeds its size limit.');
  return (await boxFor(ports)).encrypt(
    serialized,
    'automation-data:' + JSON.stringify([ports.tenantId, aad]),
  );
}
export async function readData(
  ports: EnginePorts,
  aad: string,
  sealed: string | null,
): Promise<DataRecord> {
  if (sealed === null) return {};
  const data: unknown = JSON.parse(
    await (
      await boxFor(ports)
    ).decrypt(sealed, 'automation-data:' + JSON.stringify([ports.tenantId, aad])),
  );
  if (
    !isAutomationJson(data, -3) ||
    data === null ||
    typeof data !== 'object' ||
    Array.isArray(data)
  )
    throw new AutomationDataError('Invalid encrypted automation data.');
  return data;
}

export async function selectedContactInputs(ports: EnginePorts, id: string, fields: string[]) {
  try {
    return await crmCall(ports.crm, 'automation.contactInputs', { id, fields });
  } catch (error) {
    if (error instanceof CrmCallError)
      throw new AutomationDataError('A mapped contact field is unavailable.');
    throw error;
  }
}

export async function resolveInputs(
  ports: EnginePorts,
  token: TokenRow,
  step: Step,
  results: DataRecord,
  now: number,
): Promise<DataRecord> {
  const mappings = sourceMappings(step);
  const fields = [
    ...new Set(Object.values(mappings).flatMap((s) => (s.type === 'contact' ? [s.field] : []))),
  ];
  const contact =
    fields.length === 0 ? {} : await selectedContactInputs(ports, token.contact_id, fields);
  const event = Object.values(mappings).some((s) => s.type === 'event')
    ? await readData(ports, 'event:' + token.contact_id, token.event_data)
    : {};
  const values: DataRecord = {};
  for (const [alias, source] of Object.entries(mappings)) {
    let v: unknown;
    switch (source.type) {
      case 'literal':
        v = source.value;
        break;
      case 'clock':
        v = new Date(now).toISOString();
        break;
      case 'contact':
        v = contact[source.field];
        break;
      case 'event':
        v = Object.hasOwn(event, source.field) ? event[source.field] : source.fallback;
        break;
      case 'output': {
        const val = dataPath(
          Object.hasOwn(results, source.step_id) ? results[source.step_id] : undefined,
          source.path,
        );
        v = val === undefined ? source.fallback : val;
        break;
      }
    }
    if (!isAutomationJson(v)) throw new AutomationDataError('A mapped input is unavailable.');
    values[alias] = v;
  }
  return values;
}

function comparable(value: unknown): number | undefined {
  return typeof value === 'number' ? value : isDate(value) ? Date.parse(value) : undefined;
}
function compareOutput(
  node: Extract<AutomationCondition, { type: 'output' }>,
  results: DataRecord,
): boolean {
  const left = dataPath(
    Object.hasOwn(results, node.step_id) ? results[node.step_id] : undefined,
    node.path,
  );
  const right = node.value;
  const empty =
    left === undefined ||
    left === null ||
    left === '' ||
    (Array.isArray(left) && left.length === 0);
  if (node.operator === 'is_empty') return empty;
  if (node.operator === 'is_not_empty') return !empty;
  if (left === undefined) return false;
  const includes =
    typeof left === 'string' && typeof right === 'string'
      ? left.includes(right)
      : Array.isArray(left) && !Array.isArray(right) && right !== undefined
        ? left.includes(right)
        : false;
  const a = comparable(left),
    b = comparable(right);
  switch (node.operator) {
    case 'equals':
      return left === right;
    case 'not_equals':
      return left !== right;
    case 'contains':
      return includes;
    case 'not_contains':
      return !includes;
    case 'starts_with':
      return typeof left === 'string' && typeof right === 'string' && left.startsWith(right);
    case 'ends_with':
      return typeof left === 'string' && typeof right === 'string' && left.endsWith(right);
    case 'gt':
      return a !== undefined && b !== undefined && a > b;
    case 'gte':
      return a !== undefined && b !== undefined && a >= b;
    case 'lt':
      return a !== undefined && b !== undefined && a < b;
    case 'lte':
      return a !== undefined && b !== undefined && a <= b;
    case 'between': {
      if (!Array.isArray(right) || right.length !== 2 || a === undefined) return false;
      const lo = comparable(right[0]),
        hi = comparable(right[1]);
      return lo !== undefined && hi !== undefined && a >= lo && a <= hi;
    }
    case 'in':
      return Array.isArray(right) && right.some((v) => v === left);
    case 'not_in':
      return Array.isArray(right) && right.every((v) => v !== left);
  }
}
type ConditionResult = boolean | 'not_evaluated';
export function matchAutomationCondition(
  condition: AutomationCondition,
  results: DataRecord,
  contact: (filter: FilterGroup) => Promise<boolean>,
): Promise<boolean>;
export function matchAutomationCondition(
  condition: AutomationCondition,
  results: DataRecord,
  contact: (filter: FilterGroup) => Promise<ConditionResult>,
  unknownOutputs: ReadonlySet<string>,
): Promise<ConditionResult>;
export async function matchAutomationCondition(
  condition: AutomationCondition,
  results: DataRecord,
  contact: (filter: FilterGroup) => Promise<ConditionResult>,
  unknownOutputs: ReadonlySet<string> = new Set(),
): Promise<ConditionResult> {
  if (condition.type === 'contact') return contact(condition.filter);
  if (condition.type === 'output')
    return unknownOutputs.has(condition.step_id)
      ? 'not_evaluated'
      : compareOutput(condition, results);
  let uncertain = false;
  for (const node of condition.conditions) {
    const value = await matchAutomationCondition(node, results, contact, unknownOutputs);
    if (value === 'not_evaluated') uncertain = true;
    else if (condition.op === 'and' && !value) return false;
    else if (condition.op === 'or' && value) return true;
  }
  return uncertain ? 'not_evaluated' : condition.op === 'and';
}
