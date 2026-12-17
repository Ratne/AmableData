import { COURSE_HLS_FILE_RE } from '@amable/api-types';

/**
 * HLS serving helpers shared by the admin preview (core) and the portal video
 * route (edge): content types, playlist rewriting, ranged reads of R2 objects.
 */

/** Content type of an HLS file, from its (already validated) name. */
export function hlsContentType(file: string): string {
  if (file.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (file.endsWith('.ts')) return 'video/mp2t';
  return 'image/jpeg';
}

/**
 * Rewrites every URI of a playlist (media lines and `URI="…"` attributes)
 * with `rewrite`. Null when one of them is not a relative HLS file name
 * (`COURSE_HLS_FILE_RE`): such a playlist is never served.
 */
export function rewritePlaylist(text: string, rewrite: (file: string) => string): string | null {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') {
      out.push('');
      continue;
    }
    if (trimmed.startsWith('#')) {
      let valid = true;
      const replaced = trimmed.replace(/URI="([^"]*)"/g, (_match, uri: string) => {
        if (!COURSE_HLS_FILE_RE.test(uri)) valid = false;
        return `URI="${rewrite(uri)}"`;
      });
      if (!valid) return null;
      out.push(replaced);
      continue;
    }
    if (!COURSE_HLS_FILE_RE.test(trimmed)) return null;
    out.push(rewrite(trimmed));
  }
  return out.join('\n');
}

/** The part of an R2 bucket a ranged read needs (structural, for core and edge). */
export interface RangedBucket {
  get(
    key: string,
    options?: { range?: { offset: number; length: number } },
  ): Promise<{ readonly body: ReadableStream; readonly httpEtag?: string } | null>;
}

/** A single `bytes=` range of a representation of `size` bytes: the bytes, or unsatisfiable. */
type ByteRange = { start: number; end: number } | 'unsatisfiable';

/**
 * The one range of a `Range` header (RFC 9110 §14.1.2): `first-last`
 * (the last clamped to the size), `first-` and the suffix `-n`. Null when
 * there is none to honour: no header, another unit, a malformed value or
 * several ranges (the whole object is served). A start past the end, a
 * start after the end or a zero suffix are unsatisfiable (416).
 */
function parseByteRange(range: string | null | undefined, size: number): ByteRange | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/**
 * An R2 object whole, or one `Range` (206), parsed here so the headers always
 * match the bytes; malformed or multi ranges get the whole object. Streamed,
 * never buffered. `ETag` is the object's own; an `If-Range` that is not that
 * strong ETag (another version, a date: no `Last-Modified` is sent) gets the
 * whole object instead of the range.
 */
export async function rangedObject(
  bucket: RangedBucket,
  key: string,
  size: number,
  range: string | null | undefined,
  headers: Record<string, string>,
  ifRange?: string | null,
): Promise<Response> {
  const base = { ...headers, 'accept-ranges': 'bytes' };
  const etagOf = (object: { readonly httpEtag?: string }): Record<string, string> =>
    object.httpEtag === undefined ? {} : { etag: object.httpEtag };
  const missing = () =>
    Response.json({ error: 'not_found', message: 'file missing' }, { status: 404 });
  const wanted = parseByteRange(range, size);
  if (wanted === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { 'accept-ranges': 'bytes', 'content-range': `bytes */${String(size)}` },
    });
  }
  if (wanted !== null) {
    const length = wanted.end - wanted.start + 1;
    const object = await bucket.get(key, { range: { offset: wanted.start, length } });
    if (object === null) return missing();
    const validator = ifRange?.trim() ?? '';
    if (validator === '' || validator === object.httpEtag) {
      return new Response(object.body, {
        status: 206,
        headers: {
          ...base,
          ...etagOf(object),
          'content-length': String(length),
          'content-range': `bytes ${String(wanted.start)}-${String(wanted.end)}/${String(size)}`,
        },
      });
    }
    // The client holds another version: the whole object (RFC 9110 §13.1.5).
    await object.body.cancel();
  }
  const object = await bucket.get(key);
  if (object === null) return missing();
  return new Response(object.body, {
    headers: { ...base, ...etagOf(object), 'content-length': String(size) },
  });
}
