import { EmailProviderError, type DnsRecord, type EmailMarketingProvider } from '@amable/core';
import { isFirstLevelDomain, wwwParent, type DomainKind, type DomainStatus, type TenantDomain } from '@amable/api-types';
import { hasOwnFunction } from './hosts';
import { CF_DNS_RECORD_EXISTS, ZoneAutomationError, type ZoneAutomation } from './zone';
import { toIso } from '../crm/util';

export type { DomainKind, TenantDomain };

/** Edge paths a site on the customer's own hostname needs besides its landing paths. */
const SITE_EDGE_PATHS = ['/health', '/m/*', '/b/*'] as const;
const MAX_SITE_PATHS = 10;

export interface DomainDeps {
  readonly db: D1Database;
  readonly provider: EmailMarketingProvider;
  /** `null` = manual mode: records are shown, the customer creates them. */
  readonly zone: ZoneAutomation | null;
  /** Probe used in manual mode (no zone automation) to verify tracking / site hostnames. */
  readonly probeEdge: (hostname: string) => Promise<boolean>;
  readonly edgeHostname: string;
  /** Other hostnames of the installation itself (edge and app origins): never a workspace's web function. */
  readonly reservedHostnames?: readonly string[];
  readonly edgeScript: string;
  readonly now: () => number;
  readonly newId: () => string;
}

interface DomainRow {
  id: string;
  tenant_id: string;
  hostname: string;
  kind: DomainKind;
  status: DomainStatus;
  records: string;
  zone_id: string | null;
  paths: string;
  dns_applied_at: number | null;
  verified_at: number | null;
  checked_at: number | null;
  last_error: string | null;
  dns_changed_at: number | null;
  www_status: DomainStatus;
  www_error: string | null;
  /** The `www.` of the hostname is connected on its own. */
  www_used: number;
  created_at: number;
}

const SELECT_DOMAIN = `SELECT d.*, ${hasOwnFunction("'www.' || d.hostname")} AS www_used FROM domains d`;

export class DomainError extends Error {
  constructor(
    readonly status: 404 | 409 | 422 | 502 | 503,
    readonly code: string,
    message: string,
    readonly details?: ReadonlyArray<{ path: string; message: string }>,
  ) {
    super(message);
  }
}

/** Email provider failures as API errors (409 taken elsewhere, 503 retry later, 502 rejected). */
async function providerCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof EmailProviderError)) throw error;
    if (error.code === 'hostname_taken') throw new DomainError(409, 'hostname_taken', 'hostname already used by another sender');
    if (error.code === 'not_configured') throw new DomainError(409, 'email_not_configured', error.message);
    if (error.retryable) throw new DomainError(503, 'email_provider_unavailable', error.message);
    throw new DomainError(502, 'email_provider_error', error.message);
  }
}

/** What to remember of a failed attach: the record in the way has its own code. */
function attachProblem(error: unknown): string {
  if (!(error instanceof ZoneAutomationError)) return 'Cloudflare API unreachable';
  return error.codes.includes(CF_DNS_RECORD_EXISTS) ? 'dns_record_exists' : error.message.slice(0, 300);
}

const HOSTNAME_RE = /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;
const PATH_RE = /^\/[a-z0-9][a-z0-9\-_/]{0,62}$/;

