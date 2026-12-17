/**
 * Pure helpers of the video transcoder (no I/O): job validation, ffprobe parsing, limits,
 * ladder selection, ffmpeg arguments, progress and playlist checks. Spec: plan/spec.md §4.4.
 */

/** Forced demuxer per `source_container`: never let ffmpeg probe the format (no hls/concat). */
export const DEMUXERS = { mp4: 'mov', mov: 'mov', webm: 'matroska', mkv: 'matroska' };
const LIMITS = { maxLongSide: 4096, maxDurationS: 6 * 3600, maxFps: 120, minShortSide: 100 };
const SEGMENT_S = 6;
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);
/** Output frame rate cap: faster sources (up to the 120 fps limit) are reduced with `fps`. */
const MAX_OUTPUT_FPS = 60;
/** ffprobe `field_order` of interlaced video (`progressive` and `unknown` are not). */
const INTERLACED = new Set(['tt', 'bb', 'tb', 'bt']);
/** VBV buffer of every rung, in seconds of its bitrate (`-bufsize`). */
const BUFFER_S = 2;
/**
 * H.264 levels from 3.0 (Rec. ITU-T H.264 Table A-1): macroblocks per second, macroblocks per
 * frame, bitrate (kbit/s) and CPB size (kbit); the High profile allows 1.25 times the last two.
 */
const H264_LEVELS = [
  ['3.0', 40_500, 1620, 10_000, 10_000],
  ['3.1', 108_000, 3600, 14_000, 14_000],
  ['3.2', 216_000, 5120, 20_000, 20_000],
  ['4.0', 245_760, 8192, 20_000, 25_000],
  ['4.1', 245_760, 8192, 50_000, 62_500],
  ['4.2', 522_240, 8704, 50_000, 62_500],
  ['5.0', 589_824, 22_080, 135_000, 135_000],
  ['5.1', 983_040, 36_864, 240_000, 240_000],
  ['5.2', 2_073_600, 36_864, 240_000, 240_000],
  ['6.0', 4_177_920, 139_264, 240_000, 240_000],
];
const RUNG_NAME = /^\d{3,4}p$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * `POST /fail` body on SIGTERM (rollout or stop): the gateway gives the attempt back while the
 * Durable Object still runs the job (apps/core/src/courses/transcode/gateway.ts).
 */
export const SHUTDOWN_FAIL = Object.freeze({ error: 'shutdown', retriable: true });

/** A job failure reported with `POST /fail`; `retriable` false = the same input would fail again. */
export class JobError extends Error {
  constructor(message, retriable) {
    super(message);
    this.retriable = retriable;
  }
}

const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

/** Validates the `POST /transcode` body: `{job}` or `{status, error}` (409 = unknown version). */
export function parseJob(body) {
  if (body === null || typeof body !== 'object') return { status: 400, error: 'invalid_body' };
  if (body.version !== 1) return { status: 409, error: 'unsupported_version' };
  const { jobId, videoId, sourceContainer, sourceSize, ladder, limits } = body;
  const rungOk = (r) =>
    r !== null &&
    typeof r === 'object' &&
    isInt(r.short, LIMITS.minShortSide, 4096) &&
    r.name === `${r.short}p` &&
    isInt(r.bitrate, 100, 100_000);
  const valid =
    typeof jobId === 'string' &&
    ID.test(jobId) &&
    typeof videoId === 'string' &&
    ID.test(videoId) &&
    Object.hasOwn(DEMUXERS, sourceContainer) &&
    isInt(sourceSize, 1, Number.MAX_SAFE_INTEGER) &&
    Array.isArray(ladder) &&
    ladder.length >= 1 &&
    ladder.length <= 8 &&
    ladder.every(rungOk) &&
    new Set(ladder.map((r) => r.short)).size === ladder.length &&
    isInt(limits?.maxSegments, 1, 1_000_000);
  if (!valid) return { status: 400, error: 'invalid_job' };
  return {
    job: {
      jobId,
      videoId,
      sourceContainer,
      sourceSize,
      ladder: ladder.map(({ name, short, bitrate }) => ({ name, short, bitrate })),
      maxSegments: limits.maxSegments,
    },
  };
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const rate = (v) => {
  const [a, b] = String(v ?? '')
    .split('/')
    .map(Number);
  return a > 0 && b > 0 ? a / b : null;
};

/** Display rotation in degrees: display matrix side data first, then the legacy `rotate` tag. */
function rotationOf(stream) {
  for (const sd of stream.side_data_list ?? []) {
    if (sd.side_data_type === 'Display Matrix' && Number.isFinite(Number(sd.rotation))) {
      return Number(sd.rotation);
    }
  }
  const tag = Number(stream.tags?.rotate);
  return Number.isFinite(tag) ? tag : 0;
}

/** Reads `ffprobe -show_format -show_streams -print_format json`. Width/height are after rotation. */
export function parseProbe(probe) {
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) throw new JobError('The file has no video stream.', false);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const rotation = rotationOf(video);
  const turned = Math.abs(Math.round(rotation)) % 180 === 90;
  const w = num(video.width) ?? 0;
  const h = num(video.height) ?? 0;
  return {
    videoIndex: video.index,
    audioIndex: audio ? audio.index : null,
    width: turned ? h : w,
    height: turned ? w : h,
    rotation,
    duration: num(probe.format?.duration) ?? num(video.duration),
    fps: rate(video.avg_frame_rate) ?? rate(video.r_frame_rate),
    transfer: video.color_transfer ?? null,
    hdr: HDR_TRANSFERS.has(video.color_transfer),
    interlaced: INTERLACED.has(video.field_order),
  };
}

