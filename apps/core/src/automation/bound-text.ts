import { type AutomationJson, type RichText } from '@amable/api-types';
import { AutomationDataError, type DataRecord } from './execution-data';

const exact = /^\{\{\s*inputData\.([A-Za-z_][A-Za-z_0-9]*)\s*\}\}$/;
export function exactInput(template: string, values: DataRecord): AutomationJson | undefined {
  const match = exact.exec(template);
  if (!match) return undefined;
  const key = match[1]!;
  if (!Object.hasOwn(values, key))
    throw new AutomationDataError('The template references an unmapped input.');
  return values[key];
}

/** Plain-text fields: replacement strings are data, and are never evaluated as templates. */
export function boundText(template: string, values: DataRecord | undefined, max: number): string {
  if (!values) return template;
  const text = template.replace(
    /\{\{\s*inputData\.([A-Za-z_][A-Za-z_0-9]*)\s*\}\}/g,
    (_match, key: string) => {
      const value = Object.hasOwn(values, key) ? values[key] : undefined;
      if (value === undefined || (typeof value === 'object' && value !== null))
        throw new AutomationDataError('Mapped text requires a scalar value.');
      return value === null ? '' : String(value);
    },
  );
  if (text.length > max) throw new AutomationDataError('The mapped text exceeds the field limit.');
  return text;
}

/** Replace the text in document leaves only, never attributes, links or node types. */
export function boundRichText(doc: RichText, values: DataRecord | undefined): RichText {
  if (!values) return doc;
  function walk(node: unknown): unknown {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return node;
    const record = node as Record<string, unknown>;
    return {
      ...record,
      ...(record.type === 'text' && typeof record.text === 'string'
        ? { text: boundText(record.text, values, 10_000) }
        : {}),
      ...(Array.isArray(record.content) ? { content: record.content.map(walk) } : {}),
    };
  }
  const value = walk(doc) as RichText;
  if (new TextEncoder().encode(JSON.stringify(value)).length > 65536)
    throw new AutomationDataError('The mapped document exceeds the size limit.');
  return value;
}
