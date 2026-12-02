import type { SecretBox } from '@amable/auth';
import type { EmailSendRequest } from '@amable/core';
import { BACKUP_RESTORE_FENCE_KEY } from '../backup/sql-dump';
import { parseEmailSendRequest } from './consumer';
import type { EsignDeliveryState, MailDeps, OutboundHoldState } from './context';
import type { SendOutcome } from './pipeline';

export const SCHEDULED_SEND_RECHECK_MS = 60_000;

// Application restores keep the live backlog and its receipts outside the snapshot.
export const mailBackupOptions = {
  metaTable: 'mail_meta',
  preservedMetaKeys: [BACKUP_RESTORE_FENCE_KEY],
  exclude: ['do_migrations', 'mail_scheduled_outbox'],
};
const RESUME_PER_ALARM = 20;
const REQUEUE_AFTER_MS = 15 * 60_000;

export function isScheduledEmail(request: EmailSendRequest): boolean {
  return (
    request.source.type === 'automation' ||
    request.source.type === 'broadcast' ||
    (request.source.type === 'transactional' &&
      (request.source.purpose === 'booking' ||
        (request.source.purpose === 'checkout' && request.id.startsWith('checkout-summary-'))))
  );
}

type EsignCandidate = EmailSendRequest & {
  source: Extract<EmailSendRequest['source'], { type: 'transactional' }>;
};

/** Recognize invite and reminder deliveries that were queued before the hold was introduced. */
export function isEsignDeliveryCandidate(request: EmailSendRequest): request is EsignCandidate {
  return (
    request.source.type === 'transactional' &&
    request.source.purpose === 'esign' &&
    (request.id.startsWith('esign-invite-') || request.id.startsWith('esign-reminder-'))
  );
}

export async function readEsignDeliveryStates(
  deps: MailDeps,
  requests: readonly EmailSendRequest[],
): Promise<Map<string, EsignDeliveryState>> {
  const deliveries = new Map(
    requests
      .filter(isEsignDeliveryCandidate)
      .map((request) => [
        request.id,
        { deliveryId: request.id, requestId: request.source.referenceId },
      ]),
  );
  if (deliveries.size === 0) return new Map();
  try {
    const states = await deps.crm.esignDeliveryStates([...deliveries.values()]);
    return new Map(
      states
        .filter(({ state }) => state === 'manual' || state === 'scheduled' || state === 'expired')
        .map(({ deliveryId, state }) => [deliveryId, state] as const),
    );
  } catch {
    return new Map();
  }
}

export async function readOutboundHold(deps: MailDeps): Promise<OutboundHoldState | null> {
  try {
    const state = await deps.crm.outboundHold();
    return Number.isSafeInteger(state.generation) &&
      state.generation >= 0 &&
      typeof state.held === 'boolean'
      ? state
      : null;
  } catch {
    return null;
  }
}

export async function stillApproved(deps: MailDeps, generation: number): Promise<boolean> {
  const state = await readOutboundHold(deps);
  return state?.held === false && state.generation === generation;
}

function associatedData(tenantId: string, requestId: string): string {
  return JSON.stringify(['mail_scheduled_outbox', tenantId, requestId]);
}

interface ParkedRow {
  request_id: string;
  park_token: string;
  ciphertext: string | null;
  disposition: string | null;
  provider_lease_until: number | null;
  provider_attempts: number | null;
}

type RetryState = { id: string; attempts: number };
interface ParkedSend {
  request: EmailSendRequest;
  message: RetryState;
}

type SendState = RetryState & { status: string; lease_until: number | null };

function sendState(deps: MailDeps, requestId: string): SendState | undefined {
  return deps.db.all<SendState>(
    'SELECT id, attempts, status, lease_until FROM mail_messages WHERE request_id = ?',
    requestId,
  )[0];
}

function currentPark(deps: MailDeps, requestId: string): ParkedRow | undefined {
  return deps.db.all<ParkedRow>(
    'SELECT request_id, park_token, ciphertext, disposition, provider_lease_until, provider_attempts FROM mail_scheduled_outbox WHERE request_id = ?',
    requestId,
  )[0];
}

