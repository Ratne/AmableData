import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, createGateway } from '../gateway.mjs';
import { JobError } from '../lib.mjs';

/** Local stand-in of the TranscodeGateway: `handler(req, res, n)` with the request counter. */
let server;
let dir;
const requests = [];
async function serve(handler) {
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    handler(req, res, requests.length, body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return createGateway(`http://127.0.0.1:${server.address().port}`, {
    attempts: 3,
    delayMs: () => 0,
    chunkBytes: 1000,
  });
}

/** Serves `data` with single Range support; `cutFirst` ends the first answer early. */
const rangeHandler = (data, { cutFirst = 0, extra = 0, total = data.length } = {}) => {
  return (req, res, n) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const start = Number(a);
    const end = Math.min(Number(b), data.length - 1);
    res.writeHead(206, {
      'content-range': `bytes ${start}-${end}/${total}`,
      'content-length': end - start + 1 + extra,
    });
    if (n === 1 && cutFirst) {
      res.write(data.subarray(start, start + cutFirst));
      setTimeout(() => res.destroy(), 20);
      return;
    }
    res.end(Buffer.concat([data.subarray(start, end + 1), Buffer.alloc(extra, 1)]));
  };
};

const rejection = (promise) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err) => err,
  );

beforeEach(() => {
  requests.length = 0;
  dir = fs.mkdtempSync(join(tmpdir(), 'transcoder-gw-'));
});
afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('download', () => {
  it('fetches the source in Range chunks and reports progress', async () => {
    const data = randomBytes(2500);
    const gw = await serve(rangeHandler(data));
    const seen = [];
    await gw.download(join(dir, 'source'), data.length, (bytes) => seen.push(bytes));
    expect(fs.readFileSync(join(dir, 'source')).equals(data)).toBe(true);
    expect(requests.map((r) => r.headers.range)).toEqual([
      'bytes=0-999',
      'bytes=1000-1999',
      'bytes=2000-2499',
    ]);
    expect(seen).toEqual([1000, 2000, 2500]);
  });

  it('resumes after a cut connection from the bytes already on disk', async () => {
    const data = randomBytes(2500);
    const gw = await serve(rangeHandler(data, { cutFirst: 600 }));
    await gw.download(join(dir, 'source'), data.length);
    expect(fs.readFileSync(join(dir, 'source')).equals(data)).toBe(true);
    expect(requests.map((r) => r.headers.range)).toEqual([
      'bytes=0-999',
      'bytes=600-1599',
      'bytes=1600-2499',
    ]);
  });

  it('resumes a partial file left by an earlier attempt', async () => {
    const data = randomBytes(1500);
    fs.writeFileSync(join(dir, 'source'), data.subarray(0, 1200));
    const gw = await serve(rangeHandler(data));
    await gw.download(join(dir, 'source'), data.length);
    expect(requests.map((r) => r.headers.range)).toEqual(['bytes=1200-1499']);
    expect(fs.readFileSync(join(dir, 'source')).equals(data)).toBe(true);
  });

  it('cuts back a body longer than the requested range', async () => {
    const data = randomBytes(1500);
    const gw = await serve(rangeHandler(data, { extra: 50 }));
    await gw.download(join(dir, 'source'), data.length);
    expect(fs.readFileSync(join(dir, 'source')).equals(data)).toBe(true);
  });

  it('stops on 409 without retrying', async () => {
    const gw = await serve((req, res) => res.writeHead(409).end());
    expect(await rejection(gw.download(join(dir, 'source'), 10))).toBeInstanceOf(ConflictError);
    expect(requests).toHaveLength(1);
  });

  it('fails, not retriable, on a size mismatch or a 4xx', async () => {
    const data = randomBytes(500);
    let gw = await serve(rangeHandler(data, { total: 999 }));
    const mismatch = await rejection(gw.download(join(dir, 'source'), 500));
    expect(mismatch).toBeInstanceOf(JobError);
    expect(mismatch.retriable).toBe(false);
    expect(mismatch.message).toBe('The source is 999 bytes, expected 500.');
    await new Promise((resolve) => server.close(resolve));
    gw = await serve((req, res) => res.writeHead(404).end('gone'));
    const missing = await rejection(gw.download(join(dir, 'other'), 500));
    expect(missing.retriable).toBe(false);
    expect(missing.message).toBe('The gateway refused GET /source: 404 gone');
  });

  it('gives up, retriable, after `attempts` failures without progress', async () => {
    const gw = await serve((req, res) => res.writeHead(503).end('busy'));
    const err = await rejection(gw.download(join(dir, 'source'), 500));
    expect(err).toBeInstanceOf(JobError);
    expect(err.retriable).toBe(true);
    expect(requests).toHaveLength(3);
  });

  it('rejects a 200 answer (no Range) and an unexpected Content-Range', async () => {
    const data = randomBytes(500);
    const gw = await serve((req, res, n) => {
      if (n === 1) return res.writeHead(200).end(data);
      res.writeHead(206, { 'content-range': 'bytes 5-504/500' }).end(data);
    });
    const err = await rejection(gw.download(join(dir, 'source'), 500));
    expect(err.retriable).toBe(true);
    expect(err.message).toMatch(/unexpected Content-Range/);
    expect(fs.existsSync(join(dir, 'source'))).toBe(false);
  });
});

