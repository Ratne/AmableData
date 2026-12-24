import { libraryNameSchema, libraryVersionSchema } from '@amable/api-types';

export const REGISTRY_HOST = 'registry.npmjs.org';
const origin = 'https://' + REGISTRY_HOST;
const auditPath = '/-/npm/v1/security/advisories/bulk';
const auditLimit = 64 * 1024;
const downloadLimit = 8 * 1024 * 1024;

/** Enforce the limit on the bytes read, including chunked and decompressed bodies. */
export async function boundedBytes(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        void reader.cancel().catch(() => undefined);
        throw new RangeError('body_limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function allowedRead(path: string): boolean {
  const name = decodeURIComponent(path.slice(1));
  if (libraryNameSchema.safeParse(name).success) return true;
  const [pkg, file, ...extra] = name.split('/-/');
  if (extra.length || !pkg || !file || !libraryNameSchema.safeParse(pkg).success) return false;
  const prefix = pkg.split('/').pop() + '-';
  return (
    file.startsWith(prefix) &&
    file.endsWith('.tgz') &&
    libraryVersionSchema.safeParse(file.slice(prefix.length, -4)).success
  );
}

async function auditBody(request: Request): Promise<string> {
  const encoding = request.headers.get('content-encoding');
  const bytes = await boundedBytes(request.body, auditLimit);
  let payload = bytes;
  if (encoding === 'gzip') {
    payload = await boundedBytes(
      new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip')),
      auditLimit,
    );
  } else if (encoding !== null && encoding !== 'identity') throw new Error('audit_encoding');
  const parsed: unknown = JSON.parse(new TextDecoder().decode(payload));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('audit_input');
  const entries = Object.entries(parsed);
  if (
    entries.length > 128 ||
    entries.some(
      ([pkg, versions]) =>
        !libraryNameSchema.safeParse(pkg).success ||
        !Array.isArray(versions) ||
        versions.length > 128 ||
        versions.some((v) => !libraryVersionSchema.safeParse(v).success),
    )
  )
    throw new Error('audit_input');
  return JSON.stringify(parsed);
}

/** The build container has one HTTPS interceptor. Never forward its credentials, redirects or arbitrary requests. */
export async function registryRequest(
  request: Request,
  upstream: (req: Request) => Promise<Response> = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.origin !== origin || url.username || url.password || url.search || url.hash)
    return new Response(null, { status: 403 });
  let outgoing: Request;
  try {
    if (request.method === 'GET' && allowedRead(url.pathname)) {
      outgoing = new Request(origin + url.pathname, {
        redirect: 'manual',
        headers: {
          accept: url.pathname.endsWith('.tgz')
            ? 'application/octet-stream'
            : 'application/vnd.npm.install-v1+json, application/json',
        },
      });
    } else if (request.method === 'POST' && url.pathname === auditPath) {
      outgoing = new Request(origin + auditPath, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body: await auditBody(request),
      });
    } else return new Response(null, { status: 403 });
  } catch (error) {
    return new Response(null, { status: error instanceof RangeError ? 413 : 400 });
  }
  try {
    const response = await upstream(outgoing);
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return new Response(null, { status: response.status >= 400 ? response.status : 502 });
    }
    const body = await boundedBytes(response.body, downloadLimit);
    const type = url.pathname.endsWith('.tgz') ? 'application/octet-stream' : 'application/json';
    return new Response(body, { status: 200, headers: { 'content-type': type } });
  } catch (error) {
    return new Response(null, { status: error instanceof RangeError ? 413 : 502 });
  }
}
