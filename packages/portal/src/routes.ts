/**
 * Pages of the portal SPA. The edge answers these paths (GET) with
 * `index.html` and nothing else: on a portal hostname every other path that
 * is not an API, asset, video or media path is a 404, so the host never
 * serves another module's pages under the portal origin.
 */
export const PORTAL_PAGE_RE =
  /^\/(?:accesso|profilo|corsi\/[0-9A-HJKMNP-TV-Z]{26}|lezioni\/[0-9A-HJKMNP-TV-Z]{26})?$/;

/** The magic link lands here (`/accesso#token=…`). */
export const PORTAL_SIGN_IN_PATH = '/accesso';
