import { expect, it } from 'vitest';
import { createSqlBackup, type BackupSqlRow } from '../../src/backup/sql-dump';
import type { SqlValue } from '../../src/crm/db/sql';
import { consumeEmailMessages, type QueueMessageLike } from '../../src/email/consumer';
import { mailBackupOptions, resumeParkedSends } from '../../src/email/scheduled-send-hold';
import { configureSender, createMailWorld, sampleDoc, sendRequest } from './helpers';

const automationSource = {
  type: 'automation',
  automationId: 'auto',
  versionId: 'version',
  nodeId: 'node',
  stepId: 'step',
  enrollmentId: 'enrollment',
} as const;

it('parks a scheduled queue delivery durably before acknowledging it', async () => {
  const world = createMailWorld();
  await configureSender(world);
  world.hold.current = { generation: 1, held: true };
  const request = sendRequest(world.contact({}), { id: 'scheduled', source: automationSource });
  const calls: string[] = [];
  const message: QueueMessageLike = {
    body: request,
    attempts: 101,
    ack() {
      calls.push('ack');
      expect(world.provider.sent).toHaveLength(0);
      const [row] = world.deps.db.all<{ ciphertext: string }>(
        'SELECT ciphertext FROM mail_scheduled_outbox WHERE request_id = ?',
        request.id,
      );
      expect(row?.ciphertext).toBeDefined();
      expect(row?.ciphertext).not.toContain('Hello');
    },
    retry() {
      calls.push('retry');
    },
  };
  await consumeEmailMessages([message], (_tenant, batch) => world.op('send.process', { batch }));
  expect(calls).toEqual(['ack']);
  expect(world.alarms.some((at) => at > world.clock.now)).toBe(true);
  expect(world.provider.sent).toHaveLength(0);
});

it('retains the request across an extended hold and a queue failure and sends once', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = sendRequest(world.contact({}), { id: 'durable', source: automationSource });
  const batch = [{ request, queueAttempts: 1 }];
  world.hold.current = { generation: 1, held: true };
  expect(await world.op('send.process', { batch })).toMatchObject([
    { action: 'ack', status: 'parked' },
  ]);
  world.clock.now += 90 * 86_400_000;
  await resumeParkedSends(world.deps);
  expect(world.queue).toHaveLength(0);
  expect(world.provider.sent).toHaveLength(0);
  expect(world.alarms.some((at) => at > world.clock.now)).toBe(true);

  world.hold.current = { generation: 1, held: false };
  const send = world.deps.queue.send;
  world.deps.queue.send = async (requests) => {
    await send(requests);
    throw new Error('test queue response lost');
  };
  await resumeParkedSends(world.deps);
  expect(world.deps.db.all('SELECT request_id FROM mail_scheduled_outbox')).toEqual([
    { request_id: request.id },
  ]);

  world.deps.queue.send = send;
  await resumeParkedSends(world.deps);
  expect(world.queue).toEqual([request, request]);
  expect(world.deps.db.all('SELECT disposition FROM mail_scheduled_outbox')).toEqual([
    { disposition: null },
  ]);
  await world.drain();
  expect(world.provider.sent).toHaveLength(1);
  expect(world.deps.db.all('SELECT disposition, ciphertext FROM mail_scheduled_outbox')).toEqual([
    { disposition: 'sent', ciphertext: null },
  ]);
});

it('preserves a job parked again while the old copy is being requeued', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = sendRequest(world.contact({}), { id: 'race', source: automationSource });
  const batch = [{ request, queueAttempts: 1 }];
  world.hold.current = { generation: 1, held: true };
  await world.op('send.process', { batch });

  world.hold.current = { generation: 1, held: false };
  world.deps.queue.send = async () => {
    world.hold.current = { generation: 2, held: true };
    expect(await world.op('send.process', { batch })).toMatchObject([
      { action: 'ack', status: 'parked' },
    ]);
  };
  await resumeParkedSends(world.deps);

  expect(world.deps.db.all('SELECT request_id FROM mail_scheduled_outbox')).toEqual([
    { request_id: request.id },
  ]);
  expect(world.provider.sent).toHaveLength(0);
});

