import { MEDIA_MAX_BYTES } from '@amable/api-types';

/**
 * Uploaded SVG rebuilt from scratch: only drawing elements and their attributes
 * are written back, re-escaped. Scripts, event handlers, links, embedded
 * documents, animations, external references, comments and DOCTYPE never
 * reach the output, so a file that confuses the reader loses content instead
 * of passing through. The public media URLs are same-origin with the pages.
 */

const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath',
  'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker', 'image', 'style',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
  'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA',
  'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology',
  'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
]);
/** Links keep their content, without the link. */
const UNWRAP = new Set(['a', 'switch']);
const PREFIXED = new Set(['xlink:href', 'xml:space', 'xml:lang', 'xmlns:xlink']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const INLINE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]*$/i;
const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;

export class SvgError extends Error {}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref] ?? whole;
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}
/** Characters XML does not allow: the file would not open. */
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const escapeText = (s: string) =>
  s.replace(NOT_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/** CSS as the browser reads it: escapes decoded, comments removed (linear: no backtracking on hostile input). */
function cssAsRead(css: string): string {
  const decoded = css.replace(/\\([0-9a-f]{1,6})\s?|\\([^\n])/gi, (_, hex: string | undefined, ch: string | undefined) =>
    hex === undefined ? (ch ?? '') : String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd),
  );
  let out = '';
  let at = 0;
  for (;;) {
    const start = decoded.indexOf('/*', at);
    if (start === -1) return (out + decoded.slice(at)).toLowerCase();
    out += decoded.slice(at, start);
    const end = decoded.indexOf('*/', start + 2);
    if (end === -1) return out.toLowerCase();
    at = end + 2;
  }
}

/**
 * Whether CSS (a style sheet, a style attribute or a presentation attribute)
 * stays inside the file: no imports, scripts, or addresses other than `url(#id)`.
 */
