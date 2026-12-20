import PostalMime, { type Email } from 'postal-mime';
import { sha256Hex } from '@amable/auth';
import { SYSTEM_ACTOR } from '../crm/context';
import type { Env } from '../env';

const MAX_RAW_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 500_000;
const ADDRESS_RE = /^crm\.([a-z0-9_-]{1,27})\.([a-f0-9]{32})@([^@]+)$/i;

interface ForwardableEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

async function readRaw(stream: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RAW_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const raw = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return raw;
}

function fromAddress(email: Email): string | null {
  if (email.from === undefined || !('address' in email.from)) return null;
  if (typeof email.from.address !== 'string') return null;
  const address = email.from.address.trim().toLowerCase();
  return address.length > 0 && address.length <= 254 ? address : null;
}

function addressDomain(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

/** Use only Cloudflare's first Authentication-Results field, which its MX prepends. */
function cloudflareAuthenticationPassed(email: Email, sender: string): boolean {
  const first = email.headers.find((header) => header.key === 'authentication-results')?.value;
  if (first === undefined || /[\r\n]/.test(first)) return false;
  const clauses = first.split(';');
  if (clauses.shift()?.trim().split(/\s+/)[0]?.toLowerCase() !== 'mx.cloudflare.net') return false;
  const senderDomain = addressDomain(sender);
  for (const clause of clauses) {
    const tokens = clause.trim().split(/\s+/);
    const result = tokens[0]?.toLowerCase();
    if (result === 'dmarc=pass') return true;
    const properties = new Map(
      tokens.slice(1).flatMap((token) => {
        const separator = token.indexOf('=');
        return separator === -1
          ? []
          : [
              [
                token.slice(0, separator).toLowerCase(),
                token.slice(separator + 1).toLowerCase(),
              ] as const,
            ];
      }),
    );
    if (result === 'spf=pass' && properties.get('smtp.mailfrom') !== undefined) {
      if (addressDomain(properties.get('smtp.mailfrom')!) === senderDomain) return true;
    }
    if (result === 'dkim=pass' && properties.get('header.d') === senderDomain) return true;
  }
  return false;
}

function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .trim();
}

async function rawDigest(raw: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isAcceptedReplyResult(value: unknown): value is { value: { accepted: boolean } } {
  if (typeof value !== 'object' || value === null || !('ok' in value) || value.ok !== true) {
    return false;
  }
  return (
    'value' in value &&
    typeof value.value === 'object' &&
    value.value !== null &&
    'accepted' in value.value &&
    typeof value.value.accepted === 'boolean'
  );
}

export async function handleSalesEmailReply(
  message: ForwardableEmailMessage,
  env: Env,
): Promise<void> {
  const domain = env.SALES_REPLY_DOMAIN?.trim().toLowerCase();
  const recipient = message.to.trim().toLowerCase();
  const match = ADDRESS_RE.exec(recipient);
  if (domain === undefined || match?.[3] !== domain) {
    message.setReject('Unknown sales reply address');
    return;
  }
  if (!Number.isFinite(message.rawSize) || message.rawSize > MAX_RAW_BYTES) {
    message.setReject('Message exceeds the sales reply size limit');
    return;
  }

  const raw = await readRaw(message.raw);
  if (raw === null) {
    message.setReject('Message exceeds the sales reply size limit');
    return;
  }
  let email: Email;
  try {
    email = await PostalMime.parse(raw, {
      maxHeadersSize: 64 * 1024,
      maxPartCount: 100,
      maxNestingDepth: 10,
    });
  } catch {
    message.setReject('Invalid sales reply message');
    return;
  }
  const sender = fromAddress(email);
  if (sender === null || !cloudflareAuthenticationPassed(email, sender)) {
    message.setReject('Sales replies require an authenticated sender');
    return;
  }
  if (email.subject !== undefined && email.subject.length > 998) {
    message.setReject('Email subject exceeds the supported length');
    return;
  }
  const bodyText = email.text ?? htmlToText(email.html ?? '');
  if (bodyText.length > MAX_TEXT_CHARS) {
    message.setReject('Email text exceeds the supported length');
    return;
  }

  const [, tenantId, token] = match;
  const result = await env.TENANT_DB.get(env.TENANT_DB.idFromName(tenantId!.toUpperCase())).crm(
    'sales.email.reply.receive',
    SYSTEM_ACTOR,
    {
      token_hash: await sha256Hex(token!),
      from_email: sender,
      message_id: email.messageId?.trim().slice(0, 998) || (await rawDigest(raw)),
      subject: email.subject ?? null,
      body_text: bodyText,
      has_attachments: email.attachments.length > 0,
      received_at: new Date().toISOString(),
    },
  );
  if (!isAcceptedReplyResult(result) || !result.value.accepted) {
    message.setReject('Sales reply does not match an active conversation');
  }
}
