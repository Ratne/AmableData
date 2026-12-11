import { hostMatches } from '@amable/api-types';
import { sanitizeHtml } from '@amable/auth/security';
import {
  FILE_MAX_MB,
  isFileList,
  pickRedirectUrl,
  SUBMISSION_FILES_MAX_BYTES,
  submitPayloadSchema,
  TRACKING_PARAMS,
  validateSubmission,
  type FormDefinition,
  type FormsGatewayOps,
  type PublicFormConfig,
  type SubmissionValues,
  type SubmitResult,
} from '@amable/forms';
import { ulid } from 'ulid';
import { z } from 'zod';
import { addressLookupAvailable, suggestAddresses } from '../crm/api/address-lookup';
import { GatewayError, type GatewayContext, type GatewayHandlers, type GatewayRawHandlers } from '../public/context';
import { blockingValidationErrors } from './app-validation';
import { encryptSubmission } from './crypto';
import { ExactReader, FileUploadError, formFileKey, writeFormFile } from './files';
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
/** Submits whose files get stored cost storage: a tighter budget on top of `SUBMIT_RATE`. */
const FILES_RATE = { name: 'forms:files:ip', limit: 20, windowMs: 60 * 60_000 } as const;
/** JSON header of a submit with files (same bound as a JSON submit on the edge). */
const MAX_FILES_HEADER_BYTES = 64 * 1024;

const fileEntrySchema = z.strictObject({
  field: z.string().min(1).max(64),
  name: z.string().min(1).max(255),
  size: z
    .number()
    .int()
    .min(1)
    .max(FILE_MAX_MB * 1024 * 1024),
});
const filesHeaderSchema = z.strictObject({
  payload: z.unknown(),
  files: z
    .array(fileEntrySchema)
    .min(1)
    .max(100)
    .refine((files) => files.reduce((sum, file) => sum + file.size, 0) <= SUBMISSION_FILES_MAX_BYTES, 'files too large'),
});
type FileEntry = z.infer<typeof fileEntrySchema>;
interface Upload {
  readonly files: readonly FileEntry[];
  readonly reader: ExactReader;
}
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
  const { allowed_domains: _allowed, redirect_rules: _rules, ...settings } = form.definition.settings;
  void _allowed;
  void _rules;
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

function successOf(definition: FormDefinition, submissionId: string, values: SubmissionValues): SubmitResult {
  const { success_mode, success_message, redirect_url, redirect_rules } = definition.settings;
  return {
    ok: true,
    submission_id: submissionId,
    success_mode,
    success_message,
    redirect_url: success_mode === 'redirect' ? pickRedirectUrl(redirect_rules, redirect_url, values) : '',
  };
}

/**
 * Public submit: validate (Turnstile, allowed domains, fields), encrypt in the
 * worker, store a pending row, then queue the processing. Plaintext values
 * never reach the TenantDb.
 */
async function submit(ctx: GatewayContext, input: unknown): Promise<Output<'forms.submit'>> {
  const { formId, payload } = parse(submitInputSchema, input);
  return submitForm(ctx, formId, payload, null);
}

/**
 * Public submit with files, streamed from the edge (see `FORM_FILES_CONTENT_TYPE`):
 * the header is read and the whole submission validated before any file is stored.
 */
async function submitFiles(ctx: GatewayContext, input: unknown, request: Request): Promise<Response> {
  const { formId } = parse(formRefSchema, input);
  if (request.body === null) throw new GatewayError(400, 'bad_request', 'missing body');
  const reader = new ExactReader(request.body.getReader());
  try {
    const size = await reader.take(4);
    const length = size.length === 4 ? new DataView(size.buffer, size.byteOffset, 4).getUint32(0) : 0;
    if (length === 0 || length > MAX_FILES_HEADER_BYTES) throw new GatewayError(400, 'bad_request', 'invalid body');
    const head = await reader.take(length);
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(head));
    } catch {
      throw new GatewayError(400, 'bad_request', 'invalid body');
    }
    const header = parse(filesHeaderSchema, json);
    const value = await submitForm(ctx, formId, header.payload, { files: header.files, reader });
    return new Response(JSON.stringify({ ok: true, tenant: ctx.tenant, value }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  } catch (error) {
    // A browser still sending its files reads an early answer as a network error:
    // take the rest of the body (bounded by the edge) so it gets the real one.
    await reader.drain();
    throw error;
  } finally {
    await reader.cancel();
  }
}

