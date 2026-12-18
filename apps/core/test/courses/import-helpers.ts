/**
 * A fake origin server for the URL imports: files by URL, with or without
 * `Range` support, redirects, error statuses and connections that drop after
 * a number of bytes (one entry of `cuts` per answer). Every request is logged.
 */
export interface OriginFile {
  bytes?: Uint8Array;
  /** Answers 206 to `Range: bytes=<n>-` and announces `Accept-Ranges: bytes`. */
  ranges?: boolean;
  /** Announces `Accept-Ranges: bytes` (with `ranges`) but always sends the whole file. */
  ignoreRange?: boolean;
  etag?: string;
  /** 3xx to this location. */
  redirect?: string;
  status?: number;
  /** Content-Length announced (default: the real one); false = none. */
  length?: number | false;
  /** Bytes sent before the connection drops, one entry per answer (then whole answers). */
  cuts?: number[];
  /** Bytes sent before the body ends cleanly (an answer shorter than announced). */
  shortAt?: number;
  /** `Content-Range` start of a 206, when it must lie. */
  rangeStart?: number;
  /** Chunk size of the body stream. */
  chunk?: number;
}

export interface OriginRequest {
  url: string;
  range: string | null;
  ifRange: string | null;
  redirect: RequestInit['redirect'];
}

export function fakeOrigin(files: Record<string, OriginFile>) {
  const log: OriginRequest[] = [];
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    log.push({
      url: input,
      range: headers.get('range'),
      ifRange: headers.get('if-range'),
      redirect: init?.redirect,
    });
    const file = files[input];
    if (file === undefined) return new Response('not here', { status: 404 });
    if (file.redirect !== undefined) {
      return new Response(null, { status: 302, headers: { location: file.redirect } });
    }
    if (file.status !== undefined) return new Response('error', { status: file.status });
    const bytes = file.bytes ?? new Uint8Array();
    const range = /^bytes=(\d+)-$/.exec(headers.get('range') ?? '');
    const ifRange = headers.get('if-range');
    const honoured =
      file.ranges === true &&
      file.ignoreRange !== true &&
      range !== null &&
      (ifRange === null || ifRange === file.etag);
    const start = honoured ? Number(range[1]) : 0;
    const body = bytes.subarray(start);
    const cut = file.cuts?.shift();
    const end = Math.min(body.byteLength, file.shortAt ?? body.byteLength);
    const chunk = file.chunk ?? 5;
    let at = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (cut !== undefined && at >= cut) {
          controller.error(new Error('connection reset'));
          return;
        }
        if (at >= end) {
          controller.close();
          return;
        }
        const next = Math.min(at + chunk, end, cut ?? end);
        controller.enqueue(body.slice(at, next));
        at = next;
      },
    });
    const out = new Headers();
    if (file.length !== false) out.set('content-length', String(file.length ?? body.byteLength));
    if (file.ranges === true) out.set('accept-ranges', 'bytes');
    if (file.etag !== undefined) out.set('etag', file.etag);
    if (honoured) {
      out.set(
        'content-range',
        `bytes ${String(file.rangeStart ?? start)}-${String(bytes.byteLength - 1)}/${String(bytes.byteLength)}`,
      );
    }
    return new Response(stream, { status: honoured ? 206 : 200, headers: out });
  };
  return { fetch, log };
}

/** `n` bytes counting up (each byte its index mod 251), for byte-exact checks. */
export function sequence(n: number, offset = 0): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (i + offset) % 251);
}
