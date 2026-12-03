import { collapse, px, stripFields } from './import-values';

/** First steps of the HTML import: style rules onto the elements, and away with what is not content. */

interface Rule {
  readonly selector: string;
  readonly body: string;
  readonly weight: number;
}

/** Specificity good enough to order the rules of an email: ids, then classes and attributes, then tags. */
function weightOf(selector: string): number {
  const ids = selector.match(/#[\w-]+/g)?.length ?? 0;
  const classes = selector.match(/\.[\w-]+|\[[^\]]*\]/g)?.length ?? 0;
  const tags = selector.replace(/[#.][\w-]+|\[[^\]]*\]/g, ' ').match(/[a-z][\w-]*/gi)?.length ?? 0;
  return ids * 10_000 + classes * 100 + tags;
}

function readRules(css: string, rules: Rule[]): boolean {
  let phone = false;
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf('{', at);
    if (open === -1) break;
    let depth = 1;
    let end = open + 1;
    for (; end < css.length && depth > 0; end += 1)
      depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
    const head = css.slice(at, open).split(';').at(-1)!.trim();
    const body = css.slice(open + 1, depth === 0 ? end - 1 : end);
    at = end;
    if (head.startsWith('@media')) {
      // Rules for wide screens are the desktop look (MJML writes the column widths there).
      const wide = /min-width:\s*(\d+)/.exec(head);
      if (wide !== null && Number(wide[1]) <= 640 && !/max-width|prefers/.test(head))
        phone = readRules(body, rules) || phone;
      else if (/max-width/.test(head)) phone = true;
    } else if (!head.startsWith('@')) {
      for (const selector of head.split(',').map((part) => part.trim())) {
        if (selector !== '' && !selector.includes(':'))
          rules.push({ selector, body: body.trim(), weight: weightOf(selector) });
      }
    }
  }
  return phone;
}

/** Writes the rules of the `<style>` tags on the elements; true when there were rules for phones, which are lost. */
export function inlineStyles(doc: Document): boolean {
  const rules: Rule[] = [];
  let phone = false;
  for (const style of Array.from(doc.querySelectorAll('style'))) {
    const css = (style.textContent ?? '').replace(/\/\*[\s\S]*?\*\/|<!--|-->/g, '');
    phone = readRules(css, rules) || phone;
    style.remove();
  }
  const found = new Map<Element, string[]>();
  for (const rule of rules.sort((a, b) => a.weight - b.weight)) {
    let matches: Element[] = [];
    try {
      matches = Array.from(doc.querySelectorAll(rule.selector));
    } catch {
      // A selector this browser does not know.
    }
    for (const el of matches) {
      const bodies = found.get(el);
      if (bodies === undefined) found.set(el, [rule.body]);
      else bodies.push(rule.body);
    }
  }
  for (const [el, bodies] of found)
    el.setAttribute('style', [...bodies, el.getAttribute('style') ?? ''].join(';'));
  return phone;
}

const UNSUPPORTED = [
  'form',
  'video',
  'audio',
  'iframe',
  'object',
  'embed',
  'svg',
  'canvas',
  'input',
  'select',
  'textarea',
  'button',
];

/** Removes scripts, comments and tracking pixels; returns the kinds of content that were lost. */
export function removeUnsupported(body: HTMLElement): string[] {
  const doc = body.ownerDocument;
  const comments = doc.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
  const gone: Node[] = [];
  for (let node = comments.nextNode(); node !== null; node = comments.nextNode()) gone.push(node);
  gone.forEach((node) => (node as ChildNode).remove());
  body
    .querySelectorAll('script,link,meta,title,noscript,template,source,base')
    .forEach((el) => el.remove());
  const lost = new Set<string>();
  for (const el of Array.from(body.querySelectorAll(UNSUPPORTED.join(',')))) {
    if (el.localName !== 'input' || el.getAttribute('type') !== 'hidden') lost.add(el.localName);
    // A form or a button can hold normal content.
    if (/^(form|button)$/.test(el.localName)) el.replaceWith(...Array.from(el.childNodes));
    else el.remove();
  }
  for (const img of Array.from(body.querySelectorAll('img'))) {
    const size = (name: 'width' | 'height') =>
      px(img.style[name], 16) ?? px(img.getAttribute(name), 16);
    // Pixels and spacers; a wide image one pixel high is a divider.
    const width = size('width');
    if ((width ?? 3) <= 2 || (width === null && (size('height') ?? 3) <= 2)) img.remove();
  }
  return [...lost];
}

const SERVICE_HREF =
  /unsub|opt-?out|disiscri|cancella-?iscrizione|\*\|(archive|update_profile|forward)\b|\{\{\s*(mirror|update_profile|view_in_browser)|view-?in-?browser|webversion/i;
const SERVICE_TEXT =
  /unsubscribe|disiscri|annulla(re)? (l['’])?iscrizione|cancella(re|ti)? (la tua |l['’])?iscrizione|view (this email )?in (your |a )?browser|visualizza (questa email )?(nel|sul) browser/i;
/** Words that only introduce the link: without it, they mean nothing. */
const SERVICE_SENTENCE =
  /^((or|and|to|you|can|if|want|click|here|please|o|oppure|e|per|puoi|se|vuoi|clicca|qui)(\s+|$))+$|(no longer|don['’]t|do not) (want|wish).{0,20}(receiv|get)|(non|smettere di|stop) .{0,20}(ricev|receiv)|(can['’]t|cannot|not|trouble|problem\w*|non) .{0,25}(view|see|read|display|visualizz|ved|legg)/i;
const INLINE_WRAPPER = /^(span|font|b|strong|i|em|u|small)$/;

/** Links of the old tool (unsubscribe, online version), with their line of text when it is only about them. */
export function removeServiceLinks(body: HTMLElement): number {
  const links = Array.from(body.querySelectorAll('a')).filter(
    (a) =>
      SERVICE_HREF.test(a.getAttribute('href') ?? '') || SERVICE_TEXT.test(a.textContent ?? ''),
  );
  const other = (node: Node): boolean =>
    node instanceof Element &&
    [node, ...Array.from(node.querySelectorAll('a,img'))].some(
      (el) =>
        el.localName === 'img' ||
        (el.localName === 'a' && !links.includes(el as HTMLAnchorElement)),
    );
  const rest = (node: Node): string =>
    links.includes(node as HTMLAnchorElement)
      ? '|'
      : node.nodeType === 3
        ? (node.nodeValue ?? '')
        : Array.from(node.childNodes, rest).join('');
  const ends = (node: Node | null): boolean =>
    node === null ||
    (node instanceof Element && /^(br|p|div|table|ul|ol|h\d)$/.test(node.localName));
  for (const a of links) {
    if (!a.isConnected) continue;
    let start: Node = a;
    while (
      start.parentElement !== null &&
      INLINE_WRAPPER.test(start.parentElement.localName) &&
      start.parentElement.querySelector('br') === null
    )
      start = start.parentElement;
    const line: Node[] = [start];
    for (let node = start.previousSibling; !ends(node); node = node!.previousSibling)
      line.unshift(node!);
    for (let node = start.nextSibling; !ends(node); node = node!.nextSibling) line.push(node!);
    const around = line.map(rest).join('');
    const onlyService =
      around.length <= 140 &&
      !line.some(other) &&
      around
        .split(/[.,:;!?|·•–—()]+|\s-\s/)
        .every((part) => !/[\p{L}\p{N}]/u.test(part) || SERVICE_SENTENCE.test(part.trim()));
    const before = a.previousSibling;
    (onlyService ? line : [a]).forEach((node) => (node as ChildNode).remove());
    if (before?.nodeType === 3 && before.isConnected)
      before.nodeValue = before.nodeValue!.replace(/\s*[|·•]\s*$/, ' ');
  }
  return links.length;
}

function isHidden(el: HTMLElement): boolean {
  const { display, visibility, maxHeight } = el.style;
  return (
    display === 'none' ||
    visibility === 'hidden' ||
    (/^0(px)?$/.test(maxHeight) && el.querySelector('img') === null)
  );
}

/** Removes hidden elements: the text of the first one is the preview shown by the inbox, the others are counted. */
export function takePreheader(body: HTMLElement): { preheader: string; hidden: number } {
  let preheader = '';
  let hidden = 0;
  for (const el of Array.from(body.querySelectorAll<HTMLElement>('[style]'))) {
    if (!el.isConnected || !isHidden(el)) continue;
    const text = collapse(
      stripFields(el.textContent ?? '').replace(
        /[\u00a0\u00ad\u034f\u200b-\u200f\u2007\u2060\ufeff]+/g,
        ' ',
      ),
    ).trim();
    if (preheader === '') preheader = text.slice(0, 150).replace(/[{}]/g, '');
    else if (text !== '' || el.querySelector('img') !== null) hidden += 1;
    el.remove();
  }
  return { preheader, hidden };
}
