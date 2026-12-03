import {
  EMAIL_FONTS,
  EMAIL_NODES,
  type EmailBrand,
  type EmailButtonAttrs,
  type EmailColumnsAttrs,
  type EmailFont,
  type EmailSectionAttrs,
  isUnsetButton,
} from '@amable/email-render';
import type { Editor } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { useEditorState } from '@tiptap/react';
import { useContext, useState } from 'react';
import { EmailContext } from '../email-context';
import { pickedImageAttrs } from '../extensions/email-nodes';
import {
  addTextBelow,
  availableWidth,
  chooseEmailTarget,
  deleteTarget,
  duplicateTarget,
  emailPath,
  moveTarget,
  setTargetAttrs,
  targetLabel,
} from '../extensions/email-target';
import type { EditorLabels } from '../labels';
import {
  ColorField,
  FieldGroup,
  hexInput,
  RangeField,
  Segmented,
  TextField,
  ToggleField,
} from './style-fields';

interface BlockProps {
  readonly editor: Editor;
  readonly labels: EditorLabels;
  readonly node: PmNode;
  readonly pos: number;
  readonly set: (attrs: Readonly<Record<string, unknown>>) => void;
}

const alignments = (labels: EditorLabels) =>
  [
    ['left', labels.alignLeft],
    ['center', labels.alignCenter],
    ['right', labels.alignRight],
  ] as const;

function SectionSettings({ labels, node, set }: BlockProps) {
  const attrs = node.attrs as EmailSectionAttrs;
  return (
    <FieldGroup>
      <Segmented
        label={labels.blockWidth}
        value={attrs.width}
        options={[
          ['full', labels.widthFull],
          ['content', labels.widthContent],
        ]}
        onChange={(width) => set({ width })}
      />
      <ColorField
        label={labels.background}
        value={attrs.backgroundColor}
        labels={labels}
        onChange={(backgroundColor) => set({ backgroundColor })}
      />
      <ColorField
        label={labels.textColor}
        value={attrs.textColor}
        labels={labels}
        onChange={(textColor) => set({ textColor })}
      />
      <RangeField
        label={labels.paddingTop}
        value={attrs.paddingTop}
        max={80}
        onChange={(paddingTop) => set({ paddingTop })}
      />
      <RangeField
        label={labels.paddingBottom}
        value={attrs.paddingBottom}
        max={80}
        onChange={(paddingBottom) => set({ paddingBottom })}
      />
      <RangeField
        label={labels.paddingX}
        value={attrs.paddingX}
        max={80}
        onChange={(paddingX) => set({ paddingX })}
      />
      {attrs.width === 'full' ? null : (
        <RangeField
          label={labels.radius}
          value={attrs.borderRadius}
          max={40}
          step={2}
          onChange={(borderRadius) => set({ borderRadius })}
        />
      )}
    </FieldGroup>
  );
}

