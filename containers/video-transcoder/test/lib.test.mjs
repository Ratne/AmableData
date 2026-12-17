import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  JobError,
  applyMeasure,
  buildPosterArgs,
  buildTranscodeArgs,
  checkFileBudget,
  checkPlaylist,
  errorText,
  h264Level,
  measureArgs,
  needsMeasure,
  overallProgress,
  parseJob,
  parseMaster,
  parseProbe,
  parseProgressLine,
  probeArgs,
  renditionsFromMaster,
  selectLadder,
  validateMedia,
} from '../lib.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const probe = (name) => parseProbe(JSON.parse(fixture(`probe-${name}.json`)));
const LADDER = [
  { name: '1080p', short: 1080, bitrate: 5000 },
  { name: '720p', short: 720, bitrate: 2800 },
  { name: '480p', short: 480, bitrate: 1400 },
];
const JOB = {
  version: 1,
  jobId: '01JOB0000000000000000000AA',
  videoId: '01VID0000000000000000000AA',
  sourceContainer: 'mp4',
  sourceSize: 29187415,
  ladder: LADDER,
  limits: { maxSegments: 20000 },
};
/** Value after an option, and every value of a repeated option. */
const opt = (args, name) => args[args.indexOf(name) + 1];
const all = (args, name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const build = (media, demuxer = 'mov') =>
  buildTranscodeArgs({
    input: '/work/source',
    demuxer,
    outDir: '/work/out',
    media,
    rungs: selectLadder(media, LADDER),
  });
/** H.264 level of every rung: `-level:v:0`, `-level:v:1`, … up to the first missing one. */
const levels = (args) => {
  const out = [];
  while (args.includes(`-level:v:${out.length}`)) out.push(opt(args, `-level:v:${out.length}`));
  return out;
};
const rejection = (fn) => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a JobError');
};

describe('parseJob', () => {
  it('accepts the version 1 contract', () => {
    expect(parseJob(JOB)).toEqual({
      job: {
        jobId: JOB.jobId,
        videoId: JOB.videoId,
        sourceContainer: 'mp4',
        sourceSize: 29187415,
        ladder: LADDER,
        maxSegments: 20000,
      },
    });
  });

  it('answers 409 to an unknown or missing version', () => {
    expect(parseJob({ ...JOB, version: 2 })).toEqual({ status: 409, error: 'unsupported_version' });
    expect(parseJob({ ...JOB, version: undefined })).toEqual({
      status: 409,
      error: 'unsupported_version',
    });
  });

  it('answers 400 to anything else malformed', () => {
    const bad = [
      null,
      { ...JOB, sourceContainer: 'avi' },
      { ...JOB, jobId: '../x' },
      { ...JOB, videoId: '' },
      { ...JOB, sourceSize: 0 },
      { ...JOB, sourceSize: 1.5 },
      { ...JOB, ladder: [] },
      { ...JOB, ladder: [{ name: '1080p', short: 720, bitrate: 2800 }] },
      { ...JOB, ladder: [LADDER[0], LADDER[0]] },
      { ...JOB, ladder: [{ name: '50p', short: 50, bitrate: 100 }] },
      { ...JOB, ladder: [{ ...LADDER[0], bitrate: '5000' }] },
      { ...JOB, limits: undefined },
      { ...JOB, limits: { maxSegments: 0 } },
    ];
    for (const body of bad) expect(parseJob(body).status ?? body).toBe(400);
  });
});

