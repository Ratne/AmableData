import type {
  Activity,
  AppConnectorConfig,
  ConnectorType,
  ContactSubmission,
  ContactSubmissionDetail,
  ContactSubmissionEntry,
  FormDelivery,
  FormSubmission,
} from '@amable/api-types';
import { displayValue, isFileList, type SubmissionValue } from '@amable/forms';
import type { Context } from 'hono';
import { callCrm, CrmHttpError } from '../../crm/api/core';
import type { CrmOpOutput } from '../../crm/ops';
import { maskValue } from '../../crm/custom-fields/validate';
import { CrmError, invalidMany } from '../../crm/errors';
import { toIso } from '../../crm/util';
import type { Env } from '../../env';
import { getTenant, type AppEnv } from '../../middleware';
import { appConnectorIssues } from '../connectors/app';
import { connectorOf } from '../connectors/registry';
import type { Connector } from '../connectors/types';
import { decryptSubmission, secretHint } from '../crypto';
import {
  parseWarnings,
  type ContactSubmissionDetailRow,
  type DeliveryRow,
  type SubmissionContent,
  type SubmissionRow,
} from '../submissions';

export type Ctx = Context<AppEnv>;

export const formsTag = ['Forms'];

export const submissionsTag = ['Form submissions'];

export const connectionsTag = ['Form connections'];

/** PATCH needs a step-up only when it replaces the connector secret or its config (target URL). */
export async function touchesConnectionSecrets(c: Context<AppEnv>): Promise<boolean> {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body !== 'object' || body === null || 'secret' in body || 'config' in body;
}

export function edgeOrigin(c: Ctx): string {
  return (c.env.EDGE_ORIGIN ?? 'http://localhost:8788').replace(/\/+$/, '');
}

function serializeDelivery(row: DeliveryRow): FormDelivery {
  return {
    id: row.id,
    connection_id: row.connection_id,
    connection_name: row.connection_name,
    connection_type: row.connection_type,
    status: row.status,
    attempts: row.attempts,
    status_code: row.status_code,
    request: row.request,
    response: row.response,
    updated_at: toIso(row.updated_at),
  };
}

/** Decrypts in the worker: the DO only ever holds the ciphertext. A failure becomes the submission error. */
async function openSubmission(
  c: Ctx,
  submission: { id: string; ciphertext: string; error: string | null },
): Promise<{
  values: Record<string, unknown>;
  tracking: Record<string, string>;
  error: string | null;
  ordinaryValueKeys?: SubmissionContent['ordinaryValueKeys'] | null;
}> {
  if (submission.ciphertext === '')
    return { values: {}, tracking: {}, error: submission.error, ordinaryValueKeys: null };
  try {
    const content = await decryptSubmission(
      c.get('services').secretBox,
      getTenant(c).tenant.id,
      submission.id,
      submission.ciphertext,
    );
    return {
      values: content.values,
      tracking: content.tracking,
      error: submission.error,
      ordinaryValueKeys: content.ordinaryValueKeys,
    };
  } catch {
    return {
      values: {},
      tracking: {},
      error: submission.error ?? 'submission could not be decrypted',
      ordinaryValueKeys: null,
    };
  }
}

type SubmissionFieldPolicy = CrmOpOutput<'forms.submissionFieldPolicy'>;

export function restrictSubmissionValues(c: Ctx): boolean {
  return c.get('mcpDispatch') === true && !getTenant(c).can('contacts:read_sensitive');
}

/** Activity snapshots do not carry the field policy of the submitted values. */
export function restrictFormActivityFields(c: Ctx, activities: Activity[]): Activity[] {
  return restrictSubmissionValues(c)
    ? activities.map((activity) =>
        activity.type === 'form.submitted' && Object.hasOwn(activity.data, 'fields')
          ? { ...activity, data: { ...activity.data, fields: {} } }
          : activity,
      )
    : activities;
}

