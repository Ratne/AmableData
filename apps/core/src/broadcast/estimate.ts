import type { BroadcastEstimate } from '@amable/api-types';
import type { Context } from 'hono';
import { callMail } from '../email/http';
import { previewEmail } from '../email/liquid-api';
import type { AppEnv } from '../middleware';

export async function estimateWithChecks(
  c: Context<AppEnv>,
  id: string,
): Promise<BroadcastEstimate> {
  const estimate = await callMail(c, 'broadcasts.estimate', { id });
  if (estimate.blockers.some(({ code }) => code === 'not_found')) {
    return {
      ...estimate,
      checks: [
        {
          code: 'missing_template',
          severity: 'error',
          message: 'The broadcast refers to a missing email template.',
        },
      ],
    };
  }
  const preview = await previewEmail(c, { broadcast_id: id, parts: ['text'] });
  const checks: BroadcastEstimate['checks'] = preview.issues.map(({ code, severity, message }) => ({
    code,
    severity,
    message,
  }));
  if (
    preview.ok &&
    preview.subject === '' &&
    !checks.some(({ code }) => code === 'missing_subject')
  ) {
    checks.push({
      code: 'missing_subject',
      severity: 'warning',
      message: 'The subject renders empty.',
    });
  }
  for (const variable of preview.unknown) {
    checks.push({
      code: 'unknown_variable',
      severity: 'warning',
      message: `Unknown Liquid variable: ${variable}.`,
    });
  }
  return { ...estimate, checks };
}
