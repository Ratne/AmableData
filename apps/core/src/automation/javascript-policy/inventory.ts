import type { StepOf, AutomationDestinationWrite } from '@amable/api-types';
import type { SecretBox } from '@amable/auth/security';
import { first, type SqlDb } from '../../crm/db/sql';
import { CrmError, invalid } from '../../crm/errors';
import { writeFenceKey } from './restore';
import { parseGraph } from '../store';
import {
  authorizedDestination,
  endpointOf,
  getDestinationRow,
  legacyExecution,
  saveDestination,
} from './policy';

const inventoryFrom = `FROM (
  SELECT a.id AS automation_id,a.name AS automation_name,NULL AS version_id,a.draft_graph AS graph FROM eng_automations a WHERE a.deleted_at IS NULL
  UNION ALL SELECT a.id,a.name,v.id,v.graph FROM eng_versions v JOIN eng_automations a ON a.id=v.automation_id
  WHERE a.deleted_at IS NULL AND (v.id=a.published_version_id OR EXISTS (SELECT 1 FROM eng_enrollments e WHERE e.version_id=v.id AND e.status='active'))
) graphs,json_each(graphs.graph,'$.nodes') n,json_each(n.value,'$.steps') s
WHERE json_extract(s.value,'$.type')='http_request'`;
export function runtimeInventory(db: SqlDb, page: number, limit: number) {
  const total = first<{ n: number }>(db, 'SELECT COUNT(*) AS n ' + inventoryFrom)!.n;
  const rows = db.all<{
    automation_id: string;
    automation_name: string;
    version_id: string | null;
    step: string;
  }>(
    'SELECT automation_id,automation_name,version_id,s.value AS step ' +
      inventoryFrom +
      " ORDER BY automation_name,automation_id,version_id, json_extract(s.value,'$.id') LIMIT ? OFFSET ?",
    limit,
    (page - 1) * limit,
  );
  return {
    page,
    total,
    items: rows.map(({ step: json, ...row }) => {
      const step = JSON.parse(json) as StepOf<'http_request'>;
      let endpoint = '',
        query_keys: string[] = [];
      try {
        const u = new URL(step.url);
        endpoint = endpointOf(u);
        query_keys = [...new Set(u.searchParams.keys())];
      } catch {
        /* Historic invalid endpoint needs replacing. */
      }
      return {
        ...row,
        step_id: step.id,
        endpoint,
        method: step.method,
        query_keys,
        header_names: Object.keys(step.headers ?? {}),
        approved: !!authorizedDestination(
          db,
          step.url,
          step.method,
          step.destination_id ? [step.destination_id] : undefined,
        ),
        legacy:
          !!row.version_id && legacyExecution(db, row.version_id, step.id, step.url, step.method),
      };
    }),
  };
}
export async function adoptHeader(
  db: SqlDb,
  tenant: string,
  box: SecretBox | null,
  input: {
    version_id: string;
    step_id: string;
    destination_id: string;
    header: string;
    expected_revision: number;
  },
) {
  const version = first<{ graph: string }>(
    db,
    'SELECT graph FROM eng_versions WHERE id=?',
    input.version_id,
  );
  const step =
    version &&
    parseGraph(version.graph)
      .nodes.flatMap((n) => (n.type === 'sequence' ? n.steps : []))
      .find((s) => s.id === input.step_id);
  const dest = getDestinationRow(db, input.destination_id);
  if (!dest || step?.type !== 'http_request' || dest.url !== endpointOf(new URL(step.url)))
    throw invalid('destination_id', 'Source and destination endpoints must match.');
  const field = Object.entries(step.headers ?? {}).find(
    ([name]) => name.toLowerCase() === input.header.toLowerCase(),
  );
  if (!field) throw invalid('header', 'Header is unavailable.');
  const data: AutomationDestinationWrite = {
    label: dest.label,
    url: dest.url,
    methods: JSON.parse(dest.methods),
    query_keys: JSON.parse(dest.query_keys),
    retry_window_s: dest.retry_window_s,
    timeout_ms: dest.timeout_ms,
    requests_per_minute: dest.requests_per_minute,
    enabled: !!dest.enabled,
    expected_revision: input.expected_revision,
    credential: { header: field[0], value: field[1] },
  };
  return saveDestination(db, tenant, dest.id, data, box);
}
export function runtimeHolds(db: SqlDb, page: number, limit: number) {
  const from = `FROM eng_http_calls c JOIN eng_tokens t ON c.execution_key=t.id||':'||t.step_index
    WHERE t.status='reconciliation' AND c.state IN ('unknown','sending','diverged')`;
  return {
    page,
    total: first<{ n: number }>(db, 'SELECT COUNT(*) AS n ' + from)!.n,
    items: db.all<{
      execution_key: string;
      idempotency_key: string;
      ordinal: number;
      destination_id: string | null;
      step_id: string;
      automation_id: string;
      enrollment_id: string;
      started_at: number;
      state: string;
    }>(
      'SELECT c.execution_key,COALESCE(c.external_key,c.execution_key) AS idempotency_key,c.ordinal,c.destination_id,c.step_id,t.automation_id,c.enrollment_id,c.started_at,c.state ' +
        from +
        ' ORDER BY c.started_at,c.execution_key,c.ordinal LIMIT ? OFFSET ?',
      limit,
      (page - 1) * limit,
    ),
  };
}
export async function reconcileCall(
  db: SqlDb,
  tenant: string,
  box: SecretBox | null,
  input: {
    execution_key: string;
    ordinal: number;
    outcome: 'confirmed' | 'not_sent' | 'cancel_position';
    status?: number;
    body?: string;
  },
  resume: (key: string) => boolean,
  cancel: (key: string) => boolean,
  bucket: R2Bucket,
) {
  if (!box) throw new CrmError('conflict', 'Encryption is unavailable.');
  if (input.outcome === 'confirmed' && input.status === undefined)
    throw invalid('status', 'Provide the verified response status.');
  if (input.outcome === 'cancel_position') {
    if (!cancel(input.execution_key))
      throw new CrmError('conflict', 'The position is no longer awaiting reconciliation.');
    return { resumed: false };
  }
  const journal = first<{ effect_identity: string | null }>(
    db,
    'SELECT effect_identity FROM eng_http_calls WHERE execution_key=? AND ordinal=?',
    input.execution_key,
    input.ordinal,
  );
  if (!journal) throw new CrmError('conflict', 'The operation no longer exists.');
  const latest =
    input.outcome === 'not_sent'
      ? await bucket.head(
          await writeFenceKey(
            tenant,
            journal.effect_identity ?? input.execution_key,
            input.ordinal,
          ),
        )
      : null;
  const address = JSON.stringify([tenant, 'http', input.execution_key, input.ordinal]);
  const sealed =
    input.outcome === 'confirmed'
      ? await box.encrypt(
          JSON.stringify({ status: input.status, body: input.body ?? '', headers: {} }),
          address,
        )
      : null;
  return db.transaction(() => {
    const row = first(
      db,
      `SELECT 1 FROM eng_http_calls c JOIN eng_tokens t ON c.execution_key=t.id||':'||t.step_index
      WHERE c.execution_key=? AND c.ordinal=? AND t.status='reconciliation' AND (c.state='unknown' OR (c.state='sending' AND c.started_at<?))`,
      input.execution_key,
      input.ordinal,
      Date.now() - 30000,
    );
    if (!row)
      throw new CrmError('conflict', 'This operation is no longer awaiting reconciliation.');
    db.run(
      'UPDATE eng_http_calls SET state=?,sealed_response=?,claim=?,write_etag=COALESCE(?,write_etag),dispatched=? WHERE execution_key=? AND ordinal=?',
      sealed ? 'done' : 'not_sent',
      sealed,
      crypto.randomUUID(),
      latest?.etag ?? null,
      sealed ? 1 : 0,
      input.execution_key,
      input.ordinal,
    );
    return { resumed: resume(input.execution_key) };
  });
}
