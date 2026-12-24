import { createServer } from 'node:http';
import { packageJob, validPackage } from './build.mjs';

let busy = false;
const server = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url === '/health') {
    res.end('{"ok":true}');
    return;
  }
  if (req.method !== 'POST' || !['/resolve', '/build'].includes(req.url)) {
    res.writeHead(404).end('{}');
    return;
  }
  if (busy) {
    res.writeHead(409).end('{}');
    return;
  }
  busy = true;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      // The envelope can double a 512 KiB lockfile through JSON escaping.
      if (bytes > 2 * 512 * 1024 + 4096) {
        res.writeHead(413).end('{}');
        return;
      }
      chunks.push(chunk);
    }
    const payload = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
    const { name, version, lockfile } = JSON.parse(payload);
    if (!validPackage(name, version) || (req.url === '/build' && typeof lockfile !== 'string')) {
      res.writeHead(422).end('{"error":"invalid_package"}');
      return;
    }
    res.end(
      JSON.stringify(
        await packageJob(name, version, req.url === '/resolve' ? undefined : lockfile),
      ),
    );
  } catch (error) {
    const known = [
      'dependency_limit',
      'dependency_source',
      'package_audit_failed',
      'package_too_large',
    ];
    res.writeHead(422).end(
      JSON.stringify({
        error: known.includes(error.message) ? error.message : 'package_build_failed',
      }),
    );
  } finally {
    busy = false;
  }
});
server.requestTimeout = 120000;
server.listen(8080, '0.0.0.0');