async function openPark(box: SecretBox, tenantId: string, row: ParkedRow): Promise<ParkedSend> {
  if (row.ciphertext === null) throw new Error('Missing parked scheduled email');
  const plain = await box.decrypt(row.ciphertext, associatedData(tenantId, row.request_id));
  const saved = JSON.parse(plain) as ParkedSend;
  const request = parseEmailSendRequest(saved.request);
  if (
    request === null ||
    request.tenantId !== tenantId ||
    request.id !== row.request_id ||
    !(isScheduledEmail(request) || isEsignDeliveryCandidate(request))
  )
    throw new Error('Invalid parked scheduled email');
  return { ...saved, request };
}

function existingSendOutcome(
  deps: MailDeps,
  id: string,
  state: SendState | undefined,
): SendOutcome | null {
  if (state !== undefined && state.status !== 'queued') {
    return { id, action: 'ack', status: 'duplicate' };
  }
  if (state?.lease_until != null && state.lease_until > deps.now()) {
    return { id, action: 'retry', delaySeconds: 60, reason: 'in_flight' };
  }
  return null;
}

export async function readAutomationExpiry(
  deps: MailDeps,
  request: EmailSendRequest,
): Promise<boolean | null> {
  if (request.notAfter === null || request.source.type !== 'automation') return false;
  try {
    const expired = await deps.crm.automationEmailExpired(request.requestedAt, request.notAfter);
    return typeof expired === 'boolean' ? expired : null;
  } catch {
    return null;
  }
}

export function recordParkedDisposition(deps: MailDeps, id: string, disposition: string): void {
  deps.db.run(
    `UPDATE mail_scheduled_outbox SET disposition = ?, ciphertext = NULL, provider_lease_until = NULL, provider_attempts = NULL
      WHERE request_id = ? AND disposition IS NULL`,
    disposition,
    id,
  );
}

type ParkedProviderState = Pick<ParkedRow, 'disposition' | 'provider_lease_until'>;

function outcomeForParkedProvider(
  deps: MailDeps,
  id: string,
  row?: ParkedProviderState,
): SendOutcome | null {
  if (row?.disposition != null) return { id, action: 'ack', status: 'duplicate' };
  if (row?.provider_lease_until != null && row.provider_lease_until > deps.now()) {
    return { id, action: 'retry', delaySeconds: 60, reason: 'in_flight' };
  }
  return null;
}

export function parkedSendOutcome(
  deps: MailDeps,
  id: string,
  initialClaim = false,
): SendOutcome | null {
  const [row] = deps.db.all<ParkedProviderState>(
    'SELECT disposition, provider_lease_until FROM mail_scheduled_outbox WHERE request_id = ?',
    id,
  );
  const outcome = outcomeForParkedProvider(deps, id, row);
  if (outcome !== null) return outcome;
  if (initialClaim && row !== undefined) {
    // Another delivery registered the canonical envelope while this one was preparing.
    return { id, action: 'retry', delaySeconds: 60, reason: 'park_changed' };
  }
  return null;
}

export async function prepareScheduledProvider(
  deps: MailDeps,
  request: EmailSendRequest,
  message: RetryState,
): Promise<string | null> {
  // Arm recovery before claiming. The final CRM generation check follows this await.
  await deps.scheduleAlarm(deps.now() + REQUEUE_AFTER_MS);
  if (
    deps.db.all('SELECT 1 FROM mail_scheduled_outbox WHERE request_id = ?', request.id).length > 0
  ) {
    return null;
  }
  try {
    const box = await deps.secretBox();
    return await box.encrypt(
      JSON.stringify({ request, message }),
      associatedData(deps.tenantId, request.id),
    );
  } catch {
    throw new Error('Could not protect a scheduled email claim');
  }
}

// Called in the same SQLite transaction as the claim or release in mail_messages.
export function claimParkedProvider(
  deps: MailDeps,
  id: string,
  leaseUntil: number,
  attempts: number,
  ciphertext: string | null,
): void {
  const nextAt = deps.now() + REQUEUE_AFTER_MS;
  if (ciphertext === null) {
    deps.db.run(
      `UPDATE mail_scheduled_outbox SET provider_lease_until = ?, provider_attempts = ?, next_attempt_at = ?
        WHERE request_id = ? AND disposition IS NULL`,
      leaseUntil,
      attempts,
      nextAt,
      id,
    );
    return;
  }
  deps.db.run(
    `INSERT INTO mail_scheduled_outbox (request_id, park_token, next_attempt_at, ciphertext,
                                         provider_lease_until, provider_attempts)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(request_id) DO UPDATE SET
       provider_lease_until = excluded.provider_lease_until,
       provider_attempts = excluded.provider_attempts, next_attempt_at = excluded.next_attempt_at
     WHERE mail_scheduled_outbox.disposition IS NULL`,
    id,
    deps.newId(),
    nextAt,
    ciphertext,
    leaseUntil,
    attempts,
  );
}