describe('parseProbe', () => {
  it('reads a landscape mp4 with audio', () => {
    expect(probe('a-landscape')).toEqual({
      videoIndex: 0,
      audioIndex: 1,
      width: 1920,
      height: 1080,
      rotation: 0,
      duration: 40,
      fps: 30,
      transfer: null,
      hdr: false,
      interlaced: false,
    });
  });

  it('swaps width and height for the display matrix rotation of a phone video', () => {
    expect(probe('b-portrait')).toMatchObject({ width: 1080, height: 1920, rotation: -90 });
  });

  it('falls back to the legacy rotate tag and flags PQ as HDR', () => {
    expect(probe('legacy-rotate-pq')).toMatchObject({
      width: 1080,
      height: 1920,
      rotation: 90,
      transfer: 'smpte2084',
      hdr: true,
      audioIndex: 1,
    });
  });

  it('flags HLG 10 bit as HDR', () => {
    expect(probe('c-hdr-hlg')).toMatchObject({ hdr: true, transfer: 'arib-std-b67' });
  });

  it('uses avg_frame_rate for variable frame rate (r_frame_rate is 60)', () => {
    expect(probe('d-vfr').fps).toBeCloseTo(124 / 3, 5);
    expect(probe('legacy-rotate-pq').fps).toBeCloseTo(29.85, 2);
  });

  it('reads a 120 fps portrait screen recording (1170x2532)', () => {
    expect(probe('h-screen-120fps')).toMatchObject({
      width: 1170,
      height: 2532,
      fps: 120,
      interlaced: false,
      audioIndex: 1,
    });
  });

  it('flags an interlaced source from field_order (1080i, top field first)', () => {
    expect(probe('i-1080i-tt')).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 25,
      interlaced: true,
    });
    const withOrder = (field_order) =>
      parseProbe({
        streams: [{ index: 0, codec_type: 'video', width: 1920, height: 1080, field_order }],
        format: { duration: '10' },
      }).interlaced;
    for (const order of ['tt', 'bb', 'tb', 'bt']) expect(withOrder(order), order).toBe(true);
    for (const order of ['progressive', 'unknown', undefined]) {
      expect(withOrder(order), String(order)).toBe(false);
    }
  });

  it('reads a webm without audio', () => {
    expect(probe('e-noaudio-360p')).toMatchObject({ audioIndex: null, width: 640, height: 360 });
  });

  it('skips a cover picture and keeps the real video stream', () => {
    expect(probe('4k-cover')).toMatchObject({
      videoIndex: 1,
      audioIndex: 2,
      width: 3840,
      height: 2160,
      hdr: false,
    });
  });

  it('falls back to r_frame_rate and to the stream duration', () => {
    const media = parseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          width: 1280,
          height: 720,
          avg_frame_rate: '0/0',
          r_frame_rate: '25/1',
          duration: '12.5',
        },
      ],
      format: { duration: 'N/A' },
    });
    expect(media).toMatchObject({ fps: 25, duration: 12.5, audioIndex: null });
  });

  it('rejects a file without video, not retriable', () => {
    const err = rejection(() => parseProbe({ streams: [{ index: 0, codec_type: 'audio' }] }));
    expect(err).toBeInstanceOf(JobError);
    expect(err.retriable).toBe(false);
    expect(rejection(() => parseProbe({}))).toBeInstanceOf(JobError);
  });
});

