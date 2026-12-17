/**
 * Video transcoder container (plan/spec.md §4.4): `GET /health`, `POST /transcode` (one job,
 * 202 at once), then only `http://transcode.internal` (source, files, heartbeat, complete, fail).
 * The process exits after the job: 0 once complete/fail is delivered (or the job was superseded),
 * 1 when the outcome could not be delivered.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { ConflictError, createGateway } from './gateway.mjs';
import {
  DEMUXERS,
  JobError,
  SHUTDOWN_FAIL,
  applyMeasure,
  buildPosterArgs,
  buildTranscodeArgs,
  checkFileBudget,
  checkPlaylist,
  errorText,
  measureArgs,
  needsMeasure,
  overallProgress,
  parseJob,
  parseProbe,
  parseProgressLine,
  probeArgs,
  renditionsFromMaster,
  selectLadder,
  validateMedia,
} from './lib.mjs';

const PORT = 8080;
const WORK = '/work';
const SOURCE = join(WORK, 'source');
const OUT = join(WORK, 'out');
const POSTER = join(WORK, 'poster.jpg');
const HEARTBEAT_MS = 30_000;
const SEGMENT = /^\d{3,4}p_\d{5}\.ts$/;

const log = (level, msg, extra = {}) =>
  process.stdout.write(
    `${JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra })}\n`,
  );

const gateway = createGateway('http://transcode.internal', { log });
/** The running job: `{ jobId, progress, child, exiting, heartbeat }`. */
let state = null;

/** Runs a tool to completion; stdout lines go to `onLine`, the stderr tail is kept for errors. */
function run(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (state) state.child = child;
    let out = '';
    let pending = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      if (onLine) {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop();
        lines.forEach(onLine);
      } else {
        out += chunk;
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      err = (err + chunk).slice(-4000);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (state?.child === child) state.child = null;
      if (code === 0) return resolve(out);
      // Killed by a signal (out of memory, shutdown): worth another attempt.
      if (signal) return reject(new JobError(`${cmd} was stopped (${signal}).`, true));
      reject(new JobError(`${cmd} failed (exit ${code}): ${err.trim().slice(-1500)}`, false));
    });
  });
}

const clean = () =>
  Promise.all(
    [SOURCE, OUT, POSTER].map((p) => fs.promises.rm(p, { recursive: true, force: true })),
  );

/**
 * Uploads every final `.ts` (ffmpeg writes `.tmp` and renames it when done) and deletes it.
 * `finish()` runs a last sweep after ffmpeg exited; `finish(true)` stops without uploading.
 */
