import type { TestSendInput } from '@amable/api-types';
import { sha256Hex } from '@amable/auth';
import type { Context } from 'hono';
import { enforceLimit } from '../auth/helpers';
import { RATE_RULES } from '../auth/rate-limit';
import { actorOf, doNotReplayIdempotentResponse } from '../crm/api/core';
import { audit, getAuth, getTenant, HttpError, type AppEnv } from '../middleware';
import { callMail } from './http';
import { workspaceEmailAssetBase } from './preview-assets';

export async function sendTestEmail(
  c: Context<AppEnv>,
  op: 'templates.testSend' | 'broadcasts.testSend',
  id: string,
  data: TestSendInput,
) {
  const tenant = getTenant(c);
  if (data.contact_id !== undefined && !tenant.can('contacts:read')) {
    throw new HttpError(403, 'forbidden', { missing: ['contacts:read'] });
  }
  const restrictResources = c.get('suppressOutbound') === true;
  if (restrictResources && data.user_ids !== undefined) {
    throw new HttpError(403, 'outbound_required');
  }
  const auth = getAuth(c);
  const { user } = auth;
  await enforceLimit(
    c.get('services').limiter,
    RATE_RULES.emailTest,
    `${tenant.tenant.id}:${user.id}`,
  );
  const key = c.req.header('idempotency-key');
  const principal =
    auth.kind === 'api_key' ? auth.apiKey.id : auth.kind === 'app' ? auth.app.installId : user.id;
  const idempotency =
    key === undefined
      ? undefined
      : {
          scope: await sha256Hex(JSON.stringify([auth.kind, principal, key])),
          fingerprint: await sha256Hex(JSON.stringify([op, id, data])),
        };
  const result = await callMail(c, op, {
    id,
    data,
    callerId: user.id,
    renderPolicy: {
      contactActor: actorOf(c),
      workspaceAssetBase: restrictResources ? workspaceEmailAssetBase(c) : null,
      ...(idempotency === undefined ? {} : { idempotency }),
    },
  });
  if (result.uncertain === true) doNotReplayIdempotentResponse(c.req.raw);
  for (const receipt of result.sent) {
    await audit(c, 'email.test_sent', {
      id: `email-test:${receipt.message_id}`,
      target: id,
      details: { recipients: 1 },
    });
  }
  if (result.uncertain === true) {
    throw new HttpError(409, 'test_delivery_uncertain', {
      message: 'A test delivery could not be confirmed. Check the recipient inbox before retrying.',
      confirmed_count: result.sent.length,
    });
  }
  return { sent: result.sent };
}
