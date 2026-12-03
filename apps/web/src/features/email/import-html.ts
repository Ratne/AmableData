import {
  EMAIL_FONTS,
  sanitizeEmailHtml,
  variableExpression,
  type EmailBrand,
  type EmailFont,
  type TiptapDocument,
  type TiptapMark,
  type TiptapNode,
} from '@amable/email-render';
import {
  collapse,
  collectTokens,
  color,
  encodeFields,
  FIELD_RE,
  isDark,
  px,
  stripFields,
} from './import-values';
import { inlineStyles, removeServiceLinks, removeUnsupported, takePreheader } from './import-clean';

/**
 * Turns the HTML of an existing email into blocks of the email editor.
 *
 * Email HTML is nested tables, so the walk follows the visible content and
 * keeps what each wrapper adds: background changes open a section, rows with
 * 2-3 cells are columns, colored links are buttons. Each element is then
 * compared with its blocks: when a text, a link or an image is missing, that
 * element stays as it was in an HTML block. Looks may change, content may not.
 */

export const IMPORT_MAX_CHARS = 1_000_000;

export type ImportWarning =
  /** Parts kept as fixed HTML. */
  | { readonly code: 'raw'; readonly count: number }
  | { readonly code: 'phone_styles' }
  /** Hidden elements, such as the copies that some emails show only on phones. */
  | { readonly code: 'hidden'; readonly count: number }
  | { readonly code: 'background_images'; readonly count: number }
  /** Images without a public address (files next to the HTML). */
  | { readonly code: 'missing_images'; readonly count: number }
  | { readonly code: 'empty_links'; readonly count: number }
  | { readonly code: 'unsupported'; readonly names: readonly string[] }
  | { readonly code: 'unknown_fields'; readonly names: readonly string[] }
  | { readonly code: 'service_links'; readonly count: number }
  | { readonly code: 'fields'; readonly names: readonly string[] };

export interface ImportedEmail {
  readonly doc: TiptapDocument;
  readonly title: string;
  readonly warnings: readonly ImportWarning[];
}

const WHITE = '#ffffff';
const PAGE_WIDTH = 600;

/** The wrapper that gave the background to the content inside; the page itself when `page`. */
interface Box {
  readonly bg: string;
  readonly full: boolean;
  readonly radius: number;
  readonly page?: true;
  /** It had a background image, which emails here do not support. */
  readonly image?: boolean;
}

interface Ctx {
  readonly box: Box;
  /** Background behind the content, which inside a column is the one of the column. */
  readonly bg: string;
  readonly column: { readonly el: Element; bg: string | null; radius: number } | null;
  /** Pixels available. */
  readonly width: number;
  /** A wrapper with a width in pixels was met: backgrounds no longer span the window. */
  readonly fixed: boolean;
  /** Padding between the box and the content. */
  readonly top: number;
  readonly bottom: number;
  readonly side: number;
  readonly align: string | null;
  /** It comes from an `align` attribute, which places a nested table but not the text in it. */
  readonly alignAttr: boolean;
  readonly color: string | null;
  readonly size: number;
  readonly bold: boolean;
  readonly href: string | null;
  readonly heading: number | null;
}

interface Part {
  readonly node: TiptapNode;
  readonly ctx: Ctx;
}

const INLINE = new Set(
  'a abbr b big cite code del dfn em font i ins kbd label mark o:p q s samp small span strike strong sub sup time tt u var wbr br img'.split(
    ' ',
  ),
);
const HEADING_SIZES: Readonly<Record<number, number>> = { 1: 30, 2: 24, 3: 20 };
const BLOCK_SELECTOR =
  'table,div,p,ul,ol,h1,h2,h3,h4,h5,h6,hr,blockquote,center,section,article,td,pre';

const signatures = new WeakMap<object, Signature>();
interface Signature {
  readonly text: string;
  readonly links: ReadonlySet<string>;
  readonly images: readonly string[];
}

const letters = (value: string): string =>
  value.replace(/[\s\u00a0\u00ad\u200b\u200c\u2060\ufeff\u034f]+/g, '');
const acceptsLink = (href: string | null): href is string =>
  href !== null && /^(https?:|mailto:|tel:)/i.test(href);

function hrefOf(el: Element): string | null {
  const href = el.getAttribute('href')?.trim() ?? null;
  return acceptsLink(href) ? href : null;
}

/** What must survive the conversion of an element. */
function signatureOf(el: Element): Signature {
  const known = signatures.get(el);
  if (known) return known;
  const anchors = [
    ...el.querySelectorAll('a[href]'),
    ...(el.closest('a[href]') ? [el.closest('a[href]')!] : []),
  ];
  const images = [...el.querySelectorAll('img'), ...(el.localName === 'img' ? [el] : [])];
  const signature: Signature = {
    text: letters(el.textContent ?? ''),
    links: new Set(anchors.filter(hasContent).flatMap((a) => hrefOf(a) ?? [])),
    images: images.map((img) => img.getAttribute('src') ?? '').sort(),
  };
  signatures.set(el, signature);
  return signature;
}

function nodeSignature(node: TiptapNode): Signature {
  const known = signatures.get(node);
  if (known) return known;
  const attrs = node.attrs ?? {};
  const text = (key: string): string => (typeof attrs[key] === 'string' ? attrs[key] : '');
  const links = new Set<string>();
  const images: string[] = [];
  let out = letters(node.text ?? '');
  if (node.type === 'liquidVariable')
    out += letters(encodeFields([{ path: text('path'), fallback: text('fallback') || null }]));
  if (node.type === 'emailButton') out += letters(text('label'));
  if (node.type === 'image') images.push(encodeLiquid(text('src')));
  if (text('href') !== '') links.add(encodeLiquid(text('href')));
  for (const mark of node.marks ?? [])
    if (mark.type === 'link') links.add(encodeLiquid(String(mark.attrs?.['href'] ?? '')));
  for (const child of node.content ?? []) {
    const inner = nodeSignature(child);
    out += inner.text;
    inner.links.forEach((link) => links.add(link));
    images.push(...inner.images);
  }
  const signature = { text: out, links, images: images.sort() };
  signatures.set(node, signature);
  return signature;
}

