import type {
  CreateSalesEmailAliasInput,
  ReceiveSalesEmailReplyInput,
  SalesEmailAlias,
  SalesEmailDraft,
  SalesEmailReplyPage,
  SaveSalesEmailDraftInput,
} from '@amable/api-types';
import type { CrmContext } from './context';
import { CrmError, notFound } from './errors';
import { emit } from './events';
import { assertSalesEnabled } from './sales-groups';
import { getSalesContact } from './sales';
import { decodeCursor, encodeCursor, parseIsoMs, toIso } from './util';

const ALIAS_LIFETIME_MS = 180 * 24 * 60 * 60_000;
const EMPTY_DRAFT_BODY: SalesEmailDraft['body'] = { type: 'doc', content: [{ type: 'paragraph' }] };

interface AliasRow {
  token_hash: string;
  request_key: string;
  request_id: string;
  contact_id: string;
  reply_address: string;
  expires_at: number;
}

export function createSalesEmailAlias(
  ctx: CrmContext,
  input: CreateSalesEmailAliasInput,
): SalesEmailAlias {
  assertSalesEnabled(ctx);
  getSalesContact(ctx, { id: input.contact_id });
  const replay = ctx.db.all<AliasRow>(
    `SELECT token_hash, request_key, request_id, contact_id, reply_address, expires_at
       FROM crm_sales_email_aliases WHERE request_key = ?`,
    input.request_key,
  )[0];
  if (replay !== undefined) {
    if (replay.contact_id !== input.contact_id) {
      throw new CrmError('conflict', 'email request key belongs to another contact');
    }
    if (replay.expires_at <= ctx.now()) {
      throw new CrmError('conflict', 'email reply address has expired; send a new message');
    }
    return {
      reply_address: replay.reply_address,
      request_id: replay.request_id,
      expires_at: toIso(replay.expires_at),
      replayed: true,
    };
  }
  const expiresAt = ctx.now() + ALIAS_LIFETIME_MS;
  ctx.db.run(
    `INSERT INTO crm_sales_email_aliases
       (token_hash, request_key, request_id, contact_id, reply_address, expires_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.token_hash,
    input.request_key,
    input.request_id,
    input.contact_id,
    input.reply_address.toLocaleLowerCase('en'),
    expiresAt,
    ctx.actor.id,
    ctx.now(),
  );
  return {
    reply_address: input.reply_address.toLocaleLowerCase('en'),
    request_id: input.request_id,
    expires_at: toIso(expiresAt),
    replayed: false,
  };
}

export function receiveSalesEmailReply(ctx: CrmContext, input: ReceiveSalesEmailReplyInput) {
  const alias = ctx.db.all<AliasRow>(
    `SELECT token_hash, request_key, request_id, contact_id, reply_address, expires_at
       FROM crm_sales_email_aliases WHERE token_hash = ?`,
    input.token_hash,
  )[0];
  if (alias === undefined || alias.expires_at <= ctx.now())
    throw notFound('sales email alias', input.token_hash);
  const contact = ctx.db.all<{ deleted_at: number | null }>(
    `SELECT deleted_at FROM crm_contacts WHERE id = ?`,
    alias.contact_id,
  )[0];
  if (contact === undefined || contact.deleted_at !== null)
    throw notFound('sales email alias', input.token_hash);
  const sender = input.from_email.trim().toLocaleLowerCase('en');
  const knownSender = ctx.db.all<{ id: string }>(
    `SELECT id FROM crm_contact_emails
      WHERE contact_id = ? AND email_normalized = ? LIMIT 1`,
    alias.contact_id,
    sender,
  )[0];
  if (knownSender === undefined) {
    return { contact_id: alias.contact_id, reply_id: null, accepted: false, duplicate: false };
  }
  if (input.message_id !== null) {
    const duplicate = ctx.db.all<{
      id: string;
      from_email: string;
      subject: string | null;
      body_text: string;
      has_attachments: number;
    }>(
      `SELECT id, from_email, subject, body_text, has_attachments
         FROM crm_sales_email_replies WHERE token_hash = ? AND message_id = ?`,
      alias.token_hash,
      input.message_id,
    )[0];
    if (duplicate !== undefined) {
      const same =
        duplicate.from_email === sender &&
        duplicate.subject === (input.subject?.trim() || null) &&
        duplicate.body_text === input.body_text &&
        duplicate.has_attachments === Number(input.has_attachments);
      return {
        contact_id: alias.contact_id,
        reply_id: same ? duplicate.id : null,
        accepted: same,
        duplicate: same,
      };
    }
  }
  const receivedAt = parseIsoMs(input.received_at, 'received_at');
  if (receivedAt > ctx.now() + 5 * 60_000) {
    throw new CrmError('validation_failed', 'email reply date cannot be in the future', [
      { path: 'received_at', message: 'must not be in the future' },
    ]);
  }
  const id = ctx.newId();
  const createdAt = ctx.now();
  ctx.db.run(
    `INSERT INTO crm_sales_email_replies
       (id, token_hash, contact_id, message_id, from_email, subject, body_text, has_attachments, received_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    alias.token_hash,
    alias.contact_id,
    input.message_id,
    sender,
    input.subject?.trim() || null,
    input.body_text,
    Number(input.has_attachments),
    receivedAt,
    createdAt,
  );
  emit(ctx, 'sales.email.reply.received', { contactId: alias.contact_id, replyId: id });
  return { contact_id: alias.contact_id, reply_id: id, accepted: true, duplicate: false };
}

export function listSalesEmailReplies(
  ctx: CrmContext,
  input: { contact_id: string; limit: number; cursor?: string },
): SalesEmailReplyPage {
  assertSalesEnabled(ctx);
  getSalesContact(ctx, { id: input.contact_id });
  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const before = typeof cursor?.v === 'number' ? cursor.v : null;
  const total =
    ctx.db.all<{ total: number }>(
      `SELECT COUNT(*) AS total FROM crm_sales_email_replies WHERE contact_id = ?`,
      input.contact_id,
    )[0]?.total ?? 0;
  const rows = ctx.db.all<{
    id: string;
    contact_id: string;
    from_email: string;
    message_id: string | null;
    subject: string | null;
    body_text: string;
    has_attachments: number;
    received_at: number;
  }>(
    `SELECT id, contact_id, from_email, message_id, subject, body_text, has_attachments, received_at
       FROM crm_sales_email_replies
      WHERE contact_id = ? AND (? IS NULL OR received_at < ? OR (received_at = ? AND id < ?))
      ORDER BY received_at DESC, id DESC LIMIT ?`,
    input.contact_id,
    before,
    before,
    before,
    cursor?.id ?? '',
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    data: page.map((row) => ({
      ...row,
      has_attachments: row.has_attachments === 1,
      received_at: toIso(row.received_at),
    })),
    next_cursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ v: last.received_at, id: last.id })
        : null,
    total,
  };
}

