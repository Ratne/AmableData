import { EmailProviderError, FakeEmailMarketingProvider } from '@amable/core';
import { createD1MigrationStore, installationMigrations, runMigrations } from '@amable/db';
import { isFirstLevelDomain, wwwParent } from '@amable/api-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideAuthServices } from '../src/auth/services';
import { overrideDomainDeps } from '../src/domains/runtime';
import { applyDnsChanges, DomainService, normalizeHostname, siteRoutes, type DomainDeps, type TenantDomain } from '../src/domains/service';
import { CloudflareZoneAutomation, FakeZoneAutomation, zoneCandidates } from '../src/domains/zone';
import { createShimD1 } from './helpers/d1-shim';
import { addMember, createHarness, login, seedTenant, seedUser, stepUp, type Harness } from './helpers/harness';

let h: Harness;
let provider: FakeEmailMarketingProvider;
let seq = 0;

function deps(overrides: Partial<DomainDeps> = {}): DomainDeps {
  return {
    db: h.env.DB,
    provider,
    zone: new FakeZoneAutomation(h.env.DB),
    probeEdge: () => Promise.resolve(false),
    edgeHostname: 'edge.example.net',
    edgeScript: 'amable-edge',
    now: () => h.clock.now,
    newId: () => `dom_${String(++seq)}`,
    ...overrides,
  };
}

beforeEach(async () => {
  h = await createHarness();
  await seedTenant(h, 'acme');
  provider = new FakeEmailMarketingProvider();
});

afterEach(() => {
  overrideDomainDeps(null);
  overrideAuthServices(null);
});

describe('hostnames and routes', () => {
  it('normalizes hostnames and lists zone candidates', () => {
    expect(normalizeHostname('https://Mail.Example.com/path')).toBe('mail.example.com');
    expect(normalizeHostname('localhost')).toBeNull();
    expect(normalizeHostname('10.0.0.1')).toBeNull();
    expect(zoneCandidates('a.b.example.co')).toEqual(['a.b.example.co', 'b.example.co', 'example.co']);
    expect(siteRoutes('www.example.com', ['/offers'])).toEqual([
      'www.example.com/offers',
      'www.example.com/offers/*',
      'www.example.com/health',
      'www.example.com/m/*',
      'www.example.com/b/*',
    ]);
  });
});