/** Link targets of the blocks carry Liquid, the cleaned HTML carries the field marks. */
const liquidOf = new Map<string, string>();
const encodeLiquid = (value: string): string => liquidOf.get(value) ?? value;
function withLiquid(value: string): string {
  const out = value.replace(
    FIELD_RE,
    (_m, path: string, fallback: string) =>
      variableExpression({ path, fallback: fallback || null, filter: null }) ?? '',
  );
  if (out !== value) liquidOf.set(out, value);
  return out;
}

function kept(el: Element, parts: readonly Part[]): boolean {
  const before = signatureOf(el);
  const after = nodeSignature({ type: 'doc', content: parts.map((part) => part.node) });
  return (
    before.text === after.text &&
    before.links.size === after.links.size &&
    [...before.links].every((link) => after.links.has(link)) &&
    before.images.join('\n') === after.images.join('\n')
  );
}

function hasContent(el: Element): boolean {
  return (
    letters(el.textContent ?? '') !== '' ||
    el.localName === 'img' ||
    el.querySelector('img') !== null
  );
}

/** The elements as they are, with the text style they inherited, filtered as at send time. */
function raw(nodes: readonly Node[], ctx: Ctx): Part {
  const holder = nodes[0]!.ownerDocument!.createElement('div');
  const styles = [
    ctx.align === null ? '' : `text-align:${ctx.align}`,
    ctx.color === null ? '' : `color:${ctx.color}`,
    `font-size:${String(ctx.size)}px`,
    ctx.bold ? 'font-weight:bold' : '',
    'margin:0 0 16px',
  ];
  holder.setAttribute('style', styles.filter(Boolean).join(';'));
  holder.append(...nodes.map((node) => standalone(node as Element)));
  // `text-align` does not move a table, as the `align` of its cell did.
  for (const child of Array.from(holder.children)) {
    if (
      child.localName === 'table' &&
      !child.hasAttribute('align') &&
      (ctx.align === 'center' || ctx.align === 'right')
    )
      child.setAttribute('align', ctx.align);
  }
  for (const el of Array.from(holder.querySelectorAll('[class],[id]'))) {
    el.removeAttribute('class');
    el.removeAttribute('id');
  }
  if (ctx.href !== null) {
    const link = holder.ownerDocument.createElement('a');
    link.setAttribute('href', ctx.href);
    link.append(...Array.from(holder.childNodes));
    holder.append(link);
  }
  const code = withLiquid(sanitizeEmailHtml(holder.outerHTML));
  const node: TiptapNode = { type: 'liquidRaw', attrs: { code } };
  const inside = nodes.map((child) =>
    child.nodeType === 1
      ? signatureOf(child as Element)
      : { text: letters(child.textContent ?? ''), links: new Set<string>(), images: [] },
  );
  signatures.set(node, {
    text: inside.map((s) => s.text).join(''),
    links: new Set(inside.flatMap((s) => [...s.links])),
    images: inside.flatMap((s) => s.images).sort(),
  });
  return { node, ctx };
}

/** A copy that can sit in a `<div>`: a cell or a row needs its table around, or the browser moves the content out of it. */
function standalone(node: Element): Node {
  let out = node.cloneNode(true) as Element;
  for (
    let tag = node.localName, up = node.parentElement;
    /^(td|th|tr|tbody|thead|tfoot)$/.test(tag);
    up = up?.parentElement ?? null
  ) {
    const next = /^t[dh]$/.test(tag) ? 'tr' : 'table';
    while (up !== null && up.localName !== next) up = up.parentElement;
    const shell =
      (up?.cloneNode(false) as Element | undefined) ?? node.ownerDocument.createElement(next);
    shell.append(out);
    out = shell;
    tag = next === 'tr' ? 'tr' : 'done';
  }
  return out;
}

function widthOf(el: Element, available: number): number | null {
  const style = (el as HTMLElement).style;
  const value = style.width || el.getAttribute('width') || style.maxWidth || '';
  const own = /%$/.test(value.trim())
    ? (Number.parseFloat(value) / 100) * available
    : px(value, 16);
  const max = px(style.maxWidth, 16);
  if (own === null || !Number.isFinite(own) || own <= 0) return max;
  return max !== null && max > 0 ? Math.min(own, max) : own;
}

const isPercent = (el: Element): boolean =>
  /%$/.test(((el as HTMLElement).style.width || el.getAttribute('width') || '100%').trim());

function backgroundOf(el: Element): string | null {
  return color((el as HTMLElement).style.backgroundColor) ?? color(el.getAttribute('bgcolor'));
}

