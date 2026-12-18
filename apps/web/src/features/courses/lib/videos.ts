import {
  COURSE_VIDEO_MAX_BYTES,
  type CourseVideo,
  type CourseVideoRendition,
  type CourseVideoStatus,
  type CourseVideoSummary,
} from '@amable/api-types';
import type { Locale } from '@amable/i18n/client';
import { translationLocales } from './translations';

/**
 * Lesson videos: one slot per language (null = the course language). A slot
 * holds the ready video the students see and at most one other video being
 * uploaded, waiting, processed or failed, which replaces the ready one once
 * ready itself. The server checks everything again; the checks here only spare
 * a useless upload.
 */

/** How often a video still moving on the server is read again. */
export const VIDEO_POLL_MS = 5000;

/** Extensions of the containers the server accepts (it reads the bytes to decide). */
const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm', 'mkv'];

export type VideoFileProblem = 'empty' | 'tooLarge' | 'notVideo';

/** First reason not to send this file as a lesson video, or null. */
export function videoFileProblem(file: {
  readonly name: string;
  readonly size: number;
  readonly type: string;
}): VideoFileProblem | null {
  if (file.size === 0) return 'empty';
  if (file.size > COURSE_VIDEO_MAX_BYTES) return 'tooLarge';
  const dot = file.name.lastIndexOf('.');
  const extension = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase();
  if (!file.type.startsWith('video/') && !VIDEO_EXTENSIONS.includes(extension)) return 'notVideo';
  return null;
}

export interface VideoSlot {
  /** null = the course language. */
  readonly locale: Locale | null;
  /** What the students see. */
  readonly ready: CourseVideoSummary | null;
  /** Uploading, waiting, processing or failed: it replaces `ready` once ready. */
  readonly pending: CourseVideoSummary | null;
}

/**
 * The course language first, then every other language; a video saved in the
 * base language itself (the base language changed afterwards) keeps its own
 * slot so that it stays reachable.
 */
export function videoSlots(
  base: Locale | null,
  videos: readonly CourseVideoSummary[],
): VideoSlot[] {
  const locales: Array<Locale | null> = [null, ...(base === null ? [] : translationLocales(base))];
  for (const video of videos) if (!locales.includes(video.locale)) locales.push(video.locale);
  return locales.map((locale) => {
    const own = videos.filter((video) => video.locale === locale);
    return {
      locale,
      ready: own.find((video) => video.status === 'ready') ?? null,
      pending: own.find((video) => video.status !== 'ready') ?? null,
    };
  });
}

/** Still moving on the server (parts arriving, downloaded from a URL, waiting for a slot, being processed). */
function isPendingStatus(status: CourseVideoStatus): boolean {
  return (
    status === 'uploading' ||
    status === 'importing' ||
    status === 'queued' ||
    status === 'processing'
  );
}

/**
 * Read again every few seconds: downloaded from a URL, waiting for a slot or
 * being processed (an upload moves only from its browser).
 */
export function isPolledStatus(status: CourseVideoStatus): boolean {
  return status === 'importing' || status === 'queued' || status === 'processing';
}

/**
 * The video read again has moved on from what the lesson lists (another
 * status, or gone to the trash): the lesson and the outline need a refresh.
 */
export function videoMoved(
  listed: Pick<CourseVideoSummary, 'id' | 'status'> | null,
  polled: Pick<CourseVideo, 'id' | 'status' | 'deleted_at'> | undefined,
): boolean {
  if (listed === null || polled === undefined || polled.id !== listed.id) return false;
  return polled.deleted_at !== null || polled.status !== listed.status;
}

/** Badge of a lesson in the outline: a failure first, then work in progress, then ready. */
export type LessonVideoBadge = 'failed' | 'pending' | 'ready';

export function lessonVideoBadge(
  videos: ReadonlyArray<Pick<CourseVideoSummary, 'status'>>,
): LessonVideoBadge | null {
  if (videos.some((video) => video.status === 'failed')) return 'failed';
  if (videos.some((video) => isPendingStatus(video.status))) return 'pending';
  if (videos.some((video) => video.status === 'ready')) return 'ready';
  return null;
}

/**
 * Errors the server writes in English that the admin words itself; any other
 * error comes from the processing and is shown as it is.
 */
const KNOWN_ERRORS: Readonly<Record<string, 'unavailable' | 'lessonDeleted'>> = {
  'Video processing is not available on this installation.': 'unavailable',
  'Processing stopped: the lesson was deleted.': 'lessonDeleted',
};

export function knownVideoError(error: string | null): 'unavailable' | 'lessonDeleted' | null {
  return error === null ? null : (KNOWN_ERRORS[error] ?? null);
}

/** `4:05`, `1:02:05`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${String(h)}:${String(m).padStart(2, '0')}:${s}` : `${String(m)}:${s}`;
}

/** Rendition names, best first: `1080p · 720p · 480p`. */
export function renditionNames(renditions: readonly CourseVideoRendition[]): string {
  return [...renditions]
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .map((rendition) => rendition.name)
    .join(' · ');
}

export interface QualityLevel {
  /** Index of the level in the player. */
  readonly index: number;
  /** Short side, as the renditions are named (a vertical 1080x1920 video is `1080p`). */
  readonly label: string;
}

/** Quality choices of the player, best first. */
export function qualityLevels(
  levels: ReadonlyArray<{ readonly width: number; readonly height: number }>,
): QualityLevel[] {
  return levels
    .map((level, index) => ({ index, side: Math.min(level.width, level.height) }))
    .filter((level) => level.side > 0)
    .sort((a, b) => b.side - a.side)
    .map(({ index, side }) => ({ index, label: `${String(side)}p` }));
}

/**
 * How the browser plays HLS: with Media Source Extensions (the bundled
 * player), natively (Safari on older iPhones), or not at all.
 */
export function playbackMode(support: {
  readonly mse: boolean;
  readonly nativeHls: boolean;
}): 'mse' | 'native' | 'none' {
  if (support.mse) return 'mse';
  return support.nativeHls ? 'native' : 'none';
}
