import { useState } from 'preact/hooks';
import { acceptAttribute, FILE_FORMATS } from '../constants';
import type { FieldProps } from './fields';

const fileSize = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Files picked or dropped; the value is a `File[]` sent with the submission. */
export function FileControl({ field, value, strings, onChange }: FieldProps) {
  const id = `af-${field.id}`;
  const files = Array.isArray(value) ? (value as File[]) : [];
  const [over, setOver] = useState(false);
  const add = (list: FileList | null | undefined) => {
    if (list === null || list === undefined || list.length === 0) return;
    const picked = Array.from(list);
    onChange(field.multiple ? [...files, ...picked] : picked.slice(0, 1));
  };
  const formats = field.accept.map((format) => FILE_FORMATS[format].label).join(', ');
  const hint = (field.multiple ? strings.fileHintMany : strings.fileHint)
    .replace(formats === '' ? '{formats} · ' : '{formats}', formats)
    .replace('{mb}', String(field.max_file_mb))
    .replace('{count}', String(field.max_files));
  return (
    <div
      class={`af-file-drop${over ? ' af-file-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        add(e.dataTransfer?.files);
      }}
    >
      <input
        id={id}
        class="af-file-input"
        type="file"
        name={field.key}
        accept={acceptAttribute(field.accept)}
        multiple={field.multiple}
        onChange={(e) => {
          const input = e.target as HTMLInputElement;
          add(input.files);
          input.value = '';
        }}
      />
      <label class="af-button af-secondary af-file-button" for={id}>
        {field.multiple ? strings.chooseFiles : strings.chooseFile}
      </label>
      <div class="af-file-hint">{hint}</div>
      {files.length > 0 ? (
        <ul class="af-files">
          {files.map((file, index) => (
            <li key={`${index}-${file.name}`} class="af-file-item">
              <span class="af-file-name">{file.name}</span>
              <span class="af-file-size">{fileSize(file.size)}</span>
              <button
                type="button"
                class="af-file-remove"
                aria-label={strings.removeFile.replace('{name}', file.name)}
                onClick={() => onChange(files.filter((_, i) => i !== index))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