describe('measuring pass (browser recordings)', () => {
  // Chromium MediaRecorder WebM (variable frame rate): no duration, 1 ms time base as r_frame_rate.
  const recorded = () => probe('g-mediarecorder');
  const lines = () => fixture('measure-g-mediarecorder.txt').split('\n');

  it('is needed without a duration or with a time base read as a frame rate', () => {
    expect(recorded()).toMatchObject({ duration: null, fps: 1000, audioIndex: 1 });
    expect(needsMeasure(recorded())).toBe(true);
    // Remuxed by a tool: duration in the header, avg_frame_rate still 1000/1.
    expect(needsMeasure({ ...recorded(), duration: 8.015 })).toBe(true);
    expect(needsMeasure({ ...recorded(), duration: 8, fps: null })).toBe(true);
    for (const name of ['a-landscape', 'd-vfr', 'e-noaudio-360p', 'c-hdr-hlg']) {
      expect(needsMeasure(probe(name)), name).toBe(false);
    }
  });

  it('copies the video packets to the null muxer with the forced demuxer, no decoding', () => {
    const args = measureArgs('matroska', '/work/source', 0);
    expect(args.slice(args.indexOf('-f'), args.indexOf('-i') + 2)).toEqual([
      '-f',
      'matroska',
      '-i',
      '/work/source',
    ]);
    expect(opt(args, '-map')).toBe('0:0');
    expect(opt(args, '-c')).toBe('copy');
    expect(args.slice(-3)).toEqual(['-f', 'null', '-']);
    expect(opt(args, '-progress')).toBe('pipe:1');
  });

  it('takes the duration and the frame rate from the progress lines, then passes validation', () => {
    const media = applyMeasure(recorded(), lines());
    expect(media.duration).toBeCloseTo(7.972, 3);
    expect(media.fps).toBeCloseTo(218 / 7.972, 5);
    expect(() => validateMedia(media)).not.toThrow();
    // Without the pass the same video is refused for good.
    expect(rejection(() => validateMedia(recorded())).message).toBe(
      'Could not read the video duration.',
    );
  });

  it('keeps the probe duration and a usable probe frame rate', () => {
    const remuxed = applyMeasure({ ...recorded(), duration: 8.015 }, lines());
    expect(remuxed.duration).toBe(8.015);
    expect(remuxed.fps).toBeCloseTo(218 / 8.015, 5);
    expect(applyMeasure({ ...recorded(), fps: 25 }, lines()).fps).toBe(25);
  });

  it('leaves the duration unknown when the pass reports none (validation refuses it)', () => {
    const media = applyMeasure(recorded(), ['frame=0', 'out_time_us=N/A', 'progress=end']);
    expect(media).toMatchObject({ duration: null, fps: null });
    expect(rejection(() => validateMedia(media)).retriable).toBe(false);
  });
});

describe('validateMedia', () => {
  const base = probe('a-landscape');

  it('accepts every fixture and 4K', () => {
    for (const name of ['a-landscape', 'b-portrait', 'c-hdr-hlg', 'd-vfr', 'e-noaudio-360p']) {
      expect(() => validateMedia(probe(name))).not.toThrow();
    }
    expect(() => validateMedia(probe('4k-cover'))).not.toThrow();
    expect(() => validateMedia({ ...base, width: 4096, height: 2160 })).not.toThrow();
    expect(() => validateMedia({ ...base, duration: 6 * 3600, fps: 120 })).not.toThrow();
  });

  it('rejects over 4K on the long side, landscape or portrait', () => {
    for (const [width, height] of [
      [4097, 2160],
      [2160, 4097],
      [7680, 4320],
    ]) {
      const err = rejection(() => validateMedia({ ...base, width, height }));
      expect(err.retriable).toBe(false);
      expect(err.message).toContain('above 4K');
    }
  });

  it('rejects over 6 hours and over 120 fps', () => {
    const long = rejection(() => validateMedia({ ...base, duration: 6 * 3600 + 1 }));
    expect(long.message).toBe('The video lasts 6.0 hours: the limit is 6 hours.');
    expect(long.retriable).toBe(false);
    const fast = rejection(() => validateMedia({ ...base, fps: 240 }));
    expect(fast.message).toBe('The video has 240.00 frames per second: the limit is 120.');
    expect(rejection(() => validateMedia({ ...base, fps: 120.5 })).retriable).toBe(false);
  });

  it('accepts 120 fps (capped to 60 at encoding) and 4K60, the limits stay', () => {
    expect(() => validateMedia(probe('h-screen-120fps'))).not.toThrow();
    const uhd60 = probe('4k-cover');
    expect(uhd60.fps).toBeCloseTo(59.94, 2);
    expect(() => validateMedia(uhd60)).not.toThrow();
    expect(() => validateMedia({ ...uhd60, fps: 120 })).not.toThrow();
    expect(rejection(() => validateMedia({ ...uhd60, fps: 240 })).message).toBe(
      'The video has 240.00 frames per second: the limit is 120.',
    );
    expect(rejection(() => validateMedia({ ...uhd60, width: 7680, height: 4320 })).message).toBe(
      'The video is 7680x4320: above 4K (max 4096 px on the long side).',
    );
    const tall = rejection(() => validateMedia({ ...probe('h-screen-120fps'), height: 4100 }));
    expect(tall.message).toContain('above 4K');
    expect(tall.retriable).toBe(false);
  });

  it('rejects unreadable duration or size and tiny videos', () => {
    expect(rejection(() => validateMedia({ ...base, duration: null })).message).toContain(
      'duration',
    );
    expect(rejection(() => validateMedia({ ...base, width: 0 })).message).toContain('resolution');
    expect(rejection(() => validateMedia({ ...base, width: 176, height: 99 })).message).toContain(
      'too small',
    );
  });
});

