import {
  buttonColors,
  columnBox,
  columnsGap,
  columnShares,
  EMAIL_NODES,
  sectionBox,
  type EmailButtonAttrs,
} from '@amable/email-render';
import { mergeAttributes, Node } from '@tiptap/core';
import { Image } from '@tiptap/extension-image';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { useContext } from 'react';
import { EmailContext, type PickedImage } from '../email-context';
import { DEFAULT_EDITOR_LABELS, type EditorLabels } from '../labels';
import { availableWidth } from './email-target';
import { cssColor } from './text-style';

/**
 * Email building blocks. Attributes mirror `@amable/email-render`'s schema,
 * which turns them into table-based HTML; the views here are only an editing
 * approximation. Header, footer and preheader belong to the `emailFrame`
 * group, which the email document allows only at the top level.
 */

export interface EmailNodeOptions {
  readonly labels: EditorLabels;
}

function labelsOf(props: NodeViewProps): EditorLabels {
  return (props.extension.options as EmailNodeOptions).labels;
}

const number = (name: string, fallback: number) => ({
  default: fallback,
  parseHTML: (el: HTMLElement) => {
    const value = Number.parseFloat(el.getAttribute(name) ?? '');
    return Number.isFinite(value) ? value : fallback;
  },
});

const BUTTON_SIZES = {
  small: { fontSize: 14, padding: '8px 16px' },
  medium: { fontSize: 16, padding: '12px 24px' },
  large: { fontSize: 18, padding: '16px 32px' },
} as const;

function ButtonView(props: NodeViewProps) {
  const labels = labelsOf(props);
  const { theme } = useContext(EmailContext);
  const attrs = props.node.attrs as EmailButtonAttrs;
  const colors = buttonColors(attrs.backgroundColor, attrs.textColor, theme);
  return (
    <NodeViewWrapper className="amable-email-block" data-type={EMAIL_NODES.button}>
      <div
        className="amable-email-button-row"
        style={{ textAlign: attrs.align }}
        contentEditable={false}
      >
        <span
          className="amable-email-button"
          style={{
            backgroundColor: colors.background,
            color: colors.text,
            borderRadius: attrs.borderRadius ?? theme.buttonRadius,
            ...(BUTTON_SIZES[attrs.size] ?? BUTTON_SIZES.medium),
            ...(attrs.fullWidth ? { display: 'block', textAlign: 'center' } : {}),
          }}
        >
          {attrs.label || labels.button}
        </span>
      </div>
    </NodeViewWrapper>
  );
}

export const EmailButton = Node.create<EmailNodeOptions>({
  name: EMAIL_NODES.button,
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addOptions: () => ({ labels: DEFAULT_EDITOR_LABELS }),
  addAttributes: () => ({
    label: { default: 'Open' },
    href: { default: '' },
    align: { default: 'center' },
    backgroundColor: { default: null },
    textColor: { default: null },
    borderRadius: { default: null },
    size: { default: 'medium' },
    fullWidth: { default: false },
  }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.button}"]` }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-type': EMAIL_NODES.button }),
  ],
  addNodeView() {
    return ReactNodeViewRenderer(ButtonView);
  },
});

function SpacerView(props: NodeViewProps) {
  const labels = labelsOf(props);
  const height = Number(props.node.attrs['height']) || 24;
  return (
    <NodeViewWrapper className="amable-email-block" data-type={EMAIL_NODES.spacer}>
      <div className="amable-email-spacer" style={{ height }} contentEditable={false}>
        <span>
          {labels.spacer} · {height}px
        </span>
      </div>
    </NodeViewWrapper>
  );
}

export const EmailSpacer = Node.create<EmailNodeOptions>({
  name: EMAIL_NODES.spacer,
  group: 'block',
  atom: true,
  draggable: true,
  addOptions: () => ({ labels: DEFAULT_EDITOR_LABELS }),
  addAttributes: () => ({ height: { default: 24 } }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.spacer}"]` }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-type': EMAIL_NODES.spacer }),
  ],
  addNodeView() {
    return ReactNodeViewRenderer(SpacerView);
  },
});

const css = (values: Readonly<Record<string, string | undefined>>): string =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([property, value]) => `${property}:${value}`)
    .join(';');

