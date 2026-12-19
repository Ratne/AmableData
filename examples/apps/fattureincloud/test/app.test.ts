import { d1InstallStore } from '@amable/app-sdk';
import {
  fakeCrm,
  testInstall,
  fixtureFetch,
  routeFetch,
  signedCaller,
  type Fixture,
} from '@amable/app-sdk/testing';
import { memoryD1 } from '@amable/app-sdk/testing/d1';
import { it, expect, describe } from 'vitest';
import { runConformance } from '../../../../packages/app-cli/src/conformance';
import manifest from '../manifest.json';
import companies from './fixtures/fattureincloud/companies.json';
import info from './fixtures/fattureincloud/info.json';
import invoice from './fixtures/fattureincloud/invoice.json';
import { createWorker } from '../src/app';

const token = 'test-only-token';
const connect = { action: 'connect', company: 12345, token, revision: null };
async function setup(status = 'active') {
  const DB = memoryD1(),
    crm = fakeCrm(),
    install = testInstall();
  await d1InstallStore(DB).put(install);
  const provider = fixtureFetch([companies, info, invoice] as Fixture[]);
  const worker = createWorker({
    fetch: routeFetch(
      async (url) =>
        url === install.origin + '/api/apps/v1/installation'
          ? Response.json({ status, id: install.id, tenant: install.tenant, app_id: manifest.id })
          : null,
      crm.fetch,
      provider.fetch,
    ),
  });
  const fetch = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), { DB });
  const call = signedCaller({
    fetch: (req) => worker.fetch(req, { DB }),
    baseUrl: manifest.base_url,
    install,
  });
  const screen = async (
    body?: unknown,
    role = 'owner',
    slot = 'app.settings',
    tenant = install.tenant,
  ) => {
    const jwt = await crm.sessionToken({
      install: { ...install, tenant },
      appId: manifest.id,
      audience: manifest.base_url,
      role,
      slot,
    });
    const res = await fetch(manifest.base_url + '/api/settings', {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + jwt, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    expect(text).not.toContain(token);
    return { status: res.status, data: JSON.parse(text) };
  };
  return { fetch, call, install, screen, crm, provider, DB };
}
describe('fattureincloud', () => {
  it('passes signed catalog conformance and removes the installation on uninstall', async () => {
    const a = await setup();
    const results = await runConformance({
      manifest,
      fetch: a.fetch,
      secret: a.install.webhookSecrets[0]!,
      installationId: a.install.id,
    });
    expect(results.filter((x) => !x.ok)).toEqual([]);
    expect((await a.fetch(manifest.base_url + '/api/settings')).status).toBe(401);
    expect((await a.call('/webhooks', { type: 'app.uninstalled' })).status).toBe(200);
    expect((await a.screen()).status).toBe(401);
  });
  it('rejects unauthorized screens before looking up credentials', async () => {
    const a = await setup();
    expect((await a.screen(connect, 'member')).status).toBe(403);
    expect((await a.screen(connect, 'owner', 'app.page')).status).toBe(403);
    expect(
      (await a.screen(connect, 'owner', 'app.settings', { id: 'other', slug: 'other' })).status,
    ).toBe(403);
    expect((await (await setup('uninstalled')).screen(connect)).status).toBe(403);
    expect(a.provider.calls).toHaveLength(0);
  });
  it('requires explicit selection, only returns public fields and writes a single secret', async () => {
    const { screen, provider, crm } = await setup();
    expect((await screen()).data.configured).toBe(false);
    const list = await screen({ action: 'verify', token });
    expect(list.data.companies).toEqual([
      { id: 12345, name: 'Studio Commercialista', vat: '3881520161' },
    ]);
    expect(crm.data.size).toBe(0);
    expect((await screen({ ...connect, company: 80 })).status).toBe(422);
    const saved = await screen(connect, 'admin');
    expect(saved.status).toBe(200);
    expect(saved.data.catalog.accounts[0]).toEqual({ id: 21, name: 'Indesa - Carta conto' });
    expect(saved.data.catalog.vats.map((item: { id: number }) => item.id)).toEqual([1409, 1332]);
    expect(saved.data.catalog.methods[0].code).toBe('MP05');
    expect(crm.data.size).toBe(1);
    expect([...crm.data.values()][0]).toMatchObject({ secret: true, value: { token } });
    expect(provider.unmatched).toEqual([]);
    expect(
      provider.calls.every(
        (c) =>
          c.method === 'GET' &&
          c.headers['authorization'] === 'Bearer ' + token &&
          !c.url.includes(token),
      ),
    ).toBe(true);
  });
  it('checks mappings against current company and rejects stale edits', async () => {
    const { screen } = await setup();
    const { data } = await screen(connect);
    const payment = { method: 123321, account: 21, code: 'MP05' };
    const change = {
      action: 'save',
      revision: data.revision,
      settings: { payments: { bank_transfer: payment }, vat: { EU_B2B: 1332 }, template: 680 },
    };
    for (const settings of [
      { vat: { IT: 1332 } },
      { payments: { bank_transfer: { ...payment, account: 999 } } },
      { payments: { other: { ...payment, code: 'bad' } } },
      { template: 999 },
      { autoSend: true },
    ])
      expect(
        (await screen({ ...change, settings: { ...change.settings, ...settings } })).status,
      ).toBe(422);
    expect((await screen(change)).status).toBe(200);
    expect((await screen(change)).status).toBe(409);
    const reloaded = await screen();
    expect(reloaded.data.settings).toEqual(change.settings);
    expect((await screen({ action: 'disconnect', revision: reloaded.data.revision })).status).toBe(
      200,
    );
    expect((await screen()).data.configured).toBe(false);
  });
  it('keeps working credentials on failed replacement and never relays raw errors', async () => {
    const { screen, provider, crm } = await setup();
    const { data } = await screen(connect);
    provider.use({
      ...companies,
      source: 'docs',
      response: { status: 401, body: { error: token } },
    });
    expect((await screen({ ...connect, token: 'rejected', revision: data.revision })).status).toBe(
      422,
    );
    expect([...crm.data.values()][0]?.value).toMatchObject({ token });
    expect((await screen({})).status).toBe(422);
  });

  it('fails closed on missing catalogs, revoked access, quotas and a removed account', async () => {
    const { screen, provider, crm } = await setup();
    for (const [status, error] of [
      [403, 'permission'],
      [429, 'quota'],
      [200, 'unexpected'],
    ] as const) {
      provider.use({ ...invoice, source: 'docs', response: { status, body: { error: token } } });
      expect((await screen(connect)).data).toEqual({ error });
      expect(crm.data.size).toBe(0);
    }
    provider.use({ ...invoice, source: 'docs' });
    const { data } = await screen(connect);
    provider.use({
      ...invoice,
      source: 'docs',
      response: {
        status: 200,
        body: { data: { ...invoice.response.body.data, payment_accounts_list: [] } },
      },
    });
    const settings = {
      ...data.settings,
      payments: { card: { method: 123321, account: 21, code: 'MP08' } },
    };
    expect((await screen({ action: 'save', revision: data.revision, settings })).data).toEqual({
      error: 'mapping',
    });
    expect((await screen()).data.settings.payments).toEqual({});
    provider.use({ ...info, source: 'docs', response: { status: 401, body: { error: token } } });
    expect((await screen()).data).toEqual({
      configured: true,
      company: data.company,
      revision: data.revision,
      error: 'token',
    });
    expect((await screen({ action: 'disconnect', revision: data.revision })).status).toBe(200);
  });
  it('rejects concurrent access and oversized tokens before contacting the provider', async () => {
    const { screen, DB, provider, install } = await setup();
    expect((await screen()).status).toBe(200);
    await DB.prepare('UPDATE settings_access SET until_ms=? WHERE id=?')
      .bind(Date.now() + 10000, install.id)
      .run();
    expect((await screen(connect)).data).toEqual({ error: 'busy' });
    expect((await screen({ ...connect, token: 'a'.repeat(8193) })).status).toBe(422);
    expect(provider.calls).toEqual([]);
  });
  it('rotates a token without discarding settings or retaining old browser write access', async () => {
    const { screen, crm } = await setup();
    const { data } = await screen(connect);
    const settings = { ...data.settings, template: 680 };
    const saved = await screen({ action: 'save', settings, revision: data.revision });
    const next = await screen({ ...connect, token: 'new-fixture', revision: saved.data.revision });
    expect(next.data.settings).toEqual(settings);
    expect(JSON.stringify(next.data)).not.toContain('new-fixture');
    expect([...crm.data.values()][0]?.value).toMatchObject({ token: 'new-fixture' });
    expect((await screen({ action: 'disconnect', revision: saved.data.revision })).status).toBe(
      409,
    );
    expect((await screen()).data.revision).toBe(next.data.revision);
  });

  it('uses the latest CRM credentials if they changed while reading a request', async () => {
    const { DB, install, crm, fetch } = await setup();
    const store = d1InstallStore(DB);
    await store.put({ ...install, expiresAt: 0 });
    const jwt = await crm.sessionToken({
      install,
      appId: manifest.id,
      audience: manifest.base_url,
    });
    // Simulate another request completing a refresh after authentication, before lock acquisition.
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await store.put({ ...install, accessToken: 'renewed', refreshToken: 'new-refresh' });
          controller.enqueue(new TextEncoder().encode(JSON.stringify(connect)));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await fetch(manifest.base_url + '/api/settings', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + jwt, 'content-type': 'application/json' },
      body,
      duplex: 'half',
    } as RequestInit);
    expect(crm.calls.filter((c) => c.url.endsWith('/api/apps/v1/token'))).toHaveLength(0);
    expect(response.status).toBe(200);
    expect(
      crm.calls.find((c) => c.url.endsWith('/apps/data/connection'))?.headers['authorization'],
    ).toBe('Bearer renewed');
  });
  it('warns about a removed invoice template on reload and token rotation until corrected', async () => {
    const { screen, provider } = await setup();
    const initial = await screen(connect);
    const settings = { ...initial.data.settings, template: 680 };
    const saved = await screen({ action: 'save', revision: initial.data.revision, settings });
    provider.use({
      ...invoice,
      source: 'docs',
      response: {
        status: 200,
        body: { data: { ...invoice.response.body.data, templates_list: [] } },
      },
    });
    expect((await screen()).data).toMatchObject({ error: 'mapping', settings });
    const next = await screen({ ...connect, token: 'new-fixture', revision: saved.data.revision });
    expect(next.data).toMatchObject({ error: 'mapping', settings });
    const fixed = await screen({
      action: 'save',
      revision: next.data.revision,
      settings: { ...settings, template: null },
    });
    expect(fixed.status).toBe(200);
    expect(fixed.data.error).toBeUndefined();
  });

  it.each(['save', 'disconnect'])(
    'prevents a delayed %s after the lease has passed to another request',
    async (action) => {
      const { DB, screen, install, crm } = await setup();
      const { data } = await screen(connect);
      crm.on('GET', /^\/apps\/data\/connection$/, async () => {
        const snapshot = crm.data.get('connection')!;
        await DB.prepare('UPDATE settings_access SET holder=? WHERE id=?')
          .bind('other', install.id)
          .run();
        return Response.json({ key: 'connection', ...snapshot });
      });
      const operation =
        action === 'save'
          ? { action, revision: data.revision, settings: { ...data.settings, template: 680 } }
          : { action, revision: data.revision };
      expect((await screen(operation)).status).toBe(409);
      expect(crm.data.get('connection')?.value).toMatchObject({ revision: data.revision });
      expect(crm.calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE')).toHaveLength(1);
    },
  );
});