/**
 * A probe without a usable duration or frame rate needs a measuring pass. Browser recordings
 * (MediaRecorder WebM) have no duration and a 1 ms time base that reads as 1000 fps.
 */
export function needsMeasure(media) {
  return !media.duration || !media.fps || media.fps >= 1000;
}

/** Measuring pass: every video packet read once, without decoding (`-c copy` to the null muxer). */
export function measureArgs(demuxer, input, videoIndex) {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-nostats',
    '-progress',
    'pipe:1',
    '-f',
    demuxer,
    '-i',
    input,
    '-map',
    `0:${videoIndex}`,
    '-c',
    'copy',
    '-f',
    'null',
    '-',
  ];
}

/**
 * Completes the probe with the `-progress` lines of the measuring pass: the duration from the
 * last `out_time`, the frame rate as frames / duration (the probe values are kept when usable).
 */
export function applyMeasure(media, lines) {
  let seconds = null;
  let frames = null;
  for (const line of lines) {
    seconds = parseProgressLine(line) ?? seconds;
    const m = /^frame=(\d+)$/.exec(line.trim());
    if (m) frames = Number(m[1]);
  }
  const duration = media.duration || (seconds > 0 ? seconds : null);
  const usable = media.fps && media.fps < 1000;
  const fps = usable ? media.fps : duration && frames ? frames / duration : null;
  return { ...media, duration, fps };
}

const even = (n) => n - (n % 2);

/** Rejects (non retriable) what the pipeline does not accept: over 4K, over 6 h, over 120 fps. */
export function validateMedia(media) {
  const { width, height, duration, fps } = media;
  if (!duration) throw new JobError('Could not read the video duration.', false);
  if (!width || !height) throw new JobError('Could not read the video resolution.', false);
  const size = `${width}x${height}`;
  if (Math.max(width, height) > LIMITS.maxLongSide) {
    throw new JobError(
      `The video is ${size}: above 4K (max ${LIMITS.maxLongSide} px on the long side).`,
      false,
    );
  }
  if (even(Math.min(width, height)) < LIMITS.minShortSide) {
    throw new JobError(
      `The video is ${size}: too small (min ${LIMITS.minShortSide} px on the short side).`,
      false,
    );
  }
  if (duration > LIMITS.maxDurationS) {
    const hours = (duration / 3600).toFixed(1);
    throw new JobError(`The video lasts ${hours} hours: the limit is 6 hours.`, false);
  }
  if (fps && fps > LIMITS.maxFps) {
    throw new JobError(
      `The video has ${fps.toFixed(2)} frames per second: the limit is ${LIMITS.maxFps}.`,
      false,
    );
  }
}

/**
 * Rungs on the short side after rotation, never above the source; a source below every rung
 * gets one rung at its own (even) short side, bitrate scaled by area from the lowest rung.
 */
export function selectLadder(media, ladder) {
  const short = Math.min(media.width, media.height);
  const rungs = ladder.filter((r) => r.short <= short).sort((a, b) => b.short - a.short);
  if (rungs.length > 0) return rungs;
  const lowest = ladder.reduce((a, b) => (a.short < b.short ? a : b));
  const s = even(short);
  const bitrate = Math.max(200, Math.round(lowest.bitrate * (s / lowest.short) ** 2));
  return [{ name: `${s}p`, short: s, bitrate }];
}

/** Files the job will upload (segments + slack, playlists, master, poster) against the limit. */
export function checkFileBudget(media, rungs, maxFiles) {
  const files = rungs.length * (Math.ceil(media.duration / SEGMENT_S) + 2) + 2;
  if (files > maxFiles) {
    throw new JobError(
      `The video would produce ${files} files, more than the limit of ${maxFiles}.`,
      false,
    );
  }
}

