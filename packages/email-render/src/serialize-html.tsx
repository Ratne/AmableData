import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Row,
  Section,
  Text,
} from '@react-email/components';
import type { CSSProperties, ReactNode } from 'react';
import { Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  acceptsEmailImage,
  acceptsEmailLink,
  attrBoolean,
  attrEnum,
  attrNullableString,
  attrNumber,
  attrString,
  clamp,
  safeColor,
} from './attrs';
import {
  columnBox,
  columnsGap,
  columnShares,
  emailColumnNodes,
  isPlainColumns,
  sectionBox,
} from './layout';
import { conditionCloseTag, conditionOpenTag, variableExpression } from './liquid-syntax';
import {
  CONDITION_OPERATORS,
  EMAIL_NODES,
  LIQUID_NODES,
  type LiquidConditionAttrs,
  type TiptapMark,
  type TiptapNode,
} from './schema';
import { buttonColors, themeColor, type EmailTheme } from './theme';
import { LiquidTokens } from './tokens';

export interface HtmlSerializeInput {
  readonly blocks: readonly TiptapNode[];
  readonly preheader: string;
  readonly theme: EmailTheme;
  readonly lang: string;
  readonly unsubscribeLabel: string;
  readonly footerAddress: string | null;
}

interface Ctx {
  readonly tokens: LiquidTokens;
  readonly theme: EmailTheme;
  /** Pixels available to the block being rendered; Outlook needs them on images. */
  readonly width: number;
  readonly unsubscribeLabel: string;
  readonly footerAddress: string | null;
  /** Last block of a section or column: its space below would add to the padding. */
  readonly last?: TiptapNode | undefined;
}

/** Space below a block, unless it closes a section or column. */
function below(node: TiptapNode, ctx: Ctx, pixels = 16): string {
  return ctx.last === node ? '0' : `${String(pixels)}px`;
}

const TEXT_ALIGNS = ['left', 'center', 'right', 'justify'] as const;

function textAlign(node: TiptapNode): CSSProperties['textAlign'] | undefined {
  const value = node.attrs?.['textAlign'];
  return typeof value === 'string' && (TEXT_ALIGNS as readonly string[]).includes(value)
    ? (value as CSSProperties['textAlign'])
    : undefined;
}

/** Link targets: literal http(s)/mailto/tel, or Liquid output resolved per recipient and re-checked by the sanitizer. */
function safeHref(value: string | null, ctx: Ctx): string | undefined {
  if (value === null || !acceptsEmailLink(value)) return undefined;
  const trimmed = value.trim();
  return trimmed.includes('{{') ? ctx.tokens.mixed(trimmed) : trimmed;
}

function safeImageSrc(value: string | null, ctx: Ctx): string | undefined {
  if (value === null || !acceptsEmailImage(value)) return undefined;
  const trimmed = value.trim();
  return trimmed.includes('{{') ? ctx.tokens.mixed(trimmed) : trimmed;
}

/** `fontSize` of a textStyle mark, stored in Tiptap's `18px` form. */
function fontSize(mark: TiptapMark): number | undefined {
  const size = attrNumber(mark, 'fontSize', 0);
  return size > 0 ? clamp(Math.round(size), 10, 72) : undefined;
}