export function releaseParkedProvider(
  deps: MailDeps,
  id: string,
  leaseUntil: number,
  attempts: number,
): void {
  deps.db.run(
    `UPDATE mail_scheduled_outbox SET provider_lease_until = NULL, provider_attempts = ?
      WHERE request_id = ? AND provider_lease_until = ?`,
    attempts,
    id,
    leaseUntil,
  );
}

export async function canonicalScheduledDelivery(
  deps: MailDeps,
  request: EmailSendRequest,
): Promise<EmailSendRequest | SendOutcome> {
  if (request.tenantId !== deps.tenantId)
    return { id: request.id, action: 'ack', status: 'duplicate' };
  if (!(isScheduledEmail(request) || isEsignDeliveryCandidate(request))) return request;
  const row = currentPark(deps, request.id);
  if (row === undefined) return request;
  const disposition = outcomeForParkedProvider(deps, request.id, row);
  if (disposition !== null) return disposition;
  try {
    const parked = await openPark(await deps.secretBox(), deps.tenantId, row);
    const latest = currentPark(deps, request.id);
    const disposition = outcomeForParkedProvider(deps, request.id, latest);
    if (disposition !== null) return disposition;
    if (latest?.park_token === row.park_token) {
      restoreRetryState(deps, parked.request, {
        id: parked.message.id,
        attempts: latest.provider_attempts ?? parked.message.attempts,
      });
      return parked.request;
    }
  } catch {
    // The durable copy remains available for a later attempt.
  }
  return { id: request.id, action: 'retry', delaySeconds: 60, reason: 'park_unavailable' };
}

export async function parkScheduledSend(
  deps: MailDeps,
  request: EmailSendRequest,
): Promise<SendOutcome> {
  if (request.tenantId !== deps.tenantId) {
    return { id: request.id, action: 'ack', status: 'duplicate' };
  }
  const before = sendState(deps, request.id);
  const alreadyHandled = existingSendOutcome(deps, request.id, before);
  if (alreadyHandled !== null) return alreadyHandled;

  const existing = currentPark(deps, request.id);
  const disposition = outcomeForParkedProvider(deps, request.id, existing);
  if (disposition !== null) return disposition;
  let ciphertext: string;
  try {
    const box = await deps.secretBox();
    const saved = existing === undefined ? null : await openPark(box, deps.tenantId, existing);
    const parked: ParkedSend = {
      request: saved?.request ?? request,
      message:
        before === undefined
          ? (saved?.message ?? { id: deps.newId(), attempts: 0 })
          : { id: before.id, attempts: before.attempts },
    };
    ciphertext = await box.encrypt(
      JSON.stringify(parked),
      associatedData(deps.tenantId, request.id),
    );
  } catch {
    throw new Error('Could not protect a parked scheduled email');
  }

  const after = sendState(deps, request.id);
  const nowHandled = existingSendOutcome(deps, request.id, after);
  if (nowHandled !== null) return nowHandled;
  const latest = currentPark(deps, request.id);
  const lateDisposition = outcomeForParkedProvider(deps, request.id, latest);
  if (lateDisposition !== null) return lateDisposition;
  if (
    (after !== undefined && (after.id !== before?.id || after.attempts !== before.attempts)) ||
    latest?.park_token !== existing?.park_token ||
    latest?.disposition !== existing?.disposition
  ) {
    return { id: request.id, action: 'retry', delaySeconds: 60, reason: 'park_changed' };
  }
  deps.db.run(
    `INSERT INTO mail_scheduled_outbox (request_id, park_token, next_attempt_at, ciphertext)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(request_id) DO UPDATE SET
       park_token = excluded.park_token, next_attempt_at = excluded.next_attempt_at,
       ciphertext = excluded.ciphertext
     WHERE mail_scheduled_outbox.disposition IS NULL`,
    request.id,
    deps.newId(),
    deps.now(),
    ciphertext,
  );
  await deps.scheduleAlarm(deps.now() + SCHEDULED_SEND_RECHECK_MS);
  return { id: request.id, action: 'ack', status: 'parked' };
}