function cssStaysInside(css: string): boolean {
  const read = cssAsRead(css);
  if (/@import|expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|image-set\s*\(|src\s*\(/.test(read)) return false;
  for (let at = read.indexOf('url('); at !== -1; at = read.indexOf('url(', at + 4)) {
    if (!/^\s*['"]?#/.test(read.slice(at + 4, at + 64))) return false;
  }
  return true;
}

function safeAttribute(name: string, raw: string): string | null {
  if (!NAME.test(name) || /^on/i.test(name)) return null;
  if (name.includes(':') && !PREFIXED.has(name)) return null;
  if (name === 'xmlns' || name === 'xmlns:xlink') return null; // written again on the root
  const value = decode(raw);
  const flat = value.replace(/[\u0000- ]/g, '').toLowerCase();
  if (name === 'href' || name === 'xlink:href') {
    return value.trim().startsWith('#') || INLINE_IMAGE.test(value.trim()) ? value : null;
  }
  if (/javascript:|vbscript:|data:/.test(flat)) return null;
  return cssStaysInside(value) ? value : null;
}

const ATTRIBUTE = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const TAG_END = /\s*(\/?)>/y;

/**
 * Clean SVG of an upload, or `SvgError` when it is not one. `bytes` is the raw
 * file: UTF-8, with or without BOM and XML declaration.
 */
export function sanitizeSvg(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new SvgError('not UTF-8 text');
  }
  const out: string[] = [];
  let size = 0;
  const emit = (chunk: string) => {
    size += chunk.length;
    if (size > MEDIA_MAX_BYTES) throw new SvgError('larger than 10 MB once cleaned');
    out.push(chunk);
  };
  const open: string[] = [];
  /** Depth of a dropped element: its content is dropped too. */
  let skipping = 0;
  let style: string[] | null = null;
  let rooted = false;
  let at = 0;
  const text = (chunk: string) => {
    if (skipping > 0 || !rooted || open.length === 0) return;
    if (style !== null) style.push(chunk);
    else emit(escapeText(decode(chunk)));
  };
  while (at < source.length) {
    const lt = source.indexOf('<', at);
    if (lt === -1) {
      text(source.slice(at));
      break;
    }
    if (lt > at) text(source.slice(at, lt));
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      at = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      const body = source.slice(lt + 9, end === -1 ? source.length : end);
      // Raw text: escaped like any other text, never parsed as markup.
      if (skipping === 0 && rooted && open.length > 0) {
        if (style !== null) style.push(escapeText(body));
        else emit(escapeText(body));
      }
      at = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      at = end === -1 ? source.length : end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      // DOCTYPE, with an internal subset in brackets: entity definitions are dropped with it.
      let depth = 0;
      let i = lt + 2;
      for (; i < source.length; i++) {
        const ch = source[i];
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        else if (ch === '>' && depth <= 0) break;
      }
      at = i + 1;
      continue;
    }
    if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt);
      const name = source.slice(lt + 2, end === -1 ? source.length : end).trim();
      at = end === -1 ? source.length : end + 1;
      if (skipping > 0) {
        skipping--;
        continue;
      }
      if (UNWRAP.has(name)) continue;
      if (open[open.length - 1] !== name) continue; // unmatched: ignored, open tags are closed at the end
      open.pop();
      if (name === 'style' && style !== null) {
        const css = decode(style.join(''));
        if (cssStaysInside(css)) emit(escapeText(css));
        style = null;
      }
      emit(`</${name}>`);
      continue;
    }
    const nameMatch = /^[A-Za-z_][\w.:-]*/.exec(source.slice(lt + 1, lt + 200));
    if (nameMatch === null) {
      text('<');
      at = lt + 1;
      continue;
    }
    const name = nameMatch[0];
    let i = lt + 1 + name.length;
    const attributes: [string, string][] = [];
    let valid = true;
    for (;;) {
      ATTRIBUTE.lastIndex = i;
      const m = ATTRIBUTE.exec(source);
      if (m === null) break;
      attributes.push([m[1] ?? '', m[2] ?? m[3] ?? '']);
      i = ATTRIBUTE.lastIndex;
    }
    TAG_END.lastIndex = i;
    const tail = TAG_END.exec(source);
    if (tail === null) valid = false;
    const selfClosing = tail?.[1] === '/';
    const end = source.indexOf('>', i);
    at = tail === null ? (end === -1 ? source.length : end + 1) : TAG_END.lastIndex;
    if (skipping > 0) {
      if (!selfClosing) skipping++;
      continue;
    }
    if (!rooted) {
      if (name !== 'svg' || !valid) throw new SvgError('the file does not start with <svg>');
      rooted = true;
    } else if (open.length === 0) {
      break; // content after the root element
    }
    if (UNWRAP.has(name)) continue;
    if (!valid || !ELEMENTS.has(name) || style !== null) {
      if (!selfClosing) skipping = 1;
      continue;
    }
    let tag = `<${name}`;
    if (open.length === 0) tag += ` xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}"`;
    const seen = new Set<string>();
    for (const [attr, raw] of attributes) {
      if (seen.has(attr)) continue;
      seen.add(attr);
      const value = safeAttribute(attr, raw);
      if (value !== null) tag += ` ${attr}="${escapeAttr(value)}"`;
    }
    if (selfClosing) {
      emit(`${tag}/>`);
      continue;
    }
    emit(`${tag}>`);
    open.push(name);
    if (name === 'style') style = [];
  }
  if (!rooted) throw new SvgError('the file does not start with <svg>');
  if (style !== null) {
    open.pop();
    emit('</style>');
  }
  while (open.length > 0) emit(`</${open.pop() ?? ''}>`);
  const clean = new Uint8Array(new TextEncoder().encode(out.join('')));
  if (clean.byteLength > MEDIA_MAX_BYTES) throw new SvgError('larger than 10 MB once cleaned');
  return clean;
}

/** `image/svg+xml` for an SVG that is already clean (as exported by another installation), else null. */
export function cleanSvgType(bytes: Uint8Array): 'image/svg+xml' | null {
  if (!looksLikeSvg(bytes)) return null;
  try {
    const clean = sanitizeSvg(bytes);
    return clean.length === bytes.length && clean.every((b, i) => b === bytes[i]) ? 'image/svg+xml' : null;
  } catch (error) {
    if (error instanceof SvgError) return null;
    throw error;
  }
}

/** Whether the bytes look like an SVG document (text starting with markup that contains `<svg`). */
export function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/^﻿/, '').trimStart();
  return head.startsWith('<') && /<svg[\s>/]/.test(head);
}
