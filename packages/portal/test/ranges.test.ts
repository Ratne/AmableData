import { describe, expect, it } from 'vitest';
import { rangedObject } from '../src/index';

/**
 * Ranged reads of R2 objects (`rangedObject`), shared by the admin downloads,
 * the portal file route and the video files: one `Range` answers 206 with the
 * matching headers, a range past the end 416, anything else the whole object;
 * `If-Range` keeps the range only for the current ETag. Bytes are streamed
 * from the ranged read of the bucket, never read whole for a range.
 */

const BYTES = new TextEncoder().encode('0123456789'); // 10 bytes
const ETAG = '"v1-etag"';

function bucket(etag: string | null = ETAG) {
  const gets: Array<{ offset: number; length: number } | null> = [];
  return {
    gets,
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      gets.push(options?.range ?? null);
      if (key !== 'file') return null;
      const r = options?.range;
      const slice = r ? BYTES.slice(r.offset, r.offset + r.length) : BYTES;
      return {
        body: new Response(slice).body as ReadableStream,
        ...(etag === null ? {} : { httpEtag: etag }),
      };
    },
  };
}

const HEADERS = {
  'content-type': 'application/pdf',
  'content-disposition': `attachment; filename="r_sum_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`,
};

async function read(range: string | null, ifRange?: string | null, b = bucket(), size = 10) {
  const res = await rangedObject(b, 'file', size, range, HEADERS, ifRange);
  return {
    status: res.status,
    body: res.status === 416 ? '' : await res.text(),
    length: res.headers.get('content-length'),
    contentRange: res.headers.get('content-range'),
    acceptRanges: res.headers.get('accept-ranges'),
    etag: res.headers.get('etag'),
    disposition: res.headers.get('content-disposition'),
    gets: b.gets,
  };
}

describe('rangedObject', () => {
  it('serves the whole object with its length, ETag and Accept-Ranges', async () => {
    expect(await read(null)).toEqual({
      status: 200,
      body: '0123456789',
      length: '10',
      contentRange: null,
      acceptRanges: 'bytes',
      etag: ETAG,
      disposition: HEADERS['content-disposition'],
      gets: [null],
    });
  });

  it.each([
    ['bytes=0-0', '0', 'bytes 0-0/10'],
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=-50', '0123456789', 'bytes 0-9/10'],
    ['bytes=8-999', '89', 'bytes 8-9/10'],
    [' bytes=9-9 ', '9', 'bytes 9-9/10'],
  ])(
    'answers %s with 206 and only those bytes read from the bucket',
    async (range, body, contentRange) => {
      const res = await read(range);
      expect(res).toMatchObject({
        status: 206,
        body,
        length: String(body.length),
        contentRange,
        acceptRanges: 'bytes',
        etag: ETAG,
        // The download keeps its name (RFC 6266 / 5987) on every part.
        disposition: HEADERS['content-disposition'],
      });
      const start = Number(contentRange.split(/[ -]/)[1]);
      expect(res.gets).toEqual([{ offset: start, length: body.length }]);
    },
  );

  it.each(['bytes=10-', 'bytes=10-20', 'bytes=5-2', 'bytes=-0'])(
    'answers %s with 416 and the size, reading nothing',
    async (range) => {
      expect(await read(range)).toMatchObject({
        status: 416,
        contentRange: 'bytes */10',
        acceptRanges: 'bytes',
        gets: [],
      });
    },
  );

  it('answers any range of an empty object with 416', async () => {
    expect(await read('bytes=0-', null, bucket(), 0)).toMatchObject({
      status: 416,
      contentRange: 'bytes */0',
    });
  });

  it.each(['bytes=0-1,4-5', 'bytes=-', 'items=0-1', 'bytes=a-b', 'bytes 0-1'])(
    'serves the whole object for %s (several or malformed ranges)',
    async (range) => {
      expect(await read(range)).toMatchObject({ status: 200, body: '0123456789', length: '10' });
    },
  );

  it('keeps the range only when If-Range is the current ETag', async () => {
    expect(await read('bytes=4-', ETAG)).toMatchObject({ status: 206, body: '456789' });
    for (const validator of ['"v0-etag"', `W/${ETAG}`, 'Wed, 16 Dec 2026 10:00:00 GMT']) {
      const res = await read('bytes=4-', validator);
      expect(res, validator).toMatchObject({ status: 200, body: '0123456789', length: '10' });
      expect(res.gets, validator).toEqual([{ offset: 4, length: 6 }, null]);
    }
    // Without an ETag nothing can match: the whole object.
    expect(await read('bytes=4-', ETAG, bucket(null))).toMatchObject({
      status: 200,
      etag: null,
    });
  });

  it('answers 404 when the object is missing', async () => {
    const res = await rangedObject(bucket(), 'gone', 10, 'bytes=0-1', HEADERS);
    expect(res.status).toBe(404);
    expect((await rangedObject(bucket(), 'gone', 10, null, HEADERS)).status).toBe(404);
  });
});
