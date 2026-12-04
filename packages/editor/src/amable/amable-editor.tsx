import { brandTheme, DEFAULT_EMAIL_THEME, type EmailTheme } from '@amable/email-render';
import type { JSONContent } from '@tiptap/core';
import {
  EditorContent,
  EditorContext,
  useEditor,
  useEditorState,
  type Editor,
} from '@tiptap/react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BlockquoteButton } from '../components/tiptap-ui/blockquote-button';
import { CodeBlockButton } from '../components/tiptap-ui/code-block-button';
import { ColorHighlightPopover } from '../components/tiptap-ui/color-highlight-popover';
import { HeadingDropdownMenu } from '../components/tiptap-ui/heading-dropdown-menu';
import { ImageUploadButton } from '../components/tiptap-ui/image-upload-button';
import { LinkPopover } from '../components/tiptap-ui/link-popover';
import { ListDropdownMenu } from '../components/tiptap-ui/list-dropdown-menu';
import { MarkButton } from '../components/tiptap-ui/mark-button';
import { TextAlignButton } from '../components/tiptap-ui/text-align-button';
import { UndoRedoButton } from '../components/tiptap-ui/undo-redo-button';
import { Button } from '../components/tiptap-ui-primitive/button';
import { Toolbar, ToolbarGroup, ToolbarSeparator } from '../components/tiptap-ui-primitive/toolbar';
import { usePageLanguage } from '../lib/editor-text';
import { EmailContext, type PickImage } from './email-context';
import { createExtensions, type UploadImage } from './extensions';
import type { LiquidFieldGroup } from './fields';
import { DEFAULT_EDITOR_LABELS, type EditorLabels } from './labels';
import { documentLiquidSource, insertLiquid } from './liquid-helper';
import { useLiquidHelperSlot, type LiquidHelperHost } from './liquid-slot';
import { InsertMenu } from './ui/insert-menu';
import { SettingsPanel } from './ui/settings-panel';
import { TextStyleMenu } from './ui/text-style-menu';

import '../styles/_variables.scss';
import '../styles/_keyframe-animations.scss';
import '../components/tiptap-node/blockquote-node/blockquote-node.scss';
import '../components/tiptap-node/code-block-node/code-block-node.scss';
import '../components/tiptap-node/horizontal-rule-node/horizontal-rule-node.scss';
import '../components/tiptap-node/list-node/list-node.scss';
import '../components/tiptap-node/image-node/image-node.scss';
import '../components/tiptap-node/heading-node/heading-node.scss';
import '../components/tiptap-node/paragraph-node/paragraph-node.scss';
import './amable-editor.css';

export interface AmableEditorProps {
  /** Tiptap JSON, stored as-is. Controlled: external changes replace the content. */
  readonly value?: JSONContent | null;
  readonly onChange?: (doc: JSONContent) => void;
  /**
   * `rich` for notes, task and deal descriptions, signatures, form texts;
   * `email` for templates, broadcasts and sequence emails.
   */
  readonly mode?: 'rich' | 'email';
  /** Fields for the `{{` picker; pass `null` to disable Liquid (default for `rich`). */
  readonly liquidFields?: readonly LiquidFieldGroup[] | null;
  /** Uploads an image (to R2) and returns its public URL; without it the image button is hidden. */
  readonly uploadImage?: UploadImage | null;
  /** Email mode: theme of the workspace brand, under the style stored in the document. */
  readonly theme?: Partial<EmailTheme> | undefined;
  /** Email mode: lets the author choose an image; without it they type its address. */
  readonly pickImage?: PickImage | null;
  readonly placeholder?: string;
  readonly editable?: boolean;
  readonly toolbar?: 'full' | 'compact' | 'none';
  readonly labels?: Partial<EditorLabels>;
  /** Default text of the mandatory unsubscribe link in email mode. */
  readonly unsubscribeLabel?: string;
  readonly className?: string;
  readonly onReady?: (editor: Editor) => void;
}

const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/** False for documents with blocks or marks this version does not know: Tiptap would open them as empty. */
function canOpen(editor: Editor, doc: JSONContent): boolean {
  try {
    editor.schema.nodeFromJSON(doc);
    return true;
  } catch {
    return false;
  }
}

