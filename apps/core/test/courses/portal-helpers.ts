import { createHash, randomBytes } from 'node:crypto';
import { updatePortalSettingsSchema } from '@amable/api-types';
import type { TestTenant } from '../crm/helpers';

/** SHA-256 hex, as the worker stores tokens (`sha256Hex` of `@amable/auth`). */
export const sha = (value: string): string => createHash('sha256').update(value).digest('hex');

/** A fresh 32-byte base64url token, like `randomToken(32)`. */
export const newToken = (): string => randomBytes(32).toString('base64url');

export const CLIENT = {
  ip: '198.51.100.7',
  user_agent: 'Mozilla/5.0 (Macintosh) Chrome/130.0',
  country: 'IT',
};

export function enablePortal(t: TestTenant, settings: Record<string, unknown> = {}) {
  return t.op(
    'portal.settings.update',
    updatePortalSettingsSchema.parse({ enabled: true, ...settings }),
  );
}

/**
 * A published course restricted to the "Student" tag, with one published
 * lesson: a contact with the tag may log in (DC-1), one without may not.
 */
export function seedCourse(t: TestTenant) {
  const tag = t.op('tags.create', { name: 'Student' });
  const course = t.op('courses.create', {
    title: 'Photography',
    access: { include: [tag.id], exclude: [] },
  });
  const module = t.op('courses.modules.create', { course_id: course.id, title: 'Basics' });
  const lesson = t.op('courses.lessons.create', { module_id: module.id, title: 'Camera' });
  t.op('courses.lessons.publish', { id: lesson.id });
  t.op('courses.publish', { id: course.id });
  return { tagId: tag.id, course, module, lesson };
}

export function seedContact(
  t: TestTenant,
  input: { email?: string; phone?: string; tagId?: string; locale?: string; name?: string },
) {
  return t.op('contacts.create', {
    given_name: input.name ?? 'Ada',
    ...(input.email === undefined ? {} : { emails: [{ email: input.email }] }),
    ...(input.phone === undefined ? {} : { phones: [{ number: input.phone }] }),
    ...(input.tagId === undefined ? {} : { tag_ids: [input.tagId] }),
    ...(input.locale === undefined ? {} : { preferred_locale: input.locale }),
  });
}

/** Issues a link (op) and consumes it, returning the session token. */
export function login(t: TestTenant, email: string, previous: string | null = null) {
  const link = newToken();
  const issued = t.op('portal.link.issue', { email, token_hash: sha(link) });
  if (issued.outcome !== 'issued') throw new Error(`link not issued: ${issued.outcome}`);
  const session = newToken();
  const started = t.op('portal.link.consume', {
    token_hash: sha(link),
    session_token_hash: sha(session),
    previous_session_hash: previous === null ? null : sha(previous),
    client: CLIENT,
  });
  return { session, started, link };
}

export function failure(fn: () => unknown): { code: string; status: number; message: string } {
  try {
    fn();
  } catch (error) {
    const shape = (error as { shape?: { code: string; status: number; message: string } }).shape;
    if (shape !== undefined) return shape;
    throw error;
  }
  throw new Error('expected the operation to fail');
}
