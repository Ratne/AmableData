import { hostMatches } from '@amable/api-types';
import { sanitizeHtml } from '@amable/auth/security';
import {
  submitPayloadSchema,
  TRACKING_PARAMS,
  validateSubmission,
  type FormDefinition,
  type FormsGatewayOps,
  type PublicFormConfig,
  type SubmitResult,
} from '@amable/forms';
import { ulid } from 'ulid';
import { z } from 'zod';
import { addressLookupAvailable, suggestAddresses } from '../crm/api/address-lookup';
import { GatewayError, type GatewayContext, type GatewayHandlers, type GatewayRawHandlers } from '../public/context';
import { blockingValidationErrors } from './app-validation';
import { encryptSubmission } from './crypto';
import { enqueueSubmission } from './queue';
import { formsRuntime, type FormsRuntime } from './runtime';

const formRefSchema = z.strictObject({ formId: z.string().min(1).max(64) });
const submitInputSchema = z.strictObject({ formId: z.string().min(1).max(64), payload: z.unknown() });
const addressInputSchema = z.strictObject({
  formId: z.string().min(1).max(64),
  q: z.string().trim().min(3).max(200),
  country: z
    .string()
    .regex(/^([A-Za-z]{2})?$/)
    .default(''),
  lang: z.string().max(16).default(''),
});

const SUBMIT_RATE = { name: 'forms:submit:ip', limit: 30, windowMs: 10 * 60_000 } as const;
const ADDRESS_RATE = { name: 'forms:address:ip', limit: 60, windowMs: 5 * 60_000 } as const;

type Output<K extends keyof FormsGatewayOps> = FormsGatewayOps[K]['output'];

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new GatewayError(
      422,
      'validation_failed',
      'invalid input',
      result.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    );
  }
  return result.data;
}

/** The form requires Turnstile and the installation verifies it. */
function turnstileRequired(definition: FormDefinition, runtime: FormsRuntime): boolean {
  return definition.settings.turnstile_enabled && runtime.turnstile.enabled;
}

/** The form has a street field that can be autocompleted. */
function wantsAddressLookup(definition: FormDefinition): boolean {
  return definition.fields.some((field) => field.map_to === 'address.line1');
}

/** ISO-2 country of the request (edge geolocation), null when absent or unusable. */
function visitorCountry(ctx: GatewayContext): string | null {
  const country = ctx.client.country?.toUpperCase() ?? '';
  return /^[A-Z]{2}$/.test(country) ? country : null;
}

async function publicConfig(
  ctx: GatewayContext,
  form: { id: string; name: string; definition: FormDefinition },
  runtime: FormsRuntime,
): Promise<PublicFormConfig> {
  const { allowed_domains: _allowed, ...settings } = form.definition.settings;
  void _allowed;
  return {
    id: form.id,
    name: form.name,
    tenant: ctx.tenant.slug,
    fields: form.definition.fields.map((field) =>
      field.kind === 'html' ? { ...field, html: sanitizeHtml(field.html) } : field,
    ),
    settings,
    style: form.definition.style,
    turnstile_site_key: turnstileRequired(form.definition, runtime) ? runtime.turnstileSiteKey : null,
    visitor_country: visitorCountry(ctx),
    address_lookup: wantsAddressLookup(form.definition)
      ? await addressLookupAvailable(ctx.env, ctx.tenant.id)
      : false,
  };
}