function applyMark(mark: TiptapMark, child: ReactNode, ctx: Ctx, key: number): ReactNode {
  switch (mark.type) {
    case 'bold':
      return <strong key={key}>{child}</strong>;
    case 'italic':
      return <em key={key}>{child}</em>;
    case 'underline':
      return <u key={key}>{child}</u>;
    case 'strike':
      return <s key={key}>{child}</s>;
    case 'superscript':
      return <sup key={key}>{child}</sup>;
    case 'subscript':
      return <sub key={key}>{child}</sub>;
    case 'code':
      return (
        <code
          key={key}
          style={{
            fontFamily: 'SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: '0.9em',
            backgroundColor: '#f4f4f5',
            padding: '1px 4px',
            borderRadius: 4,
          }}
        >
          {child}
        </code>
      );
    case 'highlight':
      return (
        <mark
          key={key}
          style={{
            backgroundColor: safeColor(attrNullableString(mark, 'color'), '#fef08a'),
            color: 'inherit',
          }}
        >
          {child}
        </mark>
      );
    case 'textStyle': {
      const color = attrNullableString(mark, 'color');
      const size = fontSize(mark);
      return color || size !== undefined ? (
        <span
          key={key}
          style={{
            color: color ? themeColor(color, ctx.theme, ctx.theme.textColor) : undefined,
            fontSize: size,
            lineHeight: size === undefined ? undefined : `${String(Math.round(size * 1.4))}px`,
          }}
        >
          {child}
        </span>
      ) : (
        <Fragment key={key}>{child}</Fragment>
      );
    }
    case 'link': {
      const href = safeHref(attrNullableString(mark, 'href'), ctx);
      if (href === undefined) return <Fragment key={key}>{child}</Fragment>;
      return (
        <Link
          key={key}
          href={href}
          target="_blank"
          style={{ color: ctx.theme.linkColor, textDecoration: 'underline' }}
        >
          {child}
        </Link>
      );
    }
    default:
      return <Fragment key={key}>{child}</Fragment>;
  }
}

function renderInline(nodes: readonly TiptapNode[] | undefined, ctx: Ctx): ReactNode[] {
  if (!nodes) return [];
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text': {
        let out: ReactNode = ctx.tokens.text(node.text ?? '');
        // Link outermost so the whole styled run is clickable.
        const marks = [...(node.marks ?? [])].sort(
          (a, b) => (a.type === 'link' ? 1 : 0) - (b.type === 'link' ? 1 : 0),
        );
        marks.forEach((mark, markIndex) => {
          out = applyMark(mark, out, ctx, markIndex);
        });
        return <Fragment key={index}>{out}</Fragment>;
      }
      case 'hardBreak':
        return <br key={index} />;
      case LIQUID_NODES.variable: {
        const expression = variableExpression({
          path: attrString(node, 'path'),
          fallback: attrNullableString(node, 'fallback'),
          filter: attrNullableString(node, 'filter'),
        });
        return (
          <Fragment key={index}>{expression === null ? '' : ctx.tokens.raw(expression)}</Fragment>
        );
      }
      case 'image':
        return <Fragment key={index}>{renderImage(node, ctx)}</Fragment>;
      default:
        return <Fragment key={index}>{renderInline(node.content, ctx)}</Fragment>;
    }
  });
}

function paragraphStyle(node: TiptapNode, ctx: Ctx): CSSProperties {
  return {
    margin: `0 0 ${below(node, ctx)}`,
    fontSize: 16,
    lineHeight: '26px',
    color: ctx.theme.textColor,
    textAlign: textAlign(node),
  };
}

const HEADING_SIZES: Record<number, { fontSize: number; lineHeight: string }> = {
  1: { fontSize: 30, lineHeight: '38px' },
  2: { fontSize: 24, lineHeight: '32px' },
  3: { fontSize: 20, lineHeight: '28px' },
  4: { fontSize: 17, lineHeight: '26px' },
};

const IMAGE_MARGINS = { left: '0 auto 0 0', center: '0 auto', right: '0 0 0 auto' } as const;

const BUTTON_SIZES = {
  small: { fontSize: 14, padding: '8px 16px' },
  medium: { fontSize: 16, padding: '12px 24px' },
  large: { fontSize: 18, padding: '16px 32px' },
} as const;

function renderImage(node: TiptapNode, ctx: Ctx): ReactNode {
  const logo = attrBoolean(node, 'logo');
  const src = safeImageSrc(
    (logo ? ctx.theme.logoUrl : null) ?? attrNullableString(node, 'src'),
    ctx,
  );
  if (src === undefined) return null;
  const width = attrNumber(node, 'width', logo ? ctx.theme.logoWidth : 0);
  const radius = clamp(Math.round(attrNumber(node, 'borderRadius', 0)), 0, 300);
  const img = (
    <Img
      src={src}
      alt={attrString(node, 'alt')}
      width={width > 0 ? Math.min(width, ctx.width) : undefined}
      style={{
        display: 'block',
        maxWidth: '100%',
        height: 'auto',
        border: 0,
        margin: IMAGE_MARGINS[attrEnum(node, 'align', ['left', 'center', 'right'], 'center')],
        borderRadius: radius === 0 ? undefined : radius,
      }}
    />
  );
  const href = safeHref(attrNullableString(node, 'href'), ctx);
  return href === undefined ? (
    img
  ) : (
    <Link href={href} target="_blank">
      {img}
    </Link>
  );
}

