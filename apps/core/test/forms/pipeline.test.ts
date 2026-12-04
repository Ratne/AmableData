import { createStaticTurnstile, verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from '@amable/auth';
import type { PublicFormConfig, SubmitPayloadInput } from '@amable/forms';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationEngine } from '../../src/automation/engine';
import { clearServiceAccountTokens, GOOGLE_TOKEN_URL } from '../../src/forms/connectors/google-service-account';
import { decryptSubmission, encryptSecret } from '../../src/forms/crypto';
import { formsGatewayHandlers } from '../../src/forms/gateway';
import { processSubmission } from '../../src/forms/process';
import { consumeFormSubmissions } from '../../src/forms/queue';
import { overrideFormsRuntime } from '../../src/forms/runtime';
import { GatewayError } from '../../src/public/context';
import { doc, edge, fakeEngineNamespace, goal, graph, seq } from '../automation/helpers';
import type { TestTenant } from '../crm/helpers';
import { createHarness, seedTenant, type Harness } from '../helpers/harness';
import {
  collectWaits,
  gatewayCtx,
  inspectableTenantDb,
  leadDefinition,
  serviceAccountKey,
  useFormsFakes,
  type RuntimeFakes,
} from './helpers';

const base64urlBytes = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const TENANT = { id: 't_acme', slug: 'acme' };

let h: Harness;
let db: TestTenant;
let formId: string;
let waits: ReturnType<typeof collectWaits>;
let fakes: RuntimeFakes;

const submitHandler = formsGatewayHandlers['forms.submit'];
const configHandler = formsGatewayHandlers['forms.config'];
if (submitHandler === undefined || configHandler === undefined) throw new Error('forms gateway handlers missing');

function payload(values: Record<string, unknown>, extra: Partial<SubmitPayloadInput> = {}): SubmitPayloadInput {
  return {
    values: values as SubmitPayloadInput['values'],
    tracking: { utm_source: 'google', utm_medium: 'cpc' },
    meta: { page_url: 'https://www.example.com/landing', referrer: 'https://google.com/' },
    ...extra,
  };
}

async function submit(values: Record<string, unknown>, extra: Partial<SubmitPayloadInput> = {}, id = formId) {
  const result = (await submitHandler?.(gatewayCtx(h.env, waits.ctx, TENANT), {
    formId: id,
    payload: payload(values, extra),
  })) as { submission_id: string };
  await waits.flush();
  return result;
}

async function addConnection(type: string, config: Record<string, unknown>, secret: string | null = null) {
  const id = `conn_${type}`;
  return db.op('forms.createConnection', {
    id,
    formId,
    type: type as 'webhook',
    name: type,
    enabled: true,
    config,
    secretCiphertext: secret === null ? null : await encryptSecret(h.services.secretBox, TENANT.id, id, secret),
    secretHint: null,
  });
}

function submissionRow(id: string) {
  return db.db.all<{ ciphertext: string; status: string; contact_id: string | null; utm_source: string | null; error: string | null }>(
    `SELECT * FROM form_submissions WHERE id = ?`,
    id,
  )[0];
}

function deliveries(submissionId: string) {
  return db.db.all<{ connection_id: string; status: string; attempts: number; status_code: number | null; response: string | null }>(
    `SELECT * FROM form_deliveries WHERE submission_id = ? ORDER BY connection_id`,
    submissionId,
  );
}

beforeEach(async () => {
  h = await createHarness();
  const tenants = inspectableTenantDb();
  h.env.TENANT_DB = tenants.namespace;
  await seedTenant(h, TENANT.slug);
  db = tenants.tenant(TENANT.id);
  waits = collectWaits();
  fakes = useFormsFakes();
  db.op('customFields.create', { entity: 'contact', data: { key: 'budget', label: 'Budget', type: 'WHOLE_NUMBER' } });
  formId = db.op('forms.create', { name: 'Lead', definition: leadDefinition() }).id;
});

afterEach(() => overrideFormsRuntime(null));

