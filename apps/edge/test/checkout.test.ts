import { describe, expect, it } from 'vitest';
import { CHECKOUT_CSP, checkoutEdgeRoutes } from '../src/checkout/routes';
import type { Env } from '../src/env';

const env = { ENVIRONMENT: 'dev' } as Env;
const TOKEN = 'a'.repeat(43);

const post = (path: string, body: unknown, contentType = 'application/json') =>
  checkoutEdgeRoutes.request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    env,
  );

/** Core that records the gateway calls and answers `value`. */
function recordingCore(value: unknown) {
  const calls: Array<{ op: string; input: Record<string, unknown> }> = [];
  const withCore = {
    ENVIRONMENT: 'dev',
    CORE: {
      fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body)) as (typeof calls)[number]);
        return Response.json({
          ok: true,
          tenant: { id: 't_1', slug: 'acme', name: 'Acme' },
          value,
        });
      },
    } as unknown as Fetcher,
  } as unknown as Env;
  const request = (path: string, body?: unknown) =>
    checkoutEdgeRoutes.request(
      path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
      withCore,
    );
  return { calls, request };
}

describe('edge checkout routes', () => {
  it('serves the landing blocks from their own script', async () => {
    const script = await checkoutEdgeRoutes.request('/checkout-live.js', {}, env);
    expect(script.status).toBe(200);
    expect(script.headers.get('access-control-allow-origin')).toBe('*');
    expect(await script.text()).toContain('data-amable-seats');
  });

  it('reads the availability, never cached, with the token of the buyer when paying', async () => {
    const { calls, request } = recordingCore({ state: 'open', items: [], sold_out_bumps: [] });
    const page = await request('/c/acme/co_1/availability');
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    await request('/c/acme/co_1/availability', { token: TOKEN });
    await request('/c/acme/co_1/availability', { token: 'short', test: '<script>' });
    expect(calls.map((c) => c.op)).toEqual(Array(3).fill('checkout.availability'));
    expect(calls.map((c) => c.input)).toEqual([
      { checkoutId: 'co_1' },
      { checkoutId: 'co_1', token: TOKEN },
      { checkoutId: 'co_1' },
    ]);
  });

  it('passes the token of the private test link and does not cache its answers', async () => {
    const { calls, request } = recordingCore({
      test: true,
      tenantName: 'Acme',
      config: {
        id: 'co_1',
        name: 'Course',
        tenant: 'acme',
        settings: { locale: 'it', heading: '' },
      },
    });
    const config = await request(`/c/acme/co_1/config?test=${TOKEN}`);
    expect(config.headers.get('cache-control')).toBe('no-store');
    await request(`/c/acme/co_1/availability?test=${TOKEN}`);
    await request('/c/acme/co_1/quote', { selection: {}, test: TOKEN });
    await request('/c/acme/co_1/session', { buyer: {}, test: TOKEN });
    const hosted = await request(`/c/acme/co_1?test=${TOKEN}`);
    expect(await hosted.text()).toContain(`data-amable-test="${TOKEN}"`);
    expect(calls.map((c) => [c.op, c.input['test']])).toEqual([
      ['checkout.config', TOKEN],
      ['checkout.availability', TOKEN],
      ['checkout.quote', TOKEN],
      ['checkout.session', TOKEN],
      ['checkout.hosted', TOKEN],
    ]);
    // Anything that does not look like a token opens the public checkout.
    await request('/c/acme/co_1/config?test=%22%3E%3Cimg');
    expect(calls.at(-1)?.input).toEqual({ checkoutId: 'co_1' });
  });

  it('reads the purchase summary with the token in the body', async () => {
    const { calls, request } = recordingCore({ status: 'paid' });
    const summary = await request('/c/acme/session/summary', { token: TOKEN });
    await expect(summary.json()).resolves.toEqual({ status: 'paid' });
    expect(calls).toMatchObject([{ op: 'checkout.summary', input: { token: TOKEN } }]);
  });

  it('serves the widget cross-origin', async () => {
    const script = await checkoutEdgeRoutes.request('/checkout.js', {}, env);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toContain('javascript');
    expect(script.headers.get('access-control-allow-origin')).toBe('*');
    const preflight = await checkoutEdgeRoutes.request(
      '/c/acme/co_1/session',
      { method: 'OPTIONS' },
      env,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('serves checkout and form strings for the selected visitor locale', async () => {
    const response = await checkoutEdgeRoutes.request('/c/acme/strings?locale=it', {}, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    await expect(response.json()).resolves.toMatchObject({
      checkout: { billingTitle: 'Dati di fatturazione', loading: 'Caricamento del checkout…' },
      forms: { submit: 'Invia' },
    });
  });

  it('rejects malformed references and payloads without calling core', async () => {
    expect((await checkoutEdgeRoutes.request('/c/acme/bad%20id/config', {}, env)).status).toBe(404);
    expect((await checkoutEdgeRoutes.request('/c/acme/stripe/config', {}, env)).status).toBe(404);
    expect((await post('/c/acme/co_1/session', 'x', 'text/plain')).status).toBe(415);
    expect((await post('/c/acme/co_1/session', '[1]')).status).toBe(400);
    expect((await post('/c/acme/session/accept', { token: 'short' })).status).toBe(422);
    expect((await post('/c/acme/session/refund', { token: TOKEN })).status).toBe(404);
  });

  it('answers 503 when the core binding is missing, so Stripe retries the webhook', async () => {
    const config = await checkoutEdgeRoutes.request('/c/acme/co_1/config', {}, env);
    expect(config.status).toBe(503);
    const step = await post('/c/acme/session/complete', { token: TOKEN });
    expect(step.status).toBe(503);
    const hook = await checkoutEdgeRoutes.request(
      '/c/acme/stripe/webhook',
      { method: 'POST', headers: { 'stripe-signature': 't=1,v1=x' }, body: '{}' },
      env,
    );
    expect(hook.status).toBe(503);
  });

  it('passes the payment method to the quote (Managed Payments taxes depend on it)', async () => {
    const inputs: unknown[] = [];
    const withCore = {
      ENVIRONMENT: 'dev',
      CORE: {
        fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
          inputs.push((JSON.parse(String(init?.body)) as { input: unknown }).input);
          return new Response(
            JSON.stringify({
              ok: true,
              tenant: { id: 't_1', slug: 'acme', name: 'Acme' },
              value: {},
            }),
          );
        },
      } as unknown as Fetcher,
    } as unknown as Env;
    const quote = (body: unknown) =>
      checkoutEdgeRoutes.request(
        '/c/acme/co_1/quote',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
        withCore,
      );
    expect((await quote({ selection: {}, payment_method: 'bank_transfer' })).status).toBe(200);
    expect((await quote({ selection: {}, payment_method: 'cash' })).status).toBe(200);
    expect((await quote({ selection: {} })).status).toBe(200);
    expect(inputs.map((i) => (i as { paymentMethod: string }).paymentMethod)).toEqual([
      'bank_transfer',
      'card',
      'card',
    ]);
  });

  it('serves the hosted pages with the Stripe CSP and noindex', async () => {
    const offer = await checkoutEdgeRoutes.request(`/c/acme/offer?amb_cs=${TOKEN}`, {}, env);
    expect(offer.status).toBe(200);
    const html = await offer.text();
    expect(html).toContain('data-amable-offer data-amable-tenant="acme"');
    expect(html).toContain('/checkout.js?v=');
    expect(offer.headers.get('content-security-policy')).toBe(CHECKOUT_CSP);
    expect(CHECKOUT_CSP).toContain('https://js.stripe.com');
    expect(offer.headers.get('permissions-policy')).toContain(
      'payment=(self "https://js.stripe.com")',
    );
    expect(offer.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const expired = await checkoutEdgeRoutes.request('/c/acme/offer', {}, env);
    expect(expired.status).toBe(404);
    const missing = await checkoutEdgeRoutes.request(
      '/c/acme/bad%20id',
      { headers: { 'accept-language': 'it' } },
      env,
    );
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('lang="it"');
  });
});
