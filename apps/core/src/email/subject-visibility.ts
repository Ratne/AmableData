import type { Context } from 'hono';
import { getTenant, type AppEnv } from '../middleware';

export function hideRenderedEmailSubject(c: Context<AppEnv>): boolean {
  return c.get('mcpDispatch') === true && !getTenant(c).can('contacts:read_sensitive');
}

/** Email activity subjects are the rendered message subjects, including in archived rows. */
export function restrictEmailActivitySubjects<
  A extends { type: string; data: Record<string, unknown> },
>(c: Context<AppEnv>, activities: A[]): A[] {
  if (!hideRenderedEmailSubject(c)) return activities;
  return activities.map((activity) => {
    if (!activity.type.startsWith('email.') || !Object.hasOwn(activity.data, 'subject'))
      return activity;
    const { subject: _subject, ...data } = activity.data;
    return { ...activity, data };
  });
}
