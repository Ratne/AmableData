import {
  type AutomationGraph,
  type AutomationDestinationInfo,
  type AutomationDestinationWrite,
  type AutomationLibraryInfo,
  type AutomationRuntimeCatalog,
  type AutomationRuntimeSettings,
  destinationWriteSchema,
  runtimeSettingsPatchSchema,
} from '@amable/api-types';
import { assertSafeUrl, type SecretBox } from '@amable/auth/security';
import { first, type SqlDb } from '../../crm/db/sql';
import { CrmError, invalid } from '../../crm/errors';
import { AutomationPolicyHold } from './errors';

interface SettingsRow {
  enabled: number;
  enforce_http: number;
  daily_limit: number;
  generation: number;
}
export interface RuntimeCapabilities {
  available: boolean;
  builder_available: boolean;
}
interface DestinationRow {
  id: string;
  label: string;
  url: string;
  methods: string;
  query_keys: string;
  credential_header: string | null;
  sealed_credential: string | null;
  credential_names: string;
  retry_window_s: number;
  timeout_ms: number;
  requests_per_minute: number;
  enabled: number;
  revision: number;
  archived_at: number | null;
}
export function runtimeSettings(
  db: SqlDb,
  capabilities: RuntimeCapabilities,
): AutomationRuntimeSettings {
  // A pre-feature backup has no settings row. Start closed when reading such a restore.
  const row = first<SettingsRow>(
    db,
    'SELECT enabled,enforce_http,daily_limit,generation FROM eng_js_settings WHERE id=1',
  ) ?? { enabled: 0, enforce_http: 1, daily_limit: 5000, generation: 1 };
  return {
    ...row,
    enabled: row.enabled === 1,
    enforce_http: row.enforce_http === 1,
    ...capabilities,
  };
}

function policyUrl(input: string): URL {
  let url: URL;
  try {
    url = assertSafeUrl(input);
  } catch {
    throw invalid('url', 'A public HTTPS endpoint is required.');
  }
  if (url.protocol !== 'https:' || url.port || url.hash || url.hostname.endsWith('.'))
    throw invalid('url', 'Use HTTPS on port 443 without a fragment.');
  return url;
}
export const endpointOf = (url: URL) => url.origin + url.pathname;
const normalizeKeys = (v: string[]) => [...new Set(v)].sort();
const reservedHeader =
  /^(host|connection|content-length|transfer-encoding|upgrade|expect|forwarded|cookie|set-cookie|origin|referer|idempotency-key|user-agent|proxy-.*|sec-.*|cf-.*|x-forwarded-.*|amable-.*)$/i;