describe('selectLadder', () => {
  const names = (media) => selectLadder(media, LADDER).map((r) => r.name);

  it('keeps every rung up to the short side after rotation', () => {
    expect(names(probe('a-landscape'))).toEqual(['1080p', '720p', '480p']);
    expect(names(probe('b-portrait'))).toEqual(['1080p', '720p', '480p']);
    expect(names(probe('4k-cover'))).toEqual(['1080p', '720p', '480p']);
    expect(names(probe('d-vfr'))).toEqual(['720p', '480p']);
    expect(names({ width: 1600, height: 900 })).toEqual(['720p', '480p']);
    expect(names({ width: 1919, height: 1079 })).toEqual(['720p', '480p']);
  });

  it('sorts the rungs from the highest', () => {
    expect(selectLadder({ width: 1920, height: 1080 }, [...LADDER].reverse())).toEqual(LADDER);
  });

  it('gives a source under the lowest rung one rung at its even short side', () => {
    expect(selectLadder(probe('e-noaudio-360p'), LADDER)).toEqual([
      { name: '360p', short: 360, bitrate: 788 },
    ]);
    expect(selectLadder({ width: 853, height: 479 }, LADDER)).toEqual([
      { name: '478p', short: 478, bitrate: 1388 },
    ]);
    expect(selectLadder({ width: 176, height: 144 }, LADDER)[0]).toMatchObject({
      name: '144p',
      bitrate: 200,
    });
  });
});

describe('h264Level', () => {
  it('picks the lowest level for the frame size and the frame rate', () => {
    expect(h264Level(1920, 1080, 30, 5000)).toBe('4.0');
    expect(h264Level(1920, 1080, 30000 / 1001, 5000)).toBe('4.0');
    expect(h264Level(1920, 1080, 60, 5000)).toBe('4.2');
    expect(h264Level(1280, 720, 30, 2800)).toBe('3.1');
    expect(h264Level(1280, 720, 60, 2800)).toBe('3.2');
    // 1620 macroblocks at 25 fps is exactly the 3.0 limit (40,500 per second).
    expect(h264Level(854, 480, 25, 1400)).toBe('3.0');
    expect(h264Level(854, 480, 30, 1400)).toBe('3.1');
    expect(h264Level(640, 360, 30, 788)).toBe('3.0');
  });

  it('goes above 4.2 for tall screens: 1080x2338 is over 8,704 macroblocks', () => {
    expect(h264Level(1080, 2338, 30, 5000)).toBe('5.0');
    expect(h264Level(1080, 2338, 60, 5000)).toBe('5.1');
    expect(h264Level(1080, 4096, 60, 5000)).toBe('5.2');
    expect(h264Level(4096, 4096, 60, 5000)).toBe('6.0');
  });

  it('respects the side limit, the bitrate and the buffer (twice the bitrate)', () => {
    // 128 macroblocks wide: over the side limit of 3.0 (sqrt(8 x 1620) = 113).
    expect(h264Level(2048, 112, 30, 200)).toBe('3.1');
    // 20,000 kbit/s with a 40,000 kbit buffer: only 4.1 (62,500 x 1.25) holds the buffer.
    expect(h264Level(640, 360, 30, 20000)).toBe('4.1');
  });
});