describe('put', () => {
  it('streams the file with its Content-Length', async () => {
    const data = randomBytes(3000);
    fs.writeFileSync(join(dir, '720p_00000.ts'), data);
    const gw = await serve((req, res) => res.writeHead(200).end('{}'));
    expect(await gw.put('720p_00000.ts', join(dir, '720p_00000.ts'))).toBe(200);
    expect(requests[0]).toMatchObject({ method: 'PUT', url: '/files/720p_00000.ts' });
    expect(requests[0].headers['content-length']).toBe('3000');
    expect(requests[0].headers['transfer-encoding']).toBeUndefined();
    expect(requests[0].body.equals(data)).toBe(true);
  });

  it('retries a 5xx with a fresh stream, stops on 409, fails on another 4xx', async () => {
    fs.writeFileSync(join(dir, 'poster.jpg'), 'jpeg');
    const status = [500, 200, 409, 413];
    const gw = await serve((req, res, n) => res.writeHead(status[n - 1]).end('too big'));
    expect(await gw.put('poster.jpg', join(dir, 'poster.jpg'))).toBe(200);
    expect(requests.map((r) => r.body.toString())).toEqual(['jpeg', 'jpeg']);
    expect(await rejection(gw.put('poster.jpg', join(dir, 'poster.jpg')))).toBeInstanceOf(
      ConflictError,
    );
    const refused = await rejection(gw.put('poster.jpg', join(dir, 'poster.jpg')));
    expect(refused.retriable).toBe(false);
    expect(refused.message).toBe('The gateway refused PUT /files/poster.jpg: 413 too big');
  });
});

describe('post', () => {
  it('sends JSON; one try for heartbeats, then a retriable error', async () => {
    const gw = await serve((req, res, n) => res.writeHead(n === 1 ? 200 : 503).end());
    await gw.post('/complete', { duration_s: 40 });
    expect(requests[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(requests[0].body)).toEqual({ duration_s: 40 });
    const err = await rejection(gw.post('/heartbeat', { progress: 0.5 }, 1));
    expect(err.retriable).toBe(true);
    expect(requests).toHaveLength(2);
  });

  it('retries a network error', async () => {
    const gw = await serve((req, res, n) => (n === 1 ? res.destroy() : res.writeHead(204).end()));
    expect(await gw.post('/fail', { error: 'x', retriable: true })).toBe(204);
    expect(requests).toHaveLength(2);
  });
});
