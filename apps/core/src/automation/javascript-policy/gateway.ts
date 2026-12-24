import { sha256Hex } from '@amable/auth';
import {
  safeFetch,
  SsrfBlockedError,
  ResponseTooLargeError,
  type HostResolver,
  type SecretBox,
} from '@amable/auth/security';
import { first, type SqlDb } from '../../crm/db/sql';
import { ScheduledOutboundHold, type AutomationExecution, type GatewayRequest } from '../ports';
import { reserveWriteFence, writeFenceKey } from './restore';
import { StepFailure } from '../steps';
import { AutomationPolicyHold } from './errors';
import { authorizedDestination, legacyExecution, reserveUsage } from './policy';

interface GatewayDeps {
  db: SqlDb;
  box: SecretBox | null;
  writeBucket?: R2Bucket;
  resolver?: HostResolver;
  now(): number;
  fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  checkRestore(): Promise<boolean | void>;
}
export interface GatewayGrant {
  source: 'javascript' | 'http';
  ordinal: number;
  allowed?: readonly string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}
interface JournalRow {
  dispatched: number;
  destination_revision: number | null;
  state: string;
  fingerprint: string;
  sealed_response: string | null;
  started_at: number;
  retry_before: number;
  claim: string;
}
interface GatewayResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}
const transientStatus = (status: number) =>
  status === 408 || status === 425 || status === 429 || status >= 500;
const blocked = () => new StepFailure('HTTP request outside the authorized destination.', true);
const isRead = (method: string) => method === 'GET' || method === 'HEAD';