describe('the www. of a first-level domain', () => {
  const zoneState = async (name: string) => {
    const row = await h.env.DB.prepare(`SELECT value FROM installation_meta WHERE key = ?`).bind(`dev_zone:${name}`).first<{ value: string }>();
    return JSON.parse(row?.value ?? '{}') as { workerDomains: string[]; routes: string[] };
  };
  const wwwOf = async (service: DomainService, id: string) => (await service.list('t_acme')).find((d) => d.id === id)?.www ?? null;

  it('tells first-level domains from their subdomains', () => {
    for (const host of ['example.com', 'my-example.it', 'example.co.uk', 'example.com.br']) expect(isFirstLevelDomain(host), host).toBe(true);
    for (const host of ['www.example.com', 'go.example.com', 'co.example.it', 'go.example.co.uk', 'www.example.co.uk']) {
      expect(isFirstLevelDomain(host), host).toBe(false);
    }
    expect(['www.example.com', 'example.com', 'www.go.example.com'].map(wwwParent)).toEqual(['example.com', 'example.com', 'www.go.example.com']);
  });

  it('is connected, created and verified with the domain, for every web function', async () => {
    const service = new DomainService(deps());
    for (const [kind, hostname] of [['shortlink', 'links.it'], ['app', 'site.it'], ['portal', 'school.it'], ['tracking', 'track.it']] as const) {
      const added = await service.add('t_acme', { kind, hostname });
      const www = `www.${hostname}`;
      expect(added.www, kind).toEqual({ hostname: www, status: 'pending', last_error: null });
      expect(added.records.map((r) => r.name)).toEqual([hostname, www]);
      await service.applyDns('t_acme', added.id);
      expect((await zoneState(hostname)).workerDomains.sort()).toEqual([hostname, www]);
      expect(await service.verify('t_acme', added.id)).toMatchObject({ status: 'verified', www: { status: 'verified', last_error: null } });
    }
    const paths = await service.add('t_acme', { kind: 'app', hostname: 'paths.it', paths: ['/offers'] });
    // The rest of that host is the customer's site: its www. may be another one, so it stays a choice.
    expect([paths.www, paths.routes]).toEqual([null, siteRoutes('paths.it', ['/offers'])]);
    await service.applyDns('t_acme', paths.id);
    expect((await zoneState('paths.it')).routes).toEqual(siteRoutes('paths.it', ['/offers']));
    expect((await service.add('t_acme', { kind: 'app', hostname: 'www.paths.it', paths: ['/offers'] })).routes).toContain('www.paths.it/offers/*');

    expect((await service.add('t_acme', { kind: 'shortlink', hostname: 'go.links.it' })).www).toBeNull();
    const sending = await service.add('t_acme', { kind: 'sending', hostname: 'mail-only.it' });
    expect([sending.www, sending.records.some((r) => r.name.startsWith('www.'))]).toEqual([null, false]);
  });

  it('a domain connected before the rule gets it with the usual two buttons', async () => {
    await h.env.DB.prepare(
      `INSERT INTO domains (id, tenant_id, hostname, kind, status, records, verified_at, created_at)
       VALUES ('dom_old', 't_acme', 'old.it', 'shortlink', 'verified', '[{"type":"CNAME","name":"old.it","value":"edge.example.net"}]', 1, 1)`,
    ).run();
    const service = new DomainService(deps());
    expect((await service.list('t_acme'))[0]).toMatchObject({ status: 'verified', www: { hostname: 'www.old.it', status: 'pending' } });
    await service.applyDns('t_acme', 'dom_old');
    expect(await service.verify('t_acme', 'dom_old')).toMatchObject({ status: 'verified', www: { status: 'verified' } });
  });

  it('belongs to the workspace of the domain, which may give it another function', async () => {
    await seedTenant(h, 'other');
    const service = new DomainService(deps());
    const links = await service.add('t_acme', { kind: 'shortlink', hostname: 'links.it' });
    const taken = { status: 409, code: 'hostname_taken' };
    for (const kind of ['app', 'shortlink', 'tracking', 'sending'] as const) {
      await expect(service.add('t_other', { kind, hostname: 'www.links.it' }), kind).rejects.toMatchObject(taken);
    }
    // The same links on both: a second short link domain would split them.
    await expect(service.add('t_acme', { kind: 'shortlink', hostname: 'www.links.it' })).rejects.toMatchObject(taken);
    const site = await service.add('t_acme', { kind: 'app', hostname: 'www.links.it' });
    expect(await wwwOf(service, links.id)).toBeNull();
    await service.applyDns('t_acme', links.id);
    expect((await zoneState('links.it')).workerDomains).toEqual(['links.it']);
    await service.remove('t_acme', site.id);
    expect(await wwwOf(service, links.id)).toMatchObject({ hostname: 'www.links.it' });

    // A www. another workspace already had stays there, and email sending never claims one.
    await service.add('t_other', { kind: 'app', hostname: 'www.theirs.it' });
    expect((await service.add('t_acme', { kind: 'shortlink', hostname: 'theirs.it' })).www).toBeNull();
    await service.add('t_acme', { kind: 'sending', hostname: 'mail-only.it' });
    expect((await service.add('t_other', { kind: 'app', hostname: 'www.mail-only.it' })).kind).toBe('app');
  });

  it('two workspaces adding a domain and its www. at once: the www. goes with the domain', async () => {
    await seedTenant(h, 'other');
    const service = new DomainService(deps());
    const [domain, www] = await Promise.allSettled([
      service.add('t_acme', { kind: 'shortlink', hostname: 'race.it' }),
      service.add('t_other', { kind: 'app', hostname: 'www.race.it' }),
    ]);
    expect(domain).toMatchObject({ status: 'fulfilled', value: { www: { hostname: 'www.race.it' } } });
    expect(www).toMatchObject({ status: 'rejected', reason: { code: 'hostname_taken' } });
  });

  it("never takes the installation's own hostname", async () => {
    const service = new DomainService(deps({ reservedHostnames: ['www.crm.it'] }));
    const links = await service.add('t_acme', { kind: 'shortlink', hostname: 'crm.it' });
    expect(links.www).toBeNull();
    await service.applyDns('t_acme', links.id);
    expect((await zoneState('crm.it')).workerDomains).toEqual(['crm.it']);
  });
});