function parseList<T>(raw: string): T[] {
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

export function normalizeHostname(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  return HOSTNAME_RE.test(host) ? host : null;
}

function normalizePath(input: string): string | null {
  const path = `/${input.trim().toLowerCase().replace(/^\/+|\/+$/g, '').replace(/\*$/, '')}`.replace(/\/+$/, '');
  return PATH_RE.test(path) ? path : null;
}

/** Workers Routes for a site served on some paths of an existing hostname. */
export function siteRoutes(hostname: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const own = paths.flatMap((p) => [`${hostname}${p}`, `${hostname}${p}/*`]);
  const edge = SITE_EDGE_PATHS.map((p) => `${hostname}${p}`);
  return [...new Set([...own, ...edge])];
}

/** Functions that take every path of their hostname (the edge answers them alone). */
const WHOLE_HOST_KINDS: readonly DomainKind[] = ['shortlink', 'portal'];

/** Functions of one hostname that cannot live together; email sending never touches the web side. */
function functionsConflict(a: { kind: DomainKind; paths: readonly string[] }, b: { kind: DomainKind; paths: readonly string[] }): boolean {
  if (a.kind === b.kind) return true;
  if (a.kind === 'sending' || b.kind === 'sending') return false;
  // Short links and the student portal answer every path (the portal origin holds the students'
  // session cookie: nothing else may run there); a site on some paths leaves the rest of the
  // host to the customer's own site.
  return WHOLE_HOST_KINDS.includes(a.kind) || WHOLE_HOST_KINDS.includes(b.kind) || a.paths.length > 0 || b.paths.length > 0;
}

export class DomainService {
  constructor(private readonly deps: DomainDeps) {}

  get automation(): 'cloudflare' | 'fake' | 'manual' {
    return this.deps.zone?.kind ?? 'manual';
  }

  /** The installation's own hosts serve every workspace (email links, webhooks, the edge origin). */
  private isReserved(hostname: string): boolean {
    return [this.deps.edgeHostname, ...(this.deps.reservedHostnames ?? [])].includes(hostname);
  }

  /**
   * Rule: a first-level domain comes with its `www.`, unless that hostname has a function of its
   * own. Not for a site on some paths: the rest of the host is the customer's, and Workers Routes
   * would take those paths from whatever site answers on the `www.`.
   */
  private wwwOf(row: DomainRow): string | null {
    const www = `www.${row.hostname}`;
    return row.kind === 'sending' || row.paths !== '[]' || row.www_used === 1 || !isFirstLevelDomain(row.hostname) || this.isReserved(www)
      ? null
      : www;
  }

  private toDomain(row: DomainRow): TenantDomain {
    const paths = parseList<string>(row.paths);
    const www = this.wwwOf(row);
    const hosts = www === null ? [row.hostname] : [row.hostname, www];
    return {
      id: row.id,
      hostname: row.hostname,
      kind: row.kind,
      status: row.status,
      records: row.kind === 'sending' ? parseList<DnsRecord>(row.records) : hosts.flatMap((h) => this.manualRecords(row.kind, h, paths)),
      paths,
      routes: row.kind === 'app' ? siteRoutes(row.hostname, paths) : [],
      zone_id: row.zone_id,
      dns_applied_at: toIso(row.dns_applied_at),
      verified_at: toIso(row.verified_at),
      checked_at: toIso(row.checked_at),
      last_error: row.last_error,
      www: www === null ? null : { hostname: www, status: row.www_status, last_error: row.www_error },
      dns_changed_at: toIso(row.dns_changed_at),
      created_at: new Date(row.created_at).toISOString(),
    };
  }

  private async row(tenantId: string, id: string): Promise<DomainRow> {
    const row = await this.deps.db
      .prepare(`${SELECT_DOMAIN} WHERE d.id = ? AND d.tenant_id = ?`)
      .bind(id, tenantId)
      .first<DomainRow>();
    if (row === null) throw new DomainError(404, 'not_found', 'domain not found');
    return row;
  }

  async list(tenantId: string): Promise<TenantDomain[]> {
    const rows = await this.deps.db
      .prepare(`${SELECT_DOMAIN} WHERE d.tenant_id = ? ORDER BY d.kind, d.created_at`)
      .bind(tenantId)
      .all<DomainRow>();
    return rows.results.map((r) => this.toDomain(r));
  }

  /** Provider-side tenant of a CRM tenant, created on first use. */
  async providerTenantId(tenantId: string): Promise<string> {
    const key = `postshiba_tenant:${tenantId}`;
    const row = await this.deps.db
      .prepare(`SELECT value FROM installation_meta WHERE key = ?`)
      .bind(key)
      .first<{ value: string }>();
    if (row !== null) return row.value;
    const tenant = await this.deps.db
      .prepare(`SELECT slug FROM tenants WHERE id = ?`)
      .bind(tenantId)
      .first<{ slug: string }>();
    const created = await providerCall(() => this.deps.provider.createTenant(tenant?.slug ?? tenantId, tenantId));
    await this.deps.db
      .prepare(`INSERT OR IGNORE INTO installation_meta (key, value) VALUES (?, ?)`)
      .bind(key, created.providerTenantId)
      .run();
    return created.providerTenantId;
  }

  private manualRecords(kind: DomainKind, hostname: string, paths: readonly string[]): DnsRecord[] {
    if (kind === 'app' && paths.length > 0) return [];
    return [{ type: 'CNAME', name: hostname, value: this.deps.edgeHostname }];
  }

  async add(
    tenantId: string,
    input: { kind: DomainKind; hostname: string; paths?: readonly string[] },
  ): Promise<TenantDomain> {
    const hostname = normalizeHostname(input.hostname);
    if (hostname === null) throw new DomainError(422, 'invalid_hostname', 'not a valid hostname');
    const paths: string[] = [];
    if (input.kind === 'app') {
      for (const raw of input.paths ?? []) {
        const path = normalizePath(raw);
        if (path === null) throw new DomainError(422, 'invalid_path', `invalid path: ${raw}`);
        if ((SITE_EDGE_PATHS as readonly string[]).some((p) => p.replace('/*', '') === path)) {
          throw new DomainError(422, 'invalid_path', `${path} is reserved`);
        }
        if (!paths.includes(path)) paths.push(path);
      }
      if (paths.length > MAX_SITE_PATHS) throw new DomainError(422, 'invalid_path', 'too many paths');
    }
    const taken = new DomainError(409, 'hostname_taken', 'hostname already connected');
    if (input.kind !== 'sending' && this.isReserved(hostname)) throw taken;
    // `www.example.com` comes with `example.com`: another workspace cannot take it, this one may
    // give it a function of its own (its site, next to short links on `example.com`).
    const parent = wwwParent(hostname);
    // One student portal per workspace: its hostname is where the magic links point.
    const portalExists = new DomainError(409, 'portal_exists', 'the workspace already has a portal domain');
    const hasPortal = async () =>
      input.kind === 'portal' &&
      (await this.deps.db
        .prepare(`SELECT 1 AS found FROM domains WHERE tenant_id = ? AND kind = 'portal' LIMIT 1`)
        .bind(tenantId)
        .first()) !== null;
    if (await hasPortal()) throw portalExists;
    const { results: connected } = await this.deps.db
      .prepare(
        `SELECT tenant_id, hostname, kind, paths FROM domains WHERE hostname = ?1 OR (hostname = ?2 AND kind <> 'sending')
         UNION ALL SELECT tenant_id, hostname, 'analytics' AS kind, '[]' AS paths FROM tracking_domains WHERE hostname = ?1`,
      )
      .bind(hostname, parent)
      .all<{ tenant_id: string; hostname: string; kind: DomainKind | 'analytics'; paths: string }>();
    for (const other of connected) {
      if (other.tenant_id !== tenantId) throw taken;
      if (other.hostname !== hostname) {
        // The same links on both hostnames: a second short link domain would split them.
        if (input.kind === 'shortlink' && other.kind === 'shortlink') throw taken;
        continue;
      }
      // The link hostname of an analytics site only leaves room for email sending.
      if (other.kind === 'analytics' ? input.kind !== 'sending' : functionsConflict({ kind: input.kind, paths }, { kind: other.kind, paths: parseList(other.paths) })) {
        throw taken;
      }
    }

    let records: DnsRecord[];
    let status: DomainStatus = 'pending';
    if (input.kind === 'sending') {
      const providerTenantId = await this.providerTenantId(tenantId);
      const verification = await providerCall(() => this.deps.provider.addDomain(providerTenantId, hostname));
      records = [...verification.records];
      if (verification.status === 'verified') status = 'verified';
    } else {
      records = this.manualRecords(input.kind, hostname, paths);
    }
    const id = this.deps.newId();
    const now = this.deps.now();
    // A hostname belongs to one workspace, a workspace has one portal: checked again in the
    // insert, two requests may add them at once.
    const inserted = await this.deps.db
      .prepare(
        `INSERT INTO domains (id, tenant_id, hostname, kind, status, records, paths, verified_at, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
          WHERE NOT EXISTS (SELECT 1 FROM domains
                             WHERE (hostname = ?3 OR (hostname = ?10 AND kind <> 'sending')) AND tenant_id <> ?2)
            AND NOT (?4 = 'portal' AND EXISTS (SELECT 1 FROM domains WHERE tenant_id = ?2 AND kind = 'portal'))`,
      )
      .bind(id, tenantId, hostname, input.kind, status, JSON.stringify(records), JSON.stringify(paths),
        status === 'verified' ? now : null, now, parent)
      .run();
    if (inserted.meta.changes === 0) throw (await hasPortal()) ? portalExists : taken;
    return this.toDomain(await this.row(tenantId, id));
  }

  /** Creates the records / Workers custom domain / routes on the customer's Cloudflare zone. */
  async applyDns(tenantId: string, id: string): Promise<TenantDomain> {
    const zone = this.deps.zone;
    if (zone === null) {
      throw new DomainError(409, 'automation_unavailable', 'no Cloudflare API token configured: create the records manually');
    }
    const row = await this.row(tenantId, id);
    const domain = this.toDomain(row);
    try {
      const found = await zone.findZone(row.hostname);
      if (found === null) throw new DomainError(422, 'zone_not_found', 'no Cloudflare zone of this account covers the hostname');
      if (row.kind === 'sending') {
        await zone.upsertRecords(found.id, domain.records);
      } else if (row.kind === 'app' && domain.paths.length > 0) {
        await zone.addWorkerRoutes(found.id, domain.routes, this.deps.edgeScript);
      } else {
        // First the `www.`: one attempt says every record in the way, and a `www.` that stays
        // where it is never blocks the domain.
        if (domain.www !== null) {
          const wwwError = await zone
            .attachWorkerDomain(found.id, domain.www.hostname, this.deps.edgeScript)
            .then(() => null, attachProblem);
          await this.deps.db
            .prepare(`UPDATE domains SET www_error = ? WHERE id = ? AND tenant_id = ?`)
            .bind(wwwError, id, tenantId)
            .run();
        }
        await zone.attachWorkerDomain(found.id, row.hostname, this.deps.edgeScript);
      }
      await this.deps.db
        .prepare(`UPDATE domains SET zone_id = ?, dns_applied_at = ?, last_error = NULL WHERE id = ? AND tenant_id = ?`)
        .bind(found.id, this.deps.now(), id, tenantId)
        .run();
    } catch (error) {
      if (error instanceof DomainError) throw error;
      const message = attachProblem(error);
      await this.deps.db
        .prepare(`UPDATE domains SET last_error = ? WHERE id = ? AND tenant_id = ?`)
        .bind(message, id, tenantId)
        .run();
      if (message === 'dns_record_exists') {
        throw new DomainError(
          409,
          'dns_record_exists',
          `Cloudflare DNS already has an A, AAAA or CNAME record named ${row.hostname}: delete it, then create the records again`,
          [{ path: 'hostname', message: row.hostname }],
        );
      }
      throw new DomainError(502, 'dns_automation_failed', message);
    }
    return this.toDomain(await this.row(tenantId, id));
  }

  /** Checks a domain: provider verification (sending) or an edge probe of `/health` (tracking / site / shortlink / portal). */
  async verify(tenantId: string, id: string): Promise<TenantDomain> {
    const row = await this.row(tenantId, id);
    const now = this.deps.now();
    let ok: boolean;
    let error: string | null = null;
    let records: DnsRecord[] | null = null;
    const www = this.wwwOf(row);
    let wwwOk: boolean | null = null;
    if (row.kind === 'sending') {
      const providerTenantId = await this.providerTenantId(tenantId);
      const result = await providerCall(() => this.deps.provider.verifyDomain(row.hostname, providerTenantId));
      ok = result.status === 'verified';
      if (result.records.length > 0) records = [...result.records];
      if (!ok) error = result.status === 'failed' ? 'records_invalid' : 'records_not_found_yet';
    } else {
      const probe = this.deps.zone === null ? this.deps.probeEdge : (h: string) => this.deps.zone?.probeEdge(h) ?? Promise.resolve(false);
      [ok, wwwOk] = await Promise.all([probe(row.hostname), www === null ? null : probe(www)]);
      if (!ok) error = 'edge_unreachable';
    }
    const next = (reached: boolean, before: DomainStatus): DomainStatus =>
      reached ? 'verified' : before === 'verified' ? 'failed' : 'pending';
    const status = next(ok, row.status);
    await this.deps.db
      .prepare(
        `UPDATE domains SET status = ?, checked_at = ?, last_error = ?, verified_at = CASE WHEN ? THEN COALESCE(verified_at, ?) ELSE verified_at END,
           records = COALESCE(?, records), dns_changed_at = CASE WHEN ? THEN NULL ELSE dns_changed_at END,
           www_status = ?, www_error = ? WHERE id = ? AND tenant_id = ?`,
      )
      .bind(status, now, error, ok ? 1 : 0, now, records === null ? null : JSON.stringify(records), ok ? 1 : 0,
        wwwOk === null ? row.www_status : next(wwwOk, row.www_status), wwwOk === false ? (row.www_error ?? 'edge_unreachable') : null, id, tenantId)
      .run();
    return this.toDomain(await this.row(tenantId, id));
  }

  /** Returns the removed domain (callers cascade per kind: the short links of a shortlink domain, the portal sessions of a portal domain). */
  async remove(tenantId: string, id: string): Promise<TenantDomain> {
    const row = await this.row(tenantId, id);
    const removeDomain = this.deps.provider.removeDomain?.bind(this.deps.provider);
    if (row.kind === 'sending' && removeDomain !== undefined) {
      const providerTenant = await this.deps.db
        .prepare(`SELECT value FROM installation_meta WHERE key = ?`)
        .bind(`postshiba_tenant:${tenantId}`)
        .first<{ value: string }>();
      if (providerTenant !== null) await providerCall(() => removeDomain(row.hostname, providerTenant.value));
    }
    await this.deps.db.prepare(`DELETE FROM domains WHERE id = ? AND tenant_id = ?`).bind(id, tenantId).run();
    return this.toDomain(row);
  }
}

const PROVIDER_TENANT_PREFIX = 'postshiba_tenant:';

/**
 * Sending domains with new DNS records reported by the control plane (managed
 * email moved to another cluster): stores the records to publish and flags the
 * domain; flags missing from the list were resolved there, so they are cleared.
 */
export async function applyDnsChanges(
  db: D1Database,
  changes: readonly { providerTenantId: string; hostname: string; records: readonly DnsRecord[]; detectedAt: string }[],
  now: number,
): Promise<number> {
  const { results: tenants } = await db
    .prepare(`SELECT key, value FROM installation_meta WHERE key LIKE '${PROVIDER_TENANT_PREFIX}%'`)
    .all<{ key: string; value: string }>();
  const tenantOf = new Map(tenants.map((r) => [r.value, r.key.slice(PROVIDER_TENANT_PREFIX.length)]));
  const flagged = new Set<string>();
  for (const change of changes) {
    const tenantId = tenantOf.get(change.providerTenantId);
    if (tenantId === undefined) continue;
    const hostname = change.hostname.toLowerCase();
    const detected = Date.parse(change.detectedAt);
    await db
      .prepare(
        `UPDATE domains SET records = ?, dns_changed_at = COALESCE(dns_changed_at, ?)
          WHERE tenant_id = ? AND hostname = ? AND kind = 'sending'`,
      )
      .bind(JSON.stringify(change.records), Number.isFinite(detected) ? detected : now, tenantId, hostname)
      .run();
    flagged.add(`${tenantId}\n${hostname}`);
  }
  const { results: open } = await db
    .prepare(`SELECT id, tenant_id, hostname FROM domains WHERE dns_changed_at IS NOT NULL`)
    .all<{ id: string; tenant_id: string; hostname: string }>();
  for (const row of open) {
    if (!flagged.has(`${row.tenant_id}\n${row.hostname}`)) {
      await db.prepare(`UPDATE domains SET dns_changed_at = NULL WHERE id = ?`).bind(row.id).run();
    }
  }
  return flagged.size;
}
