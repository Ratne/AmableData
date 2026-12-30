import {
  verifySessionToken,
  normalizeOrigin,
  AmableApiError,
  appBaseUrl,
  appKeysLoader,
  createAppHandler,
  d1InstallStore,
  ensureSdkTables,
  type AppContext,
  type Fetch,
  type SessionClaims,
  type SqlDatabase,
} from '@amable/app-sdk';
import manifest from '../manifest.json';
import { assets } from './assets';
import { provider, Failure } from './catalog';
import { command, stored, selectionsMatch, crmConfig } from './config';
import { settingsPage } from './page';
import { processJob } from './processor';

export interface Env {
  DB: SqlDatabase;
  APP_BASE_URL?: string;
  APP_KEYS?: string;
}
const keysOf = appKeysLoader({ kid: 'fattureincloud-1' });
const key = 'connection';
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
async function load(ctx: AppContext) {
  try {
    const entry = await ctx.api.data.get(key);
    if (entry.secret !== true) throw new Failure(503, 'storage');
    return stored.parse(entry.value);
  } catch (error) {
    if (error instanceof AmableApiError && error.status === 404 && error.code === 'not_found')
      return null;
    throw error;
  }
}

// One settings editor at a time per installation, including token replacement.
const schema =
  'CREATE TABLE IF NOT EXISTS settings_access (id TEXT PRIMARY KEY, holder TEXT, until_ms INTEGER, window INTEGER, hits INTEGER)';
const scheduledCursorSchema =
  'CREATE TABLE IF NOT EXISTS scheduled_install_cursor (id TEXT PRIMARY KEY, cursor TEXT NOT NULL)';