function startUploader(uploaded) {
  let done = false;
  let aborted = false;
  const loop = (async () => {
    for (;;) {
      const last = done;
      const names = (await fs.promises.readdir(OUT)).filter((n) => SEGMENT.test(n)).sort();
      for (const name of names) {
        if (aborted) return;
        await gateway.put(name, join(OUT, name));
        uploaded.add(name);
        await fs.promises.rm(join(OUT, name));
      }
      if (last || aborted) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
  // A failed upload stops ffmpeg at once; the error surfaces from `finish()`.
  loop.catch(() => state?.child?.kill('SIGKILL'));
  return {
    finish(abort = false) {
      done = true;
      aborted = abort;
      return loop;
    },
  };
}

async function transcode(job) {
  await clean();
  await fs.promises.mkdir(OUT, { recursive: true });
  await gateway.download(SOURCE, job.sourceSize, (bytes) => {
    state.progress = overallProgress('download', bytes / job.sourceSize);
  });

  const demuxer = DEMUXERS[job.sourceContainer];
  let media = parseProbe(JSON.parse(await run('ffprobe', probeArgs(demuxer, SOURCE))));
  if (needsMeasure(media)) {
    const lines = [];
    await run('ffmpeg', measureArgs(demuxer, SOURCE, media.videoIndex), (line) => lines.push(line));
    media = applyMeasure(media, lines);
  }
  validateMedia(media);
  const rungs = selectLadder(media, job.ladder);
  checkFileBudget(media, rungs, job.maxSegments);
  log('info', 'probed', { jobId: job.jobId, media, rungs: rungs.map((r) => r.name) });
  // Before the first file: the gateway sizes the byte limit of the job on the duration.
  await gateway.post('/heartbeat', {
    progress: state.progress,
    duration_s: Math.round(media.duration * 1000) / 1000,
  });

  const uploaded = new Set();
  const uploader = startUploader(uploaded);
  const args = buildTranscodeArgs({ input: SOURCE, demuxer, outDir: OUT, media, rungs });
  const encodeError = await run('ffmpeg', args, (line) => {
    const seconds = parseProgressLine(line);
    if (seconds !== null) state.progress = overallProgress('transcode', seconds / media.duration);
  }).then(
    () => null,
    (err) => err,
  );
  // An upload error kills ffmpeg: it is the error worth reporting.
  const uploadError = await uploader.finish(encodeError !== null).then(
    () => null,
    (err) => err,
  );
  if (uploadError) throw uploadError;
  if (encodeError) throw encodeError;

  const playlists = rungs.map((r) => `${r.name}.m3u8`);
  for (const rung of rungs) {
    const text = await fs.promises.readFile(join(OUT, `${rung.name}.m3u8`), 'utf8');
    const { segments, errors } = checkPlaylist(text, rung.name, media.duration);
    const missing = segments.find((s) => !uploaded.has(s));
    if (missing) errors.push(`${rung.name}: ${missing} was not uploaded`);
    if (errors.length > 0) throw new JobError(`Output check failed: ${errors.join('; ')}`, false);
  }
  const master = await fs.promises.readFile(join(OUT, 'master.m3u8'), 'utf8');
  const renditions = renditionsFromMaster(master, rungs);
  await run(
    'ffmpeg',
    buildPosterArgs({ input: SOURCE, demuxer, media, rung: rungs[0], output: POSTER }),
  );

  // Order of the spec: rendition playlists, master, poster.
  const finals = [
    ...playlists.map((p) => [p, join(OUT, p)]),
    ['master.m3u8', join(OUT, 'master.m3u8')],
    ['poster.jpg', POSTER],
  ];
  for (const [i, [name, file]] of finals.entries()) {
    await gateway.put(name, file);
    state.progress = overallProgress('finish', (i + 1) / finals.length);
  }
  return {
    duration_s: Math.round(media.duration * 1000) / 1000,
    width: media.width,
    height: media.height,
    renditions,
  };
}

/** Ends the job once: stops ffmpeg, reports the failure if any, cleans the disk, exits. */
async function finish(code, failure, tries) {
  if (state.exiting) return;
  state.exiting = true;
  clearInterval(state.heartbeat);
  state.child?.kill('SIGKILL');
  let exitCode = code;
  if (failure) {
    try {
      await gateway.post('/fail', failure, tries);
    } catch (err) {
      if (!(err instanceof ConflictError)) {
        log('error', 'fail not delivered', { error: err.message });
        exitCode = 1;
      }
    }
  }
  await clean().catch((err) => log('warn', 'cleanup failed', { error: err.message }));
  log('info', 'exit', { jobId: state.jobId, code: exitCode });
  process.exit(exitCode);
}

async function runJob(job) {
  const started = Date.now();
  const beat = () =>
    gateway.post('/heartbeat', { progress: state.progress }, 1).catch((err) => {
      if (err instanceof ConflictError) return finish(0);
      log('warn', 'heartbeat failed', { error: err.message });
    });
  state.heartbeat = setInterval(beat, HEARTBEAT_MS);
  beat();
  try {
    const result = await transcode(job);
    if (state.exiting) return;
    await gateway.post('/complete', result);
    log('info', 'complete', { jobId: job.jobId, seconds: (Date.now() - started) / 1000 });
    await finish(0);
  } catch (err) {
    if (state.exiting) return;
    if (err instanceof ConflictError) {
      log('info', 'superseded', { jobId: job.jobId });
      return finish(0);
    }
    const retriable = err instanceof JobError ? err.retriable : true;
    log('error', 'job failed', { jobId: job.jobId, error: err.message, retriable });
    await finish(0, { error: errorText(err.message), retriable });
  }
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > max) req.destroy(new Error('body too large'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'GET' && req.url === '/health') return reply(200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/transcode') return reply(404, { error: 'not_found' });
  let body;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch {
    return reply(400, { error: 'invalid_json' });
  }
  const parsed = parseJob(body);
  if (parsed.error) return reply(parsed.status, { error: parsed.error });
  if (state) return reply(409, { error: 'busy' });
  state = { jobId: parsed.job.jobId, progress: 0, child: null, exiting: false, heartbeat: null };
  log('info', 'job accepted', { jobId: parsed.job.jobId, videoId: parsed.job.videoId });
  reply(202, { accepted: true });
  runJob(parsed.job);
});

const shutdown = (signal) => {
  log('info', 'signal', { signal });
  if (!state) process.exit(0);
  // Rollout or stop: not the video's fault, the job goes back to the queue.
  finish(0, SHUTDOWN_FAIL, 1);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, () => log('info', 'listening', { port: PORT }));
