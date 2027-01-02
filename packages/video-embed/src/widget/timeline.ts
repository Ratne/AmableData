import type { PublicVideoCta, PublicVideoDefinition, VideoChapter } from '@amable/api-types';
import { videoBucketCount, videoBucketSeconds } from '@amable/api-types/video-steps';

/** Rules of the timeline of a video, pure: what shows at a second, the bar, where it starts again. */

type Curve = PublicVideoDefinition['controls']['bar_curve'];
const CURVE: Record<Curve, number> = { linear: 1, light: 1.5, medium: 2.2, strong: 3.2 };

/** Filled share of the bar at a share of the video: ahead at the start, always 1 at the end. */
export function barShare(share: number, curve: Curve): number {
  return 1 - (1 - Math.min(1, Math.max(0, share))) ** CURVE[curve];
}

const RESUME_MIN_S = 10;
const RESUME_MAX_SHARE = 0.95;

/** Where a visitor who comes back can start again; null from the start or from the end. */
export function resumePoint(saved: number | null, duration: number): number | null {
  return saved !== null && saved > RESUME_MIN_S && saved < duration * RESUME_MAX_SHARE
    ? saved
    : null;
}

export interface Position {
  /** Second on screen; null before the video ever started. */
  readonly seconds: number | null;
  /** Furthest second reached by this browser, earlier visits included; -1 for none. */
  readonly reached: number;
  /** As `reached`, when this visit began. */
  readonly before: number;
  readonly ended: boolean;
  /** In this visit, or already sent from this browser (forms). */
  readonly closed: ReadonlySet<string>;
}

const inWindow = (cta: PublicVideoCta, second: number): boolean =>
  second >= cta.start_s && (cta.end_s === null || second < cta.end_s);

/** The window of the call to action includes the second on screen. */
export const isCurrent = (cta: PublicVideoCta, at: Position): boolean =>
  at.seconds !== null && inWindow(cta, at.seconds);

/**
 * Calls to action on screen, at most one per place. The one of the current
 * second wins over one that only stays because it was already shown.
 */
export function visibleCtas(ctas: readonly PublicVideoCta[], at: Position): PublicVideoCta[] {
  const places = new Map<string, PublicVideoCta>();
  for (const cta of ctas) {
    if (at.closed.has(cta.id) || (at.ended && !cta.after_end)) continue;
    if (cta.once && cta.start_s <= at.before) continue;
    const current = isCurrent(cta, at);
    if (!current && !(cta.sticky && at.reached >= 0 && inWindow(cta, at.reached))) continue;
    if (current || !places.has(cta.placement)) places.set(cta.placement, cta);
  }
  return [...places.values()];
}

export function currentChapter(chapters: readonly VideoChapter[], second: number): number {
  return chapters.reduce((found, chapter, i) => (chapter.start_s <= second ? i : found), -1);
}

/** `[first, last]` ranges of a set of steps, for the events. */
export function ranges(steps: Iterable<number>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const step of [...steps].sort((a, b) => a - b)) {
    const last = out[out.length - 1]; // `at` is missing in Safari 15.
    if (last !== undefined && step === last[1] + 1) last[1] = step;
    else out.push([step, step]);
  }
  return out;
}

/** Step of the statistics a second belongs to. */
export const stepOf = (second: number, duration: number): number =>
  Math.min(videoBucketCount(duration) - 1, Math.floor(second / videoBucketSeconds(duration)));

/** `m:ss`, `h:mm:ss`, or `d h:mm:ss` from a day on. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const two = (value: number) => String(value).padStart(2, '0');
  const days = Math.floor(whole / 86_400);
  const hours = Math.floor((whole % 86_400) / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const end = `${hours > 0 || days > 0 ? two(minutes) : String(minutes)}:${two(whole % 60)}`;
  if (days > 0) return `${String(days)}d ${two(hours)}:${end}`;
  return hours > 0 ? `${String(hours)}:${end}` : end;
}

/** `EMBED_ID:SECONDS` of `data-amable-show-at` and `data-amable-hide-at`; `14:40` works as well as `880`. */
export function readMark(value: string): { id: string; seconds: number } | null {
  const match = /^\s*([A-Za-z0-9_-]+)\s*:\s*((?:\d+:){0,2}\d+(?:\.\d+)?)\s*$/.exec(value);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return {
    id: match[1],
    seconds: match[2].split(':').reduce((total, part) => total * 60 + Number(part), 0),
  };
}

export interface Cue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  lrm: '',
  rlm: '',
};

/** Cues of a WebVTT file (as the core stores it), texts without markup. */
export function readCues(vtt: string): Cue[] {
  const time = (raw: string) =>
    raw.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return vtt
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .flatMap((block) => {
      const lines = block.split('\n');
      const at = lines.findIndex((line) => line.includes('-->'));
      const match = /^\s*([\d:.]+)\s+-->\s+([\d:.]+)/.exec(lines[at] ?? '');
      if (match?.[1] === undefined || match[2] === undefined) return [];
      const text = lines
        .slice(at + 1)
        .join('\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&(\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
        .trim();
      return text === '' ? [] : [{ start: time(match[1]), end: time(match[2]), text }];
    });
}
