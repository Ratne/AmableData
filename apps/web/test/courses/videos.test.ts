import { COURSE_VIDEO_MAX_BYTES, type CourseVideoSummary } from '@amable/api-types';
import { loadCatalog } from '@amable/i18n/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { VideoBadge } from '../../src/features/courses/components/common';
import {
  formatDuration,
  isPolledStatus,
  knownVideoError,
  lessonVideoBadge,
  playbackMode,
  qualityLevels,
  renditionNames,
  videoFileProblem,
  videoMoved,
  videoSlots,
} from '../../src/features/courses/lib/videos';
import { I18nProvider } from '../../src/i18n';

const video = (
  id: string,
  status: CourseVideoSummary['status'],
  locale: CourseVideoSummary['locale'] = null,
): CourseVideoSummary => ({
  id,
  locale,
  status,
  progress: null,
  duration_s: null,
  replaces_id: null,
});

describe('video file checks before the upload', () => {
  const file = (name: string, size: number, type = '') => ({ name, size, type });

  it('takes videos up to 10 GiB by type or extension', () => {
    expect(videoFileProblem(file('lesson.mp4', 1, 'video/mp4'))).toBeNull();
    expect(videoFileProblem(file('IMG_0001.MOV', 5))).toBeNull();
    expect(videoFileProblem(file('clip.mkv', 5))).toBeNull();
    expect(videoFileProblem(file('no-extension', 5, 'video/webm'))).toBeNull();
    expect(videoFileProblem(file('big.mp4', COURSE_VIDEO_MAX_BYTES))).toBeNull();
  });

  it('names the first problem: empty, over 10 GiB, not a video', () => {
    expect(videoFileProblem(file('empty.mp4', 0))).toBe('empty');
    expect(videoFileProblem(file('big.mp4', COURSE_VIDEO_MAX_BYTES + 1))).toBe('tooLarge');
    expect(videoFileProblem(file('slides.pdf', 5, 'application/pdf'))).toBe('notVideo');
    expect(videoFileProblem(file('mp4', 5))).toBe('notVideo');
  });
});

describe('video slots of a lesson', () => {
  it('lists the course language first, then the other languages, empty when there is no video', () => {
    expect(videoSlots('it', []).map((slot) => slot.locale)).toEqual([null, 'en', 'es']);
    expect(videoSlots('it', []).every((slot) => slot.ready === null && slot.pending === null)).toBe(
      true,
    );
  });

  it('only offers the course language while it is unknown', () => {
    expect(videoSlots(null, []).map((slot) => slot.locale)).toEqual([null]);
  });

  it('puts the ready video and the one on its way side by side in their language', () => {
    const slots = videoSlots('en', [
      video('R', 'ready'),
      video('P', 'processing'),
      video('S', 'failed', 'es'),
    ]);
    expect(slots[0]).toMatchObject({ locale: null, ready: { id: 'R' }, pending: { id: 'P' } });
    expect(slots[1]).toMatchObject({ locale: 'it', ready: null, pending: null });
    expect(slots[2]).toMatchObject({ locale: 'es', ready: null, pending: { id: 'S' } });
  });

  it('keeps a slot for a video saved in what is now the course language', () => {
    const slots = videoSlots('it', [video('X', 'ready', 'it')]);
    expect(slots.map((slot) => slot.locale)).toEqual([null, 'en', 'es', 'it']);
    expect(slots[3]?.ready?.id).toBe('X');
  });
});