describe('public submit', () => {
  it.each([true, false])(
    'queues the first email after a tagged form (engine reachable: %s)',
    async (reachable) => {
      const tag = db.op('tags.create', { name: 'PDF opt-in' });
      db.op('forms.update', {
        id: formId,
        data: { definition: leadDefinition({ crm: { tag_ids: [tag.id] } }) },
      });
      const capture = vi.fn<(engine: AutomationEngine) => void>();
      h.env.ENGINE = fakeEngineNamespace(h.env.TENANT_DB, h.clock, capture);
      h.env.ENGINE.get(h.env.ENGINE.idFromName(TENANT.id));
      const engine = capture.mock.calls[0]?.[0];
      if (engine === undefined) throw new Error('test engine missing');
      const owner = { userId: 'owner' };
      const { id } = engine.createAutomation(owner, {
        name: 'PDF delivery',
        graph: graph(
          [
            goal('optin', [{ type: 'tag_applied', tag_ids: [tag.id] }]),
            seq('delivery', [
              { id: 'pdf-email', type: 'send_email', subject: 'Your PDF', body: doc },
            ]),
          ],
          [edge('optin', 'delivery')],
        ),
      });
      engine.publish(owner, { id });
      // Let the publish-time poll set its next run five minutes away.
      await engine.runDue();
      const failedKick = reachable
        ? null
        : vi.spyOn(engine, 'kick').mockRejectedValueOnce(new Error('Engine RPC unavailable'));

      const send = vi.fn<(body: unknown) => Promise<void>>().mockResolvedValue();
      h.env.FORM_SUBMISSIONS = { send } as unknown as Queue<unknown>;
      const form = await submit({ first_name: 'Ada', email: 'ada@example.com' });
      const message = { body: send.mock.calls[0]?.[0], attempts: 1, ack: vi.fn(), retry: vi.fn() };
      const batch = { messages: [message] } as unknown as MessageBatch<unknown>;
      await consumeFormSubmissions(batch, h.env);
      expect(message.ack).toHaveBeenCalledOnce();
      expect(message.retry).not.toHaveBeenCalled();
      expect(submissionRow(form.submission_id)?.status).toBe('processed');

      await engine.runDue();
      const enrollments = () => engine.listEnrollments({ id, query: { limit: 10 } }).data;
      if (failedKick !== null) {
        expect(failedKick).toHaveBeenCalledOnce();
        expect(enrollments()).toEqual([]);
        h.clock.advance(5 * 60_000);
        await engine.runDue();
      }

      const [enrollment] = enrollments();
      expect(enrollments()).toHaveLength(1);
      if (enrollment === undefined) throw new Error('form did not enter the automation');
      expect(enrollment.contact_id).toBe(submissionRow(form.submission_id)?.contact_id);
      expect(engine.getEnrollment({ id, enrollmentId: enrollment.id }).log).toContainEqual(
        expect.objectContaining({
          kind: 'step_done',
          step_id: 'pdf-email',
          message: 'email queued',
        }),
      );

      await consumeFormSubmissions(batch, h.env);
      await engine.runDue();
      expect(enrollments()).toHaveLength(1);
    },
  );

  it('stores only ciphertext bound to tenant and submission, then processes it inline', async () => {
    const { submission_id: id } = await submit({
      first_name: 'Ada',
      email: 'ada@example.com',
      phone: '+39 333 1234567',
      notes: 'top secret plans',
      budget: 42,
    });
    const row = submissionRow(id);
    expect(row?.status).toBe('processed');
    expect(row?.utm_source).toBe('google');
    // Plain columns must not hold any value. The ciphertext is random base64, which can contain
    // a short string like "Ada" by chance (~0.2 % of runs): it is checked for the values that
    // base64 can never produce, and through decryption below.
    const plainColumns = JSON.stringify(
      db.db.all<Record<string, unknown>>(`SELECT * FROM form_submissions`).map(({ ciphertext: _ciphertext, ...rest }) => rest),
    );
    for (const plain of ['ada@example.com', 'Ada', 'top secret plans', '1234567']) expect(plainColumns).not.toContain(plain);
    for (const plain of ['ada@example.com', 'top secret plans', '+39 333']) expect(row?.ciphertext).not.toContain(plain);
    expect(row?.ciphertext).toMatch(/^v1\.[A-Za-z0-9+/=._-]+$/);

    const box = h.services.secretBox;
    const decrypted = await decryptSubmission(box, TENANT.id, id, row?.ciphertext ?? '');
    expect(decrypted.values).toEqual({ first_name: 'Ada', email: 'ada@example.com', phone: '+39 333 1234567', notes: 'top secret plans', budget: 42 });
    expect(decrypted.meta.visitor_id).toBe('vis_cookie_12345');
    await expect(decryptSubmission(box, 't_other', id, row?.ciphertext ?? '')).rejects.toThrow();
    await expect(decryptSubmission(box, TENANT.id, 'another_submission', row?.ciphertext ?? '')).rejects.toThrow();

    const contact = db.op('contacts.get', { id: row?.contact_id ?? '' });
    expect(contact).toMatchObject({ given_name: 'Ada', custom_fields: { budget: 42 }, utm: { source: 'google', medium: 'cpc' } });
  });

  it('rejects a failed Turnstile check with 403 turnstile_failed and stores nothing', async () => {
    h.services.turnstile = createStaticTurnstile({ acceptToken: 'good-token' });
    h.services.turnstileSiteKey = 'site-key';
    db.op('forms.update', { id: formId, data: { definition: { ...leadDefinition(), settings: { turnstile_enabled: true } } } });
    const config = (await configHandler(gatewayCtx(h.env, waits.ctx, TENANT), { formId })) as { turnstile_site_key: string | null };
    expect(config.turnstile_site_key).toBe('site-key');

    const error = await submit({ first_name: 'Bot', email: 'bot@example.com' }, { turnstile_token: 'forged' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect(error).toMatchObject({ status: 403, code: 'turnstile_failed' });
    expect(db.db.all(`SELECT id FROM form_submissions`)).toHaveLength(0);

    const ok = await submit({ first_name: 'Ada', email: 'ada@example.com' }, { turnstile_token: 'good-token' });
    expect(submissionRow(ok.submission_id)?.status).toBe('processed');
  });

  it('answers field errors with 422 details and enforces allowed domains', async () => {
    const invalid = await submit({ email: 'nope' }).catch((e: unknown) => e);
    expect(invalid).toMatchObject({
      status: 422,
      code: 'validation_failed',
      details: [
        { path: 'first_name', message: 'required' },
        { path: 'email', message: 'invalid_email' },
      ],
    });
    db.op('forms.update', {
      id: formId,
      data: { definition: { ...leadDefinition(), settings: { allowed_domains: ['example.org'] } } },
    });
    const foreign = await submit({ first_name: 'Ada', email: 'ada@example.com' }).catch((e: unknown) => e);
    expect(foreign).toMatchObject({ status: 403, code: 'domain_not_allowed' });
    const fromSubdomain = await submit(
      { first_name: 'Ada', email: 'ada@example.com' },
      { meta: { page_url: 'https://shop.example.org/buy' } },
    );
    expect(fromSubdomain.submission_id).toBeTruthy();
    db.op('forms.update', {
      id: formId,
      data: { definition: { ...leadDefinition(), settings: { allowed_domains: ['www.example.org'] } } },
    });
    const withoutWww = await submit(
      { first_name: 'Ada', email: 'ada@example.com' },
      { meta: { page_url: 'https://example.org/buy' } },
    );
    expect(withoutWww.submission_id).toBeTruthy();
  });

  it('keeps a honeypot post as a failed suspect that reprocess turns into a lead', async () => {
    const sent: unknown[] = [];
    h.env.FORM_SUBMISSIONS = { send: (body: unknown) => Promise.resolve(void sent.push(body)) } as unknown as Queue<unknown>;
    // Browser autofill can fill the hidden field for a real person: same answer as a normal submit.
    const bot = (await submit({ first_name: 'Ada', email: 'ada@example.com' }, { hp: 'https://acme.example' })) as {
      submission_id: string;
      ok: boolean;
    };
    expect(bot.ok).toBe(true);
    expect(sent).toEqual([]);
    const row = submissionRow(bot.submission_id);
    expect(row?.status).toBe('failed');
    expect(row?.error).toMatch(/suspected bot/i);
    expect(row?.contact_id).toBeNull();

    await processSubmission(h.env, TENANT.id, bot.submission_id, { attempt: 1, final: true });
    const released = submissionRow(bot.submission_id);
    expect(released?.status).toBe('processed');
    expect(released?.contact_id).toBeTruthy();
  });

  it('creates the lead when the tenant database answers without a field policy', async () => {
    const current = h.env.TENANT_DB;
    h.env.TENANT_DB = {
      idFromName: (name: string) => current.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = current.get(id);
        return {
          crm: async (...args: Parameters<typeof stub.crm>) => {
            const result = structuredClone(await stub.crm(...args)) as { value?: Record<string, unknown> };
            if (args[0] === 'forms.public') delete result.value?.['ordinaryValueKeys'];
            return result;
          },
        };
      },
    } as unknown as typeof current;
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    const content = await decryptSubmission(h.services.secretBox, TENANT.id, id, submissionRow(id)?.ciphertext ?? '');
    expect(content).not.toHaveProperty('ordinaryValueKeys');
    expect(submissionRow(id)).toMatchObject({ status: 'processed', contact_id: expect.any(String) });
  });

  it('puts the submission on the queue when the binding exists', async () => {
    const sent: unknown[] = [];
    h.env.FORM_SUBMISSIONS = { send: (body: unknown) => Promise.resolve(void sent.push(body)) } as unknown as Queue<unknown>;
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(sent).toEqual([{ tenantId: TENANT.id, submissionId: id }]);
    expect(submissionRow(id)?.status).toBe('pending');

    const acks: string[] = [];
    const message = {
      id: 'm1',
      body: sent[0],
      attempts: 1,
      timestamp: new Date(),
      ack: () => acks.push('ack'),
      retry: () => acks.push('retry'),
    };
    await consumeFormSubmissions({ queue: 'form-submissions', messages: [message] } as unknown as MessageBatch<unknown>, h.env);
    expect(acks).toEqual(['ack']);
    expect(submissionRow(id)?.status).toBe('processed');
  });
});

describe('widget config and address autocomplete', () => {
  const addressDefinition = () =>
    leadDefinition({
      fields: [
        ...(leadDefinition().fields ?? []),
        { id: 'a1', kind: 'text', key: 'indirizzo', label: 'Indirizzo', map_to: 'address.line1' },
        { id: 'a2', kind: 'country', key: 'paese', label: 'Paese', map_to: 'address.country_code' },
      ],
    });

  const addressHandler = formsGatewayHandlers['forms.address'];
  if (addressHandler === undefined) throw new Error('forms.address handler missing');

  afterEach(() => {
    vi.unstubAllGlobals();
    delete h.env.ADDRESS_LOOKUP_URL;
  });

  it('geolocates the visitor and enables address lookup only with a street field', async () => {
    const plain = (await configHandler(gatewayCtx(h.env, waits.ctx, TENANT), { formId })) as PublicFormConfig;
    expect(plain.visitor_country).toBe('IT');
    expect(plain.address_lookup).toBe(false);

    db.op('forms.update', { id: formId, data: { definition: addressDefinition() } });
    const withAddress = (await configHandler(gatewayCtx(h.env, waits.ctx, TENANT), { formId })) as PublicFormConfig;
    expect(withAddress.address_lookup).toBe(true);

    h.env.ADDRESS_LOOKUP_URL = 'off';
    const off = (await configHandler(gatewayCtx(h.env, waits.ctx, TENANT), { formId })) as PublicFormConfig;
    expect(off.address_lookup).toBe(false);
  });

  it('suggests addresses from the geocoder only for forms with a street field', async () => {
    const ctx = gatewayCtx(h.env, waits.ctx, TENANT);
    const query = { formId, q: 'via roma 1', country: 'it', lang: 'it-IT' };
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://photon.komoot.io/')) {
        return Response.json({
          features: [
            { properties: { type: 'house', street: 'Via Roma', housenumber: '1', postcode: '20121', city: 'Milano', county: 'Milano', countrycode: 'IT' } },
          ],
        });
      }
      return realFetch(input, init);
    });

    // The lead form has no street field: nothing is proxied to the geocoder.
    expect(await addressHandler(ctx, query)).toEqual({ data: [], attribution: null });

    db.op('forms.update', { id: formId, data: { definition: addressDefinition() } });
    const result = (await addressHandler(ctx, query)) as { data: Array<Record<string, unknown>>; attribution: string | null };
    expect(result.attribution).toBe('© OpenStreetMap');
    expect(result.data[0]).toMatchObject({
      line1: 'Via Roma',
      street_number: '1',
      postal_code: '20121',
      locality: 'Milano',
      country_code: 'IT',
    });
  });
});