/** A band with its own background. The inner element mirrors the content-width table of the renderer. */
export const EmailSection = Node.create({
  name: EMAIL_NODES.section,
  group: 'emailSection',
  content: 'block+',
  isolating: true,
  defining: true,
  addAttributes: () => ({
    width: { default: 'content' },
    backgroundColor: { default: null },
    textColor: { default: null },
    paddingTop: number('paddingTop', 32),
    paddingBottom: number('paddingBottom', 32),
    paddingX: number('paddingX', 32),
    borderRadius: number('borderRadius', 0),
  }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.section}"]` }],
  renderHTML: ({ node, HTMLAttributes }) => {
    const box = sectionBox({ type: node.type.name, attrs: node.attrs });
    const full = node.attrs['width'] === 'full';
    const background = cssColor(node.attrs['backgroundColor']);
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': EMAIL_NODES.section,
        class: 'amable-email-section',
        style: css({ 'background-color': full ? background : undefined }),
      }),
      [
        'div',
        {
          class: 'amable-email-section-content',
          style: css({
            padding: `${String(box.top)}px min(${String(box.side)}px, 8cqw) ${String(box.bottom)}px`,
            'background-color': full ? undefined : background,
            'border-radius': full ? undefined : `${String(box.radius)}px`,
            color: cssColor(node.attrs['textColor']),
          }),
          ...(node.attrs['textColor'] ? { 'data-own-color': '' } : {}),
        },
        0,
      ],
    ];
  },
});

export const EmailColumns = Node.create({
  name: EMAIL_NODES.columns,
  group: 'block',
  content: `${EMAIL_NODES.column}{2,3}`,
  isolating: true,
  draggable: true,
  addAttributes: () => ({
    widths: {
      default: null,
      parseHTML: (el) => {
        const widths = (el.getAttribute('data-widths') ?? '').split(',').map(Number);
        return widths.length > 1 && widths.every((width) => width > 0) ? widths : null;
      },
      renderHTML: (attrs) =>
        Array.isArray(attrs['widths']) ? { 'data-widths': attrs['widths'].join(',') } : {},
    },
    gap: number('gap', 16),
    stack: { default: false },
  }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.columns}"]` }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, {
      'data-type': EMAIL_NODES.columns,
      class: 'amable-email-columns',
      style: css({
        gap: `${String(columnsGap({ type: node.type.name, attrs: node.attrs }))}px`,
        'grid-template-columns': columnShares(node.attrs['widths'], node.childCount)
          .map((share) => `minmax(0,${share.toFixed(4)}fr)`)
          .join(' '),
      }),
    }),
    0,
  ],
});

export const EmailColumn = Node.create({
  name: EMAIL_NODES.column,
  content: 'block+',
  isolating: true,
  addAttributes: () => ({
    backgroundColor: { default: null },
    padding: number('padding', 0),
    borderRadius: number('borderRadius', 0),
  }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.column}"]` }],
  renderHTML: ({ node, HTMLAttributes }) => {
    const box = columnBox({ type: node.type.name, attrs: node.attrs });
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': EMAIL_NODES.column,
        class: 'amable-email-column',
        style: css({
          'background-color': cssColor(node.attrs['backgroundColor']),
          padding: `${String(box.padding)}px`,
          'border-radius': `${String(box.radius)}px`,
        }),
      }),
      0,
    ];
  },
});