function ColumnsSettings({ editor, labels, node, pos, set }: BlockProps) {
  const attrs = node.attrs as EmailColumnsAttrs;
  const first = node.child(0).attrs as {
    backgroundColor: string | null;
    padding: number;
    borderRadius: number;
  };
  const presets: readonly (readonly [string, string])[] =
    node.childCount === 2
      ? [
          ['', '1 / 1'],
          ['1,2', '1 / 2'],
          ['2,1', '2 / 1'],
          ['2,3', '2 / 3'],
        ]
      : [
          ['', labels.columnsEqual],
          ['2,1,1', labels.columnsFirst],
          ['1,2,1', labels.columnsMiddle],
          ['1,1,2', labels.columnsLast],
        ];
  // Columns are styled together, so cards in a row stay alike.
  const setColumns = (patch: Readonly<Record<string, unknown>>) => {
    const { tr } = editor.state;
    node.forEach((_column, offset) => {
      for (const [name, value] of Object.entries(patch)) {
        tr.setNodeAttribute(pos + 1 + offset, name, value);
      }
    });
    tr.setMeta('composition', `${String(pos)}:columns:${Object.keys(patch).join()}`);
    editor.view.dispatch(tr);
  };
  return (
    <FieldGroup>
      <Segmented
        label={labels.columnWidths}
        value={Array.isArray(attrs.widths) ? attrs.widths.join(',') : ''}
        options={presets}
        onChange={(value) => set({ widths: value === '' ? null : value.split(',').map(Number) })}
      />
      <RangeField label={labels.gap} value={attrs.gap} max={48} onChange={(gap) => set({ gap })} />
      <ToggleField label={labels.stack} value={attrs.stack} onChange={(stack) => set({ stack })} />
      <ColorField
        label={labels.columnsBackground}
        value={first.backgroundColor}
        labels={labels}
        onChange={(backgroundColor) => setColumns({ backgroundColor })}
      />
      <RangeField
        label={labels.padding}
        value={first.padding}
        max={40}
        onChange={(padding) => setColumns({ padding })}
      />
      <RangeField
        label={labels.radius}
        value={first.borderRadius}
        max={40}
        step={2}
        onChange={(borderRadius) => setColumns({ borderRadius })}
      />
    </FieldGroup>
  );
}

function ImageSettings({ editor, labels, node, pos, set }: BlockProps) {
  const { theme, pickImage } = useContext(EmailContext);
  const attrs = node.attrs as {
    src: string | null;
    alt: string | null;
    href: string | null;
    width: number | null;
    align: 'left' | 'center' | 'right';
    borderRadius: number;
    logo: boolean;
  };
  const available = availableWidth(editor.state, pos, theme.width);
  const width = Math.min(attrs.width ?? (attrs.logo ? theme.logoWidth : available), available);
  const choose = () => {
    void pickImage?.().then((image) => {
      if (image === null) return;
      const picked = pickedImageAttrs(image, available);
      set({ ...picked, alt: attrs.alt || picked.alt, logo: false });
    });
  };
  return (
    <FieldGroup>
      {theme.logoUrl === null && !attrs.logo ? null : (
        <ToggleField
          label={labels.imageLogo}
          value={attrs.logo}
          onChange={(logo) => set(logo ? { logo, width: null } : { logo })}
        />
      )}
      {attrs.logo && theme.logoUrl !== null ? null : (
        <>
          {pickImage === null ? null : (
            <button type="button" className="amable-settings-button" onClick={choose}>
              {labels.imageChoose}
            </button>
          )}
          <TextField
            label={labels.imageUrl}
            value={attrs.src ?? ''}
            placeholder="https://"
            onChange={(src) => set({ src })}
          />
        </>
      )}
      <TextField label={labels.imageAlt} value={attrs.alt ?? ''} onChange={(alt) => set({ alt })} />
      <TextField
        label={labels.imageLink}
        value={attrs.href ?? ''}
        placeholder="https://"
        onChange={(href) => set({ href: href === '' ? null : href })}
      />
      <RangeField
        label={labels.blockWidth}
        value={Math.round((width / available) * 100)}
        min={5}
        max={100}
        step={5}
        unit="%"
        onChange={(percent) => set({ width: Math.round((available * percent) / 100) })}
      />
      <Segmented
        label={labels.align}
        value={attrs.align}
        options={alignments(labels)}
        onChange={(align) => set({ align })}
      />
      <RangeField
        label={labels.radius}
        value={attrs.borderRadius}
        max={40}
        step={2}
        onChange={(borderRadius) => set({ borderRadius })}
      />
    </FieldGroup>
  );
}

