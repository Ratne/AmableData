import { z } from 'zod';
import { idSchema } from '../crm/common';
import { isAutomationJson, safeAutomationKey } from './data';
import { javascriptStepSchema } from './graph';
import { libraryRefSchema, runtimeFixtureSchema } from './runtime-policy';

const jsonValue = z.unknown().refine((value): boolean => isAutomationJson(value));
export const runtimePreviewSchema = z.strictObject({
  step: javascriptStepSchema,
  inputData: z
    .record(z.string().max(64).refine(safeAutomationKey), jsonValue)
    .refine((data) => Object.keys(data).length <= 64),
  now: z.iso.datetime({ offset: true }).optional(),
  contact_id: idSchema.optional(),
  fixtures: z.array(runtimeFixtureSchema).max(5).optional(),
});
export const runtimePreviewResultSchema = z.object({
  output: jsonValue,
  logs: z.array(z.string()),
  requests: z.int(),
  elapsed_ms: z.int(),
});
export const runtimeLibraryToggleSchema = libraryRefSchema.extend({ enabled: z.boolean() });
export const runtimeRestoreReviewSchema = z.strictObject({ tag: z.string().min(1).max(128) });
export const runtimePageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type RuntimePreviewInput = z.infer<typeof runtimePreviewSchema>;
