import type { Env } from '../../src/env';

type RangeCall = { offset: number; length: number } | null;

/** In-memory R2 bucket (put / get / delete) for media tests. */
export function fakeR2(): Env['FILES'] & { objects: Map<string, Uint8Array>; gets: RangeCall[] } {
  const objects = new Map<string, Uint8Array>();
  const gets: RangeCall[] = [];
  const bucket = {
    objects,
    gets,
    async put(
      key: string,
      value: ArrayBuffer | ArrayBufferView | string | ReadableStream<Uint8Array>,
    ) {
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
      return { body: new Response(slice).body, size: bytes.byteLength };
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
  return bucket as unknown as Env['FILES'] & {
    objects: Map<string, Uint8Array>;
    gets: RangeCall[];
  };
}
