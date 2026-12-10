import { fileExtensionOf, type SubmissionFile } from '@amable/forms';

/**
 * Files of form submissions: private objects in R2, never served publicly
 * (only the authenticated submissions API reads them).
 */

export const formFilesPrefix = (tenantId: string, submissionId: string): string =>
  `tenants/${tenantId}/form-files/${submissionId}/`;

export const formFileKey = (tenantId: string, submissionId: string, file: SubmissionFile): string =>
  `${formFilesPrefix(tenantId, submissionId)}${file.id}.${fileExtensionOf(file.name)}`;

/** Bytes read to check what a file really is (a PDF marker may follow a short preamble). */
const HEAD_BYTES = 1024;

const ascii = (text: string): number[] => Array.from(text, (ch) => ch.charCodeAt(0));

function at(head: Uint8Array, offset: number, bytes: readonly number[]): boolean {
  return bytes.every((byte, i) => head[offset + i] === byte);
}

function contains(head: Uint8Array, bytes: readonly number[]): boolean {
  for (let i = 0; i + bytes.length <= head.length; i++) if (at(head, i, bytes)) return true;
  return false;
}

const ZIP = (h: Uint8Array) => at(h, 0, [0x50, 0x4b, 0x03, 0x04]) || at(h, 0, [0x50, 0x4b, 0x05, 0x06]);
const OLE = (h: Uint8Array) => at(h, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ISO_MEDIA = (h: Uint8Array) => at(h, 4, ascii('ftyp'));
// UTF-16 text (Excel "Unicode text") has NUL bytes but starts with a byte order mark.
const TEXT = (h: Uint8Array) => !h.includes(0) || at(h, 0, [0xff, 0xfe]) || at(h, 0, [0xfe, 0xff]);

/** Content check per extension: the bytes must be what the name says. */
const SIGNATURES: Readonly<Record<string, (head: Uint8Array) => boolean>> = {
  pdf: (h) => contains(h, ascii('%PDF-')),
  docx: ZIP,
  xlsx: ZIP,
  pptx: ZIP,
  odt: ZIP,
  ods: ZIP,
  odp: ZIP,
  zip: ZIP,
  doc: OLE,
  xls: OLE,
  ppt: OLE,
  rtf: (h) => at(h, 0, ascii('{\\rtf')),
  txt: TEXT,
  csv: TEXT,
  jpg: (h) => at(h, 0, [0xff, 0xd8, 0xff]),
  jpeg: (h) => at(h, 0, [0xff, 0xd8, 0xff]),
  png: (h) => at(h, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  gif: (h) => at(h, 0, ascii('GIF8')),
  webp: (h) => at(h, 0, ascii('RIFF')) && at(h, 8, ascii('WEBP')),
  heic: ISO_MEDIA,
  heif: ISO_MEDIA,
  mp3: (h) => at(h, 0, ascii('ID3')) || (h[0] === 0xff && ((h[1] ?? 0) & 0xe0) === 0xe0),
  wav: (h) => at(h, 0, ascii('RIFF')) && at(h, 8, ascii('WAVE')),
  m4a: ISO_MEDIA,
  mp4: ISO_MEDIA,
  mov: (h) => ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].some((box) => at(h, 4, ascii(box))),
  webm: (h) => at(h, 0, [0x1a, 0x45, 0xdf, 0xa3]),
};

/** The first bytes of a file match its extension (unknown extensions never do). */
export function fileContentMatches(name: string, head: Uint8Array): boolean {
  const check = SIGNATURES[fileExtensionOf(name)];
  return check !== undefined && check(head);
}

export class FileUploadError extends Error {
  constructor(readonly reason: 'truncated' | 'content') {
    super(reason === 'truncated' ? 'the upload ended early' : 'the file content does not match its type');
    this.name = 'FileUploadError';
  }
}

/** Reads exact byte counts from a request body, keeping what a chunk had beyond them. */
export class ExactReader {
  private buffer: Uint8Array = new Uint8Array(0);
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  /** The next `n` bytes, fewer only when the stream ends. Meant for small reads (headers). */
  async take(n: number): Promise<Uint8Array> {
    while (this.buffer.length < n) {
      const { done, value } = await this.reader.read();
      if (done) break;
      const joined = new Uint8Array(this.buffer.length + value.length);
      joined.set(this.buffer);
      joined.set(value, this.buffer.length);
      this.buffer = joined;
    }
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.subarray(out.length);
    return out;
  }

  /** Hands exactly `n` bytes to `sink` chunk by chunk; throws when the stream ends first. */
  async pipe(n: number, sink: (chunk: Uint8Array) => Promise<void>): Promise<void> {
    let left = n;
    while (left > 0) {
      if (this.buffer.length === 0) {
        const { done, value } = await this.reader.read();
        if (done) throw new FileUploadError('truncated');
        this.buffer = value;
        continue;
      }
      // A written chunk may be transferred: the part kept for later is copied out first.
      const whole = this.buffer.length <= left;
      const chunk = whole ? this.buffer : this.buffer.slice(0, left);
      this.buffer = whole ? new Uint8Array(0) : this.buffer.slice(left);
      left -= chunk.length;
      await sink(chunk);
    }
  }

  /** Nothing is left after what was read. */
  async ended(): Promise<boolean> {
    if (this.buffer.length > 0) return false;
    for (;;) {
      const { done, value } = await this.reader.read();
      if (done) return true;
      if (value.length > 0) return false;
    }
  }

  /** Reads and drops whatever is left. */
  async drain(): Promise<void> {
    this.buffer = new Uint8Array(0);
    try {
      while (!(await this.reader.read()).done);
    } catch {
      // The sender went away: nothing left to read.
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

/** Streams one file of the body into R2 after checking its first bytes. */
export async function writeFormFile(
  bucket: R2Bucket,
  key: string,
  file: SubmissionFile,
  reader: ExactReader,
): Promise<void> {
  const head = await reader.take(Math.min(file.size, HEAD_BYTES));
  if (head.length < Math.min(file.size, HEAD_BYTES)) throw new FileUploadError('truncated');
  if (!fileContentMatches(file.name, head)) throw new FileUploadError('content');
  const { readable, writable } = new FixedLengthStream(file.size);
  const writer = writable.getWriter();
  const put = bucket.put(key, readable, { httpMetadata: { contentType: file.type } });
  const pump = (async () => {
    await writer.write(head);
    await reader.pipe(file.size - head.length, (chunk) => writer.write(chunk));
    await writer.close();
  })().catch(async (error: unknown) => {
    await writer.abort(error).catch(() => undefined);
    throw error;
  });
  await Promise.all([pump, put]);
}

/** Removes every stored file of a submission (erasing it). */
export async function deleteSubmissionFiles(bucket: R2Bucket, tenantId: string, submissionId: string): Promise<void> {
  const prefix = formFilesPrefix(tenantId, submissionId);
  for (;;) {
    const page = await bucket.list({ prefix, limit: 1000 });
    if (page.objects.length > 0) await bucket.delete(page.objects.map((object) => object.key));
    if (!page.truncated) return;
  }
}
