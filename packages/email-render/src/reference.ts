import type { ConditionOperator, TiptapDocument, TiptapMark, TiptapNode } from './schema';

interface ReferenceEntry {
  readonly purpose: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly content: string;
  readonly position: string;
  readonly example: TiptapDocument;
  readonly editor?: false;
}

const doc = (...content: TiptapNode[]): TiptapDocument => ({ type: 'doc', content });
const text = (value: string): TiptapNode => ({ type: 'text', text: value });
const paragraph = (...content: TiptapNode[]): TiptapNode => ({ type: 'paragraph', content });
const item: TiptapNode = { type: 'listItem', content: [paragraph(text('Faster search'))] };
const task: TiptapNode = {
  type: 'taskItem',
  attrs: { checked: true },
  content: [paragraph(text('Review the draft'))],
};
const image: TiptapNode = {
  type: 'image',
  attrs: { src: 'https://example.com/logo.png', alt: 'Logo', width: 120 },
};
const column: TiptapNode = { type: 'emailColumn', content: [paragraph(text('Left column'))] };
const branch: TiptapNode = {
  type: 'liquidBranch',
  attrs: { branch: 'then' },
  content: [paragraph(text('Thanks for being a VIP.'))],
};
const empty = {};
const leaf = '';
const block = 'Block position, including the document body.';
const inline = 'Inside a paragraph or heading.';
const frame = 'Direct child of the document only.';
const color = 'Hex, RGB(A), or a brand color by name: primary, soft, button.';

function mark(
  type: string,
  purpose: string,
  attributes: ReferenceEntry['attributes'] = empty,
  exampleAttributes?: TiptapMark['attrs'],
): ReferenceEntry {
  const format: TiptapMark = exampleAttributes ? { type, attrs: exampleAttributes } : { type };
  return {
    purpose,
    attributes,
    content: leaf,
    position: 'A mark on an inline text node.',
    example: doc(paragraph({ ...text('Read this'), marks: [format] })),
  };
}