function FrameView(props: NodeViewProps) {
  const labels = labelsOf(props);
  const isFooter = props.node.type.name === EMAIL_NODES.footer;
  const unsubscribeLabel = String(props.node.attrs['unsubscribeLabel'] ?? '');
  return (
    <NodeViewWrapper className="amable-email-frame" data-type={props.node.type.name}>
      <div className="amable-email-frame-label" contentEditable={false}>
        {isFooter ? labels.footer : labels.header}
      </div>
      <NodeViewContent className="amable-email-frame-content" />
      {isFooter ? (
        <div className="amable-email-unsubscribe" contentEditable={false}>
          <input
            aria-label={labels.unsubscribeLabel}
            value={unsubscribeLabel}
            readOnly={!props.editor.isEditable}
            onChange={(event) => props.updateAttributes({ unsubscribeLabel: event.target.value })}
          />
          <small>{labels.unsubscribeNote}</small>
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}

export const EmailHeader = Node.create<EmailNodeOptions>({
  name: EMAIL_NODES.header,
  group: 'emailFrame',
  content: 'block+',
  isolating: true,
  defining: true,
  addOptions: () => ({ labels: DEFAULT_EDITOR_LABELS }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.header}"]` }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-type': EMAIL_NODES.header }),
    0,
  ],
  addNodeView() {
    return ReactNodeViewRenderer(FrameView);
  },
});

export const EmailFooter = Node.create<EmailNodeOptions>({
  name: EMAIL_NODES.footer,
  group: 'emailFrame',
  content: 'block*',
  isolating: true,
  defining: true,
  addOptions: () => ({ labels: DEFAULT_EDITOR_LABELS }),
  addAttributes: () => ({ unsubscribeLabel: { default: 'Unsubscribe' } }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.footer}"]` }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-type': EMAIL_NODES.footer }),
    0,
  ],
  addNodeView() {
    return ReactNodeViewRenderer(FrameView);
  },
});

function PreheaderView(props: NodeViewProps) {
  const labels = labelsOf(props);
  return (
    <NodeViewWrapper
      className="amable-email-preheader"
      data-type={EMAIL_NODES.preheader}
      contentEditable={false}
    >
      <span>{labels.preheader}</span>
      <input
        value={String(props.node.attrs['text'] ?? '')}
        placeholder={labels.preheaderPlaceholder}
        readOnly={!props.editor.isEditable}
        maxLength={150}
        onChange={(event) => props.updateAttributes({ text: event.target.value })}
      />
    </NodeViewWrapper>
  );
}

export const EmailPreheader = Node.create<EmailNodeOptions>({
  name: EMAIL_NODES.preheader,
  group: 'emailFrame',
  atom: true,
  selectable: false,
  addOptions: () => ({ labels: DEFAULT_EDITOR_LABELS }),
  addAttributes: () => ({ text: { default: '' } }),
  parseHTML: () => [{ tag: `div[data-type="${EMAIL_NODES.preheader}"]` }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { 'data-type': EMAIL_NODES.preheader }),
  ],
  addNodeView() {
    return ReactNodeViewRenderer(PreheaderView);
  },
});

/** The standard image node plus a click-through link, used by the email renderer. */
export const ImageWithLink = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      href: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-href'),
        renderHTML: (attrs) => (attrs['href'] ? { 'data-href': attrs['href'] } : {}),
      },
    };
  },
});

/** Attributes of an image node for a picked file; the width keeps Outlook from using the natural size. */
export function pickedImageAttrs(image: PickedImage, available: number) {
  return {
    src: image.url,
    alt: image.alt ?? '',
    width: Math.min(image.width ?? available, available),
  };
}

function ImageView(props: NodeViewProps) {
  const labels = labelsOf(props);
  const { theme, pickImage } = useContext(EmailContext);
  const { src, alt, width, align, borderRadius, logo } = props.node.attrs as {
    src: string | null;
    alt: string | null;
    width: number | null;
    align: 'left' | 'center' | 'right';
    borderRadius: number;
    logo: boolean;
  };
  const source = (logo ? theme.logoUrl : null) ?? src;
  const choose = () => {
    void pickImage?.().then((image) => {
      const pos = props.getPos();
      if (image === null || pos === undefined) return;
      const picked = pickedImageAttrs(image, availableWidth(props.editor.state, pos, theme.width));
      props.updateAttributes({ ...picked, alt: alt || picked.alt });
    });
  };
  return (
    <NodeViewWrapper className="amable-email-image" data-type="image" data-align={align}>
      {source ? (
        <img
          src={source}
          alt={alt ?? ''}
          style={{ width: width ?? (logo ? theme.logoWidth : undefined), borderRadius }}
        />
      ) : (
        <button
          type="button"
          className="amable-email-image-empty"
          contentEditable={false}
          disabled={pickImage === null || !props.editor.isEditable}
          onClick={choose}
        >
          {pickImage === null ? labels.image : labels.imageChoose}
        </button>
      )}
    </NodeViewWrapper>
  );
}

/** Images in emails: placed, sized and rounded as the renderer does, with room for the brand logo. */
export const EmailImage = ImageWithLink.extend<EmailNodeOptions>({
  addOptions() {
    return { ...this.parent?.(), labels: DEFAULT_EDITOR_LABELS };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      align: { default: 'center' },
      borderRadius: number('borderRadius', 0),
      logo: { default: false },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
});