function themeVariables(theme: EmailTheme): CSSProperties {
  return {
    '--amable-email-width': `${String(theme.width)}px`,
    '--amable-email-page': theme.backgroundColor,
    '--amable-email-content': theme.contentBackgroundColor,
    '--amable-email-text': theme.textColor,
    '--amable-email-muted': theme.mutedTextColor,
    '--amable-email-link': theme.linkColor,
    '--amable-email-border': theme.borderColor,
    '--amable-email-primary': theme.primaryColor,
    '--amable-email-soft': theme.softColor,
    '--amable-email-button': theme.buttonColor,
    '--amable-email-font': theme.fontFamily,
  } as CSSProperties;
}

function EditorToolbar({
  editor,
  labels,
  variant,
  email,
  liquid,
  canUpload,
  helper,
}: {
  editor: Editor;
  labels: EditorLabels;
  variant: 'full' | 'compact';
  email: boolean;
  liquid: boolean;
  canUpload: boolean;
  helper: { label: string; onOpen: () => void } | null;
}) {
  const full = variant === 'full';
  const insert =
    email || liquid ? (
      <ToolbarGroup>
        <InsertMenu editor={editor} labels={labels} email={email} liquid={liquid} />
        {helper !== null ? (
          <Button
            type="button"
            variant="ghost"
            data-testid="liquid-helper-open"
            tooltip={helper.label}
            onClick={helper.onOpen}
          >
            <span className="tiptap-button-text amable-liquid-mono">{'{{ }}'}</span>
            <span className="tiptap-button-text">{helper.label}</span>
          </Button>
        ) : null}
      </ToolbarGroup>
    ) : null;
  return (
    <Toolbar className="amable-editor-toolbar">
      {email ? (
        <>
          {insert}
          <ToolbarSeparator />
        </>
      ) : null}
      <ToolbarGroup>
        <UndoRedoButton action="undo" />
        <UndoRedoButton action="redo" />
      </ToolbarGroup>
      <ToolbarSeparator />
      <ToolbarGroup>
        <HeadingDropdownMenu modal={false} levels={[1, 2, 3]} />
        <ListDropdownMenu modal={false} types={['bulletList', 'orderedList', 'taskList']} />
        <BlockquoteButton />
        {full && !email ? <CodeBlockButton /> : null}
      </ToolbarGroup>
      <ToolbarSeparator />
      <ToolbarGroup>
        <MarkButton type="bold" />
        <MarkButton type="italic" />
        <MarkButton type="underline" />
        <MarkButton type="strike" />
        {full ? <MarkButton type="code" /> : null}
        {email ? <TextStyleMenu editor={editor} labels={labels} /> : null}
        {full ? <ColorHighlightPopover /> : null}
        <LinkPopover />
      </ToolbarGroup>
      {full ? (
        <>
          <ToolbarSeparator />
          <ToolbarGroup>
            <TextAlignButton align="left" />
            <TextAlignButton align="center" />
            <TextAlignButton align="right" />
          </ToolbarGroup>
        </>
      ) : null}
      {canUpload ? (
        <>
          <ToolbarSeparator />
          <ToolbarGroup>
            <ImageUploadButton text={labels.image} />
          </ToolbarGroup>
        </>
      ) : null}
      {!email && insert !== null ? (
        <>
          <ToolbarSeparator />
          {insert}
        </>
      ) : null}
    </Toolbar>
  );
}

/**
 * The single configurable editor used across the app (notes, descriptions,
 * signatures, email templates, broadcasts, sequence emails, form texts, alerts).
 * Built on the Tiptap Simple Editor template; content is Tiptap JSON.
 */
