import { z } from 'zod';

export const destinationMethodSchema = z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const libraryNameSchema = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
export const libraryVersionSchema = z
  .string()
  .max(80)
  .regex(
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
  );
export const libraryRefSchema = z.strictObject({
  name: libraryNameSchema,
  version: libraryVersionSchema,
});
export const destinationFields = {
  label: z.string().trim().min(1).max(100),
  url: z.url().max(2048),
  methods: z.array(destinationMethodSchema).min(1).max(6),
  query_keys: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,62}$/)).max(25),
  retry_window_s: z.int().min(0).max(86400),
  timeout_ms: z.int().min(500).max(15000),
  requests_per_minute: z.int().min(1).max(1000),
  enabled: z.boolean(),
};
export const destinationWriteSchema = z.strictObject({
  ...destinationFields,
  credential: z
    .strictObject({
      header: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/),
      value: z
        .string()
        .min(1)
        .max(2048)
        .regex(/^[\x20-\x7e]+$/),
    })
    .nullable()
    .optional(),
  expected_revision: z.int().nonnegative(),
});
export const destinationInfoSchema = z.strictObject({
  ...destinationFields,
  id: z.string(),
  credential_header: z.string().nullable(),
  revision: z.int(),
});
export const libraryInfoSchema = libraryRefSchema.extend({
  state: z.enum(['building', 'ready', 'failed', 'revoked']),
  digest: z.string().nullable(),
  bytes: z.int().nullable(),
  license: z.string().nullable(),
  last_error: z.string().nullable(),
});
export const runtimeSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  enforce_http: z.boolean(),
  daily_limit: z.int().min(1).max(100000),
  available: z.boolean(),
  builder_available: z.boolean(),
  generation: z.int(),
});
export const runtimeSettingsPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  enforce_http: z.literal(true).optional(),
  daily_limit: z.int().min(1).max(100000).optional(),
  expected_generation: z.int().positive(),
});
export const runtimeCatalogSchema = z.strictObject({
  settings: runtimeSettingsSchema,
  destinations: z.array(destinationInfoSchema),
  libraries: z.array(libraryInfoSchema),
});
export type AutomationDestinationWrite = z.infer<typeof destinationWriteSchema>;
export type AutomationDestinationInfo = z.infer<typeof destinationInfoSchema>;
export type AutomationLibraryInfo = z.infer<typeof libraryInfoSchema>;
export type AutomationRuntimeSettings = z.infer<typeof runtimeSettingsSchema>;
export type AutomationRuntimeCatalog = z.infer<typeof runtimeCatalogSchema>;

export const runtimeInventoryItemSchema = z.object({
  automation_id: z.string(),
  automation_name: z.string(),
  version_id: z.string().nullable(),
  step_id: z.string(),
  endpoint: z.string(),
  method: z.string(),
  query_keys: z.array(z.string()),
  header_names: z.array(z.string()),
  approved: z.boolean(),
  legacy: z.boolean(),
});
export const runtimeInventoryPageSchema = z.object({
  items: z.array(runtimeInventoryItemSchema),
  total: z.int(),
  page: z.int(),
});
export const runtimeHoldSchema = z.object({
  execution_key: z.string(),
  idempotency_key: z.string(),
  ordinal: z.int(),
  destination_id: z.string().nullable(),
  step_id: z.string(),
  automation_id: z.string(),
  enrollment_id: z.string(),
  started_at: z.number(),
  state: z.string(),
});
export const runtimeHoldsPageSchema = z.object({
  items: z.array(runtimeHoldSchema),
  total: z.int(),
  page: z.int(),
  restore_review: z.string().nullable(),
});
export const runtimeReconcileSchema = z.strictObject({
  execution_key: z.string().max(150),
  ordinal: z.int().min(0).max(4),
  outcome: z.enum(['confirmed', 'not_sent', 'cancel_position']),
  status: z.int().min(100).max(599).optional(),
  body: z.string().max(65536).optional(),
});
export const runtimeAdoptSchema = z.strictObject({
  destination_id: z.string(),
  version_id: z.string(),
  step_id: z.string(),
  header: z.string().max(64),
  expected_revision: z.int().positive(),
});
export const runtimeFixtureSchema = z.strictObject({
  url: z.url().max(2048),
  method: destinationMethodSchema,
  status: z.int().min(100).max(599),
  body: z.string().max(65536),
  content_type: z
    .string()
    .max(255)
    .regex(/^[\x20-\x7e]+$/)
    .optional(),
});
export type AutomationHttpFixture = z.infer<typeof runtimeFixtureSchema>;