export async function readSubmissionPolicy(
  c: Ctx,
  formId: string,
): Promise<SubmissionFieldPolicy | undefined> {
  return restrictSubmissionValues(c)
    ? callCrm(c, 'forms.submissionFieldPolicy', { formId })
    : undefined;
}

function visibleSubmissionKeys(
  policy: SubmissionFieldPolicy,
  createdAt: number,
  ordinaryValueKeys: SubmissionContent['ordinaryValueKeys'] | null,
): ReadonlySet<string> {
  if (policy === null || ordinaryValueKeys === null) return new Set();
  if (ordinaryValueKeys !== undefined) {
    const ordinaryAtAcceptance = new Set(ordinaryValueKeys);
    return new Set(policy.ordinary.filter((key) => ordinaryAtAcceptance.has(key)));
  }
  // Old ciphertext has no field policy. Use only definitions that predate the
  // submission with no recorded edit. Unknown fields are kept private.
  return new Set(
    Object.entries(policy.legacyOrdinary)
      .filter(([, since]) => Math.max(since, policy.formCreatedAt) < createdAt)
      .map(([key]) => key),
  );
}

function restrictFormSubmission(
  submission: FormSubmission,
  visible: ReadonlySet<string>,
): FormSubmission {
  return {
    ...submission,
    values: Object.fromEntries(
      Object.entries(submission.values).filter(([key]) => visible.has(key)),
    ),
    // Diagnostics are free-form and can quote submitted values.
    error: null,
    warnings: [],
    deliveries: submission.deliveries.map((delivery) => ({
      ...delivery,
      request: null,
      response: null,
    })),
  };
}

/** Reprocess replies and replays use the same policy for their stored submission. */
export async function restrictReprocessedSubmission(
  c: Ctx,
  submission: FormSubmission,
): Promise<FormSubmission> {
  const found = await callCrm(c, 'forms.getSubmission', {
    formId: submission.form_id,
    id: submission.id,
  }).catch((error: unknown) => {
    if (error instanceof CrmHttpError && error.shape.status === 404) return null;
    throw error;
  });
  const policy = await readSubmissionPolicy(c, submission.form_id);
  if (found === null || policy === undefined) return restrictFormSubmission(submission, new Set());
  const { values, ordinaryValueKeys } = await openSubmission(c, found.submission);
  const visible = visibleSubmissionKeys(policy, found.submission.created_at, ordinaryValueKeys);
  return restrictFormSubmission(
    submission,
    new Set([...visible].filter((key) => Object.hasOwn(values, key))),
  );
}

export async function serializeSubmission(
  c: Ctx,
  submission: SubmissionRow,
  deliveries: DeliveryRow[],
  policy: SubmissionFieldPolicy | undefined,
): Promise<FormSubmission> {
  const { values, tracking, error, ordinaryValueKeys } = await openSubmission(c, submission);
  const dto: FormSubmission = {
    id: submission.id,
    form_id: submission.form_id,
    status: submission.status,
    contact_id: submission.contact_id,
    contact_created: submission.contact_created === 1,
    error,
    warnings: parseWarnings(submission),
    attempts: submission.attempts,
    values,
    tracking,
    source: {
      utm_source: submission.utm_source,
      utm_medium: submission.utm_medium,
      utm_campaign: submission.utm_campaign,
      utm_term: submission.utm_term,
      utm_content: submission.utm_content,
      referrer: submission.referrer,
      page_url: submission.page_url,
      page_id: submission.page_id,
      country: submission.country,
      visitor_id: submission.visitor_id,
    },
    created_at: toIso(submission.created_at),
    processed_at: toIso(submission.processed_at),
    deliveries: deliveries.map(serializeDelivery),
  };
  return policy === undefined
    ? dto
    : restrictFormSubmission(
        dto,
        visibleSubmissionKeys(policy, submission.created_at, ordinaryValueKeys),
      );
}

/** The contact routes are read through the forms permissions; the contact itself must be readable too. */
export function requireContactsRead(c: Ctx): void {
  if (!getTenant(c).can('contacts:read'))
    throw new CrmError('forbidden', 'contacts:read is required');
}