export function getDestinationRow(db: SqlDb, id: string) {
  return first<DestinationRow>(
    db,
    'SELECT * FROM eng_http_destinations WHERE id=? AND archived_at IS NULL',
    id,
  );
}
function getDestinationInfo(row: DestinationRow): AutomationDestinationInfo {
  return {
    id: row.id,
    label: row.label,
    url: row.url,
    methods: JSON.parse(row.methods),
    query_keys: JSON.parse(row.query_keys),
    credential_header: row.credential_header,
    revision: row.revision,
    retry_window_s: row.retry_window_s,
    timeout_ms: row.timeout_ms,
    requests_per_minute: row.requests_per_minute,
    enabled: row.enabled === 1,
  };
}
export function runtimeCatalog(db: SqlDb, caps: RuntimeCapabilities): AutomationRuntimeCatalog {
  return {
    settings: runtimeSettings(db, caps),
    destinations: db
      .all<DestinationRow>(
        'SELECT * FROM eng_http_destinations WHERE archived_at IS NULL ORDER BY label,id',
      )
      .map(getDestinationInfo),
    libraries: db.all<AutomationLibraryInfo>(
      'SELECT name,version,state,bytes,license,digest,last_error FROM eng_js_libs ORDER BY name,version',
    ),
  };
}
export async function saveDestination(
  db: SqlDb,
  tenantId: string,
  id: string,
  input: AutomationDestinationWrite,
  box: SecretBox | null,
) {
  const values = destinationWriteSchema.parse(input);
  const url = policyUrl(values.url);
  if (url.search) throw invalid('url', 'List allowed query parameter names separately.');
  if (values.credential && reservedHeader.test(values.credential.header))
    throw invalid('credential.header', 'Reserved header.');
  if (values.credential && !box) throw new CrmError('conflict', 'Encryption is unavailable.');
  const sealed =
    values.credential && box
      ? await box.encrypt(values.credential.value, JSON.stringify([tenantId, 'destination', id]))
      : null;
  return db.transaction(() => {
    const row = getDestinationRow(db, id);
    if ((row?.revision ?? 0) !== values.expected_revision)
      throw new CrmError('conflict', 'Destination changed. Reload and retry.');
    const duplicate = first<{ id: string }>(
      db,
      'SELECT id FROM eng_http_destinations WHERE url=? AND id<>? AND archived_at IS NULL',
      endpointOf(url),
      id,
    );
    if (duplicate) throw invalid('url', 'This endpoint is already configured.');
    const revision = values.expected_revision + 1;
    const keep = values.credential === undefined;
    // Moving a credential to a different endpoint requires a new explicit secret.
    if (keep && row?.sealed_credential && row.url !== endpointOf(url))
      throw invalid('credential', 'Supply or clear the credential when changing the endpoint.');
    db.run(
      `INSERT INTO eng_http_destinations(id,label,url,methods,query_keys,credential_header,sealed_credential,retry_window_s,timeout_ms,requests_per_minute,enabled,revision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,url=excluded.url,methods=excluded.methods,
      query_keys=excluded.query_keys,credential_header=excluded.credential_header,sealed_credential=excluded.sealed_credential,
      retry_window_s=excluded.retry_window_s,timeout_ms=excluded.timeout_ms,requests_per_minute=excluded.requests_per_minute,enabled=excluded.enabled,revision=excluded.revision`,
      id,
      values.label,
      endpointOf(url),
      JSON.stringify(normalizeKeys(values.methods)),
      JSON.stringify(normalizeKeys(values.query_keys)),
      keep ? (row?.credential_header ?? null) : (values.credential?.header.toLowerCase() ?? null),
      keep ? (row?.sealed_credential ?? null) : sealed,
      values.retry_window_s,
      values.timeout_ms,
      values.requests_per_minute,
      Number(values.enabled),
      revision,
    );
    db.run('INSERT OR IGNORE INTO eng_http_managed_endpoints(url) VALUES(?)', endpointOf(url));
    const protectedNames = new Set<string>(row ? JSON.parse(row.credential_names) : []);
    for (const name of [row?.credential_header, values.credential?.header])
      if (name) protectedNames.add(name.toLowerCase());
    db.run(
      'UPDATE eng_http_destinations SET credential_names=? WHERE id=?',
      JSON.stringify([...protectedNames]),
      id,
    );
    bumpRuntimePolicy(db);
    return getDestinationInfo(getDestinationRow(db, id)!);
  });
}
export function bumpRuntimePolicy(db: SqlDb) {
  db.run('INSERT OR IGNORE INTO eng_js_settings(id,enforce_http) VALUES(1,1)');
  db.run('UPDATE eng_js_settings SET generation=generation+1 WHERE id=1');
}
export function authorizedDestination(
  db: SqlDb,
  urlInput: string,
  method: string,
  ids?: readonly string[],
) {
  let url: URL;
  try {
    url = policyUrl(urlInput);
  } catch {
    return undefined;
  }
  const row = first<DestinationRow>(
    db,
    'SELECT * FROM eng_http_destinations WHERE url=? AND enabled=1 AND archived_at IS NULL',
    endpointOf(url),
  );
  if (!row || (ids && !ids.includes(row.id))) return undefined;
  const methods = JSON.parse(row.methods) as string[],
    keys = JSON.parse(row.query_keys) as string[];
  if (!methods.includes(method) || [...url.searchParams.keys()].some((key) => !keys.includes(key)))
    return undefined;
  return row;
}
export function legacyExecution(
  db: SqlDb,
  versionId: string,
  stepId: string,
  rawUrl: string,
  method: string,
): boolean {
  // Once an administrator takes ownership of an endpoint, withdrawing it must stop all its old versions.
  let endpoint: string;
  try {
    endpoint = endpointOf(new URL(rawUrl));
  } catch {
    return false;
  }
  if (first(db, 'SELECT 1 FROM eng_http_managed_endpoints WHERE url=?', endpoint)) return false;
  return !!first(
    db,
    `SELECT 1 AS ok FROM eng_http_legacy l JOIN eng_versions v ON v.id=l.version_id,
       eng_js_settings settings,json_each(v.graph,'$.nodes') n,json_each(n.value,'$.steps') step
       WHERE settings.id=1 AND enforce_http=0 AND l.version_id=? AND l.step_id=?
         AND json_extract(step.value,'$.id')=l.step_id AND json_extract(step.value,'$.type')='http_request'
         AND json_extract(step.value,'$.url')=? AND UPPER(json_extract(step.value,'$.method'))=?`,
    versionId,
    stepId,
    rawUrl,
    method,
  );
}
export function validateRuntimePolicy(db: SqlDb, graph: AutomationGraph, versionId?: string) {
  const issues: { path: string; message: string }[] = [];
  const settings = runtimeSettings(db, { available: true, builder_available: true });
  graph.nodes.forEach((node, i) => {
    if (node.type !== 'sequence') return;
    node.steps.forEach((step, j) => {
      const path = `nodes[${i}].steps[${j}]`;
      if (step.type === 'http_request') {
        if (
          !authorizedDestination(
            db,
            step.url,
            step.method,
            step.destination_id ? [step.destination_id] : undefined,
          ) &&
          !(versionId && legacyExecution(db, versionId, step.id, step.url, step.method))
        )
          issues.push({ path, message: 'HTTP destination needs administrator approval.' });
      } else if (step.type === 'javascript') {
        if (!settings.enabled || !settings.enforce_http)
          issues.push({ path, message: 'JavaScript is disabled for this workspace.' });
        for (const ref of step.libraries ?? [])
          if (
            !first(
              db,
              "SELECT 1 FROM eng_js_libs WHERE name=? AND version=? AND state='ready'",
              ref.name,
              ref.version,
            )
          )
            issues.push({ path: path + '.libraries', message: 'Library version is unavailable.' });
        for (const id of step.destination_ids ?? [])
          if (!getDestinationRow(db, id)?.enabled)
            issues.push({
              path: path + '.destination_ids',
              message: 'Destination is unavailable.',
            });
      }
    });
  });
  return issues;
}
export function changeRuntimeSettings(db: SqlDb, raw: unknown, caps: RuntimeCapabilities) {
  const patch = runtimeSettingsPatchSchema.parse(raw);
  return db.transaction(() => {
    const current = runtimeSettings(db, caps);
    if (current.generation !== patch.expected_generation)
      throw new CrmError('conflict', 'Settings changed. Reload and retry.');
    const enforce = patch.enforce_http ?? current.enforce_http,
      enabled = patch.enabled ?? current.enabled;
    if (enabled && (!enforce || !caps.available))
      throw new CrmError(
        'conflict',
        'Finish the HTTP transition and configure the JavaScript runtime first.',
      );
    bumpRuntimePolicy(db);
    db.run(
      'UPDATE eng_js_settings SET enforce_http=?,enabled=?,daily_limit=? WHERE id=1',
      Number(enforce),
      Number(enabled),
      patch.daily_limit ?? current.daily_limit,
    );
    return runtimeSettings(db, caps);
  });
}
export function reserveUsage(
  db: SqlDb,
  resource: string,
  limit: number,
  period: number,
  now: number,
) {
  const window = Math.floor(now / period),
    key = resource + ':' + window;
  db.transaction(() => {
    db.run('DELETE FROM eng_js_usage WHERE expires_at<=?', now);
    const count =
      first<{ count: number }>(db, 'SELECT count FROM eng_js_usage WHERE bucket=?', key)?.count ??
      0;
    if (count >= limit) throw new AutomationPolicyHold('capacity');
    db.run(
      'INSERT INTO eng_js_usage(bucket,count,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1',
      key,
      (window + 1) * period,
    );
  });
}