function renderList(node: TiptapNode, ctx: Ctx, ordered: boolean, task: boolean): ReactNode {
  const style: CSSProperties = {
    margin: `0 0 ${below(node, ctx)}`,
    paddingLeft: task ? 0 : 24,
    listStyleType: task ? 'none' : undefined,
    color: ctx.theme.textColor,
  };
  const items = (node.content ?? []).map((item, index) => {
    const prefix = task ? (attrBoolean(item, 'checked') ? '☑ ' : '☐ ') : null;
    return (
      <li key={index} style={{ margin: '0 0 4px', fontSize: 16, lineHeight: '26px' }}>
        {prefix}
        {(item.content ?? []).map((child, childIndex) =>
          child.type === 'paragraph' ? (
            <Fragment key={childIndex}>{renderInline(child.content, ctx)}</Fragment>
          ) : (
            <Fragment key={childIndex}>{renderBlock(child, ctx)}</Fragment>
          ),
        )}
      </li>
    );
  });
  return ordered ? (
    <ol style={style} start={attrNumber(node, 'start', 1)}>
      {items}
    </ol>
  ) : (
    <ul style={style}>{items}</ul>
  );
}

function conditionAttrs(node: TiptapNode): LiquidConditionAttrs {
  return {
    kind: attrEnum(node, 'kind', ['tag', 'field', 'expression'] as const, 'tag'),
    tag: attrNullableString(node, 'tag'),
    field: attrNullableString(node, 'field'),
    operator: attrEnum(node, 'operator', CONDITION_OPERATORS, 'equals'),
    value: attrNullableString(node, 'value'),
    expression: attrNullableString(node, 'expression'),
    negate: attrBoolean(node, 'negate'),
  };
}

function renderBlocks(nodes: readonly TiptapNode[] | undefined, ctx: Ctx): ReactNode[] {
  return (nodes ?? []).map((node, index) => (
    <Fragment key={index}>{renderBlock(node, ctx)}</Fragment>
  ));
}

function renderFooter(node: TiptapNode, ctx: Ctx): ReactNode {
  const small: CSSProperties = {
    margin: '0 0 8px',
    fontSize: 12,
    lineHeight: '18px',
    color: ctx.theme.mutedTextColor,
    textAlign: 'center',
  };
  const label = attrString(node, 'unsubscribeLabel') || ctx.unsubscribeLabel;
  return (
    <Section
      style={{ borderTop: `1px solid ${ctx.theme.borderColor}`, marginTop: 24, paddingTop: 16 }}
    >
      {(node.content ?? []).map((child, index) =>
        child.type === 'paragraph' ? (
          <Text key={index} style={{ ...small, textAlign: textAlign(child) ?? 'center' }}>
            {renderInline(child.content, ctx)}
          </Text>
        ) : (
          <Fragment key={index}>{renderBlock(child, ctx)}</Fragment>
        ),
      )}
      {ctx.footerAddress ? <Text style={small}>{ctx.tokens.text(ctx.footerAddress)}</Text> : null}
      <Text style={small}>
        <Link
          href={ctx.tokens.raw('{{ unsubscribe_url }}')}
          target="_blank"
          style={{ color: ctx.theme.mutedTextColor, textDecoration: 'underline' }}
        >
          {ctx.tokens.text(label)}
        </Link>
      </Text>
    </Section>
  );
}