export function getSalesEmailDraft(
  ctx: CrmContext,
  input: { contact_id: string },
): SalesEmailDraft {
  assertSalesEnabled(ctx);
  getSalesContact(ctx, { id: input.contact_id });
  const sellerId = ctx.actor.id;
  if (sellerId === null) throw new CrmError('forbidden', 'a signed-in user is required');
  const row = ctx.db.all<{
    subject: string;
    body_json: string;
    version: number;
    updated_at: number;
  }>(
    `SELECT subject, body_json, version, updated_at
       FROM crm_sales_email_drafts WHERE contact_id = ? AND seller_id = ?`,
    input.contact_id,
    sellerId,
  )[0];
  return row === undefined
    ? {
        contact_id: input.contact_id,
        subject: '',
        body: EMPTY_DRAFT_BODY,
        version: 0,
        updated_at: null,
      }
    : {
        contact_id: input.contact_id,
        subject: row.subject,
        body: JSON.parse(row.body_json) as SalesEmailDraft['body'],
        version: row.version,
        updated_at: toIso(row.updated_at),
      };
}

export function saveSalesEmailDraft(
  ctx: CrmContext,
  input: SaveSalesEmailDraftInput & { contact_id: string },
): SalesEmailDraft {
  assertSalesEnabled(ctx);
  getSalesContact(ctx, { id: input.contact_id });
  const sellerId = ctx.actor.id;
  if (sellerId === null) throw new CrmError('forbidden', 'a signed-in user is required');
  const current = ctx.db.all<{ id: string; version: number }>(
    `SELECT id, version FROM crm_sales_email_drafts WHERE contact_id = ? AND seller_id = ?`,
    input.contact_id,
    sellerId,
  )[0];
  if ((current?.version ?? 0) !== input.expected_version) {
    throw new CrmError('conflict', 'the email draft changed in another window; reload it');
  }
  const now = ctx.now();
  if (current === undefined) {
    ctx.db.run(
      `INSERT INTO crm_sales_email_drafts
         (id, contact_id, seller_id, subject, body_json, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      ctx.newId(),
      input.contact_id,
      sellerId,
      input.subject,
      JSON.stringify(input.body),
      now,
      now,
    );
  } else {
    ctx.db.run(
      `UPDATE crm_sales_email_drafts SET subject = ?, body_json = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND version = ?`,
      input.subject,
      JSON.stringify(input.body),
      now,
      current.id,
      input.expected_version,
    );
  }
  return getSalesEmailDraft(ctx, { contact_id: input.contact_id });
}