const scheduledInstallBatchSize = 8;
async function acquireSettingsLock(
  db: SqlDatabase,
  installId: string,
  countAttempt: boolean,
  leaseMs = 60_000,
): Promise<{ holder: string; hits: number } | null> {
  const now = Date.now();
  const holder = crypto.randomUUID();
  const increment = countAttempt ? 1 : 0;
  const access = await db
    .prepare(
      `INSERT INTO settings_access VALUES(?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET holder=excluded.holder,until_ms=excluded.until_ms,
         hits=CASE WHEN window=excluded.window THEN hits+? ELSE ? END,window=excluded.window
       WHERE until_ms<=? RETURNING hits`,
    )
    .bind(
      installId,
      holder,
      now + leaseMs,
      Math.floor(now / 60000),
      increment,
      increment,
      increment,
      now,
    )
    .first<{ hits: number }>();
  return access === null ? null : { holder, hits: access.hits };
}
async function releaseSettingsLock(db: SqlDatabase, installId: string, holder: string) {
  await db
    .prepare('UPDATE settings_access SET until_ms=0 WHERE id=? AND holder=?')
    .bind(installId, holder)
    .run();
}
function authorized(session: SessionClaims, tenantId: string) {
  return (
    session.slot === 'app.settings' &&
    session.key === 'settings' &&
    ['owner', 'admin'].includes(session.role) &&
    session.tenant?.id === tenantId
  );
}
async function settings(
  req: Request,
  session: SessionClaims,
  initial: AppContext,
  contextFor: (id: string) => Promise<AppContext | null>,
  db: SqlDatabase,
  outbound: Fetch,
) {
  const { install } = initial;
  if (!authorized(session, install.tenant.id)) throw new Failure(403, 'forbidden');
  if (req.method !== 'GET' && req.method !== 'POST') throw new Failure(405, 'method');
  const post = req.method === 'POST';
  if (
    post &&
    (!req.headers.get('content-type')?.startsWith('application/json') ||
      Number(req.headers.get('content-length')) > 8192)
  )
    throw new Failure(422, 'invalid');
  let body = '';
  if (post && req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 8192) {
        void reader.cancel();
        throw new Failure(422, 'invalid');
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
  }
  let payload: unknown;
  if (post) {
    try {
      payload = JSON.parse(body);
    } catch {
      throw new Failure(422, 'invalid');
    }
  }
  const parsed = post ? command.safeParse(payload) : null;
  if (parsed && !parsed.success) throw new Failure(422, 'invalid');
  const input = parsed?.data;
  await db.prepare(schema).run();
  const access = await acquireSettingsLock(db, install.id, true);
  if (!access) throw new Failure(409, 'busy');
  try {
    if (access.hits > 30) throw new Failure(429, 'quota');
    // Another request may have rotated the single-use CRM refresh token before the lock.
    const ctx = await contextFor(install.id);
    if (
      !ctx ||
      ctx.install.origin !== install.origin ||
      ctx.install.tenant.id !== install.tenant.id
    )
      throw new Failure(403, 'forbidden');
    const { api } = ctx;
    const real = await api.installation();
    if (
      real.status !== 'active' ||
      real.id !== install.id ||
      real.app_id !== manifest.id ||
      (real.tenant as { id?: string })?.id !== install.tenant.id
    )
      throw new Failure(403, 'forbidden');
    if (input?.action === 'verify') {
      return reply({ companies: await provider(input.token, outbound).companies() });
    }
    const current = await load(ctx);
    if (input && input.revision !== (current?.revision ?? null)) throw new Failure(409, 'stale');
    const beforeWrite = async (action: string, company?: number) => {
      await audit(db, session, action, company);
      const lease = await db
        .prepare('SELECT until_ms FROM settings_access WHERE id=? AND holder=?')
        .bind(install.id, access.holder)
        .first<{ until_ms: number }>();
      // Keep time for the bounded CRM request. A previous holder cannot mutate a new connection.
      if (!lease || lease.until_ms - Date.now() <= 15000) throw new Failure(409, 'stale');
    };
    if (input?.action === 'disconnect') {
      await beforeWrite('disconnect', current?.company.id);
      await api.request('DELETE', '/apps/fattureincloud/config');
      await api.data.delete(key);
      return reply({ configured: false });
    }
    let config = current;
    if (input?.action === 'connect') {
      const company = (await provider(input.token, outbound).companies()).find(
        (c) => c.id === input.company,
      );
      if (!company || (current && current.company.id !== company.id))
        throw new Failure(422, 'company');
      config = {
        company,
        token: input.token,
        revision: crypto.randomUUID(),
        settings: current?.settings ?? {
          payments: {},
          vat: {},
          template: null,
          autoSendSdi: false,
          foreignRulesConfirmed: false,
          issuerTimezone: 'Europe/Rome',
        },
      };
    }
    if (!config) return reply({ configured: false });
    const { company, token } = config;
    const catalog = await provider(token, outbound)
      .catalog(company.id)
      .catch((error) => {
        if (input || !(error instanceof Failure)) throw error;
        return error;
      });
    if (catalog instanceof Failure)
      return reply({
        configured: true,
        company,
        revision: config.revision,
        error: catalog.message,
      });
    if (input?.action === 'connect' && config.settings.autoSendSdi && catalog.eInvoice !== true) {
      config = { ...config, settings: { ...config.settings, autoSendSdi: false } };
    }
    if (input?.action === 'save') {
      if (!selectionsMatch(input.settings, catalog)) throw new Failure(422, 'mapping');
      config = { ...config, settings: input.settings, revision: crypto.randomUUID() };
    }
    const mappingsValid = selectionsMatch(config.settings, catalog);
    if (!input && !mappingsValid) {
      await beforeWrite('disable_invalid_mapping', company.id);
      await api.request('DELETE', '/apps/fattureincloud/config');
    }
    if (input) {
      await beforeWrite(input.action, company.id);
      if (!mappingsValid) {
        // A reconnected token may expose changed IDs or fiscal types. Disable
        // the previously published revision until the administrator repairs it.
        await api.request('DELETE', '/apps/fattureincloud/config');
      } else {
        await api.request('PUT', '/apps/fattureincloud/config', {
          revision: config.revision,
          company_id: company.id,
          config: crmConfig(config.settings, catalog),
        });
      }
      await api.data.set(key, config, { secret: true });
    }
    return reply({
      configured: true,
      company,
      catalog,
      settings: config.settings,
      error: mappingsValid ? undefined : 'mapping',
      revision: config.revision,
    });
  } finally {
    await releaseSettingsLock(db, install.id, access.holder);
  }
}
// Record the authorized attempt before the external write, without credentials or customer data.
async function audit(db: SqlDatabase, session: SessionClaims, action: string, company?: number) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS settings_audit (install_id TEXT,actor TEXT,action TEXT,company_id INTEGER,requested_at INTEGER)',
    )
    .run();
  await db
    .prepare('INSERT INTO settings_audit VALUES(?,?,?,?,?)')
    .bind(session.install_id, session.sub, action, company ?? null, Date.now())
    .run();
}
export function createWorker(deps: { fetch?: Fetch } = {}) {
  const fetcher = deps.fetch ?? fetch;
  const outbound: Fetch = (url, init) =>
    fetcher(url, {
      ...init,
      redirect: 'manual',
      signal: init?.signal ?? AbortSignal.timeout(8000),
    });
  const countryCache = new Map<
    string,
    { until: number; data: Array<{ id: string; name: string }> }
  >();
  let currencyCache: {
    until: number;
    data: Array<{ id: string; symbol: string; exchange_rate: string }>;
  } | null = null;
  const countriesFor = async (companyId: number, token: string) => {
    const cached = countryCache.get(String(companyId));
    if (cached !== undefined && cached.until > Date.now()) return cached.data;
    const data = await provider(token, outbound).countries();
    countryCache.set(String(companyId), { until: Date.now() + 10 * 60_000, data });
    return data;
  };
  const currencyFor = async (currency: string, token: string) => {
    if (currencyCache === null || currencyCache.until <= Date.now()) {
      currencyCache = {
        until: Date.now() + 10 * 60_000,
        data: await provider(token, outbound).currencies(),
      };
    }
    return currencyCache.data.find((entry) => entry.id === currency) ?? null;
  };
  return {
    async scheduled(env: Env): Promise<void> {
      await ensureSdkTables(env.DB);
      const store = d1InstallStore(env.DB);
      const app = createAppHandler({
        appId: manifest.id,
        baseUrl: appBaseUrl(manifest.base_url, env.APP_BASE_URL),
        manifest,
        assets,
        fetch: outbound,
        keys: await keysOf(env),
        store,
      });
      await env.DB.prepare(schema).run();
      await env.DB.prepare(scheduledCursorSchema).run();
      const savedCursor = await env.DB.prepare(
        "SELECT cursor FROM scheduled_install_cursor WHERE id = 'installations'",
      ).first<{ cursor: string }>();
      let cursor = savedCursor?.cursor ?? '';
      for (let scanned = 0; scanned < scheduledInstallBatchSize; scanned += 1) {
        const row = await env.DB.prepare(
          "SELECT key FROM amable_kv WHERE key LIKE 'install:%' AND key > ? ORDER BY key LIMIT 1",
        )
          .bind(cursor)
          .first<{ key: string }>();
        if (row === null) {
          cursor = '';
          break;
        }
        cursor = row.key;
        const installId = row.key.slice('install:'.length);
        const access = await acquireSettingsLock(env.DB, installId, false, 360_000);
        if (access === null) continue;
        try {
          const ctx = await app.contextFor(installId).catch(() => null);
          if (ctx === null) continue;
          const real = await ctx.api.installation();
          const installation = real as {
            id?: unknown;
            app_id?: unknown;
            status?: unknown;
            tenant?: { id?: unknown };
          };
          if (
            installation.status !== 'active' ||
            installation.id !== installId ||
            installation.app_id !== manifest.id ||
            installation.tenant?.id !== ctx.install.tenant.id
          )
            continue;
          const connection = await load(ctx);
          if (connection === null) continue;
          const claim = await ctx.api.request<{ jobs: unknown[] }>(
            'POST',
            '/apps/fattureincloud/jobs/claim',
            { limit: 1 },
          );
          for (const job of claim.jobs) {
            await processJob(ctx, job, outbound, countriesFor, currencyFor, {
              ...connection,
              companyId: connection.company.id,
            }).catch((error: unknown) => {
              const code = error instanceof Failure ? error.message : 'worker_failure';
              console.error('[fattureincloud] job handoff failed', code);
            });
          }
        } catch (error) {
          const code = error instanceof Failure ? error.message : 'installation_failure';
          console.error('[fattureincloud] scheduled installation failed', code);
        } finally {
          await releaseSettingsLock(env.DB, installId, access.holder);
        }
      }
      await env.DB.prepare(
        `INSERT INTO scheduled_install_cursor (id, cursor) VALUES ('installations', ?)
         ON CONFLICT(id) DO UPDATE SET cursor = excluded.cursor`,
      )
        .bind(cursor)
        .run();
    },
    async fetch(request: Request, env: Env) {
      const baseUrl = appBaseUrl(manifest.base_url, env.APP_BASE_URL, request);
      const store = d1InstallStore(env.DB);
      const app = createAppHandler({
        appId: manifest.id,
        baseUrl,
        manifest,
        assets,
        fetch: outbound,
        keys: await keysOf(env),
        store,
        screens: {
          '/ui/settings': async (request) => {
            const params = new URL(request.url).searchParams;
            try {
              const host = normalizeOrigin(params.get('host') ?? '');
              const claims = await verifySessionToken(params.get('session_token') ?? '', {
                audience: baseUrl,
                appId: manifest.id,
                fetch: outbound,
                isTrustedIssuer: (issuer) => issuer === host && store.hasOrigin(host),
              });
              const install = await store.get(claims.install_id);
              if (install && install.origin === host && authorized(claims, install.tenant.id))
                return settingsPage(host);
            } catch {
              return reply({ error: 'unauthorized' }, 401);
            }
            return reply({ error: 'forbidden' }, 403);
          },
        },
        screenApi: {
          '/api/settings': async (req, session, ctx) => {
            try {
              return await settings(req, session, ctx, app.contextFor, env.DB, outbound);
            } catch (error) {
              if (error instanceof Failure) return reply({ error: error.message }, error.status);
              return reply({ error: 'storage' }, 503);
            }
          },
        },
        calls: {
          '/privacy/erasure': async (body) => {
            const nested = body['data'] as { contact_id?: unknown } | undefined;
            const contactId = body['contact_id'] ?? nested?.contact_id;
            return { erased: typeof contactId === 'string' };
          },
          '/privacy/data': async (body, ctx) => {
            const nested = body['data'] as { contact_id?: unknown } | undefined;
            const contactId = body['contact_id'] ?? nested?.contact_id;
            if (typeof contactId !== 'string') return { data: null };
            return await ctx.api.request('POST', '/apps/fattureincloud/privacy/data', {
              contact_id: contactId,
            });
          },
        },
        async onEvent(event, ctx) {
          if (event.type === 'app.uninstalled') {
            await ctx.api.request('DELETE', '/apps/fattureincloud/config');
            await env.DB.prepare(schema).run();
            await env.DB.prepare('DELETE FROM settings_access WHERE id=?')
              .bind(ctx.install.id)
              .run();
          }
        },
      });
      return app.fetch(request);
    },
  };
}
