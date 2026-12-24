import type { EmailSendRequest, EmailSendSource, ProviderCapWindow } from '@amable/core';
import { EmailProviderError, providerCapWindow } from '@amable/core';
import { getBroadcastRow } from '../broadcast/store';
import type { MailSendContact } from '../crm/mail-reads';
import { MailError, normalizeEmail, parseJson, type MailDeps, type SendingState } from './context';
import { loadTemplateContent } from './library';
import { emitEmailEvent } from './outbox';
import {
  appendOpenPixel,
  compileContent,
  listUnsubscribeHeaders,
  openPixelUrl,
  recipientContext,
  renderSnippets,
  rewriteLinks,
  unsubscribeUrl,
  type CompiledContent,
} from './render';
import {
  capacityHold,
  fromAddress,
  holdCapacity,
  emailBrand,
  getSetting,
  pruneCounters,
  releaseSlot,
  reserveSlot,
  sendGate,
  tenantTimeZone,
} from './settings';
import {
  canonicalScheduledDelivery,
  claimParkedProvider,
  isEsignDeliveryCandidate,
  isScheduledEmail,
  parkScheduledSend,
  parkedSendOutcome,
  prepareScheduledProvider,
  readAutomationExpiry,
  readEsignDeliveryStates,
  readOutboundHold,
  recordParkedDisposition,
  releaseParkedProvider,
  stillApproved,
} from './scheduled-send-hold';
import {
  getMessageRow,
  isSuppressed,
  suppress,
  suppressionReason,
  type MessageRow,
} from './suppressions';
import { MESSAGE_ID_ARG } from './webhooks';

/**
 * email-send queue processing for one tenant (runs inside its MailDb DO).
 *
 * Idempotency: one `mail_messages` row per `EmailSendRequest.id` (= message ×
 * recipient). A terminal row acks the duplicate; an in-flight row (lease) is
 * retried later. Retries: provider failures marked retryable are retried with
 * exponential backoff up to MAX_SEND_ATTEMPTS; deferrals (warm-up cap, rate
 * limit, paused broadcast, quota pause) don't consume attempts.
 */

export const MAX_SEND_ATTEMPTS = 5;
const LEASE_MS = 120_000;
const UNMARKETABLE = new Set(['unsubscribed', 'bounced', 'complained', 'non_marketable']);
/** Transactional sends ignore marketing opt-outs but never go to bounced / complaining addresses. */
const UNDELIVERABLE = new Set(['bounced', 'complained']);
const TRANSACTIONAL_BLOCKING_SUPPRESSIONS = new Set(['bounce', 'complaint', 'manual']);

export type SendOutcome =
  | {
      readonly id: string;
      readonly action: 'ack';
      readonly status: MessageRow['status'] | 'duplicate' | 'parked';
    }
  | {
      readonly id: string;
      readonly action: 'retry';
      readonly delaySeconds: number;
      readonly reason: string;
    };

/** Plan cap behind a quota pause (`hourly_cap_reached` / `daily_cap_reached`), null for the wallet. */
function planCapWindow(reason: string): ProviderCapWindow | null {
  return reason.startsWith('hourly_cap_reached')
    ? 'hour'
    : reason.startsWith('daily_cap_reached')
      ? 'day'
      : null;
}

export function backoffSeconds(attempt: number): number {
  return Math.min(30 * 2 ** Math.max(attempt - 1, 0), 3600);
}

function sourceType(source: EmailSendSource): MessageRow['source_type'] {
  return source.type;
}