/** PQ/HLG to BT.709 SDR (input tagged BT.2020 whatever the source says). */
function tonemap(transfer) {
  return (
    `zscale=tin=${transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,` +
    'zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p'
  );
}

/** Landscape (or square) keeps the rung as height, portrait as width. */
function scaleTo(media, short) {
  return media.height > media.width ? `scale=${short}:-2` : `scale=-2:${short}`;
}

/** Size `scaleTo` gives: ffmpeg rounds the other side to the nearest even number. */
function rungSize(media, short) {
  const other = (a, b) => Math.round((short * a) / (b * 2)) * 2;
  return media.height > media.width
    ? [short, other(media.height, media.width)]
    : [other(media.width, media.height), short];
}

/**
 * Lowest H.264 level (High profile, from 3.0) for a rung: frame size and each side in
 * macroblocks, macroblocks per second at `fps`, `bitrate` (kbit/s) and its VBV buffer. The DPB
 * needs no check: every level holds at least 4 frames of its largest size, what `veryfast` uses.
 */
export function h264Level(width, height, fps, bitrate) {
  const w = Math.ceil(width / 16);
  const h = Math.ceil(height / 16);
  const fits = ([, mbps, frame, maxBr, cpb]) =>
    w * h <= frame &&
    Math.max(w, h) ** 2 <= 8 * frame &&
    w * h * fps <= mbps &&
    bitrate <= maxBr * 1.25 &&
    bitrate * BUFFER_S <= cpb * 1.25;
  return (H264_LEVELS.find(fits) ?? H264_LEVELS.at(-1))[0];
}

/**
 * Deinterlace (one frame per frame) only an unrotated source: ffmpeg's autorotate turns or flips
 * the frames before our filters, and bwdif on turned fields does worse than nothing.
 * shortcut: a rotated interlaced source keeps the combing of 1.0.0; the full fix is
 * `-noautorotate` with the rotation after bwdif (mirrored display matrices included).
 */
function deinterlace(media) {
  return media.interlaced && Math.round(media.rotation) % 360 === 0 && 'bwdif=mode=send_frame';
}

/**
 * Filters before the split, each only when needed: deinterlace, the 60 fps cap, HDR tone
 * mapping. Variable frame rate under the cap keeps its timestamps (`-fps_mode vfr`).
 */
function sourceFilters(media) {
  return [
    deinterlace(media),
    media.fps > MAX_OUTPUT_FPS && `fps=${MAX_OUTPUT_FPS}`,
    media.hdr && tonemap(media.transfer),
  ].filter(Boolean);
}

export function probeArgs(demuxer, input) {
  const show = ['-show_format', '-show_streams'];
  return ['-v', 'error', '-print_format', 'json', ...show, '-f', demuxer, '-i', input];
}

/**
 * One decode, one split, one H.264 encode per rung (level chosen per rung), HLS VOD with one TS
 * variant per rung.
 */
export function buildTranscodeArgs({ input, demuxer, outDir, media, rungs }) {
  const n = rungs.length;
  const audio = media.audioIndex !== null;
  // Unknown frame rate: the levels assume the most the output can have.
  const fps = Math.min(media.fps || MAX_OUTPUT_FPS, MAX_OUTPUT_FPS);
  const head = `[0:${media.videoIndex}]${[...sourceFilters(media), `split=${n}`].join(',')}`;
  const graph =
    `${head}${rungs.map((_, i) => `[s${i}]`).join('')};` +
    rungs.map((r, i) => `[s${i}]${scaleTo(media, r.short)}[v${i}]`).join(';');
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-loglevel',
    'error',
    '-nostats',
    '-progress',
    'pipe:1',
    '-f',
    demuxer,
    '-i',
    input,
    '-filter_complex',
    graph,
    ...rungs.flatMap((_, i) => ['-map', `[v${i}]`]),
    ...(audio ? rungs.flatMap(() => ['-map', `0:${media.audioIndex}`]) : []),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-force_key_frames',
    'expr:gte(t,n_forced*2)',
    '-sc_threshold',
    '0',
    // Keep source timestamps: the HLS muxer would otherwise force CFR at r_frame_rate and
    // duplicate frames of variable frame rate phone videos.
    '-fps_mode',
    'vfr',
    ...(media.hdr
      ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']
      : []),
    ...rungs.flatMap((r, i) => [
      `-b:v:${i}`,
      `${r.bitrate}k`,
      `-maxrate:v:${i}`,
      `${r.bitrate}k`,
      `-bufsize:v:${i}`,
      `${r.bitrate * BUFFER_S}k`,
      `-level:v:${i}`,
      h264Level(...rungSize(media, r.short), fps, r.bitrate),
    ]),
    ...(audio ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000'] : []),
    '-f',
    'hls',
    '-hls_time',
    String(SEGMENT_S),
    '-hls_playlist_type',
    'vod',
    '-hls_segment_type',
    'mpegts',
    '-hls_flags',
    'independent_segments+temp_file',
    '-master_pl_name',
    'master.m3u8',
    '-var_stream_map',
    rungs
      .map((r, i) => (audio ? `v:${i},a:${i},name:${r.name}` : `v:${i},name:${r.name}`))
      .join(' '),
    '-hls_segment_filename',
    `${outDir}/%v_%05d.ts`,
    `${outDir}/%v.m3u8`,
  ];
}