function renderBlock(node: TiptapNode, ctx: Ctx): ReactNode {
  switch (node.type) {
    case 'paragraph': {
      const inline = renderInline(node.content, ctx);
      return <Text style={paragraphStyle(node, ctx)}>{inline.length > 0 ? inline : ' '}</Text>;
    }
    case 'heading': {
      const level = clamp(Math.round(attrNumber(node, 'level', 2)), 1, 4);
      const size = HEADING_SIZES[level] ?? { fontSize: 20, lineHeight: '28px' };
      return (
        <Heading
          as={`h${String(level)}` as 'h1' | 'h2' | 'h3' | 'h4'}
          style={{
            margin: '0 0 12px',
            fontWeight: 600,
            color: ctx.theme.textColor,
            textAlign: textAlign(node),
            ...size,
          }}
        >
          {renderInline(node.content, ctx)}
        </Heading>
      );
    }
    case 'bulletList':
      return renderList(node, ctx, false, false);
    case 'orderedList':
      return renderList(node, ctx, true, false);
    case 'taskList':
      return renderList(node, ctx, false, true);
    case 'blockquote':
      return (
        <div
          style={{
            borderLeft: `3px solid ${ctx.theme.borderColor}`,
            paddingLeft: 16,
            margin: '0 0 16px',
            color: ctx.theme.mutedTextColor,
          }}
        >
          {renderBlocks(node.content, ctx)}
        </div>
      );
    case 'codeBlock':
      return (
        <pre
          style={{
            margin: '0 0 16px',
            padding: 12,
            backgroundColor: '#f4f4f5',
            borderRadius: 6,
            fontFamily: 'SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 13,
            lineHeight: '20px',
            whiteSpace: 'pre-wrap',
            color: ctx.theme.textColor,
          }}
        >
          {ctx.tokens.text((node.content ?? []).map((child) => child.text ?? '').join(''))}
        </pre>
      );
    case 'horizontalRule':
      return (
        <Hr
          style={{
            border: 'none',
            borderTop: `1px solid ${ctx.theme.borderColor}`,
            margin: '24px 0',
          }}
        />
      );
    case 'image': {
      const image = renderImage(node, ctx);
      // Outlook ignores the margins of the image: it needs the alignment on the cell.
      const align = attrEnum(node, 'align', ['left', 'center', 'right'], 'center');
      if (align === 'center')
        return <Section style={{ margin: `0 0 ${below(node, ctx)}` }}>{image}</Section>;
      return (
        <table {...layoutTable} style={{ width: '100%', margin: `0 0 ${below(node, ctx)}` }}>
          <tbody>
            <tr>
              <td align={align}>{image}</td>
            </tr>
          </tbody>
        </table>
      );
    }
    case EMAIL_NODES.button: {
      const href = safeHref(attrNullableString(node, 'href'), ctx);
      const align = attrEnum(node, 'align', ['left', 'center', 'right'] as const, 'center');
      const label = ctx.tokens.text(attrString(node, 'label', 'Open'));
      const colors = buttonColors(
        attrNullableString(node, 'backgroundColor'),
        attrNullableString(node, 'textColor'),
        ctx.theme,
      );
      const size = BUTTON_SIZES[attrEnum(node, 'size', ['small', 'medium', 'large'], 'medium')];
      const fullWidth = attrBoolean(node, 'fullWidth');
      return (
        <Section style={{ margin: `8px 0 ${below(node, ctx, 24)}`, textAlign: align }}>
          <Button
            href={href ?? '#'}
            target="_blank"
            style={{
              backgroundColor: colors.background,
              color: colors.text,
              borderRadius: clamp(
                Math.round(attrNumber(node, 'borderRadius', ctx.theme.buttonRadius)),
                0,
                60,
              ),
              fontSize: size.fontSize,
              fontWeight: 600,
              lineHeight: '20px',
              padding: size.padding,
              textDecoration: 'none',
              display: fullWidth ? 'block' : 'inline-block',
              textAlign: fullWidth ? 'center' : undefined,
            }}
          >
            {label}
          </Button>
        </Section>
      );
    }
    case EMAIL_NODES.spacer: {
      const height = clamp(Math.round(attrNumber(node, 'height', 24)), 4, 160);
      return (
        <Section>
          <Row>
            <Column style={{ height, lineHeight: `${String(height)}px`, fontSize: 1 }}>
              &nbsp;
            </Column>
          </Row>
        </Section>
      );
    }
    case EMAIL_NODES.section:
      return renderSection(node, ctx, ctx.width);
    case EMAIL_NODES.columns: {
      if (!isPlainColumns(node)) return renderColumns(node, ctx);
      const columns = emailColumnNodes(node);
      const width = `${String(Math.floor(100 / Math.max(1, columns.length)))}%`;
      return (
        <Section style={{ margin: '0 0 16px' }}>
          <Row>
            {columns.map((column, index) => (
              <Column
                key={index}
                width={width}
                style={{
                  width,
                  verticalAlign: 'top',
                  paddingLeft: index === 0 ? 0 : 8,
                  paddingRight: index === columns.length - 1 ? 0 : 8,
                }}
              >
                {renderBlocks(column.content, ctx)}
              </Column>
            ))}
          </Row>
        </Section>
      );
    }
    case EMAIL_NODES.header:
      return (
        <Section
          style={{
            borderBottom: `1px solid ${ctx.theme.borderColor}`,
            marginBottom: 24,
            paddingBottom: 8,
          }}
        >
          {renderBlocks(node.content, ctx)}
        </Section>
      );
    case EMAIL_NODES.footer:
      return renderFooter(node, ctx);
    case EMAIL_NODES.preheader:
      return null;
    case LIQUID_NODES.condition: {
      const attrs = conditionAttrs(node);
      const open = conditionOpenTag(attrs);
      const branches = node.content ?? [];
      const thenBranch = branches.find((branch) => attrString(branch, 'branch') !== 'else');
      const elseBranch = branches.find((branch) => attrString(branch, 'branch') === 'else');
      // An unusable condition keeps the main content and drops the alternative, so nothing silently disappears.
      if (open === null) return renderBlocks(thenBranch?.content, ctx);
      return (
        <>
          {ctx.tokens.raw(open)}
          {renderBlocks(thenBranch?.content, ctx)}
          {elseBranch && (elseBranch.content?.length ?? 0) > 0 ? (
            <>
              {ctx.tokens.raw('{% else %}')}
              {renderBlocks(elseBranch.content, ctx)}
            </>
          ) : null}
          {ctx.tokens.raw(conditionCloseTag(attrs))}
        </>
      );
    }
    case LIQUID_NODES.branch:
      return renderBlocks(node.content, ctx);
    case LIQUID_NODES.raw:
      return ctx.tokens.raw(attrString(node, 'code'));
    default:
      return node.content ? renderBlocks(node.content, ctx) : null;
  }
}

