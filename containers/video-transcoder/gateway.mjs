/**
 * HTTP client of the job gateway (`http://transcode.internal`, routed by the Durable Object to the
 * TranscodeGateway entrypoint). Any 409 means the job was superseded: `ConflictError`, stop.
 */
import fs from 'node:fs';
import http from 'node:http';
import { pipeline } from 'node:stream/promises';
import { JobError } from './lib.mjs';

export class ConflictError extends Error {
  constructor() {
    super('The gateway answered 409: job superseded.');
  }
}

const CHUNK_BYTES = 64 * 1024 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readText(res, max = 4096) {
  let text = '';
  for await (const chunk of res) if (text.length < max) text += chunk;
  return text.slice(0, max);
}

export function createGateway(base = 'http://transcode.internal', options = {}) {
  const {
    attempts = 6,
    delayMs = (n) => Math.min(30_000, 1000 * 2 ** (n - 1)),
    timeoutMs = 60_000,
    chunkBytes = CHUNK_BYTES,
    log = () => {},
  } = options;
  const url = new URL(base);

  /** One request; `body` is a string or a factory of a fresh Readable (retries). */
  function send(method, path, headers = {}, body) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: url.hostname, port: url.port || 80, method, path, headers, timeout: timeoutMs },
        resolve,
      );
      req.on('timeout', () => req.destroy(new Error(`${method} ${path}: timeout`)));
      req.on('error', reject);
      if (typeof body === 'function') {
        const stream = body();
        stream.on('error', (err) => req.destroy(err));
        stream.pipe(req);
      } else {
        req.end(body);
      }
    });
  }

  /** Retries network errors and 5xx with backoff; 409 → ConflictError; other 4xx → JobError. */
  async function call(method, path, headers, body, tries = attempts) {
    for (let n = 1; ; n++) {
      let problem;
      try {
        const res = await send(method, path, headers, body);
        const status = res.statusCode ?? 0;
        if (status === 409) {
          res.resume();
          throw new ConflictError();
        }
        if (status >= 200 && status < 300) {
          res.resume();
          return status;
        }
        const text = await readText(res, 500);
        if (status < 500) {
          throw new JobError(`The gateway refused ${method} ${path}: ${status} ${text}`, false);
        }
        problem = `${status} ${text}`;
      } catch (err) {
        if (err instanceof ConflictError || err instanceof JobError) throw err;
        problem = err.message;
      }
      if (n >= tries) throw new JobError(`${method} ${path} failed: ${problem}`, true);
      log('warn', 'gateway retry', { method, path, attempt: n, problem });
      await sleep(delayMs(n));
    }
  }

  const json = (value) => {
    const body = JSON.stringify(value);
    return [
      { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      body,
    ];
  };

  return {
    post(path, value, tries) {
      return call('POST', path, ...json(value), tries);
    },

    /** Streams a local file to `PUT /files/<name>` with its Content-Length. */
    async put(name, file) {
      const { size } = await fs.promises.stat(file);
      const headers = { 'content-type': 'application/octet-stream', 'content-length': size };
      return call('PUT', `/files/${name}`, headers, () => fs.createReadStream(file));
    },

    /**
     * Downloads `GET /source` to `dest` in Range chunks, resuming from the bytes already on disk
     * after a cut connection. Consecutive failures without progress are capped at `attempts`.
     */
    async download(dest, size, onProgress = () => {}) {
      let failures = 0;
      for (;;) {
        const have = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
        if (have === size) return;
        if (have > size) throw new JobError('The downloaded source is larger than expected.', true);
        const end = Math.min(have + chunkBytes, size) - 1;
        try {
          const res = await send('GET', '/source', { range: `bytes=${have}-${end}` });
          const status = res.statusCode ?? 0;
          if (status === 409) {
            res.resume();
            throw new ConflictError();
          }
          if (status !== 206) {
            const text = await readText(res, 500);
            if (status >= 400 && status < 500) {
              throw new JobError(`The gateway refused GET /source: ${status} ${text}`, false);
            }
            throw new Error(`GET /source: ${status} ${text}`);
          }
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers['content-range'] ?? '');
          if (range && Number(range[3]) !== size) {
            res.resume();
            throw new JobError(`The source is ${range[3]} bytes, expected ${size}.`, false);
          }
          if (!range || Number(range[1]) !== have || Number(range[2]) !== end) {
            res.resume();
            throw new Error(
              `GET /source: unexpected Content-Range ${res.headers['content-range']}`,
            );
          }
          await pipeline(res, fs.createWriteStream(dest, { flags: 'a' }));
          // A body longer than the range would corrupt the file: cut it back.
          if (fs.statSync(dest).size > end + 1) fs.truncateSync(dest, end + 1);
          if (fs.statSync(dest).size !== end + 1) throw new Error('GET /source: short body');
          failures = 0;
          onProgress(end + 1);
        } catch (err) {
          if (err instanceof ConflictError || err instanceof JobError) throw err;
          const progressed = fs.existsSync(dest) && fs.statSync(dest).size > have;
          failures = progressed ? 1 : failures + 1;
          if (failures >= attempts) {
            throw new JobError(`Could not download the source: ${err.message}`, true);
          }
          log('warn', 'download retry', { offset: have, attempt: failures, problem: err.message });
          await sleep(delayMs(failures));
        }
      }
    },
  };
}