/** Text style, padding, width and background that `el` gives to its content; null when a background cannot be kept. */
function enter(el: Element, ctx: Ctx, root: Element): Ctx | null {
  const style = (el as HTMLElement).style;
  const tag = el.localName;
  const table = /^(table|tbody|thead|tfoot|tr|img)$/.test(tag);
  const attr = tag === 'center' ? 'center' : table ? '' : (el.getAttribute('align') ?? '');
  const align = style.textAlign || attr;
  const size = px(style.fontSize, ctx.size);
  const weight = style.fontWeight;
  const width = widthOf(el, ctx.width);
  const fixed =
    ctx.fixed || (width !== null && width <= 900 && (!isPercent(el) || style.maxWidth !== ''));
  const image =
    /url\(/.test(style.backgroundImage || style.background) || el.hasAttribute('background');
  const top = px(style.paddingTop, ctx.size) ?? 0;
  const bottom = px(style.paddingBottom, ctx.size) ?? 0;
  const side = Math.min(
    px(style.paddingLeft, ctx.size) ?? 0,
    px(style.paddingRight, ctx.size) ?? 0,
  );
  const next: Ctx = {
    ...ctx,
    ...(/^(left|center|right|justify)$/.test(align)
      ? { align, alignAttr: style.textAlign === '' }
      : tag === 'table' && ctx.alignAttr && (width ?? 0) >= ctx.width * 0.9
        ? { align: null, alignAttr: false }
        : {}),
    color: color(style.color) ?? color(el.getAttribute('color')) ?? ctx.color,
    // Wrappers set 0 to remove the gaps between inline blocks.
    size: size !== null && size >= 8 ? size : ctx.size,
    bold:
      weight === '' ? ctx.bold || /^(b|strong)$/.test(tag) : /^(bold|bolder|[6-9]00)$/.test(weight),
    href: tag === 'a' ? (hrefOf(el) ?? ctx.href) : ctx.href,
    width: Math.max(40, Math.min(width ?? ctx.width, ctx.width) - side * 2),
    fixed,
    top: ctx.top + top,
    bottom: ctx.bottom + bottom,
    side: ctx.side + side,
  };
  const bg = backgroundOf(el) ?? (image && hasContent(el) ? ctx.bg : null);
  if (bg === null || (bg === ctx.bg && !image) || !hasContent(el)) return next;
  const radius = px(style.borderRadius, 16) ?? 0;
  if (ctx.column !== null) {
    if (bg === ctx.bg) return next;
    // Only a background around the whole column can become the one of the column.
    if (letters(el.textContent ?? '') !== letters(ctx.column.el.textContent ?? '')) return null;
    if (el.querySelectorAll('img').length !== ctx.column.el.querySelectorAll('img').length)
      return null;
    ctx.column.bg = bg;
    ctx.column.radius = radius;
    return { ...next, bg };
  }
  const whole =
    signatureOf(el).text === signatureOf(root).text &&
    signatureOf(el).images.length === signatureOf(root).images.length;
  const box: Box =
    whole && !fixed
      ? { bg, full: true, radius: 0, page: true }
      : { bg, full: !fixed, radius, image };
  return { ...next, bg, box, top, bottom, side };
}

function textMarks(ctx: Ctx, own: readonly TiptapMark[], linkColor: string | null): TiptapMark[] {
  const marks: TiptapMark[] = [...own];
  if (ctx.bold && ctx.heading === null) marks.push({ type: 'bold' });
  const base = ctx.heading === null ? 16 : (HEADING_SIZES[ctx.heading] ?? 20);
  const fontSize =
    Math.abs(ctx.size - base) >= 2
      ? `${String(Math.min(72, Math.max(10, Math.round(ctx.size))))}px`
      : null;
  const ink = ctx.href === null ? ctx.color : linkColor;
  if (ink !== null || fontSize !== null)
    marks.push({ type: 'textStyle', attrs: { color: ink, fontSize } });
  if (ctx.href !== null) marks.push({ type: 'link', attrs: { href: withLiquid(ctx.href) } });
  return marks;
}

type Item =
  | { readonly kind: 'text'; text: string; readonly marks: readonly TiptapMark[] }
  | {
      readonly kind: 'field';
      readonly path: string;
      readonly fallback: string | null;
      readonly marks: readonly TiptapMark[];
    }
  | { readonly kind: 'break' }
  | { readonly kind: 'image'; readonly node: TiptapNode; readonly width: number | null };

const TAG_MARKS: Readonly<Record<string, string>> = {
  i: 'italic',
  em: 'italic',
  cite: 'italic',
  u: 'underline',
  ins: 'underline',
  s: 'strike',
  strike: 'strike',
  del: 'strike',
  sup: 'superscript',
  sub: 'subscript',
  code: 'code',
};

function inlineItems(
  nodes: readonly Node[],
  ctx: Ctx,
  root: Element,
  own: readonly TiptapMark[] = [],
  linkColor: string | null = null,
): Item[] {
  return nodes.flatMap((node): Item[] => {
    if (node.nodeType === 3) {
      const marks = textMarks(ctx, own, linkColor);
      const items: Item[] = [];
      let at = 0;
      const value = collapse(node.textContent ?? '');
      for (const match of value.matchAll(FIELD_RE)) {
        if (match.index > at)
          items.push({ kind: 'text', text: value.slice(at, match.index), marks });
        items.push({ kind: 'field', path: match[1]!, fallback: match[2] || null, marks });
        at = match.index + match[0].length;
      }
      if (at < value.length) items.push({ kind: 'text', text: value.slice(at), marks });
      return items;
    }
    if (node.nodeType !== 1) return [];
    const el = node as HTMLElement;
    if (el.localName === 'br') return [{ kind: 'break' }];
    const next = enter(el, { ...ctx, column: null }, root) ?? ctx;
    if (el.localName === 'img')
      return [{ kind: 'image', node: imageNode(el, ctx), width: widthOf(el, ctx.width) }];
    const marks = [...own];
    const add = (type: string, attrs?: TiptapMark['attrs']) => {
      if (!marks.some((mark) => mark.type === type)) marks.push(attrs ? { type, attrs } : { type });
    };
    const tagMark = TAG_MARKS[el.localName];
    if (tagMark !== undefined) add(tagMark);
    if (el.style.fontStyle === 'italic') add('italic');
    const line = el.style.textDecorationLine || el.style.textDecoration;
    if (line.includes('underline') && el.localName !== 'a' && next.href === null) add('underline');
    if (line.includes('line-through')) add('strike');
    const bg = backgroundOf(el);
    if (bg !== null && bg !== ctx.bg && hasContent(el)) add('highlight', { color: bg });
    const ownColor = color(el.style.color) ?? color(el.getAttribute('color'));
    const inLink = next.href !== null;
    return inlineItems(
      Array.from(el.childNodes),
      { ...next, box: ctx.box, bg: ctx.bg },
      root,
      marks,
      inLink ? (ownColor ?? linkColor) : null,
    );
  });
}

function imageNode(img: HTMLElement, ctx: Ctx): TiptapNode {
  const width = widthOf(img, ctx.width);
  const radius = px(img.style.borderRadius, 16) ?? 0;
  const align =
    ctx.align === 'left' || ctx.align === 'right'
      ? ctx.align
      : ctx.align === 'center' || (width ?? ctx.width) >= ctx.width * 0.9
        ? 'center'
        : 'left';
  return {
    type: 'image',
    attrs: {
      src: img.getAttribute('src') ?? '',
      alt: stripFields(img.getAttribute('alt') ?? '')
        .replace(/[{}]/g, '')
        .trim(),
      ...(width === null ? {} : { width: Math.round(width) }),
      ...(ctx.href === null ? {} : { href: withLiquid(ctx.href) }),
      align,
      ...(radius === 0 ? {} : { borderRadius: Math.round(Math.min(radius, 300)) }),
    },
  };
}

function inlineContent(items: readonly Item[]): TiptapNode[] {
  const out: {
    type: string;
    text?: string;
    attrs?: Record<string, unknown>;
    marks?: readonly TiptapMark[];
  }[] = [];
  for (const item of items) {
    const marks = 'marks' in item && item.marks.length > 0 ? { marks: item.marks } : {};
    if (item.kind === 'break') out.push({ type: 'hardBreak' });
    else if (item.kind === 'field')
      out.push({
        type: 'liquidVariable',
        attrs: { path: item.path, fallback: item.fallback },
        ...marks,
      });
    else if (item.kind === 'text') {
      const last = out.at(-1);
      // Spaces collapse across elements, and go away at the ends of a line.
      const text =
        last === undefined || last.type === 'hardBreak' || /\s$/.test(last.text ?? '')
          ? item.text.replace(/^ +/, '')
          : item.text;
      if (text === '') continue;
      if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(item.marks))
        last.text += text;
      else out.push({ type: 'text', text, ...marks });
    }
  }
  out.forEach((node, index) => {
    const next = out[index + 1];
    if (node.text !== undefined && (next === undefined || next.type === 'hardBreak'))
      node.text = node.text.replace(/ +$/, '');
  });
  const nodes = out.filter((node) => node.text !== '');
  while (nodes[0]?.type === 'hardBreak') nodes.shift();
  while (nodes.at(-1)?.type === 'hardBreak') nodes.pop();
  return nodes;
}