export function serializeContactSubmission(
  row: ContactSubmissionDetailRow['meta'],
): ContactSubmission {
  return {
    id: row.id,
    form_id: row.form_id,
    form_name: row.form_name ?? row.form_id,
    form_deleted: row.form_name === null || row.form_deleted_at !== null,
    status: row.status,
    contact_created: row.contact_created === 1,
    page_url: row.page_url,
    page_id: row.page_id,
    page_title: row.page_title,
    created_at: toIso(row.created_at),
    processed_at: toIso(row.processed_at),
  };
}

function isSubmissionValue(value: unknown): value is SubmissionValue {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    (Array.isArray(value) && value.every((v) => typeof v === 'string')) ||
    isFileList(value)
  );
}

/** Decrypts in the worker and masks the sensitive values for callers without `contacts:read_sensitive`. */
export async function serializeContactSubmissionDetail(
  c: Ctx,
  found: ContactSubmissionDetailRow,
): Promise<ContactSubmissionDetail> {
  const { submission, fields } = found;
  const { values, tracking, error, ordinaryValueKeys } = await openSubmission(c, submission);
  const policy = await readSubmissionPolicy(c, submission.form_id);
  const visible =
    policy === undefined
      ? undefined
      : visibleSubmissionKeys(policy, submission.created_at, ordinaryValueKeys);
  const mask = !getTenant(c).can('contacts:read_sensitive');
  const sensitive = new Set(found.sensitiveKeys);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const keys = [
    ...fields.map((f) => f.key).filter((key) => key in values),
    ...Object.keys(values).filter((key) => !byKey.has(key)),
  ];
  const entries: ContactSubmissionEntry[] = [];
  for (const key of keys) {
    const value = values[key];
    if (!isSubmissionValue(value)) continue;
    const field = byKey.get(key);
    const masked = visible === undefined ? mask && sensitive.has(key) : !visible.has(key);
    entries.push({
      key,
      label: field?.label || key,
      value: masked
        ? visible === undefined
          ? (maskValue(isFileList(value) ? displayValue(field, value) : value) ?? '')
          : ''
        : typeof value === 'boolean'
          ? value
          : displayValue(field, value),
      masked,
    });
  }
  return {
    ...serializeContactSubmission(found.meta),
    error: visible === undefined ? error : null,
    warnings: visible === undefined ? parseWarnings(submission) : [],
    entries,
    tracking,
    source: {
      utm_source: submission.utm_source,
      utm_medium: submission.utm_medium,
      utm_campaign: submission.utm_campaign,
      utm_term: submission.utm_term,
      utm_content: submission.utm_content,
      referrer: submission.referrer,
      page_url: submission.page_url,
      page_id: submission.page_id,
      country: submission.country,
      visitor_id: submission.visitor_id,
    },
  };
}

export async function configIssues(
  env: Env,
  tenantId: string,
  type: ConnectorType,
  raw: unknown,
): Promise<Record<string, unknown>> {
  const connector = connectorOf(type);
  if (connector === null) throw new CrmError('bad_request', `unknown connector ${type}`);
  const parsed = connector.parseConfig(raw);
  if (!parsed.success) {
    throw invalidMany(parsed.issues.map((i) => ({ path: `config.${i.path}`, message: i.message })));
  }
  if (type === 'app') {
    const issues = await appConnectorIssues(env, tenantId, parsed.data as AppConnectorConfig);
    if (issues.length > 0) throw invalidMany(issues);
  }
  return parsed.data as Record<string, unknown>;
}

export function checkedSecretHint(connector: Connector<unknown> | null, secret: string): string {
  const checked = connector?.checkSecret?.(secret);
  if (checked === undefined) return secretHint(secret);
  if (!checked.ok)
    throw new CrmError('validation_failed', checked.message, [
      { path: 'secret', message: checked.message },
    ]);
  return checked.hint;
}
