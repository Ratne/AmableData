/** Zod-free constants shared by the schema and the widget (keeps zod out of the embed bundle). */

export const FIELD_KINDS = [
  'text',
  'email',
  'phone',
  'textarea',
  'number',
  'date',
  'country',
  'select',
  'radio',
  'checkbox',
  'multicheck',
  'rating',
  'consent',
  'file',
  'hidden',
  'heading',
  'html',
  'page_break',
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** Kinds that only render content and never collect a value. */
export const DISPLAY_KINDS: ReadonlySet<FieldKind> = new Set(['heading', 'html', 'page_break']);
/** Kinds whose value is chosen among `options`. */
export const OPTION_KINDS: ReadonlySet<FieldKind> = new Set(['select', 'radio', 'multicheck']);

export function collectsValue(kind: FieldKind): boolean {
  return !DISPLAY_KINDS.has(kind);
}

/** Contact attributes a field can write to (besides `custom.<key>` CRM custom fields). */
export const CONTACT_MAP_TARGETS = [
  'email',
  'given_name',
  'family_name',
  'phone',
  'company_name',
  'job_title',
  'website',
  'address.line1',
  'address.street_number',
  'address.line2',
  'address.locality',
  'address.region',
  'address.postal_code',
  'address.country_code',
] as const;
export type ContactMapTarget = (typeof CONTACT_MAP_TARGETS)[number];

export const CUSTOM_MAP_PREFIX = 'custom.';

/** Attribution parameters captured from the host page URL. */
export const UTM_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;
/** Click ids and referral parameters also kept when present. */
export const TRACKING_PARAMS = [...UTM_PARAMS, 'gclid', 'fbclid', 'ttclid', 'msclkid', 'ref'] as const;

// ------------------------------------------------------------------ file uploads

/** Groups of the formats menu, in the order they are offered. */
export const FILE_FORMAT_GROUPS = ['documents', 'images', 'audio', 'video', 'archives'] as const;
export type FileFormatGroup = (typeof FILE_FORMAT_GROUPS)[number];

/**
 * Formats a file field can accept: well-known, and never anything a computer
 * runs (programs, scripts, web pages). `type` is how the file is stored and served.
 */
export const FILE_FORMATS = {
  pdf: { group: 'documents', label: 'PDF', extensions: ['pdf'], type: 'application/pdf' },
  word: {
    group: 'documents',
    label: 'Word',
    extensions: ['docx', 'doc'],
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  excel: {
    group: 'documents',
    label: 'Excel',
    extensions: ['xlsx', 'xls'],
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  powerpoint: {
    group: 'documents',
    label: 'PowerPoint',
    extensions: ['pptx', 'ppt'],
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
  opendocument: {
    group: 'documents',
    label: 'OpenDocument',
    extensions: ['odt', 'ods', 'odp'],
    type: 'application/vnd.oasis.opendocument.text',
  },
  rtf: { group: 'documents', label: 'RTF', extensions: ['rtf'], type: 'application/rtf' },
  txt: { group: 'documents', label: 'TXT', extensions: ['txt'], type: 'text/plain' },
  csv: { group: 'documents', label: 'CSV', extensions: ['csv'], type: 'text/csv' },
  jpg: { group: 'images', label: 'JPG', extensions: ['jpg', 'jpeg'], type: 'image/jpeg' },
  png: { group: 'images', label: 'PNG', extensions: ['png'], type: 'image/png' },
  gif: { group: 'images', label: 'GIF', extensions: ['gif'], type: 'image/gif' },
  webp: { group: 'images', label: 'WebP', extensions: ['webp'], type: 'image/webp' },
  heic: { group: 'images', label: 'HEIC', extensions: ['heic', 'heif'], type: 'image/heic' },
  mp3: { group: 'audio', label: 'MP3', extensions: ['mp3'], type: 'audio/mpeg' },
  wav: { group: 'audio', label: 'WAV', extensions: ['wav'], type: 'audio/wav' },
  m4a: { group: 'audio', label: 'M4A', extensions: ['m4a'], type: 'audio/mp4' },
  mp4: { group: 'video', label: 'MP4', extensions: ['mp4'], type: 'video/mp4' },
  mov: { group: 'video', label: 'MOV', extensions: ['mov'], type: 'video/quicktime' },
  webm: { group: 'video', label: 'WebM', extensions: ['webm'], type: 'video/webm' },
  zip: { group: 'archives', label: 'ZIP', extensions: ['zip'], type: 'application/zip' },
} as const satisfies Record<
  string,
  { group: FileFormatGroup; label: string; extensions: readonly string[]; type: string }
>;
export type FileFormatId = keyof typeof FILE_FORMATS;
export const FILE_FORMAT_IDS = Object.keys(FILE_FORMATS) as FileFormatId[];

/** Extensions whose stored type differs from their format's main one. */
const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  heif: 'image/heif',
};

/** Content type a file of this format and name is stored and served with. */
export function fileTypeOf(format: FileFormatId, name: string): string {
  return EXTENSION_TYPES[fileExtensionOf(name)] ?? FILE_FORMATS[format].type;
}

/** Per-file size limit a form author can set, in MB (default 10). */
export const FILE_MAX_MB = 25;
export const FILE_DEFAULT_MB = 10;
/** Files per field when several are allowed (default 5). */
export const FILE_MAX_COUNT = 10;
export const FILE_DEFAULT_COUNT = 5;
/** All the files of one submission together. */
export const SUBMISSION_FILES_MAX_BYTES = 50 * 1024 * 1024;

/** Lower-case extension of a file name, without the dot ('' when none). */
export function fileExtensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Format of a file name among `accepted` (every format when empty), or null. */
export function fileFormatOf(name: string, accepted: readonly FileFormatId[] = []): FileFormatId | null {
  const extension = fileExtensionOf(name);
  const pool = accepted.length === 0 ? FILE_FORMAT_IDS : accepted;
  return pool.find((id) => (FILE_FORMATS[id].extensions as readonly string[]).includes(extension)) ?? null;
}

/** `accept` attribute of the file input: `.pdf,.docx,.doc`. */
export function acceptAttribute(accepted: readonly FileFormatId[]): string {
  const pool = accepted.length === 0 ? FILE_FORMAT_IDS : accepted;
  return pool.flatMap((id) => FILE_FORMATS[id].extensions.map((ext) => `.${ext}`)).join(',');
}

/**
 * Body of a submit with files, streamed to storage without buffering: a 4-byte
 * big-endian length, the UTF-8 JSON header `{ payload, files: [{ field, name, size }] }`,
 * then the bytes of each file in header order.
 */
export const FORM_FILES_CONTENT_TYPE = 'application/vnd.amable.form-files';

/** A file of a submission: stored privately, downloaded from the CRM. `id` is set once stored. */
export interface SubmissionFile {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

/** The value is a list of submission files (a `file` field). */
export function isFileList(value: unknown): value is SubmissionFile[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { name?: unknown }).name === 'string' &&
        typeof (item as { size?: unknown }).size === 'number',
    )
  );
}