export function AmableEditor({
  value,
  onChange,
  mode = 'rich',
  liquidFields,
  uploadImage = null,
  theme,
  pickImage = null,
  placeholder = '',
  editable = true,
  toolbar = 'full',
  labels: labelOverrides,
  unsubscribeLabel,
  className,
  onReady,
}: AmableEditorProps) {
  usePageLanguage();
  const labels = useMemo(() => ({ ...DEFAULT_EDITOR_LABELS, ...labelOverrides }), [labelOverrides]);
  const fields = liquidFields === undefined ? (mode === 'email' ? [] : null) : liquidFields;
  const lastEmitted = useRef<JSONContent | null | undefined>(value);
  const readable = useRef(true);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Extensions are fixed for the editor's lifetime; remount (change `key`) to switch mode.
  const extensions = useMemo(
    () =>
      createExtensions({
        mode,
        liquidFields: fields,
        uploadImage,
        placeholder,
        labels,
        unsubscribeLabel: unsubscribeLabel ?? labels.footer,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const editor = useEditor({
    immediatelyRender: true,
    editable,
    extensions,
    content: value ?? EMPTY_DOC,
    editorProps: {
      attributes: { class: 'amable-editor-content', autocomplete: 'off', spellcheck: 'true' },
    },
    onUpdate: ({ editor: current }) => {
      if (!readable.current) return;
      const json = current.getJSON();
      lastEmitted.current = json;
      onChangeRef.current?.(json);
    },
  });

  const supported = useMemo(() => !editor || !value || canOpen(editor, value), [editor, value]);
  // Read by onUpdate: the stored document must survive the empty one Tiptap shows in its place.
  readable.current = supported;

  useEffect(() => {
    if (editor) onReady?.(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor || !supported || value === undefined || value === lastEmitted.current) return;
    const next = value ?? EMPTY_DOC;
    if (JSON.stringify(next) !== JSON.stringify(editor.getJSON())) {
      editor
        .chain()
        .setContent(next, { emitUpdate: false })
        .command(({ tr }) => {
          // setContent replaces the blocks but keeps the attributes of the old document.
          if (mode === 'email') tr.setDocAttribute('theme', next.attrs?.['theme'] ?? null);
          return true;
        })
        .run();
    }
  }, [editor, supported, value]);

  const ownTheme = useEditorState({
    editor,
    selector: ({ editor: current }) => current?.state.doc.attrs['theme'] as unknown,
  });
  const emailContext = useMemo(
    () => ({ theme: { ...DEFAULT_EMAIL_THEME, ...theme, ...brandTheme(ownTheme) }, pickImage }),
    [theme, ownTheme, pickImage],
  );

  const slot = useLiquidHelperSlot();
  const [helperOpen, setHelperOpen] = useState(false);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const host = useMemo<LiquidHelperHost | null>(
    () =>
      editor
        ? {
            insert: (code) => insertLiquid(editor, code, fieldsRef.current ?? []),
            source: () => documentLiquidSource(editor),
          }
        : null,
    [editor],
  );
  const withHelper = slot !== null && fields !== null && editable && host !== null;

  if (!editor) return null;

  if (!supported) {
    return (
      <div className={['amable-editor', className].filter(Boolean).join(' ')} data-mode={mode}>
        <p className="amable-editor-unsupported" role="status">
          {labels.unsupported}
        </p>
      </div>
    );
  }

  const body = <EditorContent editor={editor} role="presentation" className="amable-editor-body" />;

  return (
    <div
      className={['amable-editor', className].filter(Boolean).join(' ')}
      data-mode={mode}
      style={mode === 'email' ? themeVariables(emailContext.theme) : undefined}
    >
      <EditorContext.Provider value={{ editor }}>
        <EmailContext.Provider value={emailContext}>
          {toolbar !== 'none' && editable ? (
            <EditorToolbar
              editor={editor}
              labels={labels}
              variant={toolbar}
              email={mode === 'email'}
              liquid={fields !== null}
              canUpload={uploadImage !== null}
              helper={withHelper ? { label: slot.label, onOpen: () => setHelperOpen(true) } : null}
            />
          ) : null}
          {mode === 'email' && editable ? (
            <div className="amable-editor-main">
              <div className="amable-editor-layout">
                {body}
                <SettingsPanel editor={editor} labels={labels} />
              </div>
            </div>
          ) : (
            body
          )}
        </EmailContext.Provider>
      </EditorContext.Provider>
      {withHelper
        ? slot.render({ open: helperOpen, onOpenChange: setHelperOpen, host, fields: fields ?? [] })
        : null}
    </div>
  );
}