describe('checkFileBudget', () => {
  it('counts segments, playlists, master and poster against maxSegments', () => {
    const media = { duration: 40 };
    expect(() => checkFileBudget(media, LADDER, 29)).not.toThrow();
    const err = rejection(() => checkFileBudget(media, LADDER, 28));
    expect(err.message).toBe('The video would produce 29 files, more than the limit of 28.');
    expect(err.retriable).toBe(false);
    expect(() => checkFileBudget({ duration: 6 * 3600 }, LADDER, 20000)).not.toThrow();
  });
});

describe('buildTranscodeArgs', () => {
  it('landscape 1080p with audio: one decode, split, 3 rungs, HLS VOD', () => {
    const args = build(probe('a-landscape'));
    expect(args.slice(args.indexOf('-f'), args.indexOf('-i') + 2)).toEqual([
      '-f',
      'mov',
      '-i',
      '/work/source',
    ]);
    expect(opt(args, '-filter_complex')).toBe(
      '[0:0]split=3[s0][s1][s2];[s0]scale=-2:1080[v0];[s1]scale=-2:720[v1];[s2]scale=-2:480[v2]',
    );
    expect(all(args, '-map')).toEqual(['[v0]', '[v1]', '[v2]', '0:1', '0:1', '0:1']);
    expect(opt(args, '-c:v')).toBe('libx264');
    expect(opt(args, '-preset')).toBe('veryfast');
    expect(opt(args, '-profile:v')).toBe('high');
    expect(args).not.toContain('-level:v');
    expect(levels(args)).toEqual(['4.0', '3.1', '3.1']);
    expect(opt(args, '-pix_fmt')).toBe('yuv420p');
    expect(opt(args, '-force_key_frames')).toBe('expr:gte(t,n_forced*2)');
    expect(opt(args, '-sc_threshold')).toBe('0');
    expect(opt(args, '-fps_mode')).toBe('vfr');
    expect([opt(args, '-b:v:0'), opt(args, '-maxrate:v:0'), opt(args, '-bufsize:v:0')]).toEqual([
      '5000k',
      '5000k',
      '10000k',
    ]);
    expect([opt(args, '-b:v:1'), opt(args, '-b:v:2')]).toEqual(['2800k', '1400k']);
    expect(['-c:a', '-b:a', '-ac', '-ar'].map((o) => opt(args, o))).toEqual([
      'aac',
      '128k',
      '2',
      '48000',
    ]);
    expect(args).not.toContain('-color_trc');
    expect(args.slice(args.lastIndexOf('-f'))).toEqual([
      '-f',
      'hls',
      '-hls_time',
      '6',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'mpegts',
      '-hls_flags',
      'independent_segments+temp_file',
      '-master_pl_name',
      'master.m3u8',
      '-var_stream_map',
      'v:0,a:0,name:1080p v:1,a:1,name:720p v:2,a:2,name:480p',
      '-hls_segment_filename',
      '/work/out/%v_%05d.ts',
      '/work/out/%v.m3u8',
    ]);
    expect(opt(args, '-progress')).toBe('pipe:1');
  });

  it('portrait 1080x1920 from a phone (rotation): width is the rung', () => {
    const args = build(probe('b-portrait'));
    expect(opt(args, '-filter_complex')).toBe(
      '[0:0]split=3[s0][s1][s2];[s0]scale=1080:-2[v0];[s1]scale=720:-2[v1];[s2]scale=480:-2[v2]',
    );
    const legacy = build(probe('legacy-rotate-pq'));
    expect(opt(legacy, '-filter_complex')).toContain('[s0]scale=1080:-2[v0]');
  });

  it('10 bit HLG: tone mapped once to BT.709 before the split, 8 bit output tagged BT.709', () => {
    const args = build(probe('c-hdr-hlg'));
    expect(opt(args, '-filter_complex')).toBe(
      '[0:0]zscale=tin=arib-std-b67:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,' +
        'zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' +
        'format=yuv420p,split=3[s0][s1][s2];[s0]scale=-2:1080[v0];[s1]scale=-2:720[v1];' +
        '[s2]scale=-2:480[v2]',
    );
    expect(opt(args, '-pix_fmt')).toBe('yuv420p');
    expect(['-color_primaries', '-color_trc', '-colorspace'].map((o) => opt(args, o))).toEqual([
      'bt709',
      'bt709',
      'bt709',
    ]);
    expect(opt(build(probe('legacy-rotate-pq')), '-filter_complex')).toContain(
      'zscale=tin=smpte2084:',
    );
  });

  it('no audio: no audio map, no audio encoder, video-only variants', () => {
    const args = build({ ...probe('a-landscape'), audioIndex: null });
    expect(all(args, '-map')).toEqual(['[v0]', '[v1]', '[v2]']);
    expect(args).not.toContain('-c:a');
    expect(opt(args, '-var_stream_map')).toBe('v:0,name:1080p v:1,name:720p v:2,name:480p');
  });

  it('360p webm without audio: one rung at the source size, matroska demuxer', () => {
    const args = build(probe('e-noaudio-360p'), 'matroska');
    expect(opt(args, '-f')).toBe('matroska');
    expect(opt(args, '-filter_complex')).toBe('[0:0]split=1[s0];[s0]scale=-2:360[v0]');
    expect(all(args, '-map')).toEqual(['[v0]']);
    expect(opt(args, '-var_stream_map')).toBe('v:0,name:360p');
    expect(opt(args, '-b:v:0')).toBe('788k');
  });

  it('4K source: never above 1080p, the cover picture is not mapped', () => {
    const args = build(probe('4k-cover'), 'matroska');
    expect(opt(args, '-filter_complex')).toBe(
      '[0:1]split=3[s0][s1][s2];[s0]scale=-2:1080[v0];[s1]scale=-2:720[v1];[s2]scale=-2:480[v2]',
    );
    expect(all(args, '-map')).toEqual(['[v0]', '[v1]', '[v2]', '0:2', '0:2', '0:2']);
    // 59.94 fps: under the cap, no fps filter; levels for 60 fps.
    expect(levels(args)).toEqual(['4.2', '3.2', '3.1']);
  });

  it('120 fps portrait screen recording: capped to 60 fps before the split, levels per rung', () => {
    const args = build(probe('h-screen-120fps'));
    expect(opt(args, '-filter_complex')).toBe(
      '[0:0]fps=60,split=3[s0][s1][s2];[s0]scale=1080:-2[v0];[s1]scale=720:-2[v1];' +
        '[s2]scale=480:-2[v2]',
    );
    // 1080x2338, 720x1558, 480x1038 at 60 fps.
    expect(levels(args)).toEqual(['5.1', '4.2', '3.2']);
    expect(opt(args, '-fps_mode')).toBe('vfr');
  });

  it('60 fps and 30 fps portrait screen recordings: no fps filter, level from the real rate', () => {
    const at60 = build({ ...probe('h-screen-120fps'), fps: 60 });
    expect(opt(at60, '-filter_complex')).toMatch(/^\[0:0\]split=3/);
    expect(levels(at60)).toEqual(['5.1', '4.2', '3.2']);
    const at30 = build({ ...probe('h-screen-120fps'), fps: 30 });
    expect(levels(at30)).toEqual(['5.0', '3.2', '3.1']);
  });

  it('variable frame rate under 60 fps (average 41.3) keeps its timestamps, no fps filter', () => {
    const args = build(probe('d-vfr'));
    expect(opt(args, '-filter_complex')).toBe(
      '[0:0]split=2[s0][s1];[s0]scale=-2:720[v0];[s1]scale=-2:480[v1]',
    );
    expect(opt(args, '-fps_mode')).toBe('vfr');
    expect(levels(args)).toEqual(['3.2', '3.1']);
  });

  it('unknown frame rate: levels for 60 fps, the most the output can have', () => {
    const args = build({ ...probe('a-landscape'), fps: null });
    expect(opt(args, '-filter_complex')).toMatch(/^\[0:0\]split=3/);
    expect(levels(args)).toEqual(['4.2', '3.2', '3.1']);
  });

  it('1080i top field first: deinterlaced with bwdif (one frame per frame) before the split', () => {
    const args = build(probe('i-1080i-tt'));
    expect(opt(args, '-filter_complex')).toBe(
      '[0:0]bwdif=mode=send_frame,split=3[s0][s1][s2];[s0]scale=-2:1080[v0];' +
        '[s1]scale=-2:720[v1];[s2]scale=-2:480[v2]',
    );
    expect(levels(args)).toEqual(['4.0', '3.1', '3.0']);
  });

  it('rotated interlaced source: no bwdif, ffmpeg turns the frames before the filter graph', () => {
    for (const rotation of [90, -90, 180, 270]) {
      const media = { ...probe('i-1080i-tt'), rotation };
      expect(opt(build(media), '-filter_complex'), String(rotation)).toMatch(/^\[0:0\]split=3\[/);
      const poster = buildPosterArgs({
        input: '/s',
        demuxer: 'mov',
        media,
        rung: LADDER[0],
        output: '/p.jpg',
      });
      expect(opt(poster, '-vf'), String(rotation)).not.toContain('bwdif');
    }
    expect(opt(build({ ...probe('i-1080i-tt'), rotation: 360 }), '-filter_complex')).toMatch(
      /^\[0:0\]bwdif=mode=send_frame,split=3\[/,
    );
  });

  it('interlaced HDR at 120 fps: deinterlace, then the fps cap, then the tone mapping', () => {
    const args = build({ ...probe('c-hdr-hlg'), interlaced: true, fps: 120 });
    expect(opt(args, '-filter_complex')).toMatch(
      /^\[0:0\]bwdif=mode=send_frame,fps=60,zscale=tin=arib-std-b67:.*,format=yuv420p,split=3\[/,
    );
  });
});

describe('probe and poster arguments', () => {
  it('ffprobe forces the demuxer too', () => {
    expect(probeArgs('matroska', '/work/source')).toEqual([
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-f',
      'matroska',
      '-i',
      '/work/source',
    ]);
  });

  it('poster at 10% of the duration, top rung size, tone mapped for HDR', () => {
    const media = probe('a-landscape');
    const args = buildPosterArgs({
      input: '/work/source',
      demuxer: 'mov',
      media,
      rung: LADDER[0],
      output: '/work/poster.jpg',
    });
    expect(opt(args, '-ss')).toBe('4.000');
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(opt(args, '-f')).toBe('mov');
    expect(opt(args, '-map')).toBe('0:0');
    expect(opt(args, '-frames:v')).toBe('1');
    expect(opt(args, '-vf')).toBe('scale=-2:1080');
    expect(args.at(-1)).toBe('/work/poster.jpg');
    const poster = (m, rung) =>
      buildPosterArgs({ input: '/s', demuxer: 'mov', media: m, rung, output: '/p.jpg' });
    expect(opt(poster(probe('b-portrait'), LADDER[1]), '-vf')).toBe('scale=720:-2');
    expect(opt(poster(probe('c-hdr-hlg'), LADDER[0]), '-vf')).toMatch(
      /^zscale=tin=arib-std-b67:.*tonemap=hable.*,scale=-2:1080$/,
    );
    // Interlaced: deinterlaced like the video; the fps cap does not apply to one frame.
    expect(opt(poster(probe('i-1080i-tt'), LADDER[0]), '-vf')).toBe(
      'bwdif=mode=send_frame,scale=-2:1080',
    );
    expect(opt(poster(probe('h-screen-120fps'), LADDER[0]), '-vf')).toBe('scale=1080:-2');
  });
});

describe('progress', () => {
  it('reads out_time from -progress lines', () => {
    expect(parseProgressLine('out_time_us=12500000')).toBe(12.5);
    expect(parseProgressLine('out_time_ms=1000000\r')).toBe(1);
    expect(parseProgressLine('out_time_us=N/A')).toBeNull();
    expect(parseProgressLine('progress=continue')).toBeNull();
  });

  it('maps phases to 0..1', () => {
    expect(overallProgress('download', 0.5)).toBeCloseTo(0.05);
    expect(overallProgress('transcode', 0)).toBeCloseTo(0.1);
    expect(overallProgress('transcode', 1.4)).toBeCloseTo(0.95);
    expect(overallProgress('transcode', Number.NaN)).toBeCloseTo(0.1);
    expect(overallProgress('finish', 1)).toBe(1);
  });
});

describe('checkPlaylist', () => {
  const playlist = (count, last = 4, end = true) =>
    [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      ...Array.from({ length: count }, (_, i) => [
        `#EXTINF:${i === count - 1 ? last : 6}.000000,`,
        `720p_${String(i).padStart(5, '0')}.ts`,
      ]).flat(),
      ...(end ? ['#EXT-X-ENDLIST'] : []),
    ].join('\n');

  it('accepts the real ffmpeg playlist (40 s → 7 segments)', () => {
    const { segments, errors } = checkPlaylist(fixture('720p-a-landscape.m3u8'), '720p', 40);
    expect(errors).toEqual([]);
    expect(segments).toHaveLength(7);
    expect(segments[0]).toBe('720p_00000.ts');
  });

  it('tolerates one segment more or less than ceil(duration / 6)', () => {
    expect(checkPlaylist(playlist(8), '720p', 40).errors).toEqual([]);
    expect(checkPlaylist(playlist(6), '720p', 40).errors).toEqual([]);
    expect(checkPlaylist(playlist(5), '720p', 40).errors).toEqual(['720p: 5 segments, expected 7']);
  });

  it('requires ENDLIST, EXTM3U and only relative segment names of the rendition', () => {
    expect(checkPlaylist(playlist(7, 4, false), '720p', 40).errors).toEqual([
      '720p: missing #EXT-X-ENDLIST',
    ]);
    expect(checkPlaylist(playlist(7).slice(8), '720p', 40).errors).toContain(
      '720p: missing #EXTM3U',
    );
    const evil = playlist(7).replace('720p_00003.ts', 'https://example.com/x.ts');
    expect(checkPlaylist(evil, '720p', 40).errors).toEqual([
      '720p: unexpected URI https://example.com/x.ts',
    ]);
    expect(checkPlaylist(playlist(7), '480p', 40).errors[0]).toBe(
      '480p: unexpected URI 720p_00000.ts',
    );
  });
});

describe('master playlist', () => {
  it('reads the variants of the real ffmpeg master', () => {
    expect(parseMaster(fixture('master-a-landscape.m3u8'))).toEqual([
      { name: '1080p', width: 1920, height: 1080, bandwidth: 5597637, playlist: '1080p.m3u8' },
      { name: '720p', width: 1280, height: 720, bandwidth: 3163664, playlist: '720p.m3u8' },
      { name: '480p', width: 854, height: 480, bandwidth: 1674954, playlist: '480p.m3u8' },
    ]);
  });

  it('checks the variants against the rungs', () => {
    const rungs = [{ name: '360p', short: 360, bitrate: 788 }];
    expect(renditionsFromMaster(fixture('master-e-noaudio.m3u8'), rungs)).toEqual([
      { name: '360p', width: 640, height: 360, bandwidth: 894629, playlist: '360p.m3u8' },
    ]);
    const missing = rejection(() =>
      renditionsFromMaster(fixture('master-a-landscape.m3u8'), rungs),
    );
    expect(missing.message).toBe('Unexpected master playlist: 1080p, 480p, 720p.');
    expect(missing.retriable).toBe(false);
    const noRes = fixture('master-e-noaudio.m3u8').replace('RESOLUTION=640x360,', '');
    expect(rejection(() => renditionsFromMaster(noRes, rungs))).toBeInstanceOf(JobError);
    expect(rejection(() => renditionsFromMaster('#EXTM3U\n', rungs)).message).toBe(
      'Unexpected master playlist: no variants.',
    );
  });
});

describe('errorText', () => {
  it('caps the error at 2000 characters', () => {
    expect(errorText('x'.repeat(5000))).toHaveLength(2000);
    expect(errorText('  boom \n')).toBe('boom');
    expect(errorText('')).toBe('Unknown error');
  });
});