const textAttrs = (ctx: Ctx): Record<string, unknown> =>
  ctx.align !== null && ctx.align !== 'left' ? { textAlign: ctx.align } : {};

/** A run of inline nodes: paragraphs (an empty line starts a new one) and images. */
function inlineParts(nodes: readonly Node[], outer: Ctx, root: Element): Part[] {
  // Many tools write titles as big bold text in a cell.
  const title = outer.heading === null && outer.bold && outer.size >= 22;
  const ctx = title ? { ...outer, heading: outer.size >= 28 ? 1 : 2 } : outer;
  const items = inlineItems(nodes, ctx, root);
  const visible = (item: Item): boolean =>
    item.kind === 'field' ||
    item.kind === 'image' ||
    (item.kind === 'text' && letters(item.text) !== '');
  if (!items.some(visible)) return [];
  const parts: Part[] = [];
  let text: Item[] = [];
  const flush = () => {
    const lines: Item[][] = [[]];
    for (const item of text) {
      if (item.kind === 'break') lines.push([]);
      else lines.at(-1)!.push(item);
    }
    let paragraph: Item[] = [];
    const close = () => {
      const content = inlineContent(paragraph);
      paragraph = [];
      if (content.length === 0) return;
      const attrs = textAttrs(ctx);
      parts.push({
        node:
          ctx.heading === null
            ? { type: 'paragraph', ...(Object.keys(attrs).length > 0 ? { attrs } : {}), content }
            : { type: 'heading', attrs: { level: ctx.heading, ...attrs }, content },
        ctx,
      });
    };
    for (const line of lines) {
      if (!line.some(visible)) close();
      else paragraph.push(...(paragraph.length > 0 ? [{ kind: 'break' } as const] : []), ...line);
    }
    close();
    text = [];
  };
  // An image on its own line is a block; icons next to text or other icons cannot be.
  const lines: Item[][] = [[]];
  for (const item of items) {
    lines.at(-1)!.push(item);
    if (item.kind === 'break') lines.push([]);
  }
  for (const line of lines) {
    const shown = line.filter(visible);
    const images = shown.filter((item) => item.kind === 'image');
    if (images.length === 0) {
      text.push(...line);
      continue;
    }
    const wide = images.every((item) => item.width === null || item.width > ctx.width * 0.55);
    if (shown.length > 1 && !wide) return [raw(nodes, ctx)];
    for (const item of line) {
      if (item.kind !== 'image') {
        text.push(item);
        continue;
      }
      flush();
      parts.push({ node: item.node, ctx });
    }
  }
  flush();
  return parts;
}

/** A link with a background or a border and some padding, or the only link of a small colored cell. */
function button(el: Element, ctx: Ctx): TiptapNode | null {
  const anchor =
    el.localName === 'a'
      ? el
      : el.querySelectorAll('a').length === 1
        ? el.querySelector('a')
        : null;
  if (anchor === null || el.querySelector('img,ul,ol,h1,h2,h3') !== null) return null;
  const label = collapse(anchor.textContent ?? '').trim();
  // The label of a button is plain text: one with a merge field stays a link.
  if (
    label === '' ||
    label.length > 60 ||
    stripFields(label) !== label ||
    letters(el.textContent ?? '') !== letters(label)
  )
    return null;
  // The colored box is the link, something inside it (span) or a wrapper (cell) up to `el`.
  const boxes = [el, ...Array.from(el.querySelectorAll('*'))].filter(
    (node) => letters(node.textContent ?? '') === letters(label),
  ) as HTMLElement[];
  const painted = boxes.find((node) => {
    const bg = backgroundOf(node);
    return bg !== null && bg !== ctx.bg;
  });
  const bordered = boxes.find(
    (node) =>
      (px(node.style.borderTopWidth, 16) ?? 0) > 0 &&
      !/^(none|hidden)$/.test(node.style.borderTopStyle),
  );
  const box = painted ?? bordered;
  if (box === undefined) return null;
  // Some tools draw the padding as a thick border of the same color.
  const padding = Math.max(
    ...boxes.map(
      (node) => (px(node.style.paddingTop, 16) ?? 0) + (px(node.style.borderTopWidth, 16) ?? 0),
    ),
    ...boxes.map((node) => (px(node.style.lineHeight, 16) ?? 0) / 4),
  );
  if (padding < 4) return null;
  // A colored band around a link is a section, not a button.
  if (
    el !== anchor &&
    box.contains(anchor) &&
    box !== anchor &&
    (widthOf(box, ctx.width) ?? 0) > ctx.width * 0.9
  )
    return null;
  const style = boxes
    .map((node) => color(node.style.color))
    .filter((value) => value !== null)
    .at(-1);
  const size =
    boxes
      .map((node) => px(node.style.fontSize, 16))
      .filter((value) => value !== null && value >= 8)
      .at(-1) ?? ctx.size;
  const width = widthOf(box, ctx.width);
  // The alignment outside the colored box places it; the one inside is about its label.
  let align = ctx.align;
  const shell =
    (/^(td|tr|tbody)$/.test(box.localName) && box !== el ? box.closest('table') : null) ?? box;
  const own = shell.localName === 'table' ? shell.getAttribute('align') : null;
  let inTable = false;
  for (
    let up: Element | null = own === null && shell !== el ? shell.parentElement : null;
    up !== null;
    up = up === el ? null : up.parentElement
  ) {
    const attr = up.localName === 'center' ? 'center' : up.getAttribute('align');
    const value = (up as HTMLElement).style.textAlign || (inTable ? null : attr);
    inTable ||= up.localName === 'table' && (widthOf(up, ctx.width) ?? 0) >= ctx.width * 0.9;
    if (value) {
      align = value;
      break;
    }
  }
  align = own ?? align;
  return {
    type: 'emailButton',
    attrs: {
      label,
      href: withLiquid(hrefOf(anchor) ?? ''),
      align: align === 'center' || align === 'right' ? align : 'left',
      backgroundColor: painted === undefined ? ctx.bg : backgroundOf(painted),
      textColor:
        style ??
        ctx.color ??
        (painted !== undefined && isDark(backgroundOf(painted)!) ? WHITE : '#161616'),
      borderRadius: Math.round(
        Math.min(
          60,
          Math.max(
            ...boxes.map(
              (node) => px(node.style.borderTopLeftRadius || node.style.borderRadius, 16) ?? 0,
            ),
          ),
        ),
      ),
      size:
        size <= 14 && padding <= 10 ? 'small' : size >= 18 || padding >= 16 ? 'large' : 'medium',
      ...(width !== null && width >= ctx.width * 0.9 ? { fullWidth: true } : {}),
    },
  };
}

