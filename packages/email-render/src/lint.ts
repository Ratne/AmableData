import { acceptsEmailImage, acceptsEmailLink, attrBoolean, attrString } from './attrs';
import { containsLiquidDelimiters, isValidFilter, isValidPath } from './liquid-syntax';
import { EMAIL_DOCUMENT_REFERENCE } from './reference';
import { emailImageSources } from './resources';
import { sanitizeEmailHtml } from './sanitize';
import { EMAIL_NODES, LIQUID_NODES } from './schema';

export interface EmailDocumentIssue {
  readonly code: string;
  readonly severity: 'error' | 'warning' | 'info';
  readonly path: readonly number[];
  readonly message: string;
}

interface LintOptions {
  readonly subject?: string;
  readonly isWorkspaceAsset?: (url: string) => boolean;
}

const nodes: Readonly<Record<string, ReferenceEntry>> = EMAIL_DOCUMENT_REFERENCE.nodes;
const marks: Readonly<Record<string, ReferenceEntry>> = EMAIL_DOCUMENT_REFERENCE.marks;
type ReferenceEntry = {
  readonly editor?: false;
  readonly attributes: Readonly<Record<string, string>>;
};

const frameNodes = new Set<string>([EMAIL_NODES.header, EMAIL_NODES.footer, EMAIL_NODES.preheader]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasType(value: unknown, type: string): boolean {
  return isRecord(value) && value.type === type;
}

/** Report authoring issues in unvalidated Tiptap JSON, without saving or rendering it. */
export function lintEmailDocument(doc: unknown, options: LintOptions = {}): EmailDocumentIssue[] {
  const issues: EmailDocumentIssue[] = [];
  const add = (
    code: string,
    severity: EmailDocumentIssue['severity'],
    path: readonly number[],
    message: string,
  ) => issues.push({ code, severity, path, message });

  if (!isRecord(doc) || doc.type !== 'doc') {
    add('invalid_document', 'error', [], 'Start with a document of type doc.');
    return issues;
  }

  let hasContent = false;
  let hasFooter = false;
  function checkAttrs(
    attrs: Readonly<Record<string, unknown>>,
    entry: ReferenceEntry,
    path: readonly number[],
  ) {
    for (const attr of Object.keys(attrs)) {
      if (!Object.hasOwn(entry.attributes, attr)) {
        add('unknown_attribute', 'warning', path, `The editor ignores the attribute ${attr}.`);
      }
    }
  }

  function checkLink(href: string, path: readonly number[]) {
    if (!acceptsEmailLink(href)) {
      add('invalid_link', 'warning', path, 'Use an HTTP(S), mailto, tel or Liquid link target.');
    }
  }

  function isExternalImage(src: string): boolean {
    return !src.startsWith('data:') && options.isWorkspaceAsset?.(src) !== true;
  }

  function warnExternalImage(path: readonly number[]) {
    add('external_image', 'warning', path, 'The image may load from outside the workspace.');
  }

  function visit(
    value: unknown,
    path: readonly number[],
    parent: string | null,
    inFooter: boolean,
    /** Directly in the document, or in conditions that are: where sections can go. */
    topLevel: boolean,
  ) {
    const type = isRecord(value) ? value.type : undefined;
    if (!isRecord(value) || typeof type !== 'string' || !Object.hasOwn(nodes, type)) {
      add('unknown_node', 'error', path, 'Use a node type supported by the email editor.');
      return;
    }
    const entry = nodes[type]!;
    if (
      entry.editor === false ||
      (type === 'image' && (parent === 'paragraph' || parent === 'heading'))
    ) {
      add('unsupported_node', 'error', path, 'This node is supported by the renderer only.');
    }
    const attrs = isRecord(value.attrs) ? value.attrs : {};
    const node = { type, attrs };
    checkAttrs(attrs, entry, path);
    if (frameNodes.has(type) && path.length !== 1) {
      add(
        'nested_frame',
        'error',
        path,
        'Put the header, footer and preheader directly in the document.',
      );
    }
    if (type === EMAIL_NODES.section && !topLevel) {
      add(
        'nested_section',
        'error',
        path,
        'Put sections directly in the document or in a top-level condition.',
      );
    }
    if (type === EMAIL_NODES.footer && path.length === 1) hasFooter = true;
    const footer = inFooter || type === EMAIL_NODES.footer;
    const conditional =
      type === 'doc' || type === LIQUID_NODES.condition || type === LIQUID_NODES.branch;

    const children = Array.isArray(value.content) ? value.content : [];
    if (value.content !== undefined && !Array.isArray(value.content)) {
      add('invalid_children', 'error', path, 'Use an array for the node content.');
    }
    if (
      type === EMAIL_NODES.columns &&
      (children.length < 2 ||
        children.length > 3 ||
        !children.every((child) => hasType(child, EMAIL_NODES.column)))
    ) {
      add('invalid_columns', 'error', path, 'Use two or three emailColumn children.');
    }
    if (
      type === LIQUID_NODES.condition &&
      !children.some((child) => hasType(child, LIQUID_NODES.branch))
    ) {
      add('missing_condition_branch', 'error', path, 'Add a liquidBranch to this condition.');
    }

    if (
      type === LIQUID_NODES.condition &&
      attrs.kind === 'field' &&
      !isValidPath(attrString(node, 'field').trim())
    ) {
      add(
        'invalid_variable_path',
        'error',
        path,
        'Use a dotted Liquid variable path for the condition field.',
      );
    }

    switch (type) {
      case 'text': {
        if (typeof value.text !== 'string' || value.text === '') {
          add('empty_text', 'error', path, 'Remove the empty text node.');
        } else {
          if (!footer && value.text.trim() !== '') hasContent = true;
          if (containsLiquidDelimiters(value.text)) {
            add(
              'literal_liquid',
              'warning',
              path,
              'Liquid in a text node is shown literally. Use a Liquid node.',
            );
          }
        }
        break;
      }
      case 'image': {
        const src = attrString(node, 'src').trim();
        if (src === '' && attrBoolean(node, 'logo')) {
          // The workspace logo: nothing to check here.
        } else if (!acceptsEmailImage(src)) {
          add('invalid_image', 'warning', path, 'Use an HTTP(S) image source or a Liquid output.');
        } else {
          if (!footer) hasContent = true;
          if (isExternalImage(src)) warnExternalImage(path);
        }
        if (attrString(node, 'alt').includes('{{')) {
          add('liquid_in_image_alt', 'error', path, 'Use plain text in the image alt attribute.');
        }
        const href = attrString(node, 'href');
        if (href !== '') checkLink(href, path);
        break;
      }
      case EMAIL_NODES.button:
        if (!footer) hasContent = true;
        checkLink(attrString(node, 'href'), path);
        break;
      case LIQUID_NODES.variable: {
        if (!isValidPath(attrString(node, 'path'))) {
          add('invalid_variable_path', 'error', path, 'Use a dotted Liquid variable path.');
        } else if (!footer) hasContent = true;
        const filter = attrString(node, 'filter');
        if (filter.trim() !== '' && !isValidFilter(filter)) {
          add(
            'invalid_variable_filter',
            'warning',
            path,
            'Use a single Liquid filter with optional arguments.',
          );
        }
        break;
      }
      case LIQUID_NODES.raw: {
        const code = attrString(node, 'code').trim();
        if (!footer && code !== '') hasContent = true;
        if (emailImageSources(sanitizeEmailHtml(code)).some(isExternalImage)) {
          warnExternalImage(path);
        }
        break;
      }
    }

    if (Array.isArray(value.marks)) {
      for (const mark of value.marks) {
        if (!isRecord(mark) || typeof mark.type !== 'string' || !Object.hasOwn(marks, mark.type)) {
          add('unknown_mark', 'error', path, 'Use a mark type supported by the email editor.');
          continue;
        }
        const markEntry = marks[mark.type]!;
        const markAttrs = isRecord(mark.attrs) ? mark.attrs : {};
        checkAttrs(markAttrs, markEntry, path);
        if (mark.type === 'link')
          checkLink(attrString({ type: mark.type, attrs: markAttrs }, 'href'), path);
      }
    }
    children.forEach((child: unknown, index: number) =>
      visit(child, [...path, index], type, footer, topLevel && conditional),
    );
  }

  visit(doc, [], null, false, true);
  if (options.subject !== undefined && options.subject.trim() === '') {
    add('missing_subject', 'warning', [], 'Add a subject before sending.');
  }
  if (!hasContent) add('empty_content', 'warning', [], 'Add content to the email body.');
  if (!hasFooter)
    add('footer_added', 'info', [], 'A marketing email gets an unsubscribe footer automatically.');
  return issues;
}
