import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { Button } from '../../components/tiptap-ui-primitive/button';
import { Card, CardBody } from '../../components/tiptap-ui-primitive/card';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../components/tiptap-ui-primitive/popover';
import type { EditorLabels } from '../labels';
import { cssColor, setTextStyle } from '../extensions/text-style';
import { ColorField } from './style-fields';

const SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 40, 48];

/** Color and size of the selected text in an email. */
export function TextStyleMenu({ editor, labels }: { editor: Editor; labels: EditorLabels }) {
  const { color, fontSize } = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const attrs = current.getAttributes('textStyle');
      return {
        color: (attrs['color'] as string | null | undefined) ?? null,
        fontSize: (attrs['fontSize'] as string | null | undefined) ?? null,
      };
    },
  });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          role="button"
          tabIndex={-1}
          aria-label={labels.textColor}
          tooltip={labels.textColor}
        >
          <span className="tiptap-button-text">A</span>
          <span
            className="amable-text-color"
            style={{ backgroundColor: cssColor(color) ?? 'currentColor' }}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={labels.textColor}>
        <Card>
          <CardBody>
            <div className="amable-editor-fields">
              <ColorField
                label={labels.textColor}
                value={color}
                labels={labels}
                onChange={(next) => setTextStyle(editor, { color: next })}
              />
              <label className="amable-field">
                <span>{labels.fontSize}</span>
                <select
                  value={fontSize ?? ''}
                  onChange={(event) =>
                    setTextStyle(editor, {
                      fontSize: event.target.value === '' ? null : event.target.value,
                    })
                  }
                >
                  <option value="">{labels.fontSizeDefault}</option>
                  {SIZES.map((size) => (
                    <option key={size} value={`${String(size)}px`}>
                      {size} px
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </CardBody>
        </Card>
      </PopoverContent>
    </Popover>
  );
}