function ensureRow(deps: MailDeps, request: EmailSendRequest): MessageRow {
  const existing = deps.db.all<MessageRow>(
    `SELECT * FROM mail_messages WHERE request_id = ?`,
    request.id,
  )[0];
  if (existing !== undefined) return existing;
  const now = deps.now();
  const id = deps.newId();
  deps.db.run(
    `INSERT INTO mail_messages (id, request_id, contact_id, status, source_type, source, broadcast_id, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
    id,
    request.id,
    request.contactId,
    sourceType(request.source),
    JSON.stringify(request.source),
    request.source.type === 'broadcast' ? request.source.broadcastId : null,
    now,
    now,
  );
  const row = getMessageRow(deps, id);
  if (row === undefined) throw new Error('mail message insert failed');
  return row;
}

function finish(
  deps: MailDeps,
  row: MessageRow,
  status: MessageRow['status'],
  reason: string | null,
  extra: { email?: string | null; subject?: string | null } = {},
): SendOutcome {
  deps.db.transaction(() => {
    deps.db.run(
      `UPDATE mail_messages SET status = ?, status_reason = ?, lease_until = NULL,
              email = COALESCE(?, email), subject = COALESCE(?, subject), updated_at = ? WHERE id = ?`,
      status,
      reason,
      extra.email ?? null,
      extra.subject ?? null,
      deps.now(),
      row.id,
    );
    recordParkedDisposition(deps, row.request_id, status);
  });
  return { id: row.request_id, action: 'ack', status };
}

interface ResolvedContent {
  readonly content: CompiledContent;
  readonly fromName: string | null;
  readonly replyTo: string | null;
}

/** Content of a send: inline body, stored template, or the broadcast it belongs to. */
async function resolveContent(deps: MailDeps, request: EmailSendRequest): Promise<ResolvedContent> {
  const c = request.content;
  const footerAddress = getSetting(deps, 'physical_address');
  const brand = emailBrand(deps);
  const timezone = tenantTimeZone(deps);
  if (c.body !== null) {
    return {
      content: await compileContent({
        body: c.body,
        subject: c.subject ?? '',
        preheader: c.preheader ?? undefined,
        footerAddress,
        brand,
        ...(c.lang === undefined ? {} : { lang: c.lang }),
        transactional: request.source.type === 'transactional',
        timezone,
      }),
      fromName: c.fromName,
      replyTo: c.replyTo,
    };
  }
  if (c.templateId !== null) {
    const tpl = await loadTemplateContent(deps, c.templateId, c.subject);
    return {
      content: tpl.content,
      fromName: c.fromName ?? tpl.fromName,
      replyTo: c.replyTo ?? tpl.replyTo,
    };
  }
  if (request.source.type === 'broadcast') {
    const broadcast = getBroadcastRow(deps, request.source.broadcastId);
    if (broadcast.body !== null) {
      return {
        content: await compileContent({
          body: parseJson<Record<string, unknown>>(broadcast.body, {}),
          subject: broadcast.subject,
          footerAddress,
          brand,
          timezone,
        }),
        fromName: broadcast.from_name,
        replyTo: broadcast.reply_to,
      };
    }
    if (broadcast.template_id !== null) {
      const tpl = await loadTemplateContent(
        deps,
        broadcast.template_id,
        broadcast.subject === '' ? null : broadcast.subject,
      );
      return {
        content: tpl.content,
        fromName: broadcast.from_name ?? tpl.fromName,
        replyTo: broadcast.reply_to ?? tpl.replyTo,
      };
    }
  }
  throw new MailError('invalid_content', 422, 'send request without content');
}

function primaryEmail(data: MailSendContact): string | null {
  const email =
    data.contact.emails.find((e) => e.is_primary)?.email ?? data.contact.emails[0]?.email;
  return email === undefined ? null : normalizeEmail(email);
}

function recipientEmail(data: MailSendContact, request: EmailSendRequest): string | null {
  if (request.source.type === 'single' && request.toEmail !== undefined) {
    const wanted = normalizeEmail(request.toEmail);
    return wanted !== '' && primaryEmail(data) === wanted ? wanted : null;
  }
  // Signature and student portal emails go only to the exact address (the signer's, the portal account's).
  if (
    request.source.type === 'transactional' &&
    (request.source.purpose === 'esign' || request.source.purpose === 'portal')
  ) {
    return request.toEmail === undefined ? null : normalizeEmail(request.toEmail) || null;
  }
  if (request.source.type === 'transactional' && request.toEmail !== undefined) {
    const wanted = normalizeEmail(request.toEmail);
    if (data.contact.emails.some((e) => normalizeEmail(e.email) === wanted)) return wanted;
  }
  return primaryEmail(data);
}

export async function processSends(
  deps: MailDeps,
  batch: readonly { request: EmailSendRequest; queueAttempts: number }[],
): Promise<SendOutcome[]> {
  if (batch.length === 0) return [];
  pruneCounters(deps);
  const canonical = await Promise.all(
    batch.map(({ request }) => canonicalScheduledDelivery(deps, request)),
  );
  const requests = canonical.filter((item): item is EmailSendRequest => !('action' in item));
  const states = await readEsignDeliveryStates(deps, requests);
  const deliveries = canonical.map((request) => {
    if ('action' in request) return request;
    const signature = isEsignDeliveryCandidate(request)
      ? (states.get(request.id) ?? 'unresolved')
      : null;
    return {
      request,
      signature,
      scheduled: isScheduledEmail(request) || signature === 'scheduled',
    };
  });
  const hold = deliveries.some((item) => !('action' in item) && item.scheduled)
    ? await readOutboundHold(deps)
    : null;
  let generation = hold?.held === false ? hold.generation : null;
  const contactIds = [
    ...new Set(
      deliveries.flatMap((item) => {
        if ('action' in item) return [];
        const { request, signature, scheduled } = item;
        return signature === 'expired' ||
          signature === 'unresolved' ||
          (scheduled && generation === null)
          ? []
          : [request.contactId];
      }),
    ),
  ];
  const sending = contactIds.length === 0 ? null : await deps.sending();
  const contacts = new Map(
    (contactIds.length === 0 ? [] : await deps.crm.contactsForSend(contactIds)).map(
      (c) => [c.contact.id, c] as const,
    ),
  );
  const ownerIds = [
    ...new Set(
      [...contacts.values()]
        .map((c) => c.contact.owner_id)
        .filter((id): id is string => id !== null),
    ),
  ];
  const owners = new Map(
    (ownerIds.length === 0 ? [] : await deps.users.users(ownerIds)).map((u) => [u.id, u] as const),
  );
  if (generation !== null && !(await stillApproved(deps, generation))) generation = null;

  const outcomes: SendOutcome[] = [];
  for (const [index, item] of deliveries.entries()) {
    if ('action' in item) {
      outcomes.push(await reportBookingCompletion(deps, batch[index]!.request, item));
      continue;
    }
    const { request, scheduled, signature } = item;
    let outcome: SendOutcome;
    if (signature === 'expired') {
      outcome = skipMessage(deps, request, 'esign_request_closed');
    } else if (
      sending === null ||
      signature === 'unresolved' ||
      (scheduled && generation === null)
    ) {
      outcome = await parkScheduledSend(deps, request);
    } else {
      outcome = await processOne(
        deps,
        request,
        sending,
        contacts,
        owners,
        scheduled ? generation : null,
      );
    }
    outcomes.push(await reportBookingCompletion(deps, request, outcome));
    await reportUndelivered(deps, request, outcome);
  }
  return outcomes;
}

async function reportBookingCompletion(
  deps: MailDeps,
  request: EmailSendRequest,
  outcome: SendOutcome,
): Promise<SendOutcome> {
  if (
    outcome.action !== 'ack' ||
    outcome.status === 'parked' ||
    request.tenantId !== deps.tenantId ||
    request.source.type !== 'transactional' ||
    request.source.purpose !== 'booking'
  )
    return outcome;
  const [prefix, bookingId, kind] = request.id.split(':');
  if (
    prefix !== 'booking' ||
    bookingId !== request.source.referenceId ||
    (kind !== 'confirmation' && kind !== 'rescheduled' && kind !== 'cancelled')
  )
    return outcome;
  const done =
    deps.db.all(
      `SELECT 1 FROM mail_messages WHERE request_id = ? AND status <> 'queued'
     UNION ALL SELECT 1 FROM mail_scheduled_outbox WHERE request_id = ? AND disposition IS NOT NULL LIMIT 1`,
      request.id,
      request.id,
    ).length > 0;
  if (!done) return outcome;
  try {
    await deps.crm.bookingEmailFinished(bookingId, request.id);
    return outcome;
  } catch {
    // The durable terminal state fences provider replays while the receipt is retried.
    return {
      id: request.id,
      action: 'retry',
      delaySeconds: 60,
      reason: 'booking_completion_unavailable',
    };
  }
}

const UNDELIVERED = new Set<string>(['skipped', 'failed', 'blocked']);

async function reportUndelivered(
  deps: MailDeps,
  request: EmailSendRequest,
  outcome: SendOutcome,
): Promise<void> {
  const report = deps.crm.transactionalUndelivered;
  if (report === undefined || request.source.type !== 'transactional') return;
  if (outcome.action !== 'ack' || !UNDELIVERED.has(outcome.status)) return;
  const row = deps.db.all<MessageRow>(
    `SELECT * FROM mail_messages WHERE request_id = ?`,
    request.id,
  )[0];
  try {
    await report({
      purpose: request.source.purpose,
      referenceId: request.source.referenceId,
      email: request.toEmail ?? row?.email ?? '',
      reason: row?.status_reason ?? outcome.status,
    });
  } catch (error) {
    console.error('[email] undelivered report failed', request.id, error);
  }
}

function skipMessage(deps: MailDeps, request: EmailSendRequest, reason: string): SendOutcome {
  if (request.tenantId !== deps.tenantId)
    return { id: request.id, action: 'ack', status: 'duplicate' };
  const disposition = parkedSendOutcome(deps, request.id);
  if (disposition !== null) return disposition;
  const row = ensureRow(deps, request);
  if (row.status !== 'queued') return { id: request.id, action: 'ack', status: 'duplicate' };
  if (row.lease_until !== null && row.lease_until > deps.now()) {
    return { id: request.id, action: 'retry', delaySeconds: 60, reason: 'in_flight' };
  }
  return finish(deps, row, 'skipped', reason);
}

async function processOne(
  deps: MailDeps,
  request: EmailSendRequest,
  sending: SendingState,
  contacts: ReadonlyMap<string, MailSendContact>,
  owners: ReadonlyMap<string, { id: string; email: string; name: string | null }>,
  generation: number | null,
): Promise<SendOutcome> {
  if (request.tenantId !== deps.tenantId) {
    return { id: request.id, action: 'ack', status: 'duplicate' };
  }
  let row = ensureRow(deps, request);
  if (row.status !== 'queued') return { id: request.id, action: 'ack', status: 'duplicate' };
  if (row.lease_until !== null && row.lease_until > deps.now()) {
    return { id: request.id, action: 'retry', delaySeconds: 60, reason: 'in_flight' };
  }
  if (
    request.source.type !== 'automation' &&
    request.notAfter !== null &&
    Date.parse(request.notAfter) < deps.now()
  ) {
    return finish(deps, row, 'skipped', 'expired');
  }

  const gate = sendGate(deps, sending);
  if (!gate.canSend) return finish(deps, row, 'blocked', gate.blockReason);

  let trackOpens = true;
  if (request.source.type === 'broadcast') {
    let broadcast: ReturnType<typeof getBroadcastRow>;
    try {
      broadcast = getBroadcastRow(deps, request.source.broadcastId);
    } catch (error) {
      if (!(error instanceof MailError) || error.status !== 404) throw error;
      return finish(deps, row, 'skipped', 'broadcast_not_found');
    }
    trackOpens = broadcast.track_opens !== 0;
    if (broadcast.status === 'cancelled') return finish(deps, row, 'skipped', 'cancelled');
    if (broadcast.status === 'paused') {
      return { id: request.id, action: 'retry', delaySeconds: 300, reason: 'broadcast_paused' };
    }
  } else if (request.source.type !== 'transactional') {
    const decision = await deps.quota.check({
      tenantId: deps.tenantId,
      channel: 'email',
      count: 1,
      source: request.source,
    });
    if (decision.action === 'deny')
      return finish(deps, row, 'skipped', `quota_denied: ${decision.reason}`);
    if (decision.action === 'pause') {
      const window = planCapWindow(decision.reason);
      if (window !== null) {
        holdCapacity(deps, 'plan_cap', {
          window,
          until: deps.now() + (decision.retryAfterMs ?? 600_000),
        });
      }
      return {
        id: request.id,
        action: 'retry',
        delaySeconds: Math.ceil((decision.retryAfterMs ?? 600_000) / 1000),
        reason: 'quota_paused',
      };
    }
  }

  const providerHold = capacityHold(deps, 'provider_cap');
  if (providerHold !== null) {
    return {
      id: request.id,
      action: 'retry',
      delaySeconds: Math.ceil((providerHold.until - deps.now()) / 1000),
      reason: 'provider_capacity',
    };
  }

  const planRate = (await deps.quota.ratePerMinute?.()) ?? null;

  const data = contacts.get(request.contactId);
  if (data === undefined) return finish(deps, row, 'skipped', 'contact_not_found');
  if (
    request.expectedContactOwnerId !== undefined &&
    data.contact.owner_id !== request.expectedContactOwnerId
  ) {
    return finish(deps, row, 'skipped', 'sales_owner_changed');
  }
  const booking = request.source.type === 'transactional' && request.source.purpose === 'booking';
  let email: string | null;
  if (booking) {
    try {
      const saved = await deps.crm.bookingEmailRecipient(
        request.source.referenceId,
        request.contactId,
        request.id,
      );
      email = saved === null ? null : normalizeEmail(saved) || null;
    } catch {
      return parkScheduledSend(deps, request);
    }
  } else {
    email = recipientEmail(data, request);
  }
  if (email === null) return finish(deps, row, 'skipped', 'no_email');
  const transactional = request.source.type === 'transactional';
  // Student portal emails (courses D5): only the exact address counts (the suppression check
  // below), never the contact-wide status a bounce of another address or an opt-out sets.
  const portal = transactional && request.source.purpose === 'portal';
  if (
    !portal &&
    (transactional ? UNDELIVERABLE : UNMARKETABLE).has(data.contact.marketable_status)
  ) {
    return finish(deps, row, 'skipped', `unmarketable: ${data.contact.marketable_status}`, {
      email,
    });
  }
  if (transactional) {
    const reason = suppressionReason(deps, email);
    if (reason !== null && TRANSACTIONAL_BLOCKING_SUPPRESSIONS.has(reason)) {
      return finish(deps, row, 'skipped', 'suppressed', { email });
    }
  } else if (isSuppressed(deps, email)) {
    return finish(deps, row, 'skipped', 'suppressed', { email });
  }

  let resolved: ResolvedContent;
  let rendered: { subject: string; html: string; text: string };
  let links: { position: number; url: string }[];
  let headers: Record<string, string>;
  const secret = deps.tokenSecrets[0] ?? '';
  try {
    const owner =
      data.contact.owner_id === null ? null : (owners.get(data.contact.owner_id) ?? null);
    const unsub = await unsubscribeUrl(sending.trackingOrigin, secret, {
      tenantId: deps.tenantId,
      messageId: row.id,
      contactId: data.contact.id,
      email,
    });
    const context: Record<string, unknown> = {
      ...recipientContext(data, owner),
      ...(request.source.type === 'automation' && request.automationInputs
        ? { inputData: request.automationInputs }
        : {}),
      unsubscribe_url: unsub,
    };
    const compose = async (content: EmailSendRequest['content']) => {
      const found = await resolveContent(deps, { ...request, content });
      const snippets = await renderSnippets(deps, found.content.snippetKeys, context);
      return { found, out: await found.content.renderer.render({ ...context, snippets }) };
    };
    // A preheader that cannot be rendered is left out: it is not worth the email.
    const { found, out } = await compose(request.content).catch((error: unknown) => {
      if (request.content.preheader === null) throw error;
      return compose({ ...request.content, preheader: null });
    });
    resolved = found;
    const target = {
      origin: sending.trackingOrigin,
      secret,
      tenantId: deps.tenantId,
      messageId: row.id,
      contactId: data.contact.id,
    };
    // Student portal emails carry a login link: no link rewriting, no open pixel, no stored links.
    const untracked =
      request.source.type === 'transactional' && request.source.purpose === 'portal';
    const tracked = untracked
      ? { html: out.html, links: [] }
      : await rewriteLinks(out.html, target);
    const withPixel = !untracked && trackOpens && !data.contact.open_tracking_opt_out;
    rendered = {
      subject: out.subject,
      html: withPixel ? appendOpenPixel(tracked.html, await openPixelUrl(target)) : tracked.html,
      text: out.text,
    };
    links = tracked.links;
    headers = transactional ? {} : listUnsubscribeHeaders(unsub);
  } catch (error) {
    if (error instanceof MailError && error.status !== 422 && error.status !== 404) throw error;
    return finish(
      deps,
      row,
      'failed',
      `content_error: ${error instanceof Error ? error.message : 'invalid'}`,
      { email },
    );
  }

  const from = fromAddress(deps, resolved.fromName);
  const replyTo = resolved.replyTo ?? getSetting(deps, 'reply_to');
  const providerEnvelope =
    generation === null
      ? null
      : await prepareScheduledProvider(deps, request, {
          id: row.id,
          attempts: row.attempts,
        });
  if (generation !== null && isEsignDeliveryCandidate(request)) {
    const states = await readEsignDeliveryStates(deps, [request]);
    const state = states.get(request.id);
    if (state === 'expired') return skipMessage(deps, request, 'esign_request_closed');
    if (state === undefined) return parkScheduledSend(deps, request);
  }
  if (request.source.type === 'automation' && request.notAfter !== null) {
    const expired = await readAutomationExpiry(deps, request);
    if (expired === null) return parkScheduledSend(deps, request);
    if (expired) return skipMessage(deps, request, 'expired');
  }
  if (booking) {
    if (generation === null) return parkScheduledSend(deps, request);
    try {
      // Check hold, revision and invitee in the same TenantDb read just before sending.
      const saved = await deps.crm.bookingEmailRecipient(
        request.source.referenceId,
        request.contactId,
        request.id,
        generation,
      );
      if (saved === null || normalizeEmail(saved) !== email) {
        return skipMessage(deps, request, 'booking_recipient_changed');
      }
    } catch {
      return parkScheduledSend(deps, request);
    }
  } else if (generation !== null && !(await stillApproved(deps, generation))) {
    return parkScheduledSend(deps, request);
  }
  if (booking && request.notAfter !== null && Date.parse(request.notAfter) < deps.now()) {
    return skipMessage(deps, request, 'expired');
  }

  // From here to the provider call nothing awaits: check + lease + slot are atomic in the DO.
  const disposition = parkedSendOutcome(deps, request.id, providerEnvelope !== null);
  if (disposition !== null) return disposition;
  row = getMessageRow(deps, row.id) ?? row;
  if (row.status !== 'queued' || (row.lease_until !== null && row.lease_until > deps.now())) {
    return { id: request.id, action: 'ack', status: 'duplicate' };
  }
  const slot = reserveSlot(deps, { ignoreWarmup: transactional, planRate });
  if (!slot.ok) {
    return {
      id: request.id,
      action: 'retry',
      delaySeconds: Math.min(slot.retryAfterSeconds, 43_200),
      reason: slot.reason,
    };
  }
  const reservedAt = deps.now();
  const attempt = row.attempts + 1;
  const leaseUntil = reservedAt + LEASE_MS;
  deps.db.transaction(() => {
    deps.db.run(
      `UPDATE mail_messages SET attempts = ?, lease_until = ?, email = ?, subject = ?, updated_at = ? WHERE id = ?`,
      attempt,
      leaseUntil,
      email,
      rendered.subject,
      reservedAt,
      row.id,
    );
    claimParkedProvider(deps, request.id, leaseUntil, attempt, providerEnvelope);
  });

  try {
    const result = await deps.provider.sendEmail({
      from,
      to: email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      replyTo,
      headers,
      providerTenantId: sending.providerTenantId,
      idempotencyKey: row.id,
      metadata: { account: deps.tenantId, [MESSAGE_ID_ARG]: row.id },
    });
    markSent(deps, { row, request, links, providerMessageId: result.messageId, reason: null });
    if (getSetting(deps, 'provider_cap') !== null) holdCapacity(deps, 'provider_cap', null);
    await deps.quota
      .recordUsage?.({
        tenantId: deps.tenantId,
        channel: 'email',
        count: 1,
        source: request.source,
      })
      .catch((e: unknown) => console.error('[email] usage metering failed', e));
    return { id: request.id, action: 'ack', status: 'sent' };
  } catch (error) {
    releaseSlot(deps, reservedAt);
    const code = error instanceof EmailProviderError ? error.code : null;
    if (code === 'suppressed') {
      suppress(deps, { email, reason: 'manual', source: 'provider', contactId: request.contactId });
      return finish(deps, row, 'skipped', 'suppressed_by_provider', { email });
    }
    if (code === 'outcome_unknown') {
      // The provider may have queued it: never resend. Delivery webhooks still match on unique args.
      markSent(deps, {
        row,
        request,
        links,
        providerMessageId: null,
        reason: 'provider_outcome_unknown',
      });
      await deps.quota
        .recordUsage?.({
          tenantId: deps.tenantId,
          channel: 'email',
          count: 1,
          source: request.source,
        })
        .catch((e: unknown) => console.error('[email] usage metering failed', e));
      return { id: request.id, action: 'ack', status: 'sent' };
    }
    const capWindow = providerCapWindow(code);
    if (capWindow !== null) {
      // Refused, nothing kept: the attempt is given back and the whole workspace waits.
      const delaySeconds = Math.max((error as EmailProviderError).retryAfterSeconds ?? 3600, 60);
      holdCapacity(deps, 'provider_cap', {
        window: capWindow,
        until: deps.now() + delaySeconds * 1000,
      });
      deps.db.transaction(() => {
        deps.db.run(
          `UPDATE mail_messages SET attempts = ?, lease_until = NULL, status_reason = 'provider_capacity', updated_at = ? WHERE id = ?`,
          row.attempts,
          deps.now(),
          row.id,
        );
        releaseParkedProvider(deps, request.id, leaseUntil, row.attempts);
      });
      return { id: request.id, action: 'retry', delaySeconds, reason: 'provider_capacity' };
    }
    const retryable = error instanceof EmailProviderError ? error.retryable : true;
    const message = error instanceof Error ? error.message : String(error);
    if (retryable && attempt < MAX_SEND_ATTEMPTS) {
      deps.db.transaction(() => {
        deps.db.run(
          `UPDATE mail_messages SET lease_until = NULL, status_reason = ?, updated_at = ? WHERE id = ?`,
          `retrying: ${message}`.slice(0, 300),
          deps.now(),
          row.id,
        );
        releaseParkedProvider(deps, request.id, leaseUntil, attempt);
      });
      const hinted = error instanceof EmailProviderError ? error.retryAfterSeconds : null;
      return {
        id: request.id,
        action: 'retry',
        delaySeconds: Math.max(hinted ?? 0, backoffSeconds(attempt)),
        reason: 'provider_error',
      };
    }
    return finish(deps, row, 'failed', message.slice(0, 300), { email });
  }
}

function markSent(
  deps: MailDeps,
  input: {
    row: MessageRow;
    request: EmailSendRequest;
    links: readonly { position: number; url: string }[];
    providerMessageId: string | null;
    reason: string | null;
  },
): void {
  const { row, request, links } = input;
  const now = deps.now();
  deps.db.transaction(() => {
    deps.db.run(
      `UPDATE mail_messages SET status = 'sent', status_reason = ?, provider_message_id = ?,
              sent_at = ?, lease_until = NULL, updated_at = ? WHERE id = ?`,
      input.reason,
      input.providerMessageId,
      now,
      now,
      row.id,
    );
    recordParkedDisposition(deps, row.request_id, 'sent');
    for (const link of links) {
      deps.db.run(
        `INSERT OR REPLACE INTO mail_message_links (message_id, position, url) VALUES (?, ?, ?)`,
        row.id,
        link.position,
        link.url,
      );
    }
    emitEmailEvent(deps, 'email.sent', {
      messageId: row.id,
      contactId: request.contactId,
      source: request.source,
      providerMessageId: input.providerMessageId,
    });
  });
}