function heightOf(el: Element): number {
  const all = [el, ...Array.from(el.querySelectorAll('*'))] as HTMLElement[];
  return Math.max(
    0,
    ...all.map(
      (node) =>
        (px(node.style.height, 16) ??
          px(node.getAttribute('height'), 16) ??
          px(node.style.lineHeight, 16) ??
          0) +
        (px(node.style.paddingTop, 16) ?? 0) +
        (px(node.style.paddingBottom, 16) ?? 0),
    ),
  );
}

/** An element without content: a line, some space, or nothing. */
function empty(el: Element, ctx: Ctx): Part[] {
  const all = [el, ...Array.from(el.querySelectorAll('*'))] as HTMLElement[];
  const height = heightOf(el);
  const line = all.some((node) => {
    const border = Math.max(
      px(node.style.borderTopWidth, 16) ?? 0,
      px(node.style.borderBottomWidth, 16) ?? 0,
    );
    const solid =
      !/^(none|hidden|)$/.test(node.style.borderTopStyle) ||
      !/^(none|hidden|)$/.test(node.style.borderBottomStyle);
    const bg = backgroundOf(node);
    return (
      (border > 0 && border <= 4 && solid) ||
      (height > 0 && height <= 4 && bg !== null && bg !== ctx.bg)
    );
  });
  if (line) return [{ node: { type: 'horizontalRule' }, ctx }];
  return height >= 8
    ? [{ node: { type: 'emailSpacer', attrs: { height: Math.round(Math.min(height, 160)) } }, ctx }]
    : [];
}

/** The blocks of `el`, or `el` itself as HTML when something would be lost. */
function checked(
  el: Element,
  ctx: Ctx,
  convert: () => Part[] | null,
  fallback: readonly Node[] = [el],
): Part[] {
  const parts = convert();
  return parts !== null && kept(el, parts) ? parts : [raw(fallback, ctx)];
}

function columns(
  cells: readonly Element[],
  ctx: Ctx,
  stack: boolean,
  gutter: number | null,
  root: Element,
  grid = false,
): TiptapNode | null {
  const widths = cells.map((cell) => widthOf(cell, ctx.width));
  let between = 0;
  const content: TiptapNode[] = [];
  for (const [index, cell] of cells.entries()) {
    const column = { el: cell, bg: null as string | null, radius: 0 };
    const share = widths[index] ?? ctx.width / cells.length;
    const inner = enter(
      cell,
      {
        ...ctx,
        column,
        width: widths[index] == null ? Math.max(40, share) : ctx.width,
        top: 0,
        bottom: 0,
        side: 0,
      },
      root,
    );
    if (inner === null) return null;
    const single = button(cell, { ...inner, bg: ctx.bg });
    const parts = single === null ? flow(cell, inner, root) : [{ node: single, ctx: inner }];
    if (parts.length === 0 && !grid) return null;
    const style = (cell as HTMLElement).style;
    if (index > 0) between = Math.max(between, px(style.paddingLeft, 16) ?? 0);
    if (index < cells.length - 1) between = Math.max(between, px(style.paddingRight, 16) ?? 0);
    const painted = column.bg !== null && single === null;
    const padding = painted
      ? Math.round(Math.min(60, Math.max(...parts.map((part) => Math.min(part.ctx.side, 60)), 0)))
      : 0;
    content.push({
      type: 'emailColumn',
      ...(painted
        ? {
            attrs: {
              backgroundColor: column.bg,
              padding,
              ...(column.radius > 0
                ? { borderRadius: Math.round(Math.min(column.radius, 60)) }
                : {}),
            },
          }
        : {}),
      content: parts.length === 0 ? [{ type: 'paragraph' }] : parts.map((part) => part.node),
    });
  }
  const known = widths.every((width) => width !== null);
  const total = widths.reduce<number>((sum, width) => sum + (width ?? 0), 0);
  const shares =
    known && total > 0
      ? widths.map((width) => Math.max(1, Math.round(((width ?? 0) / total) * 100)))
      : null;
  const uneven = shares !== null && Math.max(...shares) - Math.min(...shares) > 4;
  const gap = Math.round(Math.min(40, gutter ?? (between > 0 ? between * 2 : 16)));
  return {
    type: 'emailColumns',
    attrs: { ...(uneven ? { widths: shares } : {}), gap, stack },
    content,
  };
}

/** Small icons side by side (social links): as columns they would spread over the whole width. */
const areIcons = (cells: readonly Element[]): boolean =>
  cells.every(
    (cell) =>
      letters(cell.textContent ?? '') === '' &&
      Array.from(cell.querySelectorAll('img')).every((img) => (widthOf(img, 600) ?? 600) <= 64),
  );