it('rechecks generation before provider dispatch after reading the approved data', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = sendRequest(world.contact({}), { id: 'generation', source: automationSource });
  let reads = 0;
  world.deps.crm.outboundHold = () =>
    Promise.resolve({ generation: ++reads >= 3 ? 2 : 1, held: false });
  expect(await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] })).toEqual([
    { id: request.id, action: 'ack', status: 'parked' },
  ]);
  expect(reads).toBe(3);
  expect(world.provider.sent).toHaveLength(0);
  expect(
    world.deps.db.all('SELECT attempts FROM mail_messages WHERE request_id = ?', request.id),
  ).toEqual([{ attempts: 0 }]);
});

it('parks scheduled work during a status outage and still sends an independent transactional email', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  world.deps.crm.outboundHold = () => Promise.reject(new Error('test CRM unavailable'));
  const scheduled = sendRequest(contactId, { id: 'scheduled', source: automationSource });
  const transactional = sendRequest(contactId, {
    id: 'transactional',
    source: { type: 'transactional', purpose: 'checkout', referenceId: 'ref', userId: null },
  });
  const batch = [scheduled, transactional].map((request) => ({ request, queueAttempts: 1 }));
  expect(await world.op('send.process', { batch })).toMatchObject([
    { id: scheduled.id, action: 'ack', status: 'parked' },
    { id: transactional.id, action: 'ack', status: 'sent' },
  ]);
  expect(world.provider.sent).toHaveLength(1);
});

it('keeps scheduled broadcasts pending until the hold is approved', async () => {
  const world = createMailWorld();
  await configureSender(world);
  world.contact({ tags: ['News'] });
  const tag = world.crm.op('tags.list', { limit: 1 }).data[0]!;
  const broadcast = await world.op('broadcasts.create', {
    name: 'Scheduled broadcast',
    createdBy: 'user_owner',
    segment: { type: 'tags', tag_ids: [tag.id], match: 'all' },
    subject: 'Hello',
    body: { ...sampleDoc(), type: 'doc' },
  });
  await world.op('broadcasts.schedule', { id: broadcast.id, schedule: { mode: 'now' } });
  world.hold.current = { generation: 1, held: true };

  expect(await world.op('broadcasts.tick', {})).toMatchObject({
    enqueued: 0,
    nextAt: world.clock.now + 60_000,
  });
  expect(world.queue).toHaveLength(0);
  expect(world.deps.db.all('SELECT status FROM mail_broadcast_recipients')).toEqual([
    { status: 'pending' },
  ]);

  world.hold.current = { generation: 1, held: false };
  expect(await world.op('broadcasts.tick', {})).toMatchObject({ enqueued: 1 });
  await world.drain();
  expect(world.provider.sent).toHaveLength(1);
});

it('keeps the live backlog outside application backup and restore', async () => {
  const world = createMailWorld();
  await configureSender(world);
  world.hold.current = { generation: 1, held: true };
  const request = sendRequest(world.contact({}), { id: 'live', source: automationSource });
  await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] });

  const db = world.deps.db;
  const backup = createSqlBackup(
    {
      query: (sql, ...params) => db.all<BackupSqlRow>(sql, ...(params as SqlValue[])),
      transaction: (fn) => db.transaction(fn),
    },
    mailBackupOptions,
  );
  expect(backup.info().tables).not.toContain('mail_scheduled_outbox');
  const snapshot = backup.dump(null);
  expect(snapshot.rows.length).toBeGreaterThan(0);
  expect(snapshot.next).toBeNull();
  expect(snapshot.rows.some(({ table }) => table === 'mail_scheduled_outbox')).toBe(false);

  const readBacklog = () => db.all('SELECT * FROM mail_scheduled_outbox');
  const before = readBacklog();
  expect(before).toHaveLength(1);
  backup.wipe();
  for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
  expect(readBacklog()).toEqual(before);
});

it('keeps the original send ID and retry count if retention prunes the queued row', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = sendRequest(world.contact({}), {
    id: 'existing-retry',
    source: automationSource,
  });
  const batch = [{ request, queueAttempts: 1 }];
  world.provider.failNext(1);
  expect(await world.op('send.process', { batch })).toMatchObject([{ action: 'retry' }]);
  const [original] = world.deps.db.all<{ id: string; attempts: number }>(
    'SELECT id, attempts FROM mail_messages WHERE request_id = ?',
    request.id,
  );
  expect(original?.attempts).toBe(1);

  world.hold.current = { generation: 1, held: true };
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'parked' }]);
  // Model the end of the normal mail message retention period while approval is pending.
  world.deps.db.run('DELETE FROM mail_messages WHERE request_id = ?', request.id);
  world.clock.now += 3 * 365 * 86_400_000;
  // A late duplicate must preserve the original retry state.
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'parked' }]);
  world.hold.current = { generation: 1, held: false };
  await resumeParkedSends(world.deps);
  await world.drain();

  expect(world.provider.sent).toHaveLength(1);
  expect(world.provider.sent[0]?.idempotencyKey).toBe(original?.id);
  expect(
    world.deps.db.all(
      'SELECT id, attempts, created_at FROM mail_messages WHERE request_id = ?',
      request.id,
    ),
  ).toEqual([{ id: original?.id, attempts: 2, created_at: world.clock.now }]);
});

