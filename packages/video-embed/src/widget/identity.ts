import { readCookie } from '@amable/forms/widget/capture';
import type { VideoEventsBody } from '@amable/api-types';

/**
 * Who is watching, as far as the page knows: the signed token of a link in an
 * email (`_amb_c`), the visitor of the tracker, the address in the URL of the
 * page (`em` or `email`). The core decides what each one proves.
 */
export function pageIdentity(): VideoEventsBody['identity'] {
  const first = (name: string): string | undefined => {
    for (const params of pageQueries()) {
      const value = params.get(name);
      if (value !== null && value !== '') return value;
    }
    return undefined;
  };
  const token = first('_amb_c');
  const email = (first('em') ?? first('email'))?.trim();
  const visitor = readCookie('amb_vid');
  const identity = {
    ...(token !== undefined && token.length <= 1000 ? { token } : {}),
    ...(email !== undefined && email.length <= 320 && email.includes('@') ? { email } : {}),
    ...(/^[A-Za-z0-9_-]{8,64}$/.test(visitor) ? { visitor } : {}),
  };
  return Object.keys(identity).length === 0 ? undefined : identity;
}

/** The address of the page now, and as it was opened: the tracker takes the token away from it. */
function pageQueries(): URLSearchParams[] {
  const queries = [new URLSearchParams(location.search)];
  try {
    const opened = performance.getEntriesByType('navigation')[0]?.name;
    if (opened !== undefined) queries.push(new URL(opened).searchParams);
  } catch {
    // Not available.
  }
  return queries;
}

export function deviceKind(): VideoEventsBody['device'] {
  const agent = navigator.userAgent;
  // iPads introduce themselves as Macs.
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(agent)) return 'tablet';
  if (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1) return 'tablet';
  return /Mobi|iPhone|Android/i.test(agent) ? 'mobile' : 'desktop';
}