/** A table the mail client cannot restyle: no spacing, full width of its cell. */
const layoutTable = {
  role: 'presentation',
  width: '100%',
  border: 0,
  cellPadding: 0,
  cellSpacing: 0,
} as const;

/**
 * A band with its own background and text color. The padding sits on the cell
 * because Outlook ignores it on tables; `width` is the content width in pixels.
 */
function renderSection(node: TiptapNode, ctx: Ctx, width: number): ReactNode {
  const box = sectionBox(node);
  const full = attrEnum(node, 'width', ['content', 'full'], 'content') === 'full';
  const background = themeColor(attrNullableString(node, 'backgroundColor'), ctx.theme, undefined);
  const text = themeColor(attrNullableString(node, 'textColor'), ctx.theme, undefined);
  // A text color is chosen against the background: links and small print must stay readable on it too.
  const theme =
    text === undefined
      ? ctx.theme
      : { ...ctx.theme, textColor: text, mutedTextColor: text, linkColor: text };
  return (
    <table
      {...layoutTable}
      style={{ width: '100%', backgroundColor: full ? background : undefined }}
    >
      <tbody>
        <tr>
          <td align="center">
            <table {...layoutTable} width={width} style={{ width: '100%', maxWidth: width }}>
              <tbody>
                <tr>
                  <td
                    align="left"
                    className={box.side > 20 ? SIDE_CLASS : undefined}
                    style={{
                      padding: `${String(box.top)}px ${String(box.side)}px ${String(box.bottom)}px`,
                      backgroundColor: full ? undefined : background,
                      borderRadius: full || box.radius === 0 ? undefined : box.radius,
                      color: theme.textColor,
                      fontFamily: theme.fontFamily,
                    }}
                  >
                    {renderBlocks(node.content, {
                      ...ctx,
                      theme,
                      width: width - box.side * 2,
                      last: node.content?.at(-1),
                    })}
                  </td>
                </tr>
              </tbody>
            </table>
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** Columns as cells of one row, so cards of different length keep the same height, with cells as gaps. */
function renderColumns(node: TiptapNode, ctx: Ctx): ReactNode {
  const columns = emailColumnNodes(node);
  const stack = attrBoolean(node, 'stack');
  const gap = columnsGap(node);
  const room = ctx.width - gap * (columns.length - 1);
  const shares = columnShares(node.attrs?.['widths'], columns.length);
  return (
    <table {...layoutTable} style={{ width: '100%', margin: `0 0 ${below(node, ctx)}` }}>
      <tbody>
        <tr>
          {columns.map((column, index) => {
            const box = columnBox(column);
            const width = Math.floor(room * (shares[index] ?? 0));
            return (
              <Fragment key={index}>
                {index > 0 && gap > 0 ? (
                  <td
                    className={stack ? GAP_CLASS : undefined}
                    width={gap}
                    style={{
                      width: gap,
                      height: gap,
                      fontSize: 1,
                      lineHeight: `${String(gap)}px`,
                    }}
                  >
                    &nbsp;
                  </td>
                ) : null}
                <td
                  className={stack ? COLUMN_CLASS : undefined}
                  width={width}
                  valign="top"
                  style={{
                    width: `${String(Math.floor((width / ctx.width) * 1000) / 10)}%`,
                    verticalAlign: 'top',
                    padding: box.padding === 0 ? undefined : box.padding,
                    backgroundColor: themeColor(
                      attrNullableString(column, 'backgroundColor'),
                      ctx.theme,
                      undefined,
                    ),
                    borderRadius: box.radius === 0 ? undefined : box.radius,
                  }}
                >
                  {renderBlocks(column.content, {
                    ...ctx,
                    width: width - box.padding * 2,
                    last: column.content?.at(-1),
                  })}
                </td>
              </Fragment>
            );
          })}
        </tr>
      </tbody>
    </table>
  );
}

function hasSection(node: TiptapNode): boolean {
  if (node.type === EMAIL_NODES.section) return true;
  return (
    (node.type === LIQUID_NODES.condition || node.type === LIQUID_NODES.branch) &&
    (node.content ?? []).some(hasSection)
  );
}

function isBlank(node: TiptapNode): boolean {
  return node.type === 'paragraph' && (node.content ?? []).length === 0;
}

/**
 * Top level of a document with sections: sections span the body, the blocks
 * between them share content-width boxes. Conditions around sections are
 * opened here, between the tables, so the bands inside still span the body.
 */
function renderStrips(nodes: readonly TiptapNode[], ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  let loose: TiptapNode[] = [];
  const flush = () => {
    const blocks = loose;
    loose = [];
    if (blocks.every(isBlank)) return;
    // The footer alone sits on the page, under the last section.
    const footerOnly = blocks.every((node) => node.type === EMAIL_NODES.footer || isBlank(node));
    out.push(
      <table
        key={out.length}
        {...layoutTable}
        align="center"
        width={ctx.theme.width}
        style={{ width: '100%', maxWidth: ctx.theme.width, margin: '0 auto' }}
      >
        <tbody>
          <tr>
            <td
              align="left"
              className={SIDE_CLASS}
              style={{
                padding: footerOnly ? '0 32px 8px' : '24px 32px',
                backgroundColor: footerOnly ? undefined : ctx.theme.contentBackgroundColor,
                color: ctx.theme.textColor,
                fontFamily: ctx.theme.fontFamily,
              }}
            >
              {renderBlocks(footerOnly ? blocks.filter((node) => !isBlank(node)) : blocks, {
                ...ctx,
                width: ctx.theme.width - 64,
              })}
            </td>
          </tr>
        </tbody>
      </table>,
    );
  };
  for (const node of nodes) {
    if (node.type === EMAIL_NODES.preheader) continue;
    if (!hasSection(node)) {
      loose.push(node);
      continue;
    }
    flush();
    if (node.type === EMAIL_NODES.section) {
      out.push(<Fragment key={out.length}>{renderSection(node, ctx, ctx.theme.width)}</Fragment>);
      continue;
    }
    const attrs = conditionAttrs(node);
    const open = conditionOpenTag(attrs);
    const branches = node.content ?? [];
    const thenBranch = branches.find((branch) => attrString(branch, 'branch') !== 'else');
    const elseBranch = branches.find((branch) => attrString(branch, 'branch') === 'else');
    out.push(
      <Fragment key={out.length}>
        {open === null ? null : ctx.tokens.raw(open)}
        {renderStrips(thenBranch?.content ?? [], ctx)}
        {open !== null && (elseBranch?.content?.length ?? 0) > 0 ? (
          <>
            {ctx.tokens.raw('{% else %}')}
            {renderStrips(elseBranch?.content ?? [], ctx)}
          </>
        ) : null}
        {open === null ? null : ctx.tokens.raw(conditionCloseTag(attrs))}
      </Fragment>,
    );
  }
  flush();
  return out;
}

const COLUMN_CLASS = 'amb-col';
const GAP_CLASS = 'amb-gap';
const SIDE_CLASS = 'amb-side';

/**
 * Phone layout. The sanitizer drops every `<style>`, so this constant is added
 * after it and never contains author or recipient text.
 */
const PHONE_STYLE = `<style>@media only screen and (max-width:600px){.${COLUMN_CLASS}{display:block!important;width:100%!important;box-sizing:border-box!important}.${GAP_CLASS}{display:block!important;width:100%!important}.${SIDE_CLASS}{padding-left:20px!important;padding-right:20px!important}}</style>`;

/** Adds the phone layout to sanitized HTML that uses it; other emails stay as they are. */
export function addPhoneStyle(sanitizedHtml: string): string {
  return /class="amb-(?:col|side)"/.test(sanitizedHtml)
    ? sanitizedHtml.replace('</head>', `${PHONE_STYLE}</head>`)
    : sanitizedHtml;
}

const DOCTYPE =
  '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">';

/** Serializes blocks to an email HTML document whose Liquid is still unresolved. */
export function serializeHtml(input: HtmlSerializeInput): string {
  const tokens = new LiquidTokens();
  const ctx: Ctx = {
    tokens,
    theme: input.theme,
    width: input.theme.width - 64,
    unsubscribeLabel: input.unsubscribeLabel,
    footerAddress: input.footerAddress,
  };
  const { theme } = input;
  const sections = input.blocks.some(hasSection);
  const first = input.blocks.find((node) => node.type !== EMAIL_NODES.preheader);
  const flush = first?.type === EMAIL_NODES.section && first.attrs?.['width'] === 'full';
  const markup = renderToStaticMarkup(
    <Html lang={input.lang} dir="ltr">
      <Head>
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
      <Body
        style={{
          margin: 0,
          padding: flush ? '0 0 24px' : '24px 0',
          backgroundColor: theme.backgroundColor,
          fontFamily: theme.fontFamily,
        }}
      >
        {input.preheader ? (
          <div
            style={{
              display: 'none',
              overflow: 'hidden',
              lineHeight: '1px',
              opacity: 0,
              maxHeight: 0,
              maxWidth: 0,
            }}
          >
            {tokens.mixed(input.preheader)}
            {' \u034f\u00a0'.repeat(40)}
          </div>
        ) : null}
        {sections ? (
          renderStrips(input.blocks, ctx)
        ) : (
          <Container
            width={theme.width}
            style={{
              width: '100%',
              maxWidth: theme.width,
              backgroundColor: theme.contentBackgroundColor,
              borderRadius: 8,
              padding: 32,
              fontFamily: theme.fontFamily,
            }}
          >
            {renderBlocks(input.blocks, ctx)}
          </Container>
        )}
      </Body>
    </Html>,
  );
  return DOCTYPE + tokens.restore(markup);
}