/** File values of the visible fields come back with their ids; nothing stays stored when a file fails. */
async function storeFiles(
  ctx: GatewayContext,
  submissionId: string,
  values: Record<string, unknown>,
  upload: Upload,
  suspect: boolean,
): Promise<string[]> {
  const keys: string[] = [];
  const seen = new Map<string, number>();
  let current: FileEntry | undefined;
  try {
    for (const entry of upload.files) {
      current = entry;
      const index = seen.get(entry.field) ?? 0;
      seen.set(entry.field, index + 1);
      const list = values[entry.field];
      const file = isFileList(list) ? list[index] : undefined;
      if (file === undefined || suspect) {
        // A field hidden by its rules, or a suspected bot: the files are not kept (names only).
        await upload.reader.pipe(entry.size, async () => undefined);
        continue;
      }
      const stored = { ...file, id: ulid() };
      const key = formFileKey(ctx.tenant.id, submissionId, stored);
      await writeFormFile(ctx.env.FILES, key, stored, upload.reader);
      keys.push(key);
      (list as unknown[])[index] = stored;
    }
    if (!(await upload.reader.ended())) throw new FileUploadError('truncated');
    return keys;
  } catch (error) {
    if (keys.length > 0) await ctx.env.FILES.delete(keys);
    if (error instanceof FileUploadError) {
      throw error.reason === 'content' && current !== undefined
        ? new GatewayError(422, 'validation_failed', 'some fields are not valid', [
            { path: current.field, message: 'invalid_file_type' },
          ])
        : new GatewayError(400, 'bad_request', error.message);
    }
    throw error;
  }
}

async function submitForm(
  ctx: GatewayContext,
  formId: string,
  rawPayload: unknown,
  upload: Upload | null,
): Promise<Output<'forms.submit'>> {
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
  // File values come only from the uploaded files, never from the JSON values.
  const values: Record<string, unknown> = { ...payload.values };
  const fileFields = new Set(definition.fields.filter((field) => field.kind === 'file').map((field) => field.key));
  for (const key of fileFields) delete values[key];
  for (const entry of upload?.files ?? []) {
    if (!fileFields.has(entry.field)) throw new GatewayError(400, 'bad_request', `${entry.field} is not a file field`);
    const list = (values[entry.field] ??= []) as unknown[];
    list.push({ name: entry.name, size: entry.size });
  }
  const validation = validateSubmission(definition, values);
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

  if (upload !== null && !suspect && ctx.client.ip !== null) {
    const limit = await runtime.limiter.consume(FILES_RATE, `${ctx.tenant.id}:${ctx.client.ip}`);
    if (!limit.allowed) throw new GatewayError(429, 'rate_limited', 'too many submissions, retry later');
  }
  const storedFiles = upload === null ? [] : await storeFiles(ctx, submissionId, validation.values, upload, suspect);
  return keepSubmission(ctx, form, submissionId, payload, validation.values, suspect, runtime, storedFiles);
}

async function keepSubmission(
  ctx: GatewayContext,
  form: Awaited<ReturnType<typeof loadPublic>>,
  submissionId: string,
  payload: z.infer<typeof submitPayloadSchema>,
  values: SubmissionValues,
  suspect: boolean,
  runtime: FormsRuntime,
  storedFiles: readonly string[],
): Promise<Output<'forms.submit'>> {
  const definition = form.definition;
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
  const nullable = (value: string | undefined): string | null => (value === undefined || value === '' ? null : value);
  try {
    const ciphertext = await encryptSubmission(runtime.secretBox, ctx.tenant.id, submissionId, {
      values,
      // No policy from the tenant database (older version mid-deploy) is an unknown
      // classification, not "everything is sensitive".
      ...(form.ordinaryValueKeys === undefined ? {} : { ordinaryValueKeys: form.ordinaryValueKeys }),
      tracking,
      meta,
    });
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
  } catch (error) {
    // Only an unsaved submission drops its files: once stored, the row lists them.
    if (storedFiles.length > 0) await ctx.env.FILES.delete([...storedFiles]);
    throw error;
  }
  if (suspect) {
    await ctx.crm('forms.failSubmission', { id: submissionId, error: SUSPECT_ERROR });
    return successOf(definition, submissionId, values);
  }
  await enqueueSubmission(ctx.env, ctx.executionCtx, { tenantId: ctx.tenant.id, submissionId });
  return successOf(definition, submissionId, values);
}

/** Public ops reachable from the edge worker (see `FormsGatewayOps` in @amable/forms). */
export const formsGatewayHandlers: GatewayHandlers = {
  'forms.config': config,
  'forms.hosted': hosted,
  'forms.submit': submit,
  'forms.address': address,
};
export const formsGatewayRawHandlers: GatewayRawHandlers = {
  'forms.submitFiles': submitFiles,
};