function table(el: HTMLTableElement, ctx: Ctx, root: Element): Part[] | null {
  const rows = Array.from(el.rows);
  const filled = rows.map((row) => Array.from(row.cells).filter(hasContent));
  if (
    rows.some((row) =>
      Array.from(row.cells).some((cell) => cell.rowSpan > 1 && cell.rowSpan <= rows.length),
    )
  )
    return null;
  if (filled.filter((cells) => cells.length > 3).length * 2 > rows.length) return null;
  // A grid of short values (a price list, a receipt) keeps its rows on phones.
  const count = rows[0]?.cells.length ?? 0;
  const grid =
    rows.length > 1 &&
    count > 1 &&
    count <= 3 &&
    el.querySelector('img') === null &&
    rows.every((row) => row.cells.length === count) &&
    Array.from({ length: count }, (_, at) => rows.some((row) => hasContent(row.cells[at]!))).every(
      Boolean,
    );
  const parts: Part[] = [];
  for (const [index, row] of rows.entries()) {
    const section =
      row.parentElement !== el && row.parentElement !== null
        ? (enter(row.parentElement, ctx, root) ?? ctx)
        : ctx;
    const inner = enter(row, section, root);
    const cells = grid && filled[index]!.length > 0 ? Array.from(row.cells) : filled[index]!;
    if (inner === null) {
      parts.push(raw([row], ctx));
      continue;
    }
    if (cells.length === 0) {
      parts.push(...empty(row, inner));
      continue;
    }
    if (cells.length === 1) {
      parts.push(...checked(row, inner, () => block(cells[0]!, inner, root)));
      continue;
    }
    parts.push(
      ...checked(row, inner, () => {
        if (cells.length > 3 || areIcons(cells)) return null;
        const gutters = Array.from(row.cells).filter(
          (cell) =>
            !cells.includes(cell) &&
            cell.cellIndex > cells[0]!.cellIndex &&
            cell.cellIndex < cells.at(-1)!.cellIndex,
        );
        const gutter = gutters.length === 0 ? null : (widthOf(gutters[0]!, inner.width) ?? 16);
        const node = columns(cells, inner, !grid, gutter, root, grid);
        return node === null ? null : [{ node, ctx: inner }];
      }),
    );
  }
  return parts;
}

function list(el: Element, ctx: Ctx, root: Element): Part[] | null {
  const items: TiptapNode[] = [];
  for (const child of Array.from(el.children)) {
    if (child.localName !== 'li') return null;
    const inner = enter(child, ctx, root);
    if (inner === null) return null;
    const content = flow(child, { ...inner, align: null }, root).map((part) => part.node);
    if (content.length === 0) continue;
    items.push({
      type: 'listItem',
      content: content[0]!.type === 'paragraph' ? content : [{ type: 'paragraph' }, ...content],
    });
  }
  if (items.length === 0) return [];
  const start = Number(el.getAttribute('start') ?? '1');
  const ordered = el.localName === 'ol';
  return [
    {
      node: {
        type: ordered ? 'orderedList' : 'bulletList',
        ...(ordered && start > 1 ? { attrs: { start } } : {}),
        content: items,
      },
      ctx,
    },
  ];
}

/** Any element that is not plain inline text. */
function block(el: Element, ctx: Ctx, root: Element): Part[] {
  if (!hasContent(el))
    return el.localName === 'hr' ? [{ node: { type: 'horizontalRule' }, ctx }] : empty(el, ctx);
  return checked(el, ctx, () => {
    const single = button(el, ctx);
    if (single !== null) {
      const own = enter(el, { ...ctx, column: null }, root) ?? ctx;
      return [{ node: single, ctx: { ...own, box: ctx.box, bg: ctx.bg } }];
    }
    const inner = enter(el, ctx, root);
    if (inner === null) return null;
    const tag = el.localName;
    const level = /^h([1-6])$/.exec(tag)?.[1];
    if (level !== undefined)
      return flow(
        el,
        {
          ...inner,
          heading: Math.min(3, Number(level)),
          size:
            px((el as HTMLElement).style.fontSize, ctx.size) ??
            HEADING_SIZES[Math.min(3, Number(level))]!,
        },
        root,
      );
    if (tag === 'table') return table(el as HTMLTableElement, inner, root);
    if (tag === 'ul' || tag === 'ol') return list(el, inner, root);
    if (tag === 'pre') return null;
    if (tag === 'blockquote') {
      const content = flow(
        el,
        { ...inner, column: inner.column ?? { el, bg: null, radius: 0 } },
        root,
      ).map((part) => part.node);
      return content.length === 0 ? [] : [{ node: { type: 'blockquote', content }, ctx: inner }];
    }
    return flow(el, inner, root);
  });
}

function isInline(node: Node, ctx: Ctx): boolean {
  if (node.nodeType !== 1) return true;
  const el = node as HTMLElement;
  if (!INLINE.has(el.localName)) return false;
  return (
    el.querySelector(BLOCK_SELECTOR) === null &&
    (el.localName !== 'a' && el.querySelector('a') === null ? true : button(el, ctx) === null)
  );
}

/** Boxes placed on one line by `display`, `float` or the `align` of a table. */
function besideOthers(node: Node): node is Element {
  if (node.nodeType !== 1) return false;
  const el = node as HTMLElement;
  if (INLINE.has(el.localName) || !hasContent(el)) return false;
  return (
    /^(inline-block|inline-table|table-cell)$/.test(el.style.display) ||
    /^(left|right)$/.test(el.style.cssFloat) ||
    (el.localName === 'table' && /^(left|right)$/.test(el.getAttribute('align') ?? ''))
  );
}

function flow(parent: Element, ctx: Ctx, root: Element): Part[] {
  const parts: Part[] = [];
  const children = Array.from(parent.childNodes).filter(
    (node) => node.nodeType === 1 || (node.nodeType === 3 && node.textContent !== ''),
  );
  let run: Node[] = [];
  const flush = () => {
    if (run.length > 0) parts.push(...inlineParts(run, ctx, root));
    run = [];
  };
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
    if (besideOthers(child)) {
      const row: Element[] = [];
      let used = 0;
      let j = i;
      for (; j < children.length; j += 1) {
        const other = children[j]!;
        if (besideOthers(other)) {
          const width = widthOf(other, ctx.width) ?? ctx.width / 2;
          if (used + width > ctx.width * 1.03) break;
          used += width;
          row.push(other);
        } else if (
          other.nodeType === 1
            ? hasContent(other as Element)
            : letters(other.textContent ?? '') !== ''
        )
          break;
      }
      if (row.length > 1) {
        flush();
        const node = row.length > 3 || areIcons(row) ? null : columns(row, ctx, true, null, root);
        const made = node === null ? null : { node, ctx };
        const before = row.map(signatureOf);
        const after = made === null ? null : nodeSignature({ type: 'doc', content: [made.node] });
        const same =
          after !== null &&
          after.text === before.map((s) => s.text).join('') &&
          after.images.join('\n') ===
            before
              .flatMap((s) => s.images)
              .sort()
              .join('\n') &&
          before.every((s) => [...s.links].every((link) => after.links.has(link)));
        parts.push(same && made !== null ? made : raw(row, ctx));
        i = j - 1;
        continue;
      }
    }
    if (isInline(child, ctx)) run.push(child);
    else {
      flush();
      parts.push(...block(child as Element, ctx, root));
    }
  }
  flush();
  return parts;
}