it('freezes only the unused lifetime, even when requeue retries ambiguously', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  const hour = 3_600_000;
  const holdStarted = world.clock.now;
  const heldFor = 72 * hour;
  world.deps.crm.automationEmailExpired = async (requestedAt, notAfter) => {
    const started = Date.parse(requestedAt);
    const held = Math.max(
      0,
      Math.min(world.clock.now, holdStarted + heldFor) - Math.max(started, holdStarted),
    );
    return world.clock.now - started - held > Date.parse(notAfter) - started;
  };
  const request = sendRequest(contactId, {
    id: 'with-deadline',
    source: automationSource,
    notAfter: new Date(world.clock.now + hour).toISOString(),
  });
  const expired = sendRequest(contactId, {
    id: 'expired',
    source: automationSource,
    requestedAt: new Date(world.clock.now - hour).toISOString(),
    notAfter: new Date(world.clock.now - 1).toISOString(),
  });
  const batch = [request, expired].map((job) => ({ request: job, queueAttempts: 1 }));
  world.hold.current = { generation: 1, held: true };
  await world.op('send.process', { batch });
  world.clock.now += heldFor;
  await world.op('send.process', { batch });
  world.hold.current = { generation: 1, held: false };

  const send = world.deps.queue.send;
  world.deps.queue.send = async (requests) => {
    await send(requests);
    throw new Error('test queue response lost');
  };
  await resumeParkedSends(world.deps);
  world.deps.queue.send = send;
  world.clock.now += hour / 2;
  await resumeParkedSends(world.deps);
  expect(world.queue.filter((job) => job.id === request.id).map((job) => job.notAfter)).toEqual([
    request.notAfter,
    request.notAfter,
  ]);
  expect(world.queue.find((job) => job.id === expired.id)?.notAfter).toBe(expired.notAfter);
  await world.drain();
  expect(world.provider.sent).toHaveLength(1);
  expect(
    world.deps.db.all(
      'SELECT status, status_reason FROM mail_messages WHERE request_id = ?',
      expired.id,
    ),
  ).toEqual([{ status: 'skipped', status_reason: 'expired' }]);
});

function esignRequest(contactId: string, requestId: string, kind: 'invite' | 'reminder' | 'otp') {
  return sendRequest(contactId, {
    id: `esign-${kind}-${requestId}-1`,
    toEmail: 'signer@fixture.test',
    source: { type: 'transactional', purpose: 'esign', referenceId: requestId, userId: null },
  });
}

it('parks automation signature notices and leaves manual notices and OTP independent', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  const scheduled = esignRequest(contactId, 'signature-automation', 'invite');
  const manual = esignRequest(contactId, 'signature-manual', 'reminder');
  const otp = esignRequest(contactId, 'signature-automation', 'otp');
  const seen: { requestId: string; deliveryId: string }[] = [];
  world.deps.crm.esignDeliveryStates = async (deliveries) => {
    seen.push(...deliveries);
    return [
      { deliveryId: scheduled.id, state: 'scheduled' },
      { deliveryId: manual.id, state: 'manual' },
    ];
  };
  world.hold.current = { generation: 1, held: true };
  const batch = [scheduled, manual, otp].map((request) => ({ request, queueAttempts: 1 }));
  expect(await world.op('send.process', { batch })).toMatchObject([
    { id: scheduled.id, status: 'parked' },
    { id: manual.id, status: 'sent' },
    { id: otp.id, status: 'sent' },
  ]);
  expect(seen).toEqual([
    { requestId: 'signature-automation', deliveryId: scheduled.id },
    { requestId: 'signature-manual', deliveryId: manual.id },
  ]);
  expect(world.provider.sent).toHaveLength(2);

  world.hold.current = { generation: 1, held: false };
  await resumeParkedSends(world.deps);
  expect(world.queue).toEqual([scheduled]);
  await world.drain();
  expect(world.provider.sent).toHaveLength(3);
});

