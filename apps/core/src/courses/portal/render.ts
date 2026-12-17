import type { RichText } from '@amable/api-types';
import { escapeHtmlAttr, escapeHtmlText, sanitizeHtml } from '@amable/auth/security';
import { isEmptyContent } from '../model';

/**
 * Lesson content for students: the stored Tiptap document (already cleaned
 * by `sanitizeContent` when saved) rendered to HTML, then passed through the
 * HTML sanitizer of the rich texts (`sanitizeHtml`, default whitelist) so the
 * portal only ever receives markup from that whitelist. Unknown nodes keep
 * their text; unknown marks are dropped.
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ALIGN = new Set(['left', 'center', 'right', 'justify']);

/** Image sources the portal CSP lets load: a path on the portal host or inline image data. */
const SHOWN_IMAGE = /^(?:\/(?![/\\])|data:image\/)/i;

function attr(node: Json, name: string): unknown {
  return isObject(node['attrs']) ? node['attrs'][name] : undefined;
}

function alignOf(node: Json): string {
  const align = attr(node, 'textAlign');
  return typeof align === 'string' && ALIGN.has(align) && align !== 'left'
    ? ` align="${align}"`
    : '';
}

const SIMPLE_MARKS: Readonly<Record<string, string>> = {
  bold: 'strong',
  italic: 'em',
  strike: 's',
  code: 'code',
  underline: 'u',
  highlight: 'mark',
  superscript: 'sup',
  subscript: 'sub',
};

function text(node: Json): string {
  let out = escapeHtmlText(typeof node['text'] === 'string' ? node['text'] : '');
  const marks = Array.isArray(node['marks']) ? node['marks'].filter(isObject) : [];
  for (const mark of marks) {
    const type = mark['type'];
    if (type === 'link') {
      const href = attr(mark, 'href');
      if (typeof href !== 'string') continue;
      const blank = attr(mark, 'target') === '_blank' ? ' target="_blank"' : '';
      out = `<a href="${escapeHtmlAttr(href)}"${blank}>${out}</a>`;
      continue;
    }
    const tag = typeof type === 'string' ? SIMPLE_MARKS[type] : undefined;
    if (tag !== undefined) out = `<${tag}>${out}</${tag}>`;
  }
  return out;
}

function children(node: Json): string {
  return Array.isArray(node['content']) ? node['content'].map(render).join('') : '';
}

function render(value: unknown): string {
  if (!isObject(value)) return '';
  const inner = () => children(value);
  switch (value['type']) {
    case 'text':
      return text(value);
    case 'doc':
      return inner();
    case 'paragraph':
      return `<p${alignOf(value)}>${inner()}</p>`;
    case 'heading': {
      const level = Number(attr(value, 'level'));
      const tag = `h${String(Number.isInteger(level) ? Math.min(Math.max(level, 1), 4) : 2)}`;
      return `<${tag}>${inner()}</${tag}>`;
    }
    case 'bulletList':
      return `<ul>${inner()}</ul>`;
    case 'orderedList': {
      const start = Number(attr(value, 'start'));
      const from = Number.isInteger(start) && start !== 1 ? ` start="${String(start)}"` : '';
      return `<ol${from}>${inner()}</ol>`;
    }
    case 'listItem':
      return `<li>${inner()}</li>`;
    case 'taskList':
      return `<ul data-type="taskList">${inner()}</ul>`;
    case 'taskItem':
      return `<li data-type="taskItem" class="${attr(value, 'checked') === true ? 'task-item task-done' : 'task-item'}">${inner()}</li>`;
    case 'blockquote':
      return `<blockquote>${inner()}</blockquote>`;
    case 'codeBlock':
      return `<pre><code>${inner()}</code></pre>`;
    case 'horizontalRule':
      return '<hr>';
    case 'hardBreak':
      return '<br>';
    case 'image': {
      const src = attr(value, 'src');
      if (typeof src !== 'string') return '';
      const alt = attr(value, 'alt');
      const text = typeof alt === 'string' ? alt : '';
      // The portal page loads images from its own host only (CSP `img-src 'self' data:`): an
      // image from another site would show broken, so only its description stays.
      if (!SHOWN_IMAGE.test(src)) return escapeHtmlText(text);
      return `<img src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(text)}">`;
    }
    default:
      return inner();
  }
}

/** Sanitized HTML of a lesson document; null when it has no content. */
export function contentHtml(doc: RichText | null): string | null {
  if (doc === null || isEmptyContent(doc)) return null;
  const html = sanitizeHtml(render(doc));
  return html === '' ? null : html;
}
