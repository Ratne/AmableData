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
import { it, expect, describe, vi } from 'vitest';
import { runConformance } from '../../../../packages/app-cli/src/conformance';
import manifest from '../manifest.json';
import companies from './fixtures/fattureincloud/companies.json';
import countries from './fixtures/fattureincloud/countries.json';
import info from './fixtures/fattureincloud/info.json';
import invoice from './fixtures/fattureincloud/invoice.json';
import { createWorker } from '../src/app';
import { provider as fattureInCloud } from '../src/catalog';

const token = 'test-only-token';
const connect = { action: 'connect', company: 12345, token, revision: null };
async function setup(status = 'active') {
  const DB = memoryD1(),
    crm = fakeCrm(),
    install = testInstall();
  await d1InstallStore(DB).put(install);
  const provider = fixtureFetch([companies, info, invoice, countries] as Fixture[]);
  const crmFetch = vi.fn(crm.fetch);
  let installationLookups = 0;
  crm.on('PUT', /^\/apps\/fattureincloud\/config$/, (call) => {
    const body = call.body as { revision: string };
    return Response.json({ revision: body.revision });
  });
  crm.on('DELETE', /^\/apps\/fattureincloud\/config$/, () => Response.json({ disabled: true }));
  crm.on('POST', /^\/apps\/fattureincloud\/privacy\/data$/, () => Response.json({ data: [] }));
  const worker = createWorker({
    fetch: routeFetch(
      async (url) =>
        url === install.origin + '/api/apps/v1/installation'
          ? (() => {
              installationLookups += 1;
              return Response.json({
                status,
                id: install.id,
                tenant: install.tenant,
                app_id: manifest.id,
              });
            })()
          : null,
      crmFetch,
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
  return {
    fetch,
    call,
    install,
    screen,
    crm,
    crmFetch,
    provider,
    DB,
    scheduled: () => worker.scheduled({ DB }),
    installationLookups: () => installationLookups,
  };
}
describe('fattureincloud', () => {
  it('can verify a token and load the company on Workers with only manual and follow modes', async () => {
    const fixtures = fixtureFetch([companies, info, countries, invoice] as Fixture[]);
    const api = fattureInCloud(token, async (url, init) => {
      if (init?.redirect === 'error') throw new TypeError('Invalid redirect value');
      return fixtures.fetch(url, init);
    });

    const [company] = await api.companies();
    expect(company).toEqual({ id: 12345, name: 'Studio Commercialista', vat: '3881520161' });
    expect((await api.catalog(company!.id)).methods[0]?.code).toBe('MP05');
    expect(fixtures.calls).toHaveLength(4);
    expect(fixtures.calls.every((call) => call.headers.authorization === 'Bearer ' + token)).toBe(
      true,
    );
  });

  it('blocks redirects on every outbound path and treats redirected writes as uncertain', async () => {
    const modes: (RequestRedirect | undefined)[] = [];
    const api = fattureInCloud(token, async (_url, init) => {
      modes.push(init?.redirect);
      return Response.redirect('https://other.invalid/', 307);
    });

    await expect(api.companies()).rejects.toThrow('unavailable');
    await expect(api.findDocuments(12345, 'invoice', 'ref')).rejects.toThrow('unavailable');
    await expect(api.createDocument(12345, {})).rejects.toThrow('uncertain');
    await expect(api.sendEInvoice(12345, 1)).rejects.toThrow('uncertain');
    await expect(api.downloadPdf('https://fattureincloud.it/a.pdf')).rejects.toThrow(
      'pdf_unavailable',
    );
    await expect(api.checkVies('FR', '123')).rejects.toThrow('vies_unavailable');
    expect(modes).toEqual(Array(6).fill('manual'));
  });

  it('does not follow a CRM redirect when storing the connection token', async () => {
    const { crm, crmFetch, screen } = await setup();
    crm.on('PUT', /^\/apps\/data\/connection$/, () =>
      Response.redirect('https://other.invalid/', 307),
    );

    expect(await screen(connect)).toEqual({ status: 503, data: { error: 'storage' } });
    const writes = crmFetch.mock.calls.filter(
      ([url, init]) => url.endsWith('/apps/data/connection') && init?.method === 'PUT',
    );
    expect(writes.map(([, init]) => init?.redirect)).toEqual(['manual']);
    expect(crm.data.has('connection')).toBe(false);
  });

  it('keeps EUR when the live currency list also contains the two-letter code SR', async () => {
    const eur = { id: 'EUR', symbol: '€', exchange_rate: '1' };
    const api = fattureInCloud(token, async () =>
      Response.json({ data: [{ id: 'SR', symbol: 'SR', exchange_rate: '2' }, eur] }),
    );
    expect(await api.currencies()).toEqual([eur]);
  });

  it('rejects invalid exchange rates even with a valid currency code', async () => {
    const api = fattureInCloud(token, async () =>
      Response.json({ data: [{ id: 'EUR', symbol: '€', exchange_rate: 'invalid' }] }),
    );
    await expect(api.currencies()).rejects.toThrow('unexpected');
  });

  it('uses the API reference issued_documents totals endpoint', async () => {
    const calls: string[] = [];
    const api = fattureInCloud(token, async (input) => {
      calls.push(String(input));
      return Response.json({
        data: {
          amount_net: 10,
          amount_vat: 2.2,
          amount_gross: 12.2,
          amount_due: 12.2,
          payments_sum: 0,
        },
      });
    });

    await api.totals(12345, { type: 'invoice' });

    expect(calls).toEqual(['https://api-v2.fattureincloud.it/c/12345/issued_documents/totals']);
  });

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
  it('acknowledges CRM-owned privacy erasure without starting another cleanup', async () => {
    const a = await setup();
    const callsBefore = a.crm.calls.length;

    expect(await a.call('/privacy/erasure', { contact_id: 'contact-1' })).toMatchObject({
      status: 200,
      body: { erased: true },
    });
    expect(await a.call('/privacy/erasure', { contact_id: 'contact-1' })).toMatchObject({
      status: 200,
      body: { erased: true },
    });
    expect(a.crm.calls.slice(callsBefore)).toEqual([]);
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
    const { screen, crm } = await setup();
    const { data } = await screen(connect);
    const payment = { method: 123321, account: 21, code: 'MP05' };
    const change = {
      action: 'save',
      revision: data.revision,
      settings: {
        payments: { bank_transfer: payment },
        vat: { EU_B2B: 1332 },
        template: 680,
        autoSendSdi: false,
        foreignRulesConfirmed: false,
        issuerTimezone: 'Europe/Rome',
      },
    };
    for (const settings of [
      { vat: { IT: 1332 } },
      { payments: { bank_transfer: { ...payment, account: 999 } } },
      { payments: { other: { ...payment, code: 'bad' } } },
      { template: 999 },
      { autoSend: true },
      { issuerTimezone: 'Not/A_Timezone' },
    ])
      expect(
        (await screen({ ...change, settings: { ...change.settings, ...settings } })).status,
      ).toBe(422);
    expect((await screen(change)).status).toBe(200);
    expect(
      crm.calls.find((call) => call.url.endsWith('/apps/fattureincloud/config'))?.body,
    ).toMatchObject({ config: { issuer_timezone: 'Europe/Rome' } });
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
  it('skips scheduled work while settings holds the shared installation lock', async () => {
    const { DB, install, scheduled, installationLookups, crm, provider } = await setup();
    await DB.prepare(
      'CREATE TABLE settings_access (id TEXT PRIMARY KEY, holder TEXT, until_ms INTEGER, window INTEGER, hits INTEGER)',
    ).run();
    await DB.prepare('INSERT INTO settings_access VALUES(?,?,?,?,?)')
      .bind(install.id, 'settings-request', Date.now() + 60_000, Math.floor(Date.now() / 60_000), 3)
      .run();

    await scheduled();

    expect(installationLookups()).toBe(0);
    expect(crm.calls).toEqual([]);
    expect(provider.calls).toEqual([]);
    expect(
      await DB.prepare('SELECT hits FROM settings_access WHERE id=?').bind(install.id).first(),
    ).toEqual({ hits: 3 });
  });
  it('does not count scheduled lock acquisition against the settings quota', async () => {
    const { DB, install, scheduled, screen } = await setup();
    await DB.prepare(
      'CREATE TABLE settings_access (id TEXT PRIMARY KEY, holder TEXT, until_ms INTEGER, window INTEGER, hits INTEGER)',
    ).run();
    const now = Date.now();
    await DB.prepare('INSERT INTO settings_access VALUES(?,?,?,?,?)')
      .bind(install.id, null, 0, Math.floor(now / 60_000), 29)
      .run();

    await scheduled();

    expect((await screen()).status).toBe(200);
    expect(
      await DB.prepare('SELECT hits FROM settings_access WHERE id=?').bind(install.id).first(),
    ).toEqual({ hits: 30 });
  });
  it('keeps scheduled access locked beyond the settings request window', async () => {
    const { screen, scheduled, crm } = await setup();
    expect((await screen(connect)).status).toBe(200);
    let started!: () => void;
    let resume!: () => void;
    const startedRequest = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      resume = resolve;
    });
    crm.on('POST', /^\/apps\/fattureincloud\/jobs\/claim$/, async () => {
      started();
      await blocked;
      return Response.json({ jobs: [] });
    });
    const running = scheduled();
    await startedRequest;
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 90_000);
    try {
      expect(await screen()).toMatchObject({ status: 409, data: { error: 'busy' } });
    } finally {
      clock.mockRestore();
      resume();
      await running;
    }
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
      const writesBefore = crm.calls.filter(
        (c) => c.method === 'PUT' || c.method === 'DELETE',
      ).length;
      expect((await screen(operation)).status).toBe(409);
      expect(crm.data.get('connection')?.value).toMatchObject({ revision: data.revision });
      expect(crm.calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE')).toHaveLength(
        writesBefore,
      );
    },
  );
  it('continues past the first 500 installations across scheduled runs', async () => {
    const { DB, scheduled, installationLookups } = await setup();
    const installs = d1InstallStore(DB);
    for (let index = 0; index < 500; index += 1) {
      await installs.put(testInstall({ id: String(index).padStart(3, '0') }));
    }

    await scheduled();
    expect(installationLookups()).toBe(8);

    for (let run = 1; run < 63; run += 1) await scheduled();
    expect(installationLookups()).toBe(501);
  });
});