describe('video status', () => {
  it('polls only while the server moves the video', () => {
    expect(isPolledStatus('queued')).toBe(true);
    expect(isPolledStatus('processing')).toBe(true);
    // Downloaded by the server from a URL: it moves without the browser.
    expect(isPolledStatus('importing')).toBe(true);
    expect(isPolledStatus('uploading')).toBe(false);
    expect(isPolledStatus('ready')).toBe(false);
    expect(isPolledStatus('failed')).toBe(false);
  });

  it('asks for a refresh when the polled video left the listed status or went to the trash', () => {
    const listed = { id: 'V', status: 'queued' as const };
    expect(videoMoved(listed, { id: 'V', status: 'queued', deleted_at: null })).toBe(false);
    expect(videoMoved(listed, { id: 'V', status: 'processing', deleted_at: null })).toBe(true);
    expect(
      videoMoved(listed, { id: 'V', status: 'queued', deleted_at: '2026-12-16T10:00:00Z' }),
    ).toBe(true);
    // Another video (the slot changed meanwhile), nothing read yet, nothing listed.
    expect(videoMoved(listed, { id: 'W', status: 'ready', deleted_at: null })).toBe(false);
    expect(videoMoved(listed, undefined)).toBe(false);
    expect(videoMoved(null, { id: 'V', status: 'ready', deleted_at: null })).toBe(false);
  });

  it('badges a lesson with a failure first, then work in progress, then ready', () => {
    expect(lessonVideoBadge([])).toBeNull();
    expect(lessonVideoBadge([video('a', 'ready')])).toBe('ready');
    expect(lessonVideoBadge([video('a', 'ready'), video('b', 'uploading')])).toBe('pending');
    expect(lessonVideoBadge([video('a', 'importing')])).toBe('pending');
    expect(lessonVideoBadge([video('a', 'queued'), video('b', 'failed', 'en')])).toBe('failed');
  });

  it('words the errors it knows and leaves the others to the processing message', () => {
    expect(knownVideoError('Video processing is not available on this installation.')).toBe(
      'unavailable',
    );
    expect(knownVideoError('Processing stopped: the lesson was deleted.')).toBe('lessonDeleted');
    expect(knownVideoError('The video has 240.00 frames per second: the limit is 120.')).toBeNull();
    expect(knownVideoError(null)).toBeNull();
  });
});

describe('video facts', () => {
  it('formats durations as minutes and seconds, with hours when needed', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65.9)).toBe('1:05');
    expect(formatDuration(3599)).toBe('59:59');
    expect(formatDuration(3725)).toBe('1:02:05');
  });

  it('lists the renditions best first', () => {
    const rendition = (name: string, width: number, height: number) => ({
      name,
      width,
      height,
      bandwidth: 1,
      playlist: `${name}.m3u8`,
    });
    expect(
      renditionNames([
        rendition('480p', 854, 480),
        rendition('1080p', 1920, 1080),
        rendition('720p', 1280, 720),
      ]),
    ).toBe('1080p · 720p · 480p');
  });

  it('names the player qualities by their short side, vertical videos included, best first', () => {
    expect(
      qualityLevels([
        { width: 480, height: 854 },
        { width: 1080, height: 1920 },
        { width: 720, height: 1280 },
      ]),
    ).toEqual([
      { index: 1, label: '1080p' },
      { index: 2, label: '720p' },
      { index: 0, label: '480p' },
    ]);
    expect(qualityLevels([{ width: 0, height: 0 }])).toEqual([]);
  });

  it('plays with Media Source Extensions, natively without them, or not at all', () => {
    expect(playbackMode({ mse: true, nativeHls: true })).toBe('mse');
    expect(playbackMode({ mse: false, nativeHls: true })).toBe('native');
    expect(playbackMode({ mse: false, nativeHls: false })).toBe('none');
  });
});

describe('video badge of a lesson row', () => {
  beforeAll(async () => {
    // The provider renders once the catalog is loaded; static rendering needs it ready.
    await loadCatalog('en');
  });

  const render = (videos: readonly CourseVideoSummary[]) =>
    renderToStaticMarkup(createElement(I18nProvider, null, createElement(VideoBadge, { videos })));

  it('shows an icon with a short text in every width, and nothing without videos', () => {
    expect(render([])).toBe('');
    const html = render([video('a', 'ready'), video('b', 'processing', 'en')]);
    expect(html).toContain('Preparing');
    expect(html).toContain('title="A video is uploading or being processed"');
    expect(html).toContain('<svg');
    // No responsive hiding: the badge stays on narrow screens.
    expect(html).not.toMatch(/[\s"](?:sm:|md:|lg:)?hidden[\s"]/);
    expect(render([video('a', 'failed')])).toContain('Video error');
  });
});
