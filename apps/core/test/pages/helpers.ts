import { createHash } from 'node:crypto';
import type { Env } from '../../src/env';

type RangeCall = { offset: number; length: number } | null;

/** In-memory R2 bucket (put / get / head / delete / multipart) for media tests. */
export function fakeR2(): Env['FILES'] & { objects: Map<string, Uint8Array>; gets: RangeCall[] } {
  const objects = new Map<string, Uint8Array>();
  const gets: RangeCall[] = [];
  const metadata = new Map<string, Pick<R2PutOptions, 'httpMetadata' | 'customMetadata'>>();
  const uploads = new Map<
    string,
    { key: string; parts: Map<number, { etag: string; bytes: Uint8Array }> }
  >();
  let uploadSeq = 0;
  const bucket = {
    objects,
    gets,
    async put(
      key: string,
      value: ArrayBuffer | ArrayBufferView | string | ReadableStream<Uint8Array>,
      options: R2PutOptions = {},
    ) {
      metadata.set(key, options);
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof ReadableStream
            ? new Uint8Array(await new Response(value).arrayBuffer())
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      objects.set(key, new Uint8Array(bytes));
      return { key };
    },
    /** Returns exactly the `{ offset, length }` asked for, like R2; records each call. */
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      gets.push(options?.range ?? null);
      const bytes = objects.get(key);
      if (bytes === undefined) return null;
      const r = options?.range;
      const slice = r ? bytes.slice(r.offset, r.offset + r.length) : bytes;
      return {
        ...metadata.get(key),
        body: new Response(slice).body,
        // Like R2: the quoted ETag of the stored bytes (the same for every range).
        httpEtag: `"${createHash('md5').update(bytes).digest('hex')}"`,
        size: bytes.byteLength,
        arrayBuffer: () => new Response(slice).arrayBuffer(),
        text: () => new Response(slice).text(),
      };
    },
    async head(key: string) {
      const bytes = objects.get(key);
      return bytes === undefined ? null : { key, size: bytes.byteLength };
    },
    async list({ prefix = '' }: { prefix?: string } = {}) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
    },
    async delete(keys: string | string[]) {
      for (const key of [keys].flat()) objects.delete(key);
    },
    async createMultipartUpload(key: string) {
      const uploadId = `up-${String((uploadSeq += 1))}`;
      uploads.set(uploadId, { key, parts: new Map() });
      return { key, uploadId };
    },
    /** Like R2: the upload id only works for its key, and is gone once completed or aborted. */
    resumeMultipartUpload(key: string, uploadId: string) {
      const find = () => {
        const upload = uploads.get(uploadId);
        if (upload === undefined || upload.key !== key) throw new Error('NoSuchUpload');
        return upload;
      };
      return {
        async uploadPart(partNumber: number, value: ArrayBuffer) {
          const etag = `etag-${String(partNumber)}-${String(value.byteLength)}`;
          find().parts.set(partNumber, { etag, bytes: new Uint8Array(value.slice(0)) });
          return { partNumber, etag };
        },
        async complete(parts: Array<{ partNumber: number; etag: string }>) {
          const upload = find();
          const chunks = parts.map(({ partNumber, etag }) => {
            const part = upload.parts.get(partNumber);
            if (part === undefined || part.etag !== etag) throw new Error('InvalidPart');
            return part.bytes;
          });
          const bytes = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.byteLength, 0));
          let at = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, at);
            at += chunk.byteLength;
          }
          objects.set(key, bytes);
          uploads.delete(uploadId);
          return { key, size: bytes.byteLength };
        },
        async abort() {
          uploads.delete(uploadId);
        },
      };
    },
  };
  return bucket as unknown as Env['FILES'] & {
    objects: Map<string, Uint8Array>;
    gets: RangeCall[];
  };
}

// Workers-only API used by the video upload: a faithful stand-in that fails when
// the streamed byte count differs from the declared length, like the runtime.
export function installFixedLengthStream(): void {
  if ('FixedLengthStream' in globalThis) return;
  (globalThis as Record<string, unknown>)['FixedLengthStream'] = class extends TransformStream<Uint8Array, Uint8Array> {
    constructor(expected: number) {
      let seen = 0;
      super({
        transform(chunk, ctrl) {
          seen += chunk.byteLength;
          if (seen > expected) throw new Error('more bytes than declared');
          ctrl.enqueue(chunk);
        },
        flush() {
          if (seen !== expected) throw new Error('fewer bytes than declared');
        },
      });
    }
  };
}