/**
 * Poster: the frame at 10% of the duration, at the top rung size, deinterlaced and tone mapped
 * like the video.
 */
export function buildPosterArgs({ input, demuxer, media, rung, output }) {
  const at = (media.duration * 0.1).toFixed(3);
  const filter = [
    deinterlace(media),
    media.hdr && tonemap(media.transfer),
    scaleTo(media, rung.short),
  ]
    .filter(Boolean)
    .join(',');
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-loglevel',
    'error',
    '-ss',
    at,
    '-f',
    demuxer,
    '-i',
    input,
    '-map',
    `0:${media.videoIndex}`,
    '-frames:v',
    '1',
    '-vf',
    filter,
    '-q:v',
    '3',
    '-f',
    'image2',
    output,
  ];
}

/** Seconds encoded so far from one `-progress` line (`out_time_us`/`out_time_ms` are µs), else null. */
export function parseProgressLine(line) {
  const m = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
  return m ? Number(m[1]) / 1e6 : null;
}

/** Overall progress 0..1: download 0-10%, transcode 10-95%, uploads of the last files to 100%. */
export function overallProgress(phase, fraction) {
  const f = Math.min(1, Math.max(0, fraction || 0));
  if (phase === 'download') return 0.1 * f;
  if (phase === 'transcode') return 0.1 + 0.85 * f;
  return 0.95 + 0.05 * f;
}

/**
 * Checks a rendition playlist: `#EXTM3U`, `#EXT-X-ENDLIST`, only `<name>_NNNNN.ts` URIs and
 * `#EXTINF` count = ceil(duration / 6) ± 1. Returns the segment names and the problems found.
 */
export function checkPlaylist(text, name, duration) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errors = [];
  if (lines[0] !== '#EXTM3U') errors.push(`${name}: missing #EXTM3U`);
  if (!lines.includes('#EXT-X-ENDLIST')) errors.push(`${name}: missing #EXT-X-ENDLIST`);
  const extinf = lines.filter((l) => l.startsWith('#EXTINF:')).length;
  const segments = lines.filter((l) => !l.startsWith('#'));
  const pattern = new RegExp(`^${name}_\\d{5}\\.ts$`);
  const bad = segments.find((s) => !pattern.test(s));
  if (bad !== undefined) errors.push(`${name}: unexpected URI ${bad.slice(0, 100)}`);
  if (segments.length !== extinf)
    errors.push(`${name}: ${extinf} #EXTINF for ${segments.length} URIs`);
  const expected = Math.ceil(duration / SEGMENT_S);
  if (Math.abs(extinf - expected) > 1) {
    errors.push(`${name}: ${extinf} segments, expected ${expected}`);
  }
  return { segments, errors };
}

/** Variants of the master playlist as `/complete` renditions. */
export function parseMaster(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
    const attrs = {};
    for (const m of line.slice(18).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) attrs[m[1]] = m[2];
    const playlist = lines[i + 1] ?? '';
    const name = /^(\d{3,4}p)\.m3u8$/.exec(playlist)?.[1];
    const res = /^(\d+)x(\d+)$/.exec(attrs.RESOLUTION ?? '');
    out.push({
      name: name ?? null,
      width: res ? Number(res[1]) : null,
      height: res ? Number(res[2]) : null,
      bandwidth: Number(attrs.BANDWIDTH) || null,
      playlist,
    });
  });
  return out;
}

/** Renditions of the master, checked against the rungs: one valid variant per rung. */
export function renditionsFromMaster(text, rungs) {
  const renditions = parseMaster(text);
  const names = renditions.map((r) => r.name).sort();
  const expected = rungs.map((r) => r.name).sort();
  const complete = renditions.every((r) => r.name && r.width && r.height && r.bandwidth);
  if (!complete || names.join() !== expected.join()) {
    throw new JobError(`Unexpected master playlist: ${names.join(', ') || 'no variants'}.`, false);
  }
  return renditions;
}

/** Error text for `POST /fail` (max 2000 chars). */
export function errorText(message) {
  const text = String(message ?? '').trim() || 'Unknown error';
  return text.length > 2000 ? `${text.slice(0, 1997)}...` : text;
}
