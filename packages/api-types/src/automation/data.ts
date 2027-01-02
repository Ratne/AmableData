import { z } from 'zod';
import { libraryRefSchema } from './runtime-policy';
import { idSchema } from '../crm/common';
import {
  conditionValueSchema,
  fieldOperatorSchema,
  filterGroupSchema,
  type FilterGroup,
} from '../crm/search';

export type AutomationJson =
  null | boolean | number | string | AutomationJson[] | { [key: string]: AutomationJson };

// This shared schema package also runs in environments without the DOM type library.
export function withinAutomationByteLimit(value: string, limit: number): boolean {
  if (value.length > limit) return false;
  let bytes = 0;
  for (const character of value) {
    const point = character.codePointAt(0)!;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > limit) return false;
  }
  return true;
}

const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);
export function safeAutomationKey(key: string): boolean {
  return key.length > 0 && key.length <= 128 && !unsafeKeys.has(key);
}

/** Bound nesting before traversing arbitrary data passed between the engine and a script. */
export function isAutomationJson(value: unknown, depth = 0): value is AutomationJson {
  if (depth > 16) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isAutomationJson(item, depth + 1));
  if (typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.entries(value).every(
      ([key, item]) => safeAutomationKey(key) && isAutomationJson(item, depth + 1),
    )
  );
}

export const automationJsonSchema = z
  .union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(z.unknown()),
    z.record(z.string(), z.unknown()),
  ])
  .refine(isAutomationJson);
export const automationPathSchema = z
  .array(z.string().min(1).max(128).refine(safeAutomationKey))
  .max(12);
const stepIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/)
  .refine(safeAutomationKey);
export const AUTOMATION_CONTACT_FIELDS = [
  'id',
  'given_name',
  'family_name',
  'preferred_name',
  'email',
  'phone',
  'job_title',
  'time_zone',
  'preferred_locale',
  'owner_id',
  'company_id',
  'source_type',
  'lead_source_id',
  'birthday',
  'anniversary',
  'score_value',
  'marketable_status',
  'tag_ids',
  'created_at',
  'updated_at',
] as const;
export const AUTOMATION_EVENT_FIELDS = [
  'id',
  'type',
  'occurred_at',
  'tagId',
  'formId',
  'submissionId',
  'orderId',
  'orderNumber',
  /** `order.paid`: texts read from the order when the event starts an automation. */
  'orderItems',
  'orderAnswers',
  'orderParticipants',
  'productIds',
  'totalMinor',
  'amountMinor',
  'currency',
  'checkoutId',
  'bookingId',
  'eventTypeId',
  'from',
  'to',
  'callName',
  'goalName',
  'siteId',
  'pipelineId',
  'fromStageId',
  'toStageId',
  'appId',
  'key',
  'templateId',
  'courseId',
  'moduleId',
  'lessonId',
  'publishedAt',
  'videoId',
  'percent',
  'momentId',
  'ctaId',
  /** `video.*`: read from the video when the event starts an automation. */
  'embedId',
  'videoName',
  'momentName',
  'ctaLabel',
  'second',
] as const;
export const automationContactFieldSchema = z.union([
  z.enum(AUTOMATION_CONTACT_FIELDS),
  z
    .string()
    .regex(/^custom\.[a-z][a-z0-9_]{0,62}$/)
    .refine((v) => safeAutomationKey(v.slice(7))),
]);
const outputReference = { step_id: stepIdSchema, path: automationPathSchema };
export const automationValueSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('literal'), value: automationJsonSchema }),
  z.strictObject({ type: z.literal('contact'), field: automationContactFieldSchema }),
  z.strictObject({
    type: z.literal('event'),
    field: z.enum(AUTOMATION_EVENT_FIELDS),
    fallback: automationJsonSchema.optional(),
  }),
  z.strictObject({ type: z.literal('clock') }),
  z.strictObject({
    type: z.literal('output'),
    ...outputReference,
    fallback: automationJsonSchema.optional(),
  }),
]);
export type AutomationValueSource = z.infer<typeof automationValueSourceSchema>;
export const automationInputsSchema = z
  .record(
    z
      .string()
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
      .refine(safeAutomationKey),
    automationValueSourceSchema,
  )
  .refine(
    (v) => Object.keys(v).length <= 64 && withinAutomationByteLimit(JSON.stringify(v), 131072),
  );
export const automationOutputFieldSchema = z.strictObject({
  path: automationPathSchema,
  type: z.enum(['text', 'number', 'boolean', 'object', 'list', 'date', 'null']),
  optional: z.boolean().optional(),
});
export type AutomationOutputField = z.infer<typeof automationOutputFieldSchema>;
export const automationOutputsSchema = z.array(automationOutputFieldSchema).max(128);
export const javascriptStepFields = {
  code: z
    .string()
    .min(1)
    .max(65_536)
    .refine((s) => withinAutomationByteLimit(s, 65_536)),
  inputs: automationInputsSchema,
  outputs: automationOutputsSchema,
  libraries: z.array(libraryRefSchema).max(16).optional(),
  destination_ids: z.array(idSchema).max(32).optional(),
};

const contactTest = z.strictObject({ type: z.literal('contact'), filter: filterGroupSchema });
const outputTest = z.strictObject({
  type: z.literal('output'),
  ...outputReference,
  operator: fieldOperatorSchema,
  value: conditionValueSchema.optional(),
});
const leaf = z.discriminatedUnion('type', [contactTest, outputTest]);
const group = <T extends z.ZodType>(children: T) =>
  z.strictObject({
    type: z.literal('group'),
    op: z.enum(['and', 'or']),
    conditions: z.array(children).min(1).max(32),
  });
const group3 = group(leaf);
const group2 = group(z.discriminatedUnion('type', [contactTest, outputTest, group3]));
export const automationConditionSchema = z.discriminatedUnion('type', [
  contactTest,
  outputTest,
  group(z.discriminatedUnion('type', [contactTest, outputTest, group2])),
]);
export type AutomationCondition = z.infer<typeof automationConditionSchema>;

export function conditionContactFilters(condition: AutomationCondition): FilterGroup[] {
  if (condition.type === 'group') return condition.conditions.flatMap(conditionContactFilters);
  return condition.type === 'contact' ? [condition.filter] : [];
}