function ButtonSettings({ labels, node, set }: BlockProps) {
  const { theme } = useContext(EmailContext);
  const attrs = node.attrs as EmailButtonAttrs;
  const unset = isUnsetButton(attrs.backgroundColor, attrs.textColor);
  const colors = unset ? { backgroundColor: null, textColor: null } : attrs;
  const setColors = (patch: Partial<EmailButtonAttrs>) =>
    set(unset ? { backgroundColor: null, textColor: null, ...patch } : patch);
  return (
    <FieldGroup>
      <TextField
        label={labels.buttonLabel}
        value={attrs.label}
        onChange={(label) => set({ label })}
      />
      <TextField
        label={labels.buttonLink}
        value={attrs.href}
        placeholder="https://"
        onChange={(href) => set({ href })}
      />
      <ColorField
        label={labels.background}
        value={colors.backgroundColor}
        labels={labels}
        onChange={(backgroundColor) => setColors({ backgroundColor })}
      />
      <ColorField
        label={labels.textColor}
        value={colors.textColor}
        labels={labels}
        onChange={(textColor) => setColors({ textColor })}
      />
      <Segmented
        label={labels.size}
        value={attrs.size}
        options={[
          ['small', labels.sizeSmall],
          ['medium', labels.sizeMedium],
          ['large', labels.sizeLarge],
        ]}
        onChange={(size) => set({ size })}
      />
      <Segmented
        label={labels.align}
        value={attrs.align}
        options={alignments(labels)}
        onChange={(align) => set({ align })}
      />
      <ToggleField
        label={labels.fullWidth}
        value={attrs.fullWidth}
        onChange={(fullWidth) => set({ fullWidth })}
      />
      <RangeField
        label={labels.radius}
        value={attrs.borderRadius ?? theme.buttonRadius}
        shown={attrs.borderRadius === null ? labels.colorDefault : undefined}
        max={40}
        step={2}
        onChange={(borderRadius) => set({ borderRadius })}
      />
    </FieldGroup>
  );
}

function SpacerSettings({ labels, node, set }: BlockProps) {
  return (
    <FieldGroup>
      <RangeField
        label={labels.height}
        value={Number(node.attrs['height']) || 24}
        min={4}
        max={160}
        onChange={(height) => set({ height })}
      />
    </FieldGroup>
  );
}

const BLOCKS: Readonly<Record<string, (props: BlockProps) => React.JSX.Element>> = {
  [EMAIL_NODES.section]: SectionSettings,
  [EMAIL_NODES.columns]: ColumnsSettings,
  [EMAIL_NODES.button]: ButtonSettings,
  [EMAIL_NODES.spacer]: SpacerSettings,
  image: ImageSettings,
};

const FONT_NAMES: Readonly<Record<Exclude<EmailFont, 'system'>, string>> = {
  arial: 'Arial',
  verdana: 'Verdana',
  trebuchet: 'Trebuchet MS',
  georgia: 'Georgia',
  times: 'Times New Roman',
};

/** Style of this one email over the workspace brand, stored on the document. */
function EmailStyle({ editor, labels }: { editor: Editor; labels: EditorLabels }) {
  const { theme } = useContext(EmailContext);
  const own = useEditorState({
    editor,
    selector: ({ editor: current }) => current.state.doc.attrs['theme'] as EmailBrand | null,
  });
  const set = (patch: EmailBrand | null) => {
    const { tr } = editor.state;
    editor.view.dispatch(tr.setDocAttribute('theme', patch === null ? null : { ...own, ...patch }));
  };
  const colors = [
    ['page_color', labels.pageColor, theme.backgroundColor],
    ['text_color', labels.textColor, theme.textColor],
    ['primary_color', labels.primaryColor, theme.primaryColor],
    ['soft_color', labels.softColor, theme.softColor],
    ['button_color', labels.buttonColor, theme.buttonColor],
    ['button_text_color', labels.buttonTextColor, theme.buttonTextColor],
  ] as const;
  return (
    <>
      <p className="amable-settings-hint">{labels.emailStyleHint}</p>
      <FieldGroup>
        {colors.map(([name, label, value]) => (
          <label key={name} className="amable-color-row">
            <span>{label}</span>
            <input
              type="color"
              value={hexInput(value)}
              onChange={(event) => set({ [name]: event.target.value })}
            />
          </label>
        ))}
        <RangeField
          label={labels.buttonRadius}
          value={theme.buttonRadius}
          max={40}
          step={2}
          onChange={(button_radius) => set({ button_radius })}
        />
        <label className="amable-field">
          <span>{labels.font}</span>
          <select
            value={own?.font ?? ''}
            onChange={(event) =>
              set({ font: event.target.value === '' ? null : (event.target.value as EmailFont) })
            }
          >
            <option value="">{labels.fontBrand}</option>
            {(Object.keys(EMAIL_FONTS) as EmailFont[]).map((font) => (
              <option key={font} value={font}>
                {font === 'system' ? labels.fontSystem : FONT_NAMES[font]}
              </option>
            ))}
          </select>
        </label>
      </FieldGroup>
      {own === null ? null : (
        <button type="button" className="amable-settings-button" onClick={() => set(null)}>
          {labels.emailStyleReset}
        </button>
      )}
    </>
  );
}

