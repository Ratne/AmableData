import { PORTAL_SIGN_IN_PATH } from '../routes';

/**
 * Pages of the portal app and their paths (relative to `PortalConfig.base`:
 * empty on the portal hostname, `/_portal/<slug>` on the dev mirror). Every
 * path made here is one the edge answers with the app (`PORTAL_PAGE_RE`).
 */
export type PortalRoute =
  | { readonly name: 'catalog' }
  | { readonly name: 'signIn' }
  | { readonly name: 'profile' }
  | { readonly name: 'course'; readonly id: string }
  | { readonly name: 'lesson'; readonly id: string }
  | { readonly name: 'notFound' };

const ID = '([0-9A-HJKMNP-TV-Z]{26})';
const COURSE_RE = new RegExp(`^/corsi/${ID}$`);
const LESSON_RE = new RegExp(`^/lezioni/${ID}$`);

/** Route of a browser path; anything outside the base or unknown is `notFound`. */
export function parseRoute(pathname: string, base: string): PortalRoute {
  if (base !== '' && pathname !== base && !pathname.startsWith(`${base}/`)) {
    return { name: 'notFound' };
  }
  const path = pathname.slice(base.length) || '/';
  if (path === '/') return { name: 'catalog' };
  if (path === PORTAL_SIGN_IN_PATH) return { name: 'signIn' };
  if (path === '/profilo') return { name: 'profile' };
  const course = COURSE_RE.exec(path)?.[1];
  if (course !== undefined) return { name: 'course', id: course };
  const lesson = LESSON_RE.exec(path)?.[1];
  if (lesson !== undefined) return { name: 'lesson', id: lesson };
  return { name: 'notFound' };
}

/** Browser path of a route (with the base). */
export function routePath(route: PortalRoute, base: string): string {
  switch (route.name) {
    case 'catalog':
    case 'notFound':
      return `${base}/`;
    case 'signIn':
      return `${base}${PORTAL_SIGN_IN_PATH}`;
    case 'profile':
      return `${base}/profilo`;
    case 'course':
      return `${base}/corsi/${route.id}`;
    case 'lesson':
      return `${base}/lezioni/${route.id}`;
  }
}

/** Pages that need a signed-in student. */
export function needsSession(route: PortalRoute): boolean {
  return route.name !== 'signIn' && route.name !== 'notFound';
}

/** The magic link token in the address (`#token=…`), read once before anything else runs. */
export function linkTokenOf(hash: string): string | null {
  return /^#token=([A-Za-z0-9_-]{43})$/.exec(hash)?.[1] ?? null;
}