it('keeps unresolved signature notices parked and skips expired ones on release', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = esignRequest(world.contact({}), 'signature-automation', 'reminder');
  let state: 'expired' | undefined;
  world.deps.crm.esignDeliveryStates = async () =>
    state === undefined ? [] : [{ deliveryId: request.id, state }];
  expect(await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] })).toMatchObject([
    { id: request.id, status: 'parked' },
  ]);
  await resumeParkedSends(world.deps);
  expect(world.queue).toHaveLength(0);
  expect(world.deps.db.all('SELECT request_id FROM mail_scheduled_outbox')).toEqual([
    { request_id: request.id },
  ]);

  state = 'expired';
  world.clock.now += 60_000;
  await resumeParkedSends(world.deps);
  await world.drain();
  expect(world.provider.sent).toHaveLength(0);
  expect(
    world.deps.db.all(
      'SELECT status, status_reason FROM mail_messages WHERE request_id = ?',
      request.id,
    ),
  ).toEqual([{ status: 'skipped', status_reason: 'esign_request_closed' }]);
});

it('rechecks the signature state after resolving the email content', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = esignRequest(world.contact({}), 'signature-automation', 'invite');
  let calls = 0;
  world.deps.crm.esignDeliveryStates = async () => [
    { deliveryId: request.id, state: ++calls === 1 ? 'scheduled' : 'expired' },
  ];
  expect(await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] })).toMatchObject([
    { id: request.id, status: 'skipped' },
  ]);
  expect(calls).toBe(2);
  expect(world.provider.sent).toHaveLength(0);
});

it('keeps the terminal disposition across an older JSON restore and duplicate delivery', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const db = world.deps.db;
  const backup = createSqlBackup(
    {
      query: (sql, ...params) => db.all<BackupSqlRow>(sql, ...(params as SqlValue[])),
      transaction: (fn) => db.transaction(fn),
    },
    mailBackupOptions,
  );
  const snapshot = backup.dump(null);
  expect(snapshot.next).toBeNull();
  const request = sendRequest(world.contact({}), {
    id: 'restore-duplicate',
    source: automationSource,
  });
  const batch = [{ request, queueAttempts: 1 }];
  world.hold.current = { generation: 1, held: true };
  await world.op('send.process', { batch });
  world.hold.current = { generation: 1, held: false };
  const send = world.deps.queue.send;
  world.deps.queue.send = async (requests) => {
    await send(requests);
    throw new Error('test queue response lost');
  };
  await resumeParkedSends(world.deps);
  await world.drain();
  expect(world.provider.sent).toHaveLength(1);

  backup.wipe();
  for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
  expect(db.all('SELECT id FROM mail_messages WHERE request_id = ?', request.id)).toEqual([]);
  world.deps.queue.send = send;
  await resumeParkedSends(world.deps);
  expect(world.queue).toHaveLength(0);
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'duplicate' }]);
  expect(world.provider.sent).toHaveLength(1);
  expect(
    db.all(
      'SELECT disposition, ciphertext FROM mail_scheduled_outbox WHERE request_id = ?',
      request.id,
    ),
  ).toEqual([{ disposition: 'sent', ciphertext: null }]);
});

it('keeps the canonical envelope even when an older queue copy has different data', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = sendRequest(world.contact({}), { id: 'canonical', source: automationSource });
  world.hold.current = { generation: 1, held: true };
  await world.op('send.process', { batch: [{ request, queueAttempts: 1 }] });
  world.hold.current = { generation: 1, held: false };
  const old = { ...request, content: { ...request.content, subject: 'Stale content' } };
  await world.op('send.process', { batch: [{ request: old, queueAttempts: 1 }] });
  expect(world.provider.sent[0]?.subject).toMatch(/^Hello /);
});

it('skips a missing broadcast while another queued delivery proceeds', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  const missing = sendRequest(contactId, {
    id: 'missing-broadcast',
    source: { type: 'broadcast', broadcastId: 'missing' },
  });
  const ordinary = sendRequest(contactId, { id: 'ordinary' });
  const batch = [missing, ordinary].map((request) => ({ request, queueAttempts: 1 }));
  expect(await world.op('send.process', { batch })).toMatchObject([
    { id: missing.id, status: 'skipped' },
    { id: ordinary.id, status: 'sent' },
  ]);
  expect(world.provider.sent).toHaveLength(1);
});