/** Authoring reference for the stored email JSON used by the web editor and renderer. */
export const EMAIL_DOCUMENT_REFERENCE = {
  nodes: {
    doc: {
      purpose: 'Root of every email document.',
      attributes: {
        theme:
          'Style of this email over the workspace brand: primary_color, soft_color, button_color, button_text_color, button_radius, page_color, text_color, font (system, arial, verdana, trebuchet, georgia, times), logo_url, logo_width.',
      },
      content: '(block | emailFrame | emailSection)+',
      position: 'Root only.',
      example: doc(paragraph(text('Autumn news'))),
    },
    paragraph: {
      purpose: 'A paragraph of inline content.',
      attributes: { textAlign: 'left, center, right or justify (unset by default).' },
      content: 'inline*',
      position: block,
      example: doc(paragraph(text('Autumn news'))),
    },
    heading: {
      purpose: 'A section heading.',
      attributes: {
        level: 'Use levels 1–3 as in the toolbar. Editor schema allows 1–6, email renders 1–4.',
        textAlign: 'left, center, right or justify (unset by default).',
      },
      content: 'inline*',
      position: block,
      example: doc({
        type: 'heading',
        attrs: { level: 1, textAlign: 'center' },
        content: [text('Autumn news')],
      }),
    },
    bulletList: {
      purpose: 'An unordered list.',
      attributes: empty,
      content: 'listItem+',
      position: block,
      example: doc({ type: 'bulletList', content: [item] }),
    },
    orderedList: {
      purpose: 'A numbered list.',
      attributes: { start: 'First item number, defaults to 1.', type: 'Editor only.' },
      content: 'listItem+',
      position: block,
      example: doc({ type: 'orderedList', attrs: { start: 2 }, content: [item] }),
    },
    listItem: {
      purpose: 'An item in a bulleted or numbered list.',
      attributes: empty,
      content: 'paragraph block*',
      position: 'Inside bulletList or orderedList.',
      example: doc({ type: 'bulletList', content: [item] }),
    },
    taskList: {
      purpose: 'A checklist.',
      attributes: empty,
      content: 'taskItem+',
      position: block,
      example: doc({ type: 'taskList', content: [task] }),
    },
    taskItem: {
      purpose: 'An item in a checklist.',
      attributes: { checked: 'Boolean, defaults to false.' },
      content: 'paragraph block*',
      position: 'Inside taskList.',
      example: doc({ type: 'taskList', content: [task] }),
    },
    blockquote: {
      purpose: 'A quoted section.',
      attributes: empty,
      content: 'block+',
      position: block,
      example: doc({ type: 'blockquote', content: [paragraph(text('Quoted text'))] }),
    },
    horizontalRule: {
      purpose: 'A horizontal divider.',
      attributes: empty,
      content: leaf,
      position: block,
      example: doc({ type: 'horizontalRule' }),
    },
    image: {
      purpose: 'A block image, optionally linked.',
      attributes: {
        src: 'Public HTTPS URL or Liquid output resolving to a URL.',
        alt: 'Plain alternative text. Do not include Liquid delimiters.',
        width: 'Width in pixels, capped at the email content width.',
        height: 'Editor only.',
        title: 'Editor only.',
        href: 'Optional click-through URL. Supports Liquid output.',
        align: 'left, center or right, defaults to center.',
        borderRadius: 'Pixels, defaults to 0.',
        logo: 'Boolean. Show the workspace logo, or src when there is none.',
      },
      content: leaf,
      position: block,
      example: doc(image),
    },
    text: {
      purpose: 'Non-empty literal text. Formatting goes in marks.',
      attributes: empty,
      content: leaf,
      position: inline,
      example: doc(paragraph(text('Autumn news'))),
    },
    hardBreak: {
      purpose: 'A line break inside a block of text.',
      attributes: empty,
      content: leaf,
      position: inline,
      example: doc(paragraph(text('First line'), { type: 'hardBreak' }, text('Second line'))),
    },
    emailButton: {
      purpose: 'A call-to-action link styled as a button.',
      attributes: {
        label: 'Plain text, defaults to Open.',
        href: 'Destination URL. Supports Liquid output.',
        align: 'left, center or right, defaults to center.',
        backgroundColor: color + ' Defaults to the brand button color.',
        textColor: color + ' Defaults to the brand button text color.',
        borderRadius: 'Pixels, defaults to the brand radius.',
        size: 'small, medium or large, defaults to medium.',
        fullWidth: 'Boolean, defaults to false.',
      },
      content: leaf,
      position: block,
      example: doc({
        type: 'emailButton',
        attrs: { label: 'Open the app', href: 'https://example.com/app' },
      }),
    },
    emailSpacer: {
      purpose: 'Vertical spacing between blocks.',
      attributes: { height: 'Pixels, defaults to 24 and renders between 4 and 160.' },
      content: leaf,
      position: block,
      example: doc({ type: 'emailSpacer', attrs: { height: 16 } }),
    },
    emailSection: {
      purpose: 'A band with its own background, text color and padding.',
      attributes: {
        width: 'content (default) or full, where the background spans the window.',
        backgroundColor: color,
        textColor: color + ' Applies to text and links inside.',
        paddingTop: 'Pixels, defaults to 32.',
        paddingBottom: 'Pixels, defaults to 32.',
        paddingX: 'Pixels on each side, defaults to 32.',
        borderRadius: 'Pixels, content width only, defaults to 0.',
      },
      content: 'block+',
      position: 'Direct child of the document, or of a liquidBranch at the top level.',
      example: doc({
        type: 'emailSection',
        attrs: { width: 'full', backgroundColor: '#12484f', textColor: '#ffffff' },
        content: [paragraph(text('Winter courses'))],
      }),
    },
    emailColumns: {
      purpose: 'Two or three columns.',
      attributes: {
        widths: 'Relative widths, one number per column, e.g. [1, 2]. Equal by default.',
        gap: 'Pixels between columns, defaults to 16.',
        stack: 'Boolean, defaults to false. Use true to put columns one below the other on phones.',
      },
      content: 'emailColumn{2,3}',
      position: block,
      example: doc({
        type: 'emailColumns',
        attrs: { stack: true },
        content: [column, { type: 'emailColumn', content: [paragraph(text('Right column'))] }],
      }),
    },
    emailColumn: {
      purpose: 'The contents of one column.',
      attributes: {
        backgroundColor: color,
        padding: 'Pixels, defaults to 0.',
        borderRadius: 'Pixels, defaults to 0.',
      },
      content: 'block+',
      position: 'Inside emailColumns.',
      example: doc({ type: 'emailColumns', content: [column, column] }),
    },
    emailHeader: {
      purpose: 'A header section, typically containing the logo.',
      attributes: empty,
      content: 'block+',
      position: frame + ' Use at most one, near the top.',
      example: doc({ type: 'emailHeader', content: [image] }),
    },
    emailFooter: {
      purpose: 'The footer with an unsubscribe link and the configured sender address.',
      attributes: { unsubscribeLabel: 'Plain link label, defaults to Unsubscribe.' },
      content: 'block*',
      position: frame + ' Use one as the last child.',
      example: doc({
        type: 'emailFooter',
        attrs: { unsubscribeLabel: 'Unsubscribe from these emails' },
      }),
    },
    emailPreheader: {
      purpose: 'Hidden inbox preview text.',
      attributes: {
        text: 'Preview text, up to 150 characters in the editor. Supports Liquid output.',
      },
      content: leaf,
      position: frame + ' Use at most one as the first child.',
      example: doc({
        type: 'emailPreheader',
        attrs: { text: 'News for {{ contact.first_name }}' },
      }),
    },
    liquidVariable: {
      purpose: 'Insert a recipient or workspace value inline.',
      attributes: {
        path: 'Dotted path such as contact.first_name, or now for a date filter.',
        fallback: 'Optional default when the value is empty.',
        label: 'Optional editor caption.',
        filter: 'One optional Liquid filter, e.g. upcase or date: "%d/%m/%Y".',
      },
      content: leaf,
      position: inline,
      example: doc(
        paragraph(text('Hi '), {
          type: 'liquidVariable',
          attrs: { path: 'contact.first_name', fallback: 'there' },
        }),
      ),
    },
    liquidCondition: {
      purpose: 'Show different blocks depending on the recipient context.',
      attributes: {
        kind: 'tag, field or expression, defaults to tag.',
        tag: 'Tag name for kind tag.',
        field: 'Dotted path for kind field.',
        operator: 'Field comparison, defaults to equals.',
        value: 'Value to compare for operators that take a value.',
        expression: 'Liquid condition without delimiters for kind expression.',
        negate: 'Boolean, wraps the condition in unless when true.',
      },
      content: 'liquidBranch{1,2}',
      position: block,
      example: doc({
        type: 'liquidCondition',
        attrs: { kind: 'tag', tag: 'VIP' },
        content: [branch],
      }),
    },
    liquidBranch: {
      purpose: 'Blocks to show when a condition matches or falls through.',
      attributes: { branch: 'then or else, defaults to then. Put then first and else second.' },
      content: '(block | emailSection)+',
      position: 'Inside liquidCondition.',
      example: doc({
        type: 'liquidCondition',
        attrs: { kind: 'tag', tag: 'VIP' },
        content: [
          branch,
          {
            type: 'liquidBranch',
            attrs: { branch: 'else' },
            content: [paragraph(text('Discover VIP benefits.'))],
          },
        ],
      }),
    },
    liquidRaw: {
      purpose: 'An advanced block of Liquid and email HTML.',
      attributes: { code: 'Liquid source. HTML output is sanitized after rendering.' },
      content: leaf,
      position: block,
      example: doc({
        type: 'liquidRaw',
        attrs: { code: '{% if order.total > 100 %}<p>Free shipping</p>{% endif %}' },
      }),
    },
    codeBlock: {
      purpose: 'Legacy preformatted text supported by the renderer.',
      attributes: empty,
      content: 'text*',
      position: block,
      editor: false,
      example: doc({ type: 'codeBlock', content: [text('Sample code')] }),
    },
    inlineImage: {
      purpose: 'Legacy image inside a paragraph. Use the block image for editable content.',
      attributes: {
        src: 'Public HTTPS URL or Liquid output resolving to a URL.',
        alt: 'Plain alternative text.',
        width: 'Width in pixels, capped at the email content width.',
        href: 'Optional click-through URL.',
      },
      content: leaf,
      position: inline,
      editor: false,
      example: doc(paragraph(image)),
    },
  } satisfies Record<string, ReferenceEntry>,
  marks: {
    bold: mark('bold', 'Strong emphasis.'),
    italic: mark('italic', 'Emphasis.'),
    underline: mark('underline', 'Underlined text.'),
    strike: mark('strike', 'Struck-out text.'),
    code: mark('code', 'Inline code.'),
    superscript: mark('superscript', 'Raised text.'),
    subscript: mark('subscript', 'Lowered text.'),
    highlight: mark(
      'highlight',
      'Highlighted text.',
      { color: 'Hex or RGB(A), defaults to #fef08a.' },
      { color: '#fef08a' },
    ),
    link: mark(
      'link',
      'Clickable text.',
      {
        href: 'HTTP(S), mailto or tel URL, or Liquid output resolving to a supported URL.',
        target: 'Editor only.',
        rel: 'Editor only.',
        class: 'Editor only.',
        title: 'Editor only.',
      },
      { href: 'https://example.com/blog' },
    ),
    textStyle: mark(
      'textStyle',
      'Text color and size.',
      { color, fontSize: 'Pixels between 10 and 72, e.g. 18px.' },
      { color: '#2563eb' },
    ),
  } satisfies Record<string, ReferenceEntry>,
  conditionOperators: {
    equals: 'Equals the value.',
    not_equals: 'Does not equal the value.',
    contains: 'Contains the value.',
    greater_than: 'Greater than the value.',
    less_than: 'Less than the value.',
    is_blank: 'Is empty. Omit value.',
    is_present: 'Has a value. Omit value.',
  } satisfies Record<ConditionOperator, string>,
};