/** Settings of the block being edited, or of the whole email when there is none. */
export function SettingsPanel({ editor, labels }: { editor: Editor; labels: EditorLabels }) {
  const [open, setOpen] = useState(false);
  const { path, up, down } = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const blocks = emailPath(current.state);
      const last = blocks.at(-1);
      return {
        path: blocks,
        up: last !== undefined && moveTarget(current, last.pos, -1, false),
        down: last !== undefined && moveTarget(current, last.pos, 1, false),
      };
    },
    equalityFn: (a, b) =>
      b !== null &&
      a.up === b.up &&
      a.down === b.down &&
      a.path.length === b.path.length &&
      a.path.every(
        ({ pos, node }, index) => b.path[index]?.pos === pos && b.path[index].node === node,
      ),
  });
  const target = path.at(-1);
  const Block = target ? BLOCKS[target.node.type.name] : undefined;
  return (
    <aside className="amable-settings" aria-label={labels.settings} data-open={open}>
      <div className="amable-settings-head">
        <nav className="amable-settings-path" aria-label={labels.settings}>
          <button
            type="button"
            aria-current={target === undefined}
            onClick={() => chooseEmailTarget(editor, null)}
          >
            {labels.email}
          </button>
          {path.map(({ node, pos }, index) => (
            <span key={pos}>
              <span aria-hidden="true">›</span>
              <button
                type="button"
                aria-current={index === path.length - 1}
                onClick={() => chooseEmailTarget(editor, pos)}
              >
                {targetLabel(node, labels)}
              </button>
            </span>
          ))}
        </nav>
        <button
          type="button"
          className="amable-settings-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {labels.settings}
        </button>
      </div>
      <div className="amable-settings-body">
        {target && Block ? (
          <>
            <Block
              editor={editor}
              labels={labels}
              node={target.node}
              pos={target.pos}
              set={(attrs) => setTargetAttrs(editor, target.pos, attrs)}
            />
            <div className="amable-settings-actions">
              <button type="button" onClick={() => addTextBelow(editor, target.pos)}>
                {labels.textBelow}
              </button>
              <button
                type="button"
                disabled={!up}
                onClick={() => moveTarget(editor, target.pos, -1)}
              >
                {labels.moveUp}
              </button>
              <button
                type="button"
                disabled={!down}
                onClick={() => moveTarget(editor, target.pos, 1)}
              >
                {labels.moveDown}
              </button>
              <button type="button" onClick={() => duplicateTarget(editor, target.pos)}>
                {labels.duplicate}
              </button>
              <button type="button" data-danger="" onClick={() => deleteTarget(editor, target.pos)}>
                {labels.remove}
              </button>
            </div>
          </>
        ) : (
          <EmailStyle editor={editor} labels={labels} />
        )}
      </div>
    </aside>
  );
}