export async function executeGatewayCall(
  deps: GatewayDeps,
  execution: AutomationExecution,
  request: GatewayRequest,
  grant: GatewayGrant,
): Promise<GatewayResponse> {
  const { db, box } = deps;
  if (!box) throw new AutomationPolicyHold('policy');
  if (grant.signal?.aborted) throw new StepFailure('Execution time limit reached.', true);
  const bytes = new TextEncoder();
  const method = request.method.toUpperCase();
  if (
    !Number.isInteger(grant.ordinal) ||
    grant.ordinal < 0 ||
    grant.ordinal >= 5 ||
    request.url.length > 2048 ||
    (request.body !== undefined && bytes.encode(request.body).length > 128 * 1024)
  )
    throw blocked();
  const dest = authorizedDestination(db, request.url, method, grant.allowed);
  const legacy =
    grant.source === 'http' &&
    legacyExecution(db, execution.versionId, execution.stepId, request.url, method);
  if (!dest && !legacy) {
    if (grant.source === 'javascript') throw blocked();
    throw new AutomationPolicyHold('policy');
  }
  // Script headers never acquire authority. Secrets are added after destination matching.
  const headers = new Headers();
  const protectedHeaders = new Set<string>(dest ? JSON.parse(dest.credential_names) : []);
  // Once adopted, an old graph header can never replace a removed or rotated credential.
  if (dest && !legacy)
    for (const name of ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key'])
      protectedHeaders.add(name);
  for (const [name, value] of Object.entries(request.headers)) {
    if (grant.source === 'javascript' && !['content-type', 'accept'].includes(name.toLowerCase()))
      throw blocked();
    if (!protectedHeaders.has(name.toLowerCase())) headers.set(name, value);
  }
  const normalized = Array.from(headers.entries())
    .filter(([k]) => k !== 'amable-signature' && k !== 'idempotency-key')
    .sort();
  const fingerprint = await sha256Hex(
    JSON.stringify([
      execution.versionId,
      execution.stepId,
      dest?.id ?? 'legacy',
      request.url,
      method,
      normalized,
      request.body ?? null,
    ]),
  );
  const address = JSON.stringify([execution.tenantId, 'http', execution.key, grant.ordinal]);
  // Existing published HTTP integrations may already deduplicate on ctx.key.
  const identity = execution.effectKey ?? execution.key;
  const externalKey =
    grant.source === 'http' && (!execution.effectKey || execution.legacyCause)
      ? execution.key
      : await sha256Hex(JSON.stringify([execution.tenantId, 'http', identity, grant.ordinal]));
  headers.set('idempotency-key', externalKey);
  if (dest?.sealed_credential && dest.credential_header) {
    const secret = await box.decrypt(
      dest.sealed_credential,
      JSON.stringify([execution.tenantId, 'destination', dest.id]),
    );
    headers.set(dest.credential_header, secret);
  }
  const checkGrant = async () => {
    const restored = await deps.checkRestore();
    await execution.assertOutbound();
    if (grant.signal?.aborted) throw new StepFailure('Execution time limit reached.', true);
    if (dest) {
      if (authorizedDestination(db, request.url, method, grant.allowed)?.revision !== dest.revision)
        throw new AutomationPolicyHold('policy');
    } else if (!legacyExecution(db, execution.versionId, execution.stepId, request.url, method))
      throw new AutomationPolicyHold('policy');
    return restored;
  };
  const restored = await checkGrant();
  let retryDeadline: number | null = null;
  const claim = crypto.randomUUID(),
    now = deps.now();
  const previous = db.transaction(() => {
    const row = first<JournalRow>(
      db,
      'SELECT * FROM eng_http_calls WHERE execution_key=? AND ordinal=?',
      execution.key,
      grant.ordinal,
    );
    if (row) {
      if (row.fingerprint !== fingerprint || row.state === 'diverged') return 'diverged';
      if (row.state === 'unknown') throw new AutomationPolicyHold('reconciliation');
      if (row.state === 'done') {
        if (!row.sealed_response) throw new AutomationPolicyHold('reconciliation');
        return row.sealed_response;
      }
      if (row.state === 'sending' && now - row.started_at < 30000)
        throw new AutomationPolicyHold('capacity');
      if (
        row.dispatched &&
        !isRead(method) &&
        (row.retry_before <= now || row.destination_revision !== (dest?.revision ?? null))
      ) {
        return 'unknown';
      }
      if (row.dispatched && !isRead(method)) retryDeadline = row.retry_before;
      db.run(
        "UPDATE eng_http_calls SET state='sending',claim=?, started_at=?,retry_before=? WHERE execution_key=? AND ordinal=?",
        claim,
        now,
        !row.dispatched ? now + (dest?.retry_window_s ?? 0) * 1000 : row.retry_before,
        execution.key,
        grant.ordinal,
      );
    } else {
      db.run(
        `INSERT INTO eng_http_calls(execution_key,ordinal,contact_id,enrollment_id,version_id,step_id,destination_id,is_write,fingerprint,state,started_at,retry_before,claim)
       VALUES(?,?,?,?,?,?,?,?,?,'sending',?,?,?)`,
        execution.key,
        grant.ordinal,
        execution.contactId,
        execution.enrollmentId,
        execution.versionId,
        execution.stepId,
        dest?.id ?? null,
        Number(!isRead(method)),
        fingerprint,
        now,
        now + (dest?.retry_window_s ?? 0) * 1000,
        claim,
      );
    }
    db.run(
      'UPDATE eng_http_calls SET effect_identity=?,external_key=? WHERE execution_key=? AND ordinal=?',
      identity,
      externalKey,
      execution.key,
      grant.ordinal,
    );
    if (!row && execution.legacyCause && restored && !isRead(method)) return 'unknown';
    if (dest) reserveUsage(db, 'dest:' + dest.id, dest.requests_per_minute, 60000, now);
    return null;
  });
  const state = (value: string) =>
    db.run(
      'UPDATE eng_http_calls SET state=? WHERE execution_key=? AND ordinal=? AND claim=?',
      value,
      execution.key,
      grant.ordinal,
      claim,
    );
  if (previous === 'diverged') {
    db.run(
      "UPDATE eng_http_calls SET state='diverged' WHERE execution_key=? AND ordinal=?",
      execution.key,
      grant.ordinal,
    );
    throw new AutomationPolicyHold('reconciliation');
  }
  if (previous === 'unknown') {
    db.run(
      "UPDATE eng_http_calls SET state='unknown' WHERE execution_key=? AND ordinal=? AND state<>'done'",
      execution.key,
      grant.ordinal,
    );
    throw new AutomationPolicyHold('reconciliation');
  }
  if (previous !== null) {
    const recovered = JSON.parse(await box.decrypt(previous, address)) as GatewayResponse;
    await checkGrant();
    return recovered;
  }
  let sent = false,
    recorded = false,
    fenceConflict = false;
  try {
    const response = await safeFetch(
      request.url,
      { method, headers, ...(request.body === undefined ? {} : { body: request.body }) },
      {
        ...(deps.resolver ? { resolver: deps.resolver } : {}),
        timeoutMs: dest?.timeout_ms ?? grant.timeoutMs ?? 10000,
        maxBytes: grant.source === 'http' ? 64 * 1024 : 256 * 1024,
        maxRedirects: dest ? 0 : 3,
        fetchFn: async (url, init) => {
          await checkGrant();
          const claimQuery =
            "SELECT write_etag FROM eng_http_calls WHERE execution_key=? AND ordinal=? AND claim=? AND state='sending'";
          const current = first<{ write_etag: string | null }>(
            db,
            claimQuery,
            execution.key,
            grant.ordinal,
            claim,
          );
          if (!current) throw new AutomationPolicyHold('reconciliation');
          if (!sent && !isRead(method) && deps.writeBucket) {
            const key = await writeFenceKey(execution.tenantId, identity, grant.ordinal);
            const tag = await reserveWriteFence(deps.writeBucket, key, current.write_etag, claim);
            if (!tag) {
              fenceConflict = true;
              state('unknown');
              throw new AutomationPolicyHold('reconciliation');
            }
            db.run(
              'UPDATE eng_http_calls SET write_etag=? WHERE execution_key=? AND ordinal=? AND claim=?',
              tag,
              execution.key,
              grant.ordinal,
              claim,
            );
            await checkGrant();
          }
          if (!first(db, claimQuery, execution.key, grant.ordinal, claim))
            throw new AutomationPolicyHold('reconciliation');
          if (retryDeadline !== null && deps.now() >= retryDeadline) {
            fenceConflict = true;
            state('unknown');
            throw new AutomationPolicyHold('reconciliation');
          }
          db.run(
            "UPDATE eng_http_calls SET dispatched=1,destination_revision=? WHERE execution_key=? AND ordinal=? AND claim=? AND state='sending'",
            dest?.revision ?? null,
            execution.key,
            grant.ordinal,
            claim,
          );
          sent = true;
          const signal = init?.signal;
          const signals = [signal, grant.signal].filter((s): s is AbortSignal => s != null);
          return deps.fetchFn(url, {
            ...init,
            ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
          });
        },
      },
    );
    const retryable = transientStatus(response.status);
    if (!isRead(method) && retryable && !dest?.retry_window_s) {
      state('unknown');
      throw new AutomationPolicyHold('reconciliation');
    }
    const result: GatewayResponse = {
      status: response.status,
      body: new TextDecoder().decode(response.body),
      headers: {},
    };
    const contentType = response.headers.get('content-type');
    if (contentType) result.headers['content-type'] = contentType.slice(0, 255);
    if (dest?.credential_header) {
      const secret = headers.get(dest.credential_header);
      if (
        secret &&
        (result.body.includes(secret) ||
          Object.values(result.headers).some((value) => value.includes(secret)))
      ) {
        state('unknown');
        throw new AutomationPolicyHold('reconciliation');
      }
    }
    if (retryable && grant.source === 'http') {
      state('retryable');
      return result;
    }
    const sealed = await box.encrypt(JSON.stringify(result), address);
    db.run(
      "UPDATE eng_http_calls SET state='done',sealed_response=? WHERE execution_key=? AND ordinal=? AND claim=?",
      sealed,
      execution.key,
      grant.ordinal,
      claim,
    );
    recorded = true;
    await checkGrant();
    return result;
  } catch (e) {
    // A durably confirmed response stays available even if authority changes before returning it.
    if (recorded || fenceConflict) throw e;
    const dispatched = !!first<{ dispatched: number }>(
      db,
      'SELECT dispatched FROM eng_http_calls WHERE execution_key=? AND ordinal=? AND claim=?',
      execution.key,
      grant.ordinal,
      claim,
    )?.dispatched;
    if (!sent) state(dispatched ? 'retryable' : 'not_sent');
    if (e instanceof AutomationPolicyHold || e instanceof ScheduledOutboundHold) throw e;
    if (sent && !isRead(method) && !dest?.retry_window_s) {
      state('unknown');
      throw new AutomationPolicyHold('reconciliation');
    }
    state(dispatched ? 'retryable' : 'not_sent');
    if (e instanceof SsrfBlockedError) throw new StepFailure('HTTP blocked URL or redirect.', true);
    if (e instanceof ResponseTooLargeError)
      throw new StepFailure('HTTP response exceeded its size limit.', true);
    if (e instanceof StepFailure) throw e;
    throw new StepFailure('HTTP request failed.', false);
  }
}