function hostOf(url: string | null | undefined): string | null {
  if (url === null || url === undefined || url === '') return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Allowed-domain check on the host page; the hosted page of the form itself is always allowed. */
function domainAllowed(
  allowed: readonly string[],
  pageUrl: string,
  referer: string | null,
  hostedPath: string,
): boolean {
  if (allowed.length === 0) return true;
  const source = pageUrl !== '' ? pageUrl : (referer ?? '');
  try {
    if (new URL(source).pathname.startsWith(hostedPath)) return true;
  } catch {
    return false;
  }
  const host = hostOf(source);
  if (host === null) return false;
  return allowed.some((domain) => hostMatches(domain, host));
}

async function loadPublic(ctx: GatewayContext, formId: string, includeSubmissionPolicy = false) {
  return ctx.crm('forms.public', { id: formId, includeSubmissionPolicy });
}

async function config(ctx: GatewayContext, input: unknown): Promise<Output<'forms.config'>> {
  const { formId } = parse(formRefSchema, input);
  const form = await loadPublic(ctx, formId);
  return publicConfig(ctx, form, await formsRuntime(ctx.env));
}

async function hosted(ctx: GatewayContext, input: unknown): Promise<Output<'forms.hosted'>> {
  const { formId } = parse(formRefSchema, input);
  const form = await loadPublic(ctx, formId);
  if (!form.definition.settings.hosted_enabled) throw new GatewayError(404, 'not_found', 'form not found');
  return { config: await publicConfig(ctx, form, await formsRuntime(ctx.env)), tenantName: ctx.tenant.name };
}

/** Address autocomplete of the widget: only for forms with a street field, rate limited by IP. */
async function address(ctx: GatewayContext, input: unknown): Promise<Output<'forms.address'>> {
  const { formId, q, country, lang } = parse(addressInputSchema, input);
  if (ctx.client.ip !== null) {
    const runtime = await formsRuntime(ctx.env);
    const limit = await runtime.limiter.consume(ADDRESS_RATE, `${ctx.tenant.id}:${ctx.client.ip}`);
    if (!limit.allowed) throw new GatewayError(429, 'rate_limited', 'too many requests, retry later');
  }
  const form = await loadPublic(ctx, formId);
  if (!wantsAddressLookup(form.definition)) return { data: [], attribution: null };
  return suggestAddresses(ctx.env, ctx.tenant.id, {
    q,
    ...(country === '' ? {} : { country: country.toUpperCase() }),
    ...(lang === '' ? {} : { lang: lang.slice(0, 2).toLowerCase() }),
  });
}

const SUSPECT_ERROR =
  'Suspected bot: the hidden anti-spam field was filled (often by browser autofill). Reprocess it if this is a real person.';

function successOf(definition: FormDefinition, submissionId: string): SubmitResult {
  return {
    ok: true,
    submission_id: submissionId,
    success_mode: definition.settings.success_mode,
    success_message: definition.settings.success_message,
    redirect_url: definition.settings.success_mode === 'redirect' ? definition.settings.redirect_url : '',
  };
}

/**
 * Public submit: validate (Turnstile, allowed domains, fields), encrypt in the
 * worker, store a pending row, then queue the processing. Plaintext values
 * never reach the TenantDb.
 */
async function submit(ctx: GatewayContext, input: unknown): Promise<Output<'forms.submit'>> {
  const { formId, payload: rawPayload } = parse(submitInputSchema, input);
  const payload = parse(submitPayloadSchema, rawPayload);
  const runtime = await formsRuntime(ctx.env);
  const form = await loadPublic(ctx, formId, true);
  const definition = form.definition;
  const submissionId = ulid(runtime.now());

  // A filled honeypot is a suspected bot, but browser autofill or a password
  // manager can fill it for a real person: the submission is stored as failed
  // (not queued, no contact, no deliveries) and "reprocess" turns it into a lead.
  const suspect = payload.hp !== '';

  if (ctx.client.ip !== null) {
    const limit = await runtime.limiter.consume(SUBMIT_RATE, `${ctx.tenant.id}:${ctx.client.ip}`);
    if (!limit.allowed) throw new GatewayError(429, 'rate_limited', 'too many submissions, retry later');
  }
  if (turnstileRequired(definition, runtime)) {
    const ok = await runtime.turnstile.verify(payload.turnstile_token || undefined, ctx.client.ip);
    if (!ok) throw new GatewayError(403, 'turnstile_failed', 'bot verification failed');
  }
  const hostedPath = `/f/${ctx.tenant.slug}/${form.id}`;
  if (!domainAllowed(definition.settings.allowed_domains, payload.meta.page_url, ctx.client.referer, hostedPath)) {
    throw new GatewayError(403, 'domain_not_allowed', 'this form cannot be submitted from this website');
  }
  const validation = validateSubmission(definition, payload.values);
  if (!validation.ok) {
    throw new GatewayError(
      422,
      'validation_failed',
      'some fields are not valid',
      Object.entries(validation.errors).map(([path, message]) => ({ path, message })),
    );
  }
  const appErrors = suspect ? [] : await blockingValidationErrors(ctx.env, ctx.tenant.id, definition, validation.values);
  if (appErrors.length > 0) throw new GatewayError(422, 'validation_failed', 'some fields are not valid', appErrors);

  const tracking: Record<string, string> = {};
  for (const key of TRACKING_PARAMS) {
    const value = payload.tracking[key];
    if (value !== undefined && value !== '') tracking[key] = value;
  }
  const meta = {
    ...payload.meta,
    visitor_id: payload.meta.visitor_id !== '' ? payload.meta.visitor_id : (ctx.client.visitorId ?? ''),
    referrer: payload.meta.referrer !== '' ? payload.meta.referrer : (ctx.client.referer ?? ''),
    ip: (ctx.client.ip ?? '').slice(0, 64),
    user_agent: (ctx.client.userAgent ?? '').slice(0, 1024),
  };
  const ciphertext = await encryptSubmission(runtime.secretBox, ctx.tenant.id, submissionId, {
    values: validation.values,
    // No policy from the tenant database (older version mid-deploy) is an unknown
    // classification, not "everything is sensitive".
    ...(form.ordinaryValueKeys === undefined ? {} : { ordinaryValueKeys: form.ordinaryValueKeys }),
    tracking,
    meta,
  });
  const nullable = (value: string | undefined): string | null => (value === undefined || value === '' ? null : value);
  await ctx.crm('forms.storeSubmission', {
    id: submissionId,
    formId: form.id,
    ciphertext,
    visitorId: nullable(meta.visitor_id),
    country: ctx.client.country,
    source: {
      utm_source: nullable(tracking['utm_source']),
      utm_medium: nullable(tracking['utm_medium']),
      utm_campaign: nullable(tracking['utm_campaign']),
      utm_term: nullable(tracking['utm_term']),
      utm_content: nullable(tracking['utm_content']),
      referrer: nullable(meta.first_referrer !== '' ? meta.first_referrer : meta.referrer),
      page_url: nullable(meta.page_url),
      page_id: nullable(meta.page_id),
    },
  });
  if (suspect) {
    await ctx.crm('forms.failSubmission', { id: submissionId, error: SUSPECT_ERROR });
    return successOf(definition, submissionId);
  }
  await enqueueSubmission(ctx.env, ctx.executionCtx, { tenantId: ctx.tenant.id, submissionId });
  return successOf(definition, submissionId);
}

/** Public ops reachable from the edge worker (see `FormsGatewayOps` in @amable/forms). */
export const formsGatewayHandlers: GatewayHandlers = {
  'forms.config': config,
  'forms.hosted': hosted,
  'forms.submit': submit,
  'forms.address': address,
};
export const formsGatewayRawHandlers: GatewayRawHandlers = {};