it('uses the original signature recipient and preserves fallback for independent transactional mail', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({ email: 'current@fixture.test' });
  const signature = {
    ...esignRequest(contactId, 'signature-stored', 'otp'),
    toEmail: 'signer@fixture.test',
  };
  const checkout = sendRequest(contactId, {
    id: 'fallback',
    toEmail: 'old@fixture.test',
    source: { type: 'transactional', purpose: 'checkout', referenceId: 'ref', userId: null },
  });
  const batch = [signature, checkout].map((request) => ({ request, queueAttempts: 1 }));
  expect(await world.op('send.process', { batch })).toMatchObject([
    { status: 'sent' },
    { status: 'sent' },
  ]);
  expect(world.provider.sent.map(({ to }) => to)).toEqual([
    'signer@fixture.test',
    'current@fixture.test',
  ]);
});

it('parks a queued bank-transfer summary while other checkout mail proceeds', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  const source = {
    type: 'transactional',
    purpose: 'checkout',
    referenceId: 'session',
    userId: null,
  } as const;
  const summary = sendRequest(contactId, { id: 'checkout-summary-session-1', source });
  const receipt = sendRequest(contactId, { id: 'checkout-receipt-session-1', source });
  const batch = [summary, receipt].map((request) => ({ request, queueAttempts: 1 }));
  world.hold.current = { generation: 1, held: true };
  expect(await world.op('send.process', { batch })).toMatchObject([
    { id: summary.id, status: 'parked' },
    { id: receipt.id, status: 'sent' },
  ]);
  expect(world.provider.sent).toHaveLength(1);
  world.hold.current = { generation: 1, held: false };
  await resumeParkedSends(world.deps);
  expect(world.queue).toEqual([summary]);
  await world.drain();
  expect(world.provider.sent).toHaveLength(2);
});

it('consults CRM time for a late first delivery and parks on expiry RPC failure', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  const requestedAt = new Date(world.clock.now).toISOString();
  const notAfter = new Date(world.clock.now + 3_600_000).toISOString();
  world.clock.now += 3 * 86_400_000;
  const late = sendRequest(contactId, {
    id: 'late-first',
    source: automationSource,
    requestedAt,
    notAfter,
  });
  const unavailable = { ...late, id: 'expiry-unavailable' };
  const calls: string[][] = [];
  world.deps.crm.automationEmailExpired = async (...timestamps) => {
    calls.push(timestamps);
    if (calls.length > 1) throw new Error('test expiry unavailable');
    return false;
  };
  const batch = [late, unavailable].map((request) => ({ request, queueAttempts: 1 }));
  expect(await world.op('send.process', { batch })).toMatchObject([
    { id: late.id, status: 'sent' },
    { id: unavailable.id, status: 'parked' },
  ]);
  await resumeParkedSends(world.deps);
  expect(world.queue).toHaveLength(0);
  expect(world.provider.sent).toHaveLength(1);
  expect(calls).toEqual([
    [requestedAt, notAfter],
    [requestedAt, notAfter],
    [requestedAt, notAfter],
  ]);
});

it('keeps a provider claim through an older JSON restore before the provider responds', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const db = world.deps.db;
  const backup = createSqlBackup(
    {
      query: (sql, ...params) => db.all<BackupSqlRow>(sql, ...(params as SqlValue[])),
      transaction: (fn) => db.transaction(fn),
    },
    mailBackupOptions,
  );
  const snapshot = backup.dump(null);
  expect(snapshot.next).toBeNull();
  const request = sendRequest(world.contact({}), {
    id: 'restore-in-flight',
    source: automationSource,
  });
  const batch = [{ request, queueAttempts: 1 }];
  world.hold.current = { generation: 1, held: true };
  await world.op('send.process', { batch });
  world.hold.current = { generation: 1, held: false };
  await resumeParkedSends(world.deps);
  expect(world.queue).toEqual([request]);

  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const send = world.provider.sendEmail.bind(world.provider);
  let calls = 0;
  world.provider.sendEmail = async (email) => {
    if (++calls === 1) {
      enter();
      await released;
    }
    return send(email);
  };
  const first = world.drain();
  await entered;
  try {
    world.hold.current = { generation: 2, held: true };
    backup.wipe();
    for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
    expect(db.all('SELECT id FROM mail_messages WHERE request_id = ?', request.id)).toEqual([]);
    world.hold.current = { generation: 2, held: false };
    expect(await world.op('send.process', { batch })).toMatchObject([
      { action: 'retry', reason: 'in_flight' },
    ]);
    expect(calls).toBe(1);
  } finally {
    release();
    await first;
  }
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'duplicate' }]);
  expect(world.provider.sent).toHaveLength(1);
});