describe('domain wizard', () => {
  it('sending domain: provider records, DNS on the zone, verification unblocks sending', async () => {
    const service = new DomainService(deps());
    const domain = await service.add('t_acme', { kind: 'sending', hostname: 'mail.example.com' });
    expect(domain.status).toBe('pending');
    expect(domain.records[0]).toMatchObject({ type: 'TXT', name: 'mail.example.com' });
    const meta = await h.env.DB.prepare(`SELECT value FROM installation_meta WHERE key = 'postshiba_tenant:t_acme'`).first<{ value: string }>();
    expect(meta?.value).toBe('fake-tenant-acme');

    const applied = await service.applyDns('t_acme', domain.id);
    expect(applied.zone_id).toBe('example.com');
    const zone = await h.env.DB.prepare(`SELECT value FROM installation_meta WHERE key = 'dev_zone:example.com'`).first<{ value: string }>();
    expect(JSON.parse(zone?.value ?? '{}')).toMatchObject({ records: [{ type: 'TXT', name: 'mail.example.com' }] });

    expect((await service.verify('t_acme', domain.id)).status).toBe('pending');
    provider.domains.set('mail.example.com', { domain: 'mail.example.com', status: 'verified', records: [] });
    const verified = await service.verify('t_acme', domain.id);
    expect(verified).toMatchObject({ status: 'verified', last_error: null });
    expect(verified.verified_at).not.toBeNull();
  });

  it('tracking and site domains verify through the edge probe after the zone changes', async () => {
    const service = new DomainService(deps());
    const tracking = await service.add('t_acme', { kind: 'tracking', hostname: 'links.example.com' });
    expect(tracking.records).toEqual([{ type: 'CNAME', name: 'links.example.com', value: 'edge.example.net' }]);
    expect((await service.verify('t_acme', tracking.id)).status).toBe('pending');
    await service.applyDns('t_acme', tracking.id);
    expect((await service.verify('t_acme', tracking.id)).status).toBe('verified');

    const site = await service.add('t_acme', { kind: 'app', hostname: 'www.example.com', paths: ['offers/', '/Book'] });
    expect(site.paths).toEqual(['/offers', '/book']);
    expect(site.records).toEqual([]);
    await service.applyDns('t_acme', site.id);
    expect((await service.verify('t_acme', site.id)).status).toBe('verified');

    await expect(service.add('t_acme', { kind: 'app', hostname: 'www.example.com' })).rejects.toMatchObject({ code: 'hostname_taken' });
    await expect(service.add('t_acme', { kind: 'app', hostname: 'x.example.com', paths: ['/m'] })).rejects.toMatchObject({ code: 'invalid_path' });
  });

  it('one hostname can send email and serve the site, only inside its workspace', async () => {
    await seedTenant(h, 'other');
    const service = new DomainService(deps());
    const sending = await service.add('t_acme', { kind: 'sending', hostname: 'example.com' });
    const site = await service.add('t_acme', { kind: 'app', hostname: 'example.com' });
    const tracking = await service.add('t_acme', { kind: 'tracking', hostname: 'example.com' });
    const www = await service.add('t_acme', { kind: 'app', hostname: 'www.example.com' });
    expect(www.records).toEqual([{ type: 'CNAME', name: 'www.example.com', value: 'edge.example.net' }]);
    expect((await service.list('t_acme')).map((d) => [d.kind, d.hostname])).toEqual([
      ['app', 'example.com'],
      ['app', 'www.example.com'],
      ['sending', 'example.com'],
      ['tracking', 'example.com'],
    ]);

    const taken = { status: 409, code: 'hostname_taken' };
    for (const kind of ['sending', 'app', 'tracking', 'shortlink'] as const) {
      await expect(service.add('t_acme', { kind, hostname: 'example.com' })).rejects.toMatchObject(taken);
      await expect(service.add('t_other', { kind, hostname: 'example.com' })).rejects.toMatchObject(taken);
    }

    // Each function is verified and removed on its own.
    await service.applyDns('t_acme', site.id);
    expect((await service.verify('t_acme', site.id)).status).toBe('verified');
    expect((await service.list('t_acme')).find((d) => d.id === sending.id)?.status).toBe('pending');
    await service.remove('t_acme', site.id);
    expect(provider.domains.has('example.com')).toBe(true);
    expect((await service.list('t_acme')).map((d) => d.id).sort()).toEqual([sending.id, tracking.id, www.id].sort());
  });

  it('a site on some paths never shares its hostname with a function that takes the whole host', async () => {
    const service = new DomainService(deps());
    await service.add('t_acme', { kind: 'app', hostname: 'www.example.com', paths: ['/offers'] });
    await service.add('t_acme', { kind: 'sending', hostname: 'www.example.com' });
    for (const kind of ['tracking', 'shortlink'] as const) {
      await expect(service.add('t_acme', { kind, hostname: 'www.example.com' })).rejects.toMatchObject({ code: 'hostname_taken' });
    }
    await service.add('t_acme', { kind: 'tracking', hostname: 'links.example.com' });
    await expect(service.add('t_acme', { kind: 'app', hostname: 'links.example.com', paths: ['/x'] })).rejects.toMatchObject({ code: 'hostname_taken' });
  });

  it('portal: whole host as a Workers custom domain, shared only with email sending, one per workspace', async () => {
    await seedTenant(h, 'other');
    const service = new DomainService(deps());
    const portal = await service.add('t_acme', { kind: 'portal', hostname: 'learn.example.com' });
    expect(portal).toMatchObject({ kind: 'portal', status: 'pending', routes: [], paths: [] });
    expect(portal.records).toEqual([{ type: 'CNAME', name: 'learn.example.com', value: 'edge.example.net' }]);
    expect((await service.verify('t_acme', portal.id)).status).toBe('pending');
    const applied = await service.applyDns('t_acme', portal.id);
    expect(applied.zone_id).toBe('example.com');
    const zone = await h.env.DB.prepare(`SELECT value FROM installation_meta WHERE key = 'dev_zone:example.com'`).first<{ value: string }>();
    expect(JSON.parse(zone?.value ?? '{}')).toMatchObject({ workerDomains: ['learn.example.com'], routes: [] });
    expect((await service.verify('t_acme', portal.id)).status).toBe('verified');

    // Email sending may share the hostname; nothing that serves web pages may.
    await service.add('t_acme', { kind: 'sending', hostname: 'learn.example.com' });
    for (const kind of ['app', 'tracking', 'shortlink'] as const) {
      await expect(service.add('t_acme', { kind, hostname: 'learn.example.com' })).rejects.toMatchObject({ status: 409, code: 'hostname_taken' });
    }
    await service.add('t_acme', { kind: 'app', hostname: 'www.example.com' });
    await expect(service.add('t_acme', { kind: 'portal', hostname: 'www.example.com' })).rejects.toMatchObject({ code: 'portal_exists' });
    await service.add('t_acme', { kind: 'tracking', hostname: 'links.example.com' });
    await expect(service.add('t_other', { kind: 'portal', hostname: 'links.example.com' })).rejects.toMatchObject({ code: 'hostname_taken' });

    // One portal per workspace, also when two requests race; another workspace has its own.
    await expect(service.add('t_acme', { kind: 'portal', hostname: 'courses.example.com' })).rejects.toMatchObject({ status: 409, code: 'portal_exists' });
    await service.remove('t_acme', portal.id);
    const raced = await Promise.allSettled([
      service.add('t_acme', { kind: 'portal', hostname: 'a.example.com' }),
      service.add('t_acme', { kind: 'portal', hostname: 'b.example.com' }),
    ]);
    expect(raced.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(raced.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'portal_exists' } });
    expect((await service.add('t_other', { kind: 'portal', hostname: 'learn.other.com' })).kind).toBe('portal');
  });

  it("the installation's own hostnames are never a workspace's web function", async () => {
    const service = new DomainService(deps({ reservedHostnames: ['edge.example.org', 'app.example.org'] }));
    for (const hostname of ['edge.example.net', 'edge.example.org', 'app.example.org']) {
      for (const kind of ['portal', 'shortlink', 'app', 'tracking'] as const) {
        await expect(service.add('t_acme', { kind, hostname })).rejects.toMatchObject({ status: 409, code: 'hostname_taken' });
      }
    }
    expect((await service.add('t_acme', { kind: 'sending', hostname: 'edge.example.org' })).kind).toBe('sending');
  });

  it('two workspaces adding the same hostname at once: only one gets it', async () => {
    await seedTenant(h, 'other');
    const service = new DomainService(deps());
    const results = await Promise.allSettled([
      service.add('t_acme', { kind: 'app', hostname: 'race.example.com' }),
      service.add('t_other', { kind: 'tracking', hostname: 'race.example.com' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'hostname_taken' } });
  });

  it('sending domain removal deletes it at the provider; provider failures become API errors', async () => {
    const service = new DomainService(deps());
    const domain = await service.add('t_acme', { kind: 'sending', hostname: 'mail.example.com' });
    await service.remove('t_acme', domain.id);
    expect(provider.domains.has('mail.example.com')).toBe(false);

    provider.addDomain = () => Promise.reject(new EmailProviderError('busy', true, 503));
    await expect(service.add('t_acme', { kind: 'sending', hostname: 'news.example.com' })).rejects.toMatchObject({ status: 503, code: 'email_provider_unavailable' });
    provider.addDomain = () => Promise.reject(new EmailProviderError('taken', false, 409, null, 'hostname_taken'));
    await expect(service.add('t_acme', { kind: 'sending', hostname: 'news.example.com' })).rejects.toMatchObject({ status: 409, code: 'hostname_taken' });
    const rows = await h.env.DB.prepare(`SELECT hostname FROM domains WHERE tenant_id = 't_acme'`).all();
    expect(rows.results).toEqual([]);
  });

  it('never writes a second DMARC policy on the zone', async () => {
    const zone = new FakeZoneAutomation(h.env.DB);
    const dmarc = { type: 'TXT' as const, name: '_dmarc.example.com', value: 'v=DMARC1; p=none;', unlessPrefix: 'v=DMARC1' };
    await zone.upsertRecords('example.com', [{ type: 'TXT', name: '_dmarc.example.com', value: 'v=DMARC1; p=reject;' }]);
    expect(await zone.upsertRecords('example.com', [dmarc])).toBe(0);
    expect(await zone.upsertRecords('example.com', [{ ...dmarc, name: '_dmarc.mail.example.com' }])).toBe(1);
  });

  it('manual mode refuses DNS automation and probes the hostname', async () => {
    const probed: string[] = [];
    const service = new DomainService(deps({ zone: null, probeEdge: (host) => { probed.push(host); return Promise.resolve(true); } }));
    const tracking = await service.add('t_acme', { kind: 'tracking', hostname: 'links.example.com' });
    await expect(service.applyDns('t_acme', tracking.id)).rejects.toMatchObject({ code: 'automation_unavailable' });
    expect((await service.verify('t_acme', tracking.id)).status).toBe('verified');
    expect(probed).toEqual(['links.example.com']);
  });
});