/** Most used text color, links aside. */
function mainColor(nodes: readonly TiptapNode[], titles = false): string | null {
  const count = new Map<string, number>();
  const visit = (node: TiptapNode) => {
    if (node.type === 'heading' && !titles) return;
    if (
      node.text !== undefined &&
      !node.marks?.some((mark) => mark.type === 'link' || mark.type === 'highlight')
    ) {
      const ink = node.marks?.find((mark) => mark.type === 'textStyle')?.attrs?.['color'];
      const key = typeof ink === 'string' ? ink : '';
      count.set(key, (count.get(key) ?? 0) + node.text.length);
    }
    node.content?.forEach(visit);
  };
  nodes.forEach(visit);
  if (count.size === 0 && !titles) return mainColor(nodes, true);
  const top = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  return top === undefined || top === '' ? null : top;
}

/** The main color comes from the section or the email, not from a mark on every word. */
function withoutColor(node: TiptapNode, ink: string | null): TiptapNode {
  const marks = node.marks?.flatMap((mark) => {
    if (mark.type !== 'textStyle' || mark.attrs?.['color'] !== ink) return [mark];
    return mark.attrs['fontSize']
      ? [{ type: 'textStyle', attrs: { ...mark.attrs, color: null } }]
      : [];
  });
  const { marks: _marks, ...rest } = node;
  return {
    ...rest,
    ...(marks !== undefined && marks.length > 0 ? { marks } : {}),
    ...(node.content === undefined
      ? {}
      : { content: node.content.map((child) => withoutColor(child, ink)) }),
  };
}

interface Segment {
  readonly box: Box;
  /** Images that touch the edges of the content. */
  readonly bleed: boolean;
  readonly parts: Part[];
}

function segments(parts: readonly Part[]): Segment[] {
  const out: Segment[] = [];
  for (const part of parts) {
    const width = part.node.attrs?.['width'];
    const bleed =
      part.node.type === 'image' &&
      part.ctx.side < 8 &&
      typeof width === 'number' &&
      width >= PAGE_WIDTH * 0.9;
    const last = out.at(-1);
    if (last !== undefined && last.box === part.ctx.box && last.bleed === bleed)
      last.parts.push(part);
    else out.push({ box: part.ctx.box, bleed, parts: [part] });
  }
  const isSpace = (part: Part | undefined) => part?.node.type === 'emailSpacer';
  for (const segment of out) {
    while (isSpace(segment.parts[0])) segment.parts.shift();
    while (isSpace(segment.parts.at(-1))) segment.parts.pop();
  }
  return out.filter((segment) => segment.parts.length > 0);
}

