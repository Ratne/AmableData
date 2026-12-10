import { EDGE_GATEWAY_ENVELOPE_HEADER, EDGE_GATEWAY_RAW_PATH, EDGE_GATEWAY_SIGNATURE_HEADER } from '@amable/api-types';
import { FORM_FILES_CONTENT_TYPE } from '@amable/forms';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { formsEdgeRoutes, payloadFromForm } from '../src/forms/routes';

const env = { ENVIRONMENT: 'dev' } as Env;

describe('edge form routes', () => {
  it('turns a plain HTML form post into a submit payload', () => {
    const params = new URLSearchParams('first_name=Ada&topics=a&topics=b&company_website=&cf-turnstile-response=tok');
    expect(payloadFromForm(params, 'https://www.example.com/contact')).toEqual({
      values: { first_name: 'Ada', topics: ['a', 'b'] },
      hp: '',
      turnstile_token: 'tok',
      meta: { page_url: 'https://www.example.com/contact' },
    });
    // Current honeypot name: read as hp, never stored as a field value.
    const filled = payloadFromForm(new URLSearchParams('first_name=Ada&af_hp_x=spam'), null);
    expect(filled.hp).toBe('spam');
    expect(filled.values).toEqual({ first_name: 'Ada' });
  });

  it('serves the widget and rejects malformed form references without calling core', async () => {
    const script = await formsEdgeRoutes.request('/forms.js', {}, env);
    expect(script.headers.get('content-type')).toContain('javascript');
    expect(script.headers.get('access-control-allow-origin')).toBe('*');
    const bad = await formsEdgeRoutes.request('/f/acme/bad%20id/config', {}, env);
    expect(bad.status).toBe(404);
  });

  it('answers 503 when the core binding is missing and 415 for other content types', async () => {
    const config = await formsEdgeRoutes.request('/f/acme/form_1/config', {}, env);
    expect(config.status).toBe(503);
    expect(await config.json()).toMatchObject({ error: 'gateway_unavailable' });
    const text = await formsEdgeRoutes.request('/f/acme/form_1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' }, env);
    expect(text.status).toBe(415);
  });

  it('streams a submit with files to the core raw op, with the signed envelope in a header', async () => {
    const seen: { url: string; headers: Headers; body: string }[] = [];
    const core = {
      fetch: async (url: string, init: RequestInit) => {
        seen.push({ url, headers: new Headers(init.headers), body: await new Response(init.body).text() });
        const value = { ok: true, submission_id: 's1', success_mode: 'message', success_message: '', redirect_url: '' };
        return Response.json({ ok: true, tenant: { id: 't1', slug: 'acme', name: 'Acme' }, value });
      },
    } as unknown as Fetcher;
    const post = (headers: Record<string, string>, body = 'file-bytes') =>
      formsEdgeRoutes.request('/f/acme/form_1', { method: 'POST', headers: { 'content-type': FORM_FILES_CONTENT_TYPE, ...headers }, body }, { ...env, CORE: core });

    const sent = await post({ 'content-length': '10' });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ ok: true, submission_id: 's1' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(`https://core.internal${EDGE_GATEWAY_RAW_PATH}`);
    expect(seen[0]?.body).toBe('file-bytes');
    expect(seen[0]?.headers.get(EDGE_GATEWAY_SIGNATURE_HEADER)).toBeTruthy();
    const envelope = JSON.parse(atob((seen[0]?.headers.get(EDGE_GATEWAY_ENVELOPE_HEADER) ?? '').replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    expect(envelope).toMatchObject({ op: 'forms.submitFiles', tenant: { slug: 'acme' }, input: { formId: 'form_1' } });

    expect((await post({ 'content-length': String(60 * 1024 * 1024) })).status).toBe(413);
    expect(seen).toHaveLength(1);
  });
});
