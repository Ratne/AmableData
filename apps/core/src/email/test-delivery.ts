import { MailError, normalizeEmail, type MailDeps, type TenantUser } from './context';

const REPLAY_MS = 24 * 60 * 60 * 1000;

export interface TestDeliveryKey {
  readonly scope: string;
  readonly fingerprint: string;
}

interface ReceiptRow {
  readonly id: string;
  readonly email: string;
  readonly sent_at: number | null;
  readonly contact_id: string;
  readonly source: string | null;
  readonly created_at: number;
}

function activeReceipts(deps: MailDeps, prefix: string, fingerprint: string | null, now: number) {
  const previous = deps.db.all<ReceiptRow>(
    `SELECT id, email, sent_at, contact_id, source, created_at FROM mail_messages
      WHERE request_id >= ? AND request_id < ? AND created_at > ? ORDER BY rowid`,
    prefix,
    `${prefix}~`,
    now - REPLAY_MS,
  );
  if (previous.some((row) => row.source !== fingerprint)) {
    throw new MailError(
      'idempotency_conflict',
      422,
      'Idempotency-Key reused with a different test request.',
    );
  }
  return previous;
}

export function testDeliveryBatch(deps: MailDeps, key?: TestDeliveryKey) {
  const prefix = `test:${key?.scope ?? deps.newId()}:`;
  const fingerprint = key === undefined ? null : `test:${key.fingerprint}`;
  return {
    prefix,
    fingerprint,
    previous: key === undefined ? [] : activeReceipts(deps, prefix, fingerprint, deps.now()),
  };
}

export type TestDeliveryBatch = ReturnType<typeof testDeliveryBatch>;

type TestDeliveryClaim =
  | { state: 'claimed'; id: string }
  | { state: 'confirmed'; id: string; email: string }
  | { state: 'uncertain' };

/** Claim before contacting the provider. A pending claim survives an uncertain delivery. */
export function claimTestDelivery(
  deps: MailDeps,
  batch: TestDeliveryBatch,
  member: TenantUser,
  subject: string,
): TestDeliveryClaim {
  return deps.db.transaction(() => {
    // The REST lock can expire while rendering. Re-read the active generation in
    // the same synchronous transaction that acquires this recipient claim.
    const now = deps.now();
    const previous = activeReceipts(deps, batch.prefix, batch.fingerprint, now);
    const contactId = `user:${member.id}`;
    const existing = previous.find((row) => row.contact_id === contactId);
    if (existing !== undefined) {
      return existing.sent_at === null
        ? { state: 'uncertain' }
        : { state: 'confirmed', id: existing.id, email: existing.email };
    }

    const id = deps.newId();
    const started = previous[0]?.created_at ?? now;
    const requestId = `${batch.prefix}${started}:${member.id}`;
    deps.db.run(
      `INSERT INTO mail_messages (id, request_id, contact_id, email, subject, status, source_type,
                                source, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 'test', ?, 1, ?, ?)`,
      id,
      requestId,
      contactId,
      normalizeEmail(member.email),
      subject,
      batch.fingerprint,
      started,
      now,
    );
    return { state: 'claimed', id };
  });
}

export function acceptTestDelivery(deps: MailDeps, id: string, providerId: string): void {
  const now = deps.now();
  deps.db.run(
    `UPDATE mail_messages
     SET status = CASE WHEN status <> 'queued' THEN status
                       WHEN delivered_at IS NOT NULL THEN 'delivered' ELSE 'sent' END,
         provider_message_id = ?, sent_at = COALESCE(sent_at, ?), updated_at = ?
     WHERE id = ?`,
    providerId,
    now,
    now,
    id,
  );
}