describe('domain_functions migration', () => {
  it('keeps every connected domain and column, and the cascade on the workspace', async () => {
    const { db } = createShimD1();
    const store = createD1MigrationStore(db, { metaTable: 'installation_meta' });
    await runMigrations(store, installationMigrations.filter((m) => m.id < 20));
    const columns = async () =>
      (await db.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('domains') ORDER BY name`).all()).results;
    const before = await columns();
    await db.prepare(`INSERT INTO tenants (id, slug, name, created_at) VALUES ('t1', 'acme', 'Acme', 1)`).run();
    await db
      .prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, created_at, records, zone_id, paths, dns_applied_at, verified_at, checked_at, last_error, dns_changed_at)
         VALUES ('d1', 't1', 'example.com', 'sending', 'verified', 2, '[{"type":"TXT"}]', 'z1', '["/a"]', 3, 4, 5, 'x', 6), ('d2', 't1', 'www.example.com', 'app', 'pending', 7, '[]', NULL, '[]', NULL, NULL, NULL, NULL, NULL)`,
      )
      .run();
    const rows = async () => (await db.prepare(`SELECT * FROM domains ORDER BY id`).all()).results;
    const saved = await rows();

    await runMigrations(store, installationMigrations.filter((m) => m.id <= 20));
    expect(await rows()).toEqual(saved);
    expect(await columns()).toEqual(before);
    const add = async (id: string, kind: string) =>
      db.prepare(`INSERT INTO domains (id, tenant_id, hostname, kind, created_at) VALUES (?, 't1', 'example.com', ?, 8)`).bind(id, kind).run();
    await add('d3', 'app');
    await expect(add('d4', 'app')).rejects.toThrow(/UNIQUE/);
    await db.prepare(`DELETE FROM tenants WHERE id = 't1'`).run();
    expect(await rows()).toEqual([]);
  });

  it('a migration with a lower id released later does not lower the schema version', async () => {
    const { db } = createShimD1();
    const store = createD1MigrationStore(db, { metaTable: 'installation_meta' });
    await runMigrations(store, installationMigrations);
    const version = () => db.prepare(`SELECT value FROM installation_meta WHERE key = 'schema_version'`).first<{ value: string }>();
    const latest = await version();
    await store.apply({ id: 0, name: 'late', statements: ['CREATE TABLE late (id TEXT)'] });
    expect(await version()).toEqual(latest);
  });
});

