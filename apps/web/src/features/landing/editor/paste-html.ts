/** Tags kept when HTML is pasted; every other tag is unwrapped (its text stays). */
const PASTE_TAGS = new Set([
  'P',
  'BR',
  'DIV',
  'SPAN',
  'B',
  'STRONG',
  'I',
  'EM',
  'U',
  'S',
  'SMALL',
  'MARK',
  'SUB',
  'SUP',
  'A',
  'UL',
  'OL',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
]);

/** Same link schemes accepted by the link button of the rich-text field. */
const SAFE_HREF = /^(https?:|mailto:|tel:|#|\/)/i;

/**
 * Cleans HTML pasted from other sites: drops script/style/meta, unwraps the
 * tags not allowed and removes every attribute (style, class, ids, and
 * contenteditable="false", which made the pasted text impossible to edit), so
 * only the text and its basic structure are kept. Links keep only a safe href.
 */
export function sanitizePastedHtml(html: string): string {
  // Comments: Word puts its own markup in there.
  const doc = new DOMParser().parseFromString(html.replace(/<!--[\s\S]*?-->/g, ''), 'text/html');
  doc.querySelectorAll('script,style,link,meta,title').forEach((el) => el.remove());
  // Google Docs wraps everything in <b style="font-weight:normal">: without its style it would turn all the text bold.
  doc.querySelectorAll<HTMLElement>('b,strong').forEach((el) => {
    if (/^(normal|400)$/.test(el.style.fontWeight)) el.replaceWith(...Array.from(el.childNodes));
  });
  // Snapshot: a live list would change while nodes are unwrapped.
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    if (!PASTE_TAGS.has(el.tagName)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    const href = el.tagName === 'A' ? el.getAttribute('href')?.trim() : null;
    for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
    if (href && SAFE_HREF.test(href)) el.setAttribute('href', href);
  }
  return doc.body.innerHTML;
}
