import { MEDIA_CONTENT_TYPES, MEDIA_TRASH_DAYS, MEDIA_VIDEO_TYPES } from '@amable/api-types';

/** Files deleted before this instant have left the trash. */
export const trashCutoff = (now: number): number => now - MEDIA_TRASH_DAYS * 86_400_000;

export type MediaContentType = (typeof MEDIA_CONTENT_TYPES)[number];
export type MediaVideoType = (typeof MEDIA_VIDEO_TYPES)[number];

const EXTENSION: Record<MediaContentType | MediaVideoType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

const ascii = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...bytes.subarray(from, to));

/**
 * Real type of an uploaded image from its magic bytes (the declared
 * Content-Type and file name are never trusted). SVG is not detected here: it
 * can carry script, so it is accepted only rebuilt by `sanitizeSvg`.
 */
export function sniffImageType(bytes: Uint8Array): MediaContentType | null {
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a'))
    return 'image/gif';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP')
    return 'image/webp';
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const boxSize = Math.min(
      bytes.length,
      ((bytes[0] ?? 0) << 24) | ((bytes[1] ?? 0) << 16) | ((bytes[2] ?? 0) << 8) | (bytes[3] ?? 0),
    );
    for (let at = 8; at + 4 <= Math.max(12, boxSize); at += 4) {
      const brand = ascii(bytes, at, at + 4);
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
    }
  }
  return null;
}

/**
 * Real type of an uploaded video from its magic bytes. MP4/MOV carry the `ftyp`
 * box at offset 4 (image brands such as AVIF/HEIF share it and are refused
 * here); WebM/Matroska start with the EBML header 1A 45 DF A3.
 */
export function sniffVideoType(bytes: Uint8Array): MediaVideoType | null {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return 'video/webm';
  }
  if (bytes.length < 12 || ascii(bytes, 4, 8) !== 'ftyp') return null;
  // Image (AVIF/HEIF), audio-only (M4A/M4B/M4P) and camera RAW (CR3) brands are not videos.
  return /^(avi|hei|hev|mif|msf|m4a|m4b|m4p|crx)/.test(ascii(bytes, 8, 12).toLowerCase())
    ? null
    : 'video/mp4';
}

/** First bytes of a stream (for sniffing) plus a stream equal to the original, without buffering it. */
export async function peekStream(
  body: ReadableStream<Uint8Array>,
  min: number,
): Promise<{ head: Uint8Array; stream: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < min) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.byteLength;
  }
  const head = new Uint8Array(got);
  let at = 0;
  for (const p of parts) {
    head.set(p, at);
    at += p.byteLength;
  }
  let first = true;
  const stream = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (first) {
        first = false;
        if (head.byteLength > 0) return ctrl.enqueue(head);
      }
      const { done, value } = await reader.read();
      if (done) ctrl.close();
      else ctrl.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { head, stream };
}

export function mediaExtension(type: MediaContentType | MediaVideoType): string {
  return EXTENSION[type];
}

/** Types of the files that are not images or videos, by extension; the others are plain downloads. */
const FILE_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Lowercase extension for the public file name (`bin` when there is no usable one). */
export function fileExtension(filename: string): string {
  return /\.([a-z0-9]{2,5})$/.exec(filename.trim().toLowerCase())?.[1] ?? 'bin';
}

/**
 * Type of any uploaded file: images and videos from their magic bytes, the rest
 * from a closed list of extensions. HTML, SVG and scripts are never in it, so
 * they are only ever downloaded.
 */
export function resolveFileType(head: Uint8Array, extension: string): string {
  const sniffed = sniffImageType(head) ?? sniffVideoType(head);
  if (sniffed !== null) return sniffed;
  if (extension === 'pdf' && ascii(head, 0, 5) !== '%PDF-') return 'application/octet-stream';
  return FILE_TYPES[extension] ?? 'application/octet-stream';
}

const inline = (type: string): boolean =>
  /^(?:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)|video\/(?:mp4|webm)|audio\/|application\/pdf$|text\/plain\b)/.test(
    type,
  );

/** Images and videos stay in the browser cache; documents are checked again soon, as they can be deleted or renamed. */
export const fileCacheControl = (type: string): string =>
  /^(?:image|video)\//.test(type) ? 'public, max-age=31536000, immutable' : 'public, max-age=300';

/** Headers of a stored file: shown in the browser only when its type cannot carry script, else downloaded. */
export function fileHeaders(type: string, filename: string): Record<string, string> {
  const name = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename.replace(/\p{Surrogate}/gu, '_')).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return {
    'content-type': type,
    'x-content-type-options': 'nosniff',
    'content-disposition': `${inline(type) ? 'inline' : 'attachment'}; filename="${name}"${name === filename ? '' : `; filename*=UTF-8''${encoded}`}`,
    // Browsers do not open PDFs, videos and audio from a direct link under this CSP; they cannot carry script.
    // An SVG opened on its own draws with its styles and inline images, and runs nothing.
    ...(/^(?:video|audio)\/|^application\/pdf$/.test(type)
      ? {}
      : {
          'content-security-policy':
            type === 'image/svg+xml'
              ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
              : "default-src 'none'; sandbox",
        }),
  };
}

/** Display name kept for the library: no path, no control characters, bounded. */
export function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>]/g, '')
    .trim()
    .slice(0, 200);
  return cleaned === '' ? 'image' : cleaned;
}
