import type { SendSingleEmailInput } from '@amable/api-types';
import type { EmailSendRequest } from '@amable/core';
import { type MailDeps, MailError, toIso } from './context';
import { inlineEmailTooLarge } from './inline-limit';
import { getTemplate } from './library';

/** One email to one contact (sales "single email"), through the same queue and checks as automations. */
export async function queueSingleEmail(
  deps: MailDeps,
  input: {
    contactId: string;
    userId: string;
    data: SendSingleEmailInput;
    replyTo?: string;
    requestId?: string;
    expectedContactOwnerId?: string;
  },
): Promise<{ request_id: string; queued: true }> {
  const d = input.data;
  if (d.template_id === undefined && (d.subject === undefined || d.body === undefined)) {
    throw new MailError('validation_failed', 422, 'provide template_id, or subject and body');
  }
  if (d.template_id === undefined && inlineEmailTooLarge(d.body)) {
    throw new MailError(
      'email_too_large',
      413,
      'the email is too large: save it as a template and use template_id',
    );
  }
  if (d.template_id !== undefined) getTemplate(deps, { id: d.template_id });
  const [contact] = await deps.crm.recipientFacts([input.contactId]);
  if (contact === undefined)
    throw new MailError('not_found', 404, `contact ${input.contactId} not found`);
  if (input.expectedContactOwnerId !== undefined && contact.email === null) {
    throw new MailError('validation_failed', 422, 'sales contact has no email address');
  }
  const request: EmailSendRequest = {
    kind: 'email.send',
    version: 1,
    id: input.requestId ?? deps.newId(),
    tenantId: deps.tenantId,
    contactId: input.contactId,
    ...(input.expectedContactOwnerId === undefined
      ? {}
      : { expectedContactOwnerId: input.expectedContactOwnerId, toEmail: contact.email! }),
    content: {
      templateId: d.template_id ?? null,
      subject: d.subject ?? null,
      preheader: null,
      body: d.body ?? null,
      fromName: null,
      replyTo: input.replyTo ?? null,
    },
    source: { type: 'single', userId: input.userId },
    requestedAt: toIso(deps.now()),
    notAfter: null,
  };
  await deps.queue.send([request]);
  return { request_id: request.id, queued: true };
}
