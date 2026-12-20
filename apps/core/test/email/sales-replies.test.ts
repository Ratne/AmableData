import { sha256Hex } from '@amable/auth';
import { describe, expect, it } from 'vitest';
import { handleSalesEmailReply } from '../../src/email/sales-replies';
import type { Env } from '../../src/env';
import { runCrmOp } from '../../src/crm/ops';
import { createTestTenant } from '../crm/helpers';

const seller = {
  type: 'user' as const,
  id: 'seller-a',
  role: 'sales' as const,
  canReadSensitive: false,
};

function emailRaw(input: { sender: string; auth?: string; messageId?: string; body?: string }) {
  return [
    `From: ${input.sender}`,
    'To: crm.tenant-1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@reply.example.test',
    `Authentication-Results: ${input.auth ?? 'mx.cloudflare.net; dmarc=pass header.from=example.test'}`,
    ...(input.messageId === undefined ? [] : [`Message-ID: ${input.messageId}`]),
    'Subject: Re: Demo',
    'Content-Type: text/plain; charset=utf-8',
    '',
    input.body ?? 'Yes, please call tomorrow.',
  ].join('\r\n');
}

function fixture() {
  const tenant = createTestTenant();
  const group = tenant.op('sales.groups.create', {
    name: 'Sellers',
    mode: 'manual',
    members: [
      { user_id: 'seller-a', member_role: 'seller', active: true, round_robin: false, position: 0 },
    ],
  });
  tenant.op('sales.settings.update', { version: 0, enabled: true, default_group_id: group.id });
  const contact = tenant.op('contacts.create', {
    given_name: 'Ada',
    owner_id: seller.id,
    emails: [{ email: 'ada@example.test' }],
  });
  const token = 'a'.repeat(32);
  const tenantId = '01ma93dn9s4xv3mp2c0v2rba5g';
  const replyAddress = `crm.${tenantId}.${token}@reply.example.test`;
  return { tenant, contact, token, tenantId, replyAddress };
}

function mockEmail(raw: string, to: string) {
  let rejected: string | null = null;
  const bytes = new TextEncoder().encode(raw);
  const message = {
    from: 'ada@example.test',
    to,
    rawSize: bytes.byteLength,
    raw: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    setReject(reason: string) {
      rejected = reason;
    },
  };
  return { message, rejected: () => rejected };
}

describe('sales email replies', () => {
  it('accepts authenticated replies from the contact and deduplicates messages without Message-ID', async () => {
    const f = fixture();
    expect(f.replyAddress.split('@')[0]).toHaveLength(63);
    f.tenant.clock.now = Date.now();
    const tokenHash = await sha256Hex(f.token);
    f.tenant.op(
      'sales.email.alias.create',
      {
        contact_id: f.contact.id,
        token_hash: tokenHash,
        request_key: 'email-1',
        request_id: 'request-1',
        reply_address: f.replyAddress,
      },
      seller,
    );
    expect(
      f.tenant.db.all<{ email_normalized: string }>(
        'SELECT email_normalized FROM crm_contact_emails WHERE contact_id = ?',
        f.contact.id,
      ),
    ).toEqual([{ email_normalized: 'ada@example.test' }]);
    const rpcResults: unknown[] = [];
    const tenantNames: string[] = [];
    const namespace = {
      idFromName: (id: string) => {
        tenantNames.push(id);
        return id;
      },
      get: () => ({
        crm: (op: string, actor: typeof seller, input: unknown) => {
          const result = runCrmOp(
            { db: f.tenant.db, searchMode: f.tenant.mode, now: () => f.tenant.clock.now },
            actor,
            op,
            input,
          );
          rpcResults.push(result);
          return Promise.resolve(result);
        },
      }),
    } as unknown as Env['TENANT_DB'];
    const env = { TENANT_DB: namespace, SALES_REPLY_DOMAIN: 'reply.example.test' } as Env;
    const first = mockEmail(
      emailRaw({ sender: 'Ada <ada@example.test>', body: 'Yes, please call tomorrow.' }),
      f.replyAddress,
    );
    await handleSalesEmailReply(first.message, env);
    expect(rpcResults[0]).toEqual({ ok: true, value: expect.objectContaining({ accepted: true }) });
    expect(tenantNames).toEqual([f.tenantId.toUpperCase()]);
    expect(first.rejected()).toBeNull();
    expect(
      f.tenant.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_sales_email_replies WHERE contact_id = ?',
        f.contact.id,
      )[0]?.count,
    ).toBe(1);

    const duplicate = mockEmail(
      emailRaw({ sender: 'Ada <ada@example.test>', body: 'Yes, please call tomorrow.' }),
      f.replyAddress,
    );
    await handleSalesEmailReply(duplicate.message, env);
    expect(duplicate.rejected()).toBeNull();
    expect(
      f.tenant.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM crm_sales_email_replies WHERE contact_id = ?',
        f.contact.id,
      )[0]?.count,
    ).toBe(1);
  });

  it('rejects forged authentication headers and an unknown sender', async () => {
    const f = fixture();
    f.tenant.op(
      'sales.email.alias.create',
      {
        contact_id: f.contact.id,
        token_hash: await sha256Hex(f.token),
        request_key: 'email-1',
        request_id: 'request-1',
        reply_address: f.replyAddress,
      },
      seller,
    );
    const namespace = {
      idFromName: (id: string) => id,
      get: () => ({
        crm: (op: string, actor: typeof seller, input: unknown) =>
          Promise.resolve(
            runCrmOp(
              { db: f.tenant.db, searchMode: f.tenant.mode, now: () => f.tenant.clock.now },
              actor,
              op,
              input,
            ),
          ),
      }),
    } as unknown as Env['TENANT_DB'];
    const env = { TENANT_DB: namespace, SALES_REPLY_DOMAIN: 'reply.example.test' } as Env;
    const forged = mockEmail(
      emailRaw({
        sender: 'Ada <ada@example.test>',
        auth: 'attacker.example; dmarc=pass header.from=example.test; mx.cloudflare.net; dmarc=pass',
      }),
      f.replyAddress,
    );
    await handleSalesEmailReply(forged.message, env);
    expect(forged.rejected()).toMatch(/authenticated sender/);

    const unknownSender = mockEmail(
      emailRaw({ sender: 'Mallory <mallory@example.test>' }),
      f.replyAddress,
    );
    await handleSalesEmailReply(unknownSender.message, env);
    expect(unknownSender.rejected()).toMatch(/does not match an active conversation/);
  });
});
