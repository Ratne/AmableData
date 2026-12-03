/** CSS values and merge fields read from the HTML of other email tools. */

const COLOR_NAMES: Readonly<Record<string, string>> = {
  white: '#ffffff',
  black: '#000000',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  pink: '#ffc0cb',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  navy: '#000080',
  teal: '#008080',
  maroon: '#800000',
  whitesmoke: '#f5f5f5',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
};

/** A CSS or HTML color as `#rrggbb`; null when unset, transparent or not a plain color. */
export function color(value: string | null | undefined): string | null {
  const raw = (value ?? '').trim().toLowerCase();
  if (Object.hasOwn(COLOR_NAMES, raw)) return COLOR_NAMES[raw]!;
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(raw)?.[1];
  if (hex !== undefined) return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+)%?)?\s*\)$/.exec(raw);
  if (rgb === null || rgb[4] === '0') return null;
  return `#${[rgb[1], rgb[2], rgb[3]].map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('')}`;
}

export function isDark(hex: string): boolean {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 < 150;
}

/** A CSS length in pixels, with `em` the font size around it; null when it is not a length. */
export function px(value: string | null | undefined, em: number): number | null {
  const match = /^(-?[\d.]+)\s*(px|pt|em|rem|%)?$/.exec((value ?? '').trim());
  if (match === null) return null;
  const number = Number(match[1]);
  switch (match[2]) {
    case 'pt':
      return (number * 4) / 3;
    case 'em':
    case 'rem':
      return number * em;
    case '%':
      return null;
    default:
      return number;
  }
}

export const collapse = (value: string): string => value.replace(/[\t\n\r\f ]+/g, ' ');

/*
 * Merge fields become marks in private-use characters, so the conversion and
 * the HTML blocks read them in the same way: OPEN path SEP fallback CLOSE.
 */
const OPEN = '\ue000';
const SEP = '\ue001';
const CLOSE = '\ue002';
export const FIELD_RE = /\ue000([^\ue001]*)\ue001([^\ue002]*)\ue002/g;

export const encodeFields = (
  fields: readonly { path: string; fallback: string | null }[],
): string =>
  fields.map((field) => `${OPEN}${field.path}${SEP}${field.fallback ?? ''}${CLOSE}`).join('');

/** Without field marks: the source cannot forge them, and attributes such as `alt` cannot hold them. */
export const stripFields = (value: string): string =>
  value.replace(FIELD_RE, '').replace(/[\ue000-\ue002]/g, '');

const FIELDS: Readonly<Record<string, string>> = {
  firstname: 'contact.first_name',
  fname: 'contact.first_name',
  nome: 'contact.first_name',
  lastname: 'contact.last_name',
  lname: 'contact.last_name',
  surname: 'contact.last_name',
  cognome: 'contact.last_name',
  fullname: 'contact.full_name',
  email: 'contact.email',
  emailaddress: 'contact.email',
  phone: 'contact.phone',
  phone1: 'contact.phone',
  telefono: 'contact.phone',
  city: 'contact.city',
};

/** The merge fields of the common email tools: `*|FNAME|*`, `{{ contact.FIRSTNAME }}`, `%FIRSTNAME%`, `~Contact.FirstName~`, `[First Name]`, `{first_name}`. */
const TOKEN_RE =
  /\*\|([^|*]+)\|\*|\{\{\{?([^{}]+)\}?\}\}|(\{%[^%]*%\})|%([A-Z_]{3,})%|~([A-Z]\w+\.\w+)~|\[([A-Za-z_ ]{3,20})\]|\{([A-Za-z_]{3,20})\}/g;

function fieldOf(name: string): { path: string; fallback: string | null } | null {
  const [head = '', ...filters] = name.split('|');
  const key = head
    .trim()
    .replace(/^(contact|person|subscriber|recipient|lead|customer|profile)\./i, '')
    .replace(/[ _-]/g, '')
    .toLowerCase();
  if (!Object.hasOwn(FIELDS, key)) return null;
  const fallback = /default\s*[:=]\s*(["'])(.*?)\1/.exec(filters.join('|'))?.[2];
  return { path: FIELDS[key]!, fallback: fallback || null };
}

/** Marks the known merge fields in texts and links, and makes the unknown ones plain text. */
export function collectTokens(body: Element): { known: string[]; unknown: string[] } {
  const known = new Set<string>();
  const unknown = new Set<string>();
  const replace = (value: string): string =>
    value.replace(TOKEN_RE, (token: string, ...groups: unknown[]) => {
      const names = groups.slice(0, 7) as (string | undefined)[];
      const field =
        names[2] === undefined ? fieldOf(names.find((name) => name !== undefined) ?? '') : null;
      if (field !== null) {
        known.add(token);
        return encodeFields([field]);
      }
      // Square and single brackets are ordinary text unless they name a field.
      if (names[5] === undefined && names[6] === undefined) unknown.add(token);
      return token;
    });
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const value = node.nodeValue ?? '';
    const next = replace(value);
    if (next !== value) node.nodeValue = next;
  }
  for (const a of Array.from(body.querySelectorAll('a[href]'))) {
    const href = a.getAttribute('href')!;
    // An unknown Liquid tag left in an address would be evaluated to nothing.
    const next = replace(href).replace(/\{(?=[{%])/g, '%7B');
    if (next !== href) a.setAttribute('href', next);
  }
  return { known: [...known].slice(0, 20), unknown: [...unknown].slice(0, 20) };
}