function restoreRetryState(deps: MailDeps, request: EmailSendRequest, message: RetryState): void {
  // Retention can archive the old queued row while the request is parked. Recover its provider ID
  // and attempt count in the current retention period, leaving the frozen archive alone.
  const now = deps.now();
  deps.db.run(
    `INSERT INTO mail_messages (id, request_id, contact_id, status, source_type, source, broadcast_id,
                                attempts, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(request_id) DO UPDATE SET attempts = MAX(mail_messages.attempts, excluded.attempts)
     WHERE mail_messages.id = excluded.id AND mail_messages.status = 'queued'`,
    message.id,
    request.id,
    request.contactId,
    request.source.type,
    JSON.stringify(request.source),
    request.source.type === 'broadcast' ? request.source.broadcastId : null,
    message.attempts,
    now,
    now,
  );
}

/** Requeue after approval; queue delivery and provider dispatch stay idempotent by request id. */
export async function resumeParkedSends(deps: MailDeps): Promise<void> {
  const now = deps.now();
  const [next] = deps.db.all<{ at: number | null }>(
    `SELECT MIN(next_attempt_at) AS at FROM mail_scheduled_outbox WHERE disposition IS NULL`,
  );
  if (next?.at == null) return;
  if (next.at > now) {
    await deps.scheduleAlarm(next.at);
    return;
  }
  const rows = deps.db.all<ParkedRow>(
    `SELECT request_id, park_token, ciphertext, disposition, provider_lease_until, provider_attempts FROM mail_scheduled_outbox
      WHERE disposition IS NULL AND next_attempt_at <= ?
      ORDER BY next_attempt_at, park_token LIMIT ?`,
    now,
    RESUME_PER_ALARM,
  );
  // Keep the durable retry even when a downstream outage outlasts alarm retries.
  await deps.scheduleAlarm(now + SCHEDULED_SEND_RECHECK_MS);
  const hold = await readOutboundHold(deps);
  if (hold?.held !== false) return;

  const box = await deps.secretBox();
  let resumed = 0;
  for (const row of rows) {
    let parked: ParkedSend | null;
    try {
      parked = await openPark(box, deps.tenantId, row);
    } catch {
      parked = null;
    }
    let unresolved = false;
    if (parked !== null && isEsignDeliveryCandidate(parked.request)) {
      const states = await readEsignDeliveryStates(deps, [parked.request]);
      unresolved = !states.has(parked.request.id);
    }
    if (parked !== null && !unresolved) {
      unresolved = (await readAutomationExpiry(deps, parked.request)) === null;
    }
    if (parked === null || unresolved) {
      // Let the rest of the backlog advance without requeueing an unresolved or unreadable job.
      deps.db.run(
        `UPDATE mail_scheduled_outbox SET next_attempt_at = ?
          WHERE request_id = ? AND park_token = ? AND disposition IS NULL`,
        deps.now() + SCHEDULED_SEND_RECHECK_MS,
        row.request_id,
        row.park_token,
      );
      continue;
    }
    if (!(await stillApproved(deps, hold.generation))) break;

    const latest = currentPark(deps, row.request_id);
    if (
      latest?.park_token !== row.park_token ||
      outcomeForParkedProvider(deps, row.request_id, latest) !== null
    )
      continue;
    try {
      // Send one at a time to stay under the separate queue batch byte cap.
      await deps.queue.send([parked.request]);
    } catch {
      // A queue write can fail ambiguously. The consumer can still acknowledge it durably.
      break;
    }
    // A successful queue write is not a terminal send. Retain the canonical copy until
    // the consumer commits its result, and requeue later if the delivery disappears.
    deps.db.run(
      `UPDATE mail_scheduled_outbox SET next_attempt_at = ?
        WHERE request_id = ? AND park_token = ? AND disposition IS NULL`,
      deps.now() + REQUEUE_AFTER_MS,
      row.request_id,
      row.park_token,
    );
    resumed += 1;
  }
  if (
    resumed === rows.length &&
    deps.db.all(
      `SELECT 1 FROM mail_scheduled_outbox WHERE disposition IS NULL AND next_attempt_at <= ? LIMIT 1`,
      deps.now(),
    ).length > 0
  ) {
    await deps.scheduleAlarm(deps.now() + 1_000);
  }
}
