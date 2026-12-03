import { EMAIL_NODES, LIQUID_NODES } from '@amable/email-render';
import type { Editor, JSONContent } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { useContext } from 'react';
import { ChevronDownIcon } from '../../components/tiptap-icons/chevron-down-icon';
import { Button } from '../../components/tiptap-ui-primitive/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/tiptap-ui-primitive/dropdown-menu';
import { EmailContext } from '../email-context';
import { pickedImageAttrs } from '../extensions/email-nodes';
import { availableWidth, insertBlock, setTargetAttrs } from '../extensions/email-target';
import type { EditorLabels } from '../labels';
import { BlockIcon, PlusIcon } from './icons';

const paragraph = (): JSONContent => ({ type: 'paragraph' });
const column = (): JSONContent => ({ type: EMAIL_NODES.column, content: [paragraph()] });

function hasTopLevel(editor: Editor, type: string): boolean {
  let found = false;
  editor.state.doc.forEach((child) => {
    if (child.type.name === type) found = true;
  });
  return found;
}

export interface InsertMenuProps {
  readonly editor: Editor;
  readonly labels: EditorLabels;
  readonly email: boolean;
  readonly liquid: boolean;
}

/** One menu for every custom block: email layout pieces and Liquid logic. */
export function InsertMenu({ editor, labels, email, liquid }: InsertMenuProps) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      hasHeader: email && hasTopLevel(current, EMAIL_NODES.header),
      hasPreheader: email && hasTopLevel(current, EMAIL_NODES.preheader),
    }),
  });

  const { theme, pickImage } = useContext(EmailContext);

  const insert = (content: JSONContent) => {
    if (email) insertBlock(editor, content);
    else editor.commands.insertContent(content);
    editor.commands.focus();
  };
  const insertAtStart = (content: JSONContent) =>
    editor.chain().focus().insertContentAt(0, content).run();
  const insertColumns = (count: number) =>
    insert({
      type: EMAIL_NODES.columns,
      attrs: { stack: true },
      content: Array.from({ length: count }, column),
    });
  const insertImage = async () => {
    const image = pickImage === null ? undefined : await pickImage();
    if (image === null) return;
    const pos = insertBlock(editor, { type: 'image' });
    editor.commands.focus();
    if (image === undefined) return;
    const width = availableWidth(editor.state, pos, theme.width);
    setTargetAttrs(editor, pos, pickedImageAttrs(image, width));
  };

  const items: { id: string; label: string; icon: string; run: () => void; hidden?: boolean }[] = [
    ...(email
      ? [
          {
            id: 'section',
            label: labels.section,
            icon: 'M3 5h18v14H3zM3 9h18M3 15h18',
            run: () =>
              insert({
                type: EMAIL_NODES.section,
                // A visible band from the start: on no background it would look like nothing happened.
                attrs: { backgroundColor: 'soft' },
                content: [paragraph()],
              }),
          },
          {
            id: 'columns2',
            label: labels.columns2,
            icon: 'M3 5h8v14H3zM13 5h8v14h-8z',
            run: () => insertColumns(2),
          },
          {
            id: 'columns3',
            label: labels.columns3,
            icon: 'M3 5h5v14H3zM9.5 5h5v14h-5zM16 5h5v14h-5z',
            run: () => insertColumns(3),
          },
          {
            id: 'image',
            label: labels.image,
            icon: 'M3 5h18v14H3zM3 16l5-5 5 5 3-3 5 5M15 9h.01',
            run: () => void insertImage(),
          },
          {
            id: 'button',
            label: labels.button,
            icon: 'M6 8h12a4 4 0 0 1 0 8H6a4 4 0 0 1 0-8zM9 12h6',
            run: () => insert({ type: EMAIL_NODES.button, attrs: { label: labels.button } }),
          },
          {
            id: 'spacer',
            label: labels.spacer,
            icon: 'M4 4h16M4 20h16M12 8v8M9.5 10 12 7.5l2.5 2.5M9.5 14l2.5 2.5 2.5-2.5',
            run: () => insert({ type: EMAIL_NODES.spacer }),
          },
          {
            id: 'divider',
            label: labels.divider,
            icon: 'M3 12h18',
            run: () => insert({ type: 'horizontalRule' }),
          },
          {
            id: 'header',
            label: labels.header,
            icon: 'M3 5h18v14H3zM3 10h18',
            hidden: state.hasHeader,
            run: () => insertAtStart({ type: EMAIL_NODES.header, content: [paragraph()] }),
          },
          {
            id: 'preheader',
            label: labels.preheader,
            icon: 'M4 7h16M4 12h10',
            hidden: state.hasPreheader,
            run: () => insertAtStart({ type: EMAIL_NODES.preheader }),
          },
        ]
      : []),
    ...(liquid
      ? [
          {
            id: 'field',
            label: labels.insertField,
            icon: 'M9 5H7v5l-2 2 2 2v5h2M15 5h2v5l2 2-2 2v5h-2',
            run: () => editor.chain().focus().insertContent('{{').run(),
          },
          {
            id: 'condition',
            label: labels.condition,
            icon: 'M6 4v6a4 4 0 0 0 4 4h8M15 11l3 3-3 3M6 10v10',
            run: () =>
              insert({
                type: LIQUID_NODES.condition,
                content: [
                  { type: LIQUID_NODES.branch, attrs: { branch: 'then' }, content: [paragraph()] },
                ],
              }),
          },
          {
            id: 'raw',
            label: labels.rawLiquid,
            icon: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
            run: () => insert({ type: LIQUID_NODES.raw }),
          },
        ]
      : []),
  ];

  if (items.length === 0) return null;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          role="button"
          tabIndex={-1}
          aria-label={labels.insert}
          tooltip={labels.insert}
        >
          <PlusIcon className="tiptap-button-icon" />
          <span className="tiptap-button-text">{labels.insert}</span>
          <ChevronDownIcon className="tiptap-button-dropdown-small" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuGroup className={email ? 'amable-insert-grid' : undefined}>
          {items
            .filter((item) => !item.hidden)
            .map((item) => (
              <DropdownMenuItem key={item.id} asChild onSelect={item.run}>
                <Button type="button" variant="ghost">
                  <BlockIcon path={item.icon} />
                  <span className="tiptap-button-text">{item.label}</span>
                </Button>
              </DropdownMenuItem>
            ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