describe('connections', () => {
  it('signs outgoing webhooks so receivers can verify them', async () => {
    const secret = 'whsec_test_secret_value';
    await addConnection('webhook', { url: 'https://hooks.example.net/forms', method: 'POST', format: 'json', headers: { 'X-Team': 'growth' }, field_map: [] }, secret);
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com', budget: 7 });

    expect(fakes.fetch.requests).toHaveLength(1);
    const request = fakes.fetch.requests[0];
    expect(request?.url).toBe('https://hooks.example.net/forms');
    expect(request?.headers.get('x-team')).toBe('growth');
    expect(request?.headers.get('idempotency-key')).toBe(`${id}:conn_webhook`);
    const verified = await verifyWebhook({
      secrets: [secret],
      header: request?.headers.get(WEBHOOK_SIGNATURE_HEADER) ?? null,
      rawBody: request?.body ?? '',
      nowMs: h.clock.now,
    });
    expect(verified).toEqual({ ok: true });
    expect(
      await verifyWebhook({ secrets: ['wrong'], header: request?.headers.get(WEBHOOK_SIGNATURE_HEADER) ?? null, rawBody: request?.body ?? '', nowMs: h.clock.now }),
    ).toEqual({ ok: false, reason: 'bad_signature' });
    const body = JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({
      event: 'form.submitted',
      form: { id: formId, name: 'Lead' },
      submission: { id, values: { first_name: 'Ada', email: 'ada@example.com', budget: 7 }, tracking: { utm_source: 'google' } },
    });
    expect(deliveries(id)).toMatchObject([{ status: 'success', attempts: 1, status_code: 200 }]);
  });

  it('retries transient webhook failures with attempt counters and never repeats a success', async () => {
    let status = 503;
    overrideFormsRuntime(null);
    fakes = useFormsFakes({ respond: () => new Response('busy', { status }) });
    await addConnection('webhook', { url: 'https://hooks.example.net/forms' }, 'whsec_x');
    h.env.FORM_SUBMISSIONS = { send: () => Promise.resolve() } as unknown as Queue<unknown>;
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });

    const first = await processSubmission(h.env, TENANT.id, id, { attempt: 1, final: false });
    expect(first).toMatchObject({ status: 'processed', retry: true });
    expect(deliveries(id)).toMatchObject([{ status: 'retrying', attempts: 1, status_code: 503 }]);

    status = 200;
    const second = await processSubmission(h.env, TENANT.id, id, { attempt: 2, final: false });
    expect(second.retry).toBe(false);
    expect(deliveries(id)).toMatchObject([{ status: 'success', attempts: 2 }]);

    await processSubmission(h.env, TENANT.id, id, { attempt: 3, final: false });
    expect(fakes.fetch.requests).toHaveLength(2);
    expect(db.db.all(`SELECT id FROM crm_outbox WHERE type = 'form.submitted'`)).toHaveLength(1);
  });

  it('blocks webhooks to private addresses without retrying', async () => {
    await addConnection('webhook', { url: 'http://127.0.0.1:8080/hook' }, 'whsec_x');
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(fakes.fetch.requests).toHaveLength(0);
    expect(deliveries(id)).toMatchObject([{ status: 'failed', response: expect.stringContaining('blocked URL') }]);
  });

  it('appends Google Sheets rows as the service account of the uploaded key', async () => {
    clearServiceAccountTokens();
    const { json, publicKey } = await serviceAccountKey('forms@acme-crm.iam.gserviceaccount.com');
    await addConnection('google_sheets', { spreadsheet_id: 'sheet_ABCDEFGHIJK', sheet_name: 'Leads' }, json);
    overrideFormsRuntime(null);
    fakes = useFormsFakes({
      respond: (req) =>
        req.url === GOOGLE_TOKEN_URL
          ? Response.json({ access_token: 'ya29.token', expires_in: 3600, token_type: 'Bearer' })
          : Response.json({ updates: { updatedRows: 1 } }),
    });
    const sent = await submit({ first_name: '=HYPERLINK("http://evil")', email: 'eve@example.com' });
    const [tokenRequest, append] = fakes.fetch.requests;
    const assertion = new URLSearchParams(tokenRequest?.body).get('assertion') ?? '';
    const [header = '', claims = '', signature = ''] = assertion.split('.');
    const verified = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      base64urlBytes(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(verified).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(base64urlBytes(claims)))).toMatchObject({
      iss: 'forms@acme-crm.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: GOOGLE_TOKEN_URL,
    });
    expect(append?.url).toContain('https://sheets.googleapis.com/v4/spreadsheets/sheet_ABCDEFGHIJK/values/');
    expect(append?.headers.get('authorization')).toBe('Bearer ya29.token');
    const row = (JSON.parse(append?.body ?? '{}') as { values: string[][] }).values[0];
    expect(row?.[1]).toBe(`'=HYPERLINK("http://evil")`);
    expect(row?.[2]).toBe('eve@example.com');
    expect(deliveries(sent.submission_id)).toMatchObject([{ status: 'success' }]);

    await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(fakes.fetch.requests.filter((r) => r.url === GOOGLE_TOKEN_URL)).toHaveLength(1);
  });

  it('tells which email to share the spreadsheet with when Google answers 403', async () => {
    clearServiceAccountTokens();
    const { json } = await serviceAccountKey('forms@acme-crm.iam.gserviceaccount.com');
    await addConnection('google_sheets', { spreadsheet_id: 'sheet_ABCDEFGHIJK', sheet_name: 'Leads' }, json);
    overrideFormsRuntime(null);
    fakes = useFormsFakes({
      respond: (req) =>
        req.url === GOOGLE_TOKEN_URL
          ? Response.json({ access_token: 'ya29.token', expires_in: 3600 })
          : Response.json({ error: { code: 403, status: 'PERMISSION_DENIED' } }, { status: 403 }),
    });
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(deliveries(id)).toMatchObject([
      { status: 'failed', response: expect.stringContaining('share the spreadsheet with forms@acme-crm.iam.gserviceaccount.com') },
    ]);
  });

  it('fails Google Sheets without retrying when Google refuses the key', async () => {
    clearServiceAccountTokens();
    const { json } = await serviceAccountKey('revoked@acme-crm.iam.gserviceaccount.com');
    await addConnection('google_sheets', { spreadsheet_id: 'sheet_ABCDEFGHIJK', sheet_name: 'Leads' }, json);
    overrideFormsRuntime(null);
    fakes = useFormsFakes({
      respond: () => Response.json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, { status: 400 }),
    });
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(fakes.fetch.requests).toHaveLength(1);
    expect(deliveries(id)).toMatchObject([{ status: 'failed', response: expect.stringContaining('Invalid JWT Signature') }]);
  });

  it('notifies staff by email without sensitive fields', async () => {
    await addConnection('email_notification', { recipients: ['sales@acme.test', 'boss@acme.test'], subject: 'New lead: {{first_name}}' });
    await submit({ first_name: 'Ada', email: 'ada@example.com', notes: 'top secret plans' });
    expect(fakes.emails.map((e) => [e.to, e.subject])).toEqual([
      ['sales@acme.test', 'New lead: Ada'],
      ['boss@acme.test', 'New lead: Ada'],
    ]);
    expect(fakes.emails[0]?.text).toContain('ada@example.com');
    expect(fakes.emails[0]?.text).not.toContain('top secret plans');
  });

  it('writes the staff email in the workspace language', async () => {
    db.op('workspace.settings.update', { language: 'es' });
    await addConnection('email_notification', { recipients: ['sales@acme.test'] });
    await submit({ first_name: 'Ada', email: 'ada@example.com', news: true });
    expect(fakes.emails[0]).toMatchObject({ locale: 'es', subject: 'Nueva respuesta: Lead' });
    expect(fakes.emails[0]?.html).toContain('lang="es"');
    expect(fakes.emails[0]?.text).toContain('Nueva respuesta al formulario "Lead"');
    expect(fakes.emails[0]?.text).toContain('Enviada el 2');
    expect(fakes.emails[0]?.text).toContain('Send me news: sí');
  });

  it('keeps a subject written by the user, whatever the language', async () => {
    db.op('workspace.settings.update', { language: 'es' });
    await addConnection('email_notification', { recipients: ['sales@acme.test'], subject: 'New lead: {{first_name}}' });
    await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(fakes.emails[0]).toMatchObject({ locale: 'es', subject: 'New lead: Ada' });
  });

  it('writes the staff email in English when the workspace has no language', async () => {
    await addConnection('email_notification', { recipients: ['sales@acme.test'] });
    await submit({ first_name: 'Ada', email: 'ada@example.com', news: true });
    expect(fakes.emails[0]).toMatchObject({ locale: 'en', subject: 'New submission: Lead' });
    expect(fakes.emails[0]?.html).toContain('lang="en"');
    expect(fakes.emails[0]?.text).toContain('New submission of "Lead"');
    expect(fakes.emails[0]?.text).toContain('Submitted at 2');
    expect(fakes.emails[0]?.text).toContain('Send me news: yes');
  });

  it('creates DocuSeal signature requests with the API key and prefilled values', async () => {
    await addConnection(
      'docuseal',
      { region: 'eu', template_id: 77, prefill: [{ source: 'first_name', field: 'Name' }], subject: 'Contract for {{first_name}}' },
      'ds_api_key',
    );
    overrideFormsRuntime(null);
    fakes = useFormsFakes({ respond: () => new Response(JSON.stringify([{ submission_id: 9, status: 'sent' }]), { status: 200 }) });
    const { submission_id: id } = await submit({ first_name: 'Ada', last_name: 'L', email: 'ada@example.com' });
    const request = fakes.fetch.requests[0];
    expect(request?.url).toBe('https://api.docuseal.eu/submissions');
    expect(request?.headers.get('x-auth-token')).toBe('ds_api_key');
    expect(JSON.parse(request?.body ?? '{}')).toMatchObject({
      template_id: 77,
      send_email: true,
      message: { subject: 'Contract for Ada' },
      submitters: [{ email: 'ada@example.com', name: 'Ada L', external_id: `${id}:conn_docuseal`, values: { Name: 'Ada' } }],
    });
    expect(deliveries(id)).toMatchObject([{ status: 'success' }]);
  });

  it('creates the contact even when contacts have required custom fields', async () => {
    db.op('customFields.create', { entity: 'contact', data: { key: 'vat', label: 'VAT', type: 'TEXT', required: true } });
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(submissionRow(id)?.status).toBe('processed');
  });

  it('keeps a submission the CRM could not store for reprocessing', async () => {
    db.db.raw.exec(`CREATE TRIGGER reject_contacts BEFORE INSERT ON crm_contacts BEGIN SELECT RAISE(ABORT, 'contacts are locked'); END`);
    const { submission_id: id } = await submit({ first_name: 'Ada', email: 'ada@example.com' });
    expect(submissionRow(id)?.status).toBe('pending');
    db.db.raw.exec(`DROP TRIGGER reject_contacts`);
    const retried = await processSubmission(h.env, TENANT.id, id, { attempt: 1, final: true });
    expect(retried.status).toBe('processed');
  });
});