describe('Cloudflare zone automation (fake HTTP)', () => {
  it('finds the zone, creates missing records and Workers Routes, attaches custom domains', async () => {
    const calls: string[] = [];
    const reply = (result: unknown) => new Response(JSON.stringify({ success: true, result }), { status: 200 });
    const zone = new CloudflareZoneAutomation('token', (input, init) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${input.replace('https://api.cloudflare.com/client/v4', '')}`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
      if (input.includes('/zones?name=www.example.com')) return Promise.resolve(reply([]));
      if (input.includes('/zones?name=example.com')) return Promise.resolve(reply([{ id: 'z1', name: 'example.com', account: { id: 'acc' } }]));
      if (input.includes('/dns_records?type=TXT&name=_dmarc')) return Promise.resolve(reply([{ id: 'r2', content: '"v=DMARC1; p=reject"' }]));
      if (input.includes('/dns_records?type=TXT')) return Promise.resolve(reply([{ id: 'r1', content: 'v=spf1 old' }]));
      if (input.includes('/dns_records?type=CNAME')) return Promise.resolve(reply([]));
      if (input.endsWith('/workers/routes') && method === 'GET') return Promise.resolve(reply([{ pattern: 'www.example.com/health' }]));
      return Promise.resolve(reply({}));
    });
    expect(await zone.findZone('www.example.com')).toEqual({ id: 'z1', name: 'example.com' });
    expect(
      await zone.upsertRecords('z1', [
        { type: 'TXT', name: 'mail.example.com', value: 'v=spf1 include:x ~all' },
        { type: 'CNAME', name: 'k._domainkey.mail.example.com', value: 'k.dkim.example.net' },
        { type: 'TXT', name: '_dmarc.example.com', value: 'v=DMARC1; p=none;', unlessPrefix: 'v=DMARC1' },
      ]),
    ).toBe(2);
    expect(await zone.addWorkerRoutes('z1', ['www.example.com/offers*', 'www.example.com/health'], 'amable-edge')).toBe(1);
    await zone.attachWorkerDomain('z1', 'links.example.com', 'amable-edge');
    expect(calls).toContain('POST /zones/z1/dns_records');
    expect(calls).toContain('POST /zones/z1/workers/routes');
    expect(calls).toContain('PUT /accounts/acc/workers/domains');
  });
});

describe('a DNS record of the customer in the way of a Workers custom domain', () => {
  /** Cloudflare API of one zone; `failure` is what the custom domain request answers. */
  function cloudflare(failure: () => { code: number; message: string } | null) {
    const bodies: unknown[] = [];
    const reply = (status: number, body: object) => Promise.resolve(new Response(JSON.stringify(body), { status }));
    const zone = new CloudflareZoneAutomation('token', (input, init) => {
      if (input.includes('/zones?name=example.com')) return reply(200, { success: true, result: [{ id: 'z1', name: 'example.com', account: { id: 'acc' } }] });
      if (!input.endsWith('/accounts/acc/workers/domains')) return reply(200, { success: true, result: [] });
      bodies.push(JSON.parse(init?.body as string));
      const error = failure();
      return error === null ? reply(200, { success: true, result: {} }) : reply(409, { success: false, errors: [error], result: null });
    });
    return { zone, bodies };
  }
  const recordExists = {
    code: 100117,
    message: "Hostname 'example.com' already has externally managed DNS records (A, CNAME, etc). Delete them first or try a different hostname.",
  };

  it('says which record to delete, never overwrites it, and works once it is gone', async () => {
    let failure: typeof recordExists | null = recordExists;
    const { zone, bodies } = cloudflare(() => failure);
    overrideDomainDeps(() => deps({ zone }));
    const owner = await seedUser(h, { email: 'owner@acme.test' });
    await addMember(h, owner.id, 't_acme', 'owner');
    const o = await login(h, owner.email);
    await stepUp(h, o);
    const { id } = (await o.post('/api/v2/t/acme/domains', { kind: 'app', hostname: 'example.com' })).body as { id: string };

    const refused = await o.post(`/api/v2/t/acme/domains/${id}/apply-dns`);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'dns_record_exists', details: [{ path: 'hostname', message: 'example.com' }] });
    // One attempt names both records in the way.
    expect(bodies).toEqual(
      ['www.example.com', 'example.com'].map((hostname) => ({ hostname, service: 'amable-edge', zone_id: 'z1', environment: 'production' })),
    );
    const [saved] = (await o.get('/api/v2/t/acme/domains')).body.data as TenantDomain[];
    expect(saved).toMatchObject({ last_error: 'dns_record_exists', dns_applied_at: null, www: { last_error: 'dns_record_exists' } });

    failure = null;
    const applied = await o.post(`/api/v2/t/acme/domains/${id}/apply-dns`);
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ zone_id: 'z1', last_error: null, www: { last_error: null } });
  });

  it('a www. used by something else is reported and never stops the domain', async () => {
    let problem = recordExists;
    const { zone, bodies } = cloudflare(() => {
      const { hostname } = bodies.at(-1) as { hostname: string };
      return hostname.startsWith('www.') ? problem : null;
    });
    zone.probeEdge = (hostname) => Promise.resolve(!hostname.startsWith('www.'));
    const service = new DomainService(deps({ zone }));
    const { id } = await service.add('t_acme', { kind: 'shortlink', hostname: 'example.com' });
    expect(await service.applyDns('t_acme', id)).toMatchObject({
      zone_id: 'z1',
      last_error: null,
      dns_applied_at: expect.any(String) as string,
      www: { status: 'pending', last_error: 'dns_record_exists' },
    });
    expect(await service.verify('t_acme', id)).toMatchObject({
      status: 'verified',
      last_error: null,
      www: { status: 'pending', last_error: 'dns_record_exists' },
    });

    // On another Worker (`override_existing_origin` is never sent): Cloudflare refuses, the reason is kept.
    const message = "Hostname 'www.example.com' already in use by another Worker";
    problem = { code: 100116, message };
    expect(await service.applyDns('t_acme', id)).toMatchObject({ last_error: null, www: { last_error: expect.stringContaining(message) as string } });
    expect(JSON.stringify(bodies)).not.toContain('override');
  });

  it('keeps the answer of Cloudflare for any other failure', async () => {
    const message = "Hostname 'example.com' already in use by another Worker";
    const service = new DomainService(deps({ zone: cloudflare(() => ({ code: 100116, message })).zone }));
    const site = await service.add('t_acme', { kind: 'app', hostname: 'example.com' });
    await expect(service.applyDns('t_acme', site.id)).rejects.toMatchObject({ status: 502, code: 'dns_automation_failed' });
    expect((await service.list('t_acme'))[0]?.last_error).toContain(message);
  });
});

describe('domain REST API', () => {
  it('requires domains:manage; sending status is readable by marketers', async () => {
    overrideDomainDeps(() => deps());
    const owner = await seedUser(h, { email: 'owner@acme.test' });
    const marketer = await seedUser(h, { email: 'mk@acme.test' });
    await addMember(h, owner.id, 't_acme', 'owner');
    await addMember(h, marketer.id, 't_acme', 'marketer');
    const o = await login(h, owner.email);
    const m = await login(h, marketer.email);
    expect((await m.get('/api/v2/t/acme/domains')).status).toBe(403);
    const status = await m.get('/api/v2/t/acme/domains/sending-status');
    expect(status.body).toMatchObject({ state: 'unverified', can_send: false });

    const input = { kind: 'sending', hostname: 'mail.acme.test' };
    expect((await o.post('/api/v2/t/acme/domains', input)).body.error).toBe('step_up_required');
    await stepUp(h, o);
    const created = await o.post('/api/v2/t/acme/domains', input);
    expect(created.status).toBe(201);
    provider.domains.set('mail.acme.test', { domain: 'mail.acme.test', status: 'verified', records: [] });
    const verified = await o.post(`/api/v2/t/acme/domains/${created.body.id as string}/verify`);
    expect(verified.body.status).toBe('verified');
    const after = await m.get('/api/v2/t/acme/domains/sending-status');
    expect(after.body).toMatchObject({ state: 'verified', can_send: true, verified_domains: ['mail.acme.test'] });
    const list = await o.get('/api/v2/t/acme/domains');
    expect(list.body).toMatchObject({ automation: 'fake' });
  });

  it('a DNS change reported by the control plane stays flagged until the domain verifies again', async () => {
    overrideDomainDeps(() => deps());
    const owner = await seedUser(h, { email: 'owner@acme.test' });
    await addMember(h, owner.id, 't_acme', 'owner');
    const o = await login(h, owner.email);
    await stepUp(h, o);
    const created = await o.post('/api/v2/t/acme/domains', { kind: 'sending', hostname: 'mail.acme.test' });
    provider.domains.set('mail.acme.test', { domain: 'mail.acme.test', status: 'verified', records: [] });
    await o.post(`/api/v2/t/acme/domains/${created.body.id as string}/verify`);

    const records = [{ type: 'CNAME' as const, name: 'ps._domainkey.mail.acme.test', value: 'new.customers.postshiba.com' }];
    expect(
      await applyDnsChanges(h.env.DB, [{ providerTenantId: 'fake-tenant-acme', hostname: 'mail.acme.test', records, detectedAt: '2026-10-15T10:00:00.000Z' }], h.clock.now),
    ).toBe(1);
    const flagged = (await o.get('/api/v2/t/acme/domains')).body.data as TenantDomain[];
    expect(flagged[0]).toMatchObject({ status: 'verified', records, dns_changed_at: '2026-10-15T10:00:00.000Z' });
    expect((await o.get('/api/v2/t/acme/domains/sending-status')).body).toMatchObject({ can_send: true, dns_update_needed: ['mail.acme.test'] });

    provider.domains.set('mail.acme.test', { domain: 'mail.acme.test', status: 'pending', records });
    expect((await o.post(`/api/v2/t/acme/domains/${created.body.id as string}/verify`)).body).toMatchObject({ status: 'failed', dns_changed_at: '2026-10-15T10:00:00.000Z' });
    provider.domains.set('mail.acme.test', { domain: 'mail.acme.test', status: 'verified', records });
    expect((await o.post(`/api/v2/t/acme/domains/${created.body.id as string}/verify`)).body).toMatchObject({ status: 'verified', dns_changed_at: null });
    expect((await o.get('/api/v2/t/acme/domains/sending-status')).body).toMatchObject({ dns_update_needed: [] });
  });
});