it('checks each signer separately when a signature request has multiple signers', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const contactId = world.contact({});
  const completed = {
    ...esignRequest(contactId, 'shared-request', 'reminder'),
    id: 'esign-reminder-signer-a-1',
  };
  const pending = {
    ...esignRequest(contactId, 'shared-request', 'reminder'),
    id: 'esign-reminder-signer-b-1',
  };
  world.deps.crm.esignDeliveryStates = async () => [
    { deliveryId: completed.id, state: 'expired' },
    { deliveryId: pending.id, state: 'scheduled' },
  ];
  const batch = [completed, pending].map((request) => ({ request, queueAttempts: 1 }));
  expect(await world.op('send.process', { batch })).toMatchObject([
    { id: completed.id, status: 'skipped' },
    { id: pending.id, status: 'sent' },
  ]);
  expect(world.provider.sent).toHaveLength(1);
});

it('releases the durable claim after a retryable provider response', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const request = sendRequest(world.contact({}), { id: 'release-claim', source: automationSource });
  const batch = [{ request, queueAttempts: 1 }];
  world.hold.current = { generation: 1, held: true };
  await world.op('send.process', { batch });
  world.hold.current = { generation: 1, held: false };
  world.provider.failNext(1);
  expect(await world.op('send.process', { batch })).toMatchObject([
    { reason: 'provider_error', delaySeconds: 30 },
  ]);
  world.clock.now += 30_000;
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'sent' }]);
  expect(world.provider.sent).toHaveLength(1);
});

it('keeps the first approved claim and its retry budget when JSON restore erases the live row', async () => {
  const world = createMailWorld();
  await configureSender(world);
  const db = world.deps.db;
  const backup = createSqlBackup(
    {
      query: (sql, ...params) => db.all<BackupSqlRow>(sql, ...(params as SqlValue[])),
      transaction: (fn) => db.transaction(fn),
    },
    mailBackupOptions,
  );
  const snapshot = backup.dump(null);
  expect(snapshot.next).toBeNull();
  const restore = () => {
    backup.wipe();
    for (const { table, row } of snapshot.rows) backup.restore(table, [row]);
  };
  const contactId = world.contact({});
  const request = sendRequest(contactId, { id: 'direct-claim', source: automationSource });
  const batch = [{ request, queueAttempts: 1 }];
  expect(db.all('SELECT request_id FROM mail_scheduled_outbox')).toEqual([]);

  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const send = world.provider.sendEmail.bind(world.provider);
  const claimedIds: (string | undefined)[] = [];
  world.provider.failNext(1);
  world.provider.sendEmail = async (email) => {
    claimedIds.push(email.idempotencyKey);
    if (claimedIds.length === 1) {
      enter();
      await released;
    }
    return send(email);
  };
  const first = world.op('send.process', { batch });
  await entered;
  try {
    world.hold.current = { generation: 1, held: true };
    restore();
    expect(db.all('SELECT id FROM mail_messages WHERE request_id = ?', request.id)).toEqual([]);
    world.hold.current = { generation: 1, held: false };
    expect(await world.op('send.process', { batch })).toMatchObject([{ reason: 'in_flight' }]);
    expect(claimedIds).toHaveLength(1);
  } finally {
    release();
    await first;
  }
  expect(await first).toMatchObject([{ reason: 'provider_error', delaySeconds: 30 }]);
  world.clock.now += 30_000;
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'sent' }]);
  expect(claimedIds).toEqual([claimedIds[0], claimedIds[0]]);
  expect(db.all('SELECT attempts FROM mail_messages WHERE request_id = ?', request.id)).toEqual([
    { attempts: 2 },
  ]);
  restore();
  expect(await world.op('send.process', { batch })).toMatchObject([{ status: 'duplicate' }]);
  expect(world.provider.sent).toHaveLength(1);

  const manual = sendRequest(contactId, { id: 'ordinary-no-claim' });
  expect(
    await world.op('send.process', { batch: [{ request: manual, queueAttempts: 1 }] }),
  ).toMatchObject([{ status: 'sent' }]);
  expect(
    db.all('SELECT request_id FROM mail_scheduled_outbox WHERE request_id = ?', manual.id),
  ).toEqual([]);
});
