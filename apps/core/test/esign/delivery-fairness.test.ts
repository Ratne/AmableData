import type { EmailSendRequest } from '@amable/core';
import { expect, it } from 'vitest';
import type { Env } from '../../src/env';
import { nextEsignDue } from '../../src/esign/due';
import { NOTIFICATION_TOKEN_PIN_PREFIX } from '../../src/esign/model';
import { runEsignDue } from '../../src/esign/runner';
import { signerToken } from '../../src/esign/tokens';
import { createTestTenant } from '../crm/helpers';
import { systemCall } from './helpers';

it('drains newer work across multiple batches of prepared links with unavailable signing material', async () => {
  const tenant = createTestTenant();
  const { db, clock } = tenant;
  const now = clock.now;
  db.run(
    `INSERT INTO esign_templates (id, name, created_at, updated_at)
    VALUES ('fixture-template', 'Fixture', ?, ?)`,
    now,
    now,
  );
  db.run(
    `INSERT INTO esign_requests (id, template_id, name, signing_order, parties, fields,
    pages, settings, source_r2_key, source_sha256, created_at, updated_at)
    VALUES ('fixture-request', 'fixture-template', 'Fixture', 'parallel', '[]', '[]',
      '[]', '{}', 'synthetic.pdf', 'fixture', ?, ?)`,
    now,
    now,
  );
  db.run(
    "INSERT INTO tenant_meta (key, value) VALUES ('esign_tenant', ?)",
    JSON.stringify({ id: 'fixture-tenant', slug: 'fixture', name: 'Fixture' }),
  );
  const oldest = '0'.repeat(26);
  const previous = 'test-previous-signing-key';
  const recoverable = await signerToken({ EMAIL_TOKEN_SECRET: previous } as Env, oldest, null);
  for (let i = 0; i <= 105; i += 1) {
    const id = String(i).padStart(26, '0');
    const email = `fixture-${i}@example.test`;
    const hash = i === 105 ? null : i === 0 ? recoverable.hash : i.toString(16).padStart(64, '0');
    db.run(
      `INSERT INTO esign_signers (id, request_id, party_id, party_name, position,
      email, token_nonce, token_hash, notify_due_at, created_at, updated_at)
      VALUES (?, 'fixture-request', ?, 'Fixture', ?, ?, ?, ?, ?, ?, ?)`,
      id,
      id,
      i,
      email,
      id,
      hash,
      now,
      now,
      now,
    );
    if (hash !== null) {
      db.run(
        'INSERT INTO tenant_meta (key, value) VALUES (?, ?)',
        NOTIFICATION_TOKEN_PIN_PREFIX + id,
        JSON.stringify({ kind: 'invite', dueAt: now, hash }),
      );
    }
  }
  const queue: EmailSendRequest[] = [];
  const env = {
    EMAIL_TOKEN_SECRET: 'test-secret-without-previous-material',
    EDGE_ORIGIN: 'https://signing.example.test',
    EMAIL_SEND: {
      send: async (email: EmailSendRequest) => {
        queue.push(email);
      },
    },
  } as unknown as Env;
  const due = () => runEsignDue(env, systemCall(tenant), () => clock.now);
  const first = await due();
  expect(nextEsignDue(db, clock.now)).toBeLessThanOrEqual(clock.now);
  const second = await due();
  expect(nextEsignDue(db, clock.now)).toBeLessThanOrEqual(clock.now);
  const third = await due();
  expect(queue.map(({ toEmail }) => toEmail)).toEqual(['fixture-105@example.test']);
  expect(
    [first, second, third].map(({ unavailableSigningTokens }) => unavailableSigningTokens),
  ).toEqual([50, 50, 5]);
  expect([first, second, third].every(({ failed }) => !failed)).toBe(true);
  const retryAt = nextEsignDue(db, clock.now);
  expect(retryAt).toBeGreaterThan(clock.now);
  expect(db.all('SELECT id FROM esign_signers WHERE notify_due_at = ?', now)).toHaveLength(105);

  env.EMAIL_TOKEN_SECRET_PREVIOUS = previous;
  clock.now = retryAt! + 1;
  await due();
  expect(queue.at(-1)?.id).toBe(`esign-invite-${oldest}-${now}`);
});