function fontOf(body: Element): EmailFont | null {
  const count = new Map<string, number>();
  for (const el of [
    body,
    ...Array.from(body.querySelectorAll<HTMLElement>('[style]')),
  ] as HTMLElement[]) {
    const family = el.style.fontFamily.toLowerCase();
    if (family !== '') count.set(family, (count.get(family) ?? 0) + (el.textContent ?? '').length);
  }
  const main = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  const aliases: Readonly<Record<string, EmailFont>> = {
    helvetica: 'arial',
    'helvetica neue': 'arial',
    tahoma: 'trebuchet',
    'trebuchet ms': 'trebuchet',
    'times new roman': 'times',
  };
  for (const name of main.split(',').map((part) => part.replace(/["']/g, '').trim())) {
    const font =
      aliases[name] ?? (Object.hasOwn(EMAIL_FONTS, name) ? (name as EmailFont) : undefined);
    if (font !== undefined) return font;
  }
  return null;
}

export function importEmailHtml(
  html: string,
  options: { readonly unsubscribeLabel: string },
): ImportedEmail {
  if (html.length > IMPORT_MAX_CHARS) throw new RangeError('html too large');
  liquidOf.clear();
  const source = new DOMParser().parseFromString(stripFields(html), 'text/html');
  const body = source.body;
  const title = /\*\||\{\{|\{%/.test(source.title) ? '' : collapse(source.title).trim();
  const phone = inlineStyles(source);
  const unsupported = removeUnsupported(body);
  const serviceLinks = removeServiceLinks(body);
  const tokens = collectTokens(body);
  const { preheader, hidden } = takePreheader(body);

  let missingImages = 0;
  for (const img of Array.from(body.querySelectorAll('img'))) {
    const src = (img.getAttribute('src') ?? '').trim().replace(/^\/\//, 'https://');
    const usable =
      /^https?:|^data:image\/(png|gif|jpeg|webp);base64,/i.test(src) && !/[{}]|\*\|/.test(src);
    if (!usable) missingImages += 1;
    img.setAttribute('src', usable ? src : '');
  }
  const backgroundImages = Array.from(
    body.querySelectorAll<HTMLElement>('[style],[background]'),
  ).filter(
    (el) =>
      el.hasAttribute('background') ||
      /url\(/.test(el.style.backgroundImage || el.style.background),
  ).length;

  const pageBox: Box = {
    bg: color(body.style.backgroundColor) ?? color(body.getAttribute('bgcolor')) ?? WHITE,
    full: true,
    radius: 0,
    page: true,
  };
  const start: Ctx = {
    box: pageBox,
    bg: pageBox.bg,
    column: null,
    width: PAGE_WIDTH,
    fixed: false,
    top: 0,
    bottom: 0,
    side: 0,
    align: null,
    alignAttr: false,
    color: null,
    size: 16,
    bold: false,
    href: null,
    heading: null,
  };
  const { color: ink, size } = enter(body, start, body) ?? start;
  const inner: Ctx = { ...start, color: ink, size };
  const parts = checked(body, inner, () => flow(body, inner, body), Array.from(body.childNodes));
  const page = parts.find((part) => part.ctx.box.page)?.ctx.box.bg ?? pageBox.bg;
  // The page color is the one behind the first box, also when nothing sits on it directly.
  const pageColor = outerPage(body) ?? page;

  const split = segments(parts);
  const loose = (segment: Segment): boolean =>
    segment.box.bg === WHITE && !segment.bleed && (!segment.box.full || pageColor === WHITE);
  const textColor = mainColor(
    split.filter(loose).flatMap((segment) => segment.parts.map((part) => part.node)),
  );
  const content: TiptapNode[] =
    preheader === '' ? [] : [{ type: 'emailPreheader', attrs: { text: preheader } }];
  for (const segment of split) {
    const nodes = segment.parts.map((part) => part.node);
    if (loose(segment)) {
      content.push(...nodes.map((node) => withoutColor(node, textColor)));
      continue;
    }
    const main = mainColor(nodes);
    const first = segment.parts[0]!.ctx;
    const last = segment.parts.at(-1)!.ctx;
    const bound = (value: number, min: number) => Math.round(Math.min(64, Math.max(min, value)));
    // Light text over a background image that is gone needs a dark background.
    const bg =
      segment.box.image === true && main !== null && !isDark(main) && !isDark(segment.box.bg)
        ? '#374151'
        : segment.box.bg;
    content.push({
      type: 'emailSection',
      attrs: {
        width: segment.box.full && !segment.box.page ? 'full' : 'content',
        backgroundColor: bg,
        ...(main !== null && main !== textColor ? { textColor: main } : {}),
        paddingTop: segment.bleed ? 0 : bound(first.top, 12),
        paddingBottom: segment.bleed ? 0 : bound(last.bottom, 12),
        paddingX: segment.bleed
          ? 0
          : bound(Math.min(...segment.parts.map((part) => part.ctx.side)), 16),
        ...(segment.box.radius > 0 && !segment.box.full
          ? { borderRadius: Math.round(Math.min(60, segment.box.radius)) }
          : {}),
      },
      content: nodes.map((node) => withoutColor(node, main)),
    });
  }
  if (content.length === (preheader === '' ? 0 : 1)) content.push({ type: 'paragraph' });
  content.push({
    type: 'emailFooter',
    attrs: { unsubscribeLabel: options.unsubscribeLabel },
    content: [{ type: 'paragraph' }],
  });

  const all: TiptapNode[] = [];
  const visit = (node: TiptapNode) => {
    all.push(node);
    node.content?.forEach(visit);
  };
  content.forEach(visit);
  const rawCount = all.filter((node) => node.type === 'liquidRaw').length;
  const emptyLinks =
    all.filter((node) => node.type === 'emailButton' && node.attrs?.['href'] === '').length +
    Array.from(body.querySelectorAll('a[href]')).filter(
      (a) => hrefOf(a) === null && hasContent(a) && button(a, start) === null,
    ).length;

  const font = fontOf(body);
  const theme: EmailBrand = {
    page_color: pageColor,
    ...(textColor === null ? {} : { text_color: textColor }),
    ...(font === null ? {} : { font }),
  };
  const warnings: ImportWarning[] = [];
  if (rawCount > 0) warnings.push({ code: 'raw', count: rawCount });
  if (missingImages > 0) warnings.push({ code: 'missing_images', count: missingImages });
  if (tokens.unknown.length > 0) warnings.push({ code: 'unknown_fields', names: tokens.unknown });
  if (emptyLinks > 0) warnings.push({ code: 'empty_links', count: emptyLinks });
  if (backgroundImages > 0) warnings.push({ code: 'background_images', count: backgroundImages });
  if (unsupported.length > 0) warnings.push({ code: 'unsupported', names: unsupported });
  if (hidden > 0) warnings.push({ code: 'hidden', count: hidden });
  if (phone) warnings.push({ code: 'phone_styles' });
  if (serviceLinks > 0) warnings.push({ code: 'service_links', count: serviceLinks });
  if (tokens.known.length > 0) warnings.push({ code: 'fields', names: tokens.known });
  return { doc: { type: 'doc', attrs: { theme }, content }, title, warnings };
}

/** Background of the wrapper that spans the window and holds the whole email. */
function outerPage(body: HTMLElement): string | null {
  let el: Element | undefined = body;
  let found: string | null = null;
  while (el !== undefined) {
    const width = widthOf(el, PAGE_WIDTH);
    if (
      el !== body &&
      width !== null &&
      width <= 900 &&
      (!isPercent(el) || (el as HTMLElement).style.maxWidth !== '')
    )
      return found;
    found = backgroundOf(el) ?? found;
    const inner: Element[] = Array.from(el.children).filter(hasContent);
    el = inner.length === 1 ? inner[0] : undefined;
  }
  return found;
}

/** Every image address of the document, HTML blocks included. */
export function imageUrls(doc: TiptapNode): string[] {
  const urls = new Set<string>();
  const visit = (node: TiptapNode) => {
    const src = node.attrs?.['src'];
    if (node.type === 'image' && typeof src === 'string' && src !== '') urls.add(src);
    const code = node.attrs?.['code'];
    if (node.type === 'liquidRaw' && typeof code === 'string') {
      const inside = new DOMParser().parseFromString(code, 'text/html');
      inside.querySelectorAll('img[src]').forEach((img) => urls.add(img.getAttribute('src')!));
    }
    node.content?.forEach(visit);
  };
  visit(doc);
  return [...urls].filter((url) => url !== '' && !url.includes('{{'));
}

/** Same document with the images at their new addresses; those not in the map stay. */
export function replaceImages<T extends TiptapNode>(node: T, urls: ReadonlyMap<string, string>): T {
  const src = node.attrs?.['src'];
  const code = node.attrs?.['code'];
  let attrs = node.attrs;
  if (node.type === 'image' && typeof src === 'string' && urls.has(src))
    attrs = { ...attrs, src: urls.get(src)! };
  if (node.type === 'liquidRaw' && typeof code === 'string') {
    const escape = (value: string) =>
      value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    let next = code;
    for (const [from, to] of urls)
      next = next.replaceAll(`src="${escape(from)}"`, `src="${escape(to)}"`);
    attrs = { ...attrs, code: next };
  }
  return {
    ...node,
    ...(attrs === undefined ? {} : { attrs }),
    ...(node.content === undefined
      ? {}
      : { content: node.content.map((child) => replaceImages(child, urls)) }),
  };
}
