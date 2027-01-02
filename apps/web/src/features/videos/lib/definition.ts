import {
  completeVideoCta,
  VIDEO_CTA_PLACEMENTS,
  videoCtaConflicts,
  videoDefinitionSchema,
  videoPlayerSettingsSchema,
  type VideoCta,
  type VideoCtaType,
  type VideoDefinition,
  type VideoDefinitionPatch,
  type VideoMoment,
  type VideoPlayerSettings,
} from '@amable/api-types';
import type { VideoTab } from '../routes';

/** Editing of the settings of a video: what changed, what is wrong, new items. */

const SECTIONS = [
  'playback',
  'controls',
  'appearance',
  'texts',
  'poster_url',
  'chapters',
  'ctas',
  'moments',
  'exit',
  'expiry',
  'allowed_domains',
] as const satisfies ReadonlyArray<keyof VideoDefinitionPatch>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whole sections of the settings: the ones changed here and not saved yet. */
export type ChangedSections = Partial<Pick<VideoDefinition, (typeof SECTIONS)[number]>>;

/**
 * Only the sections that differ. The editor keeps these, not a copy of the
 * settings: what someone else saves meanwhile in another section shows up
 * and is never written back.
 */
export function changedSections(saved: VideoDefinition, draft: VideoDefinition): ChangedSections {
  return Object.fromEntries(
    SECTIONS.filter((key) => !same(saved[key], draft[key])).map((key) => [key, draft[key]]),
  );
}

/** What is still to save once `sent` is stored: a section changed again meanwhile stays. */
export function unsavedAfter(
  changed: ChangedSections,
  sent: VideoDefinitionPatch,
): ChangedSections {
  return Object.fromEntries(
    Object.entries(changed).filter(
      ([key, value]) => !same(value, sent[key as keyof ChangedSections]),
    ),
  );
}

type VideoProblem =
  | 'required'
  | 'link'
  | 'image'
  | 'color'
  | 'domain'
  | 'number'
  | 'endAfterStart'
  | 'overlap'
  | 'invalid';

/** The first problem of each field, by path (`ctas.0.button.url`). */
export type VideoProblems = ReadonlyMap<string, VideoProblem>;

function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (value, key) =>
      typeof value === 'object' && value !== null
        ? (value as Record<PropertyKey, unknown>)[key]
        : undefined,
    root,
  );
}

function problemOf(path: readonly PropertyKey[], value: unknown): VideoProblem {
  const field = String(path.at(-1));
  if (path[0] === 'allowed_domains') return 'domain';
  if (field === 'end_s') return 'endAfterStart';
  // The schema reports an overlap on the start of the later call to action.
  if (path[0] === 'ctas' && field === 'start_s') return 'overlap';
  if (value === null || value === undefined || value === '') return 'required';
  if (field === 'url' || field === 'button_url') return 'link';
  if (field === 'image_url' || field === 'poster_url') return 'image';
  if (typeof value === 'number') return 'number';
  if (['primary', 'on_primary', 'bar', 'controls', 'color', 'text_color'].includes(field))
    return 'color';
  return 'invalid';
}

function problemsOf(
  schema: typeof videoDefinitionSchema | typeof videoPlayerSettingsSchema,
  value: unknown,
): VideoProblems {
  const out = new Map<string, VideoProblem>();
  const parsed = schema.safeParse(value);
  if (parsed.success) return out;
  for (const issue of parsed.error.issues) {
    const path = issue.path.map(String).join('.');
    if (!out.has(path)) out.set(path, problemOf(issue.path, valueAt(value, issue.path)));
  }
  return out;
}

/** Why the settings cannot be saved yet, with the same rules as the server. */
export const definitionProblems = (definition: VideoDefinition): VideoProblems =>
  problemsOf(videoDefinitionSchema, definition);

export const playerProblems = (settings: VideoPlayerSettings): VideoProblems =>
  problemsOf(videoPlayerSettingsSchema, settings);

const TAB_OF: Readonly<Record<string, VideoTab>> = {
  playback: 'playback',
  controls: 'playback',
  appearance: 'look',
  texts: 'look',
  poster_url: 'look',
  ctas: 'ctas',
  moments: 'ctas',
  chapters: 'chapters',
  exit: 'pause',
  expiry: 'pause',
  allowed_domains: 'embed',
};

/** The tab where the first problem can be fixed. */
export function tabOfProblems(problems: VideoProblems): VideoTab | null {
  for (const path of problems.keys()) return TAB_OF[path.split('.')[0] ?? ''] ?? 'playback';
  return null;
}

/** Same rule as the server: 12 lowercase characters. */
function newItemId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => (byte % 36).toString(36)).join('');
}

const PAYLOADS = { button: null, html: null, form: null, product: null } as const;

/** The empty content of a type of call to action, ready to be filled in. */
function payloadOf(type: VideoCtaType, previous: VideoCta | null) {
  const text = previous?.button ?? previous?.product;
  const shared = { text: text?.text ?? '', subtext: text?.subtext ?? '' };
  switch (type) {
    case 'button':
      return { button: { ...shared, url: '' } };
    case 'product':
      return { product: { ...shared, checkout_id: '' } };
    case 'form':
      return { form: { form_id: '' } };
    case 'html':
      return { html: { content: '' } };
  }
}

/** Another type keeps times, place and the text of the button; what only the old type had goes away. */
export function withCtaType(cta: VideoCta, type: VideoCtaType): VideoCta {
  return type === cta.type
    ? cta
    : completeVideoCta({ ...cta, ...PAYLOADS, type, ...payloadOf(type, cta) }, newItemId);
}

/** A new call to action in the first place that is free at that second. */
export function newCta(
  ctas: readonly VideoCta[],
  type: VideoCtaType,
  label: string,
  startS: number,
): VideoCta {
  const at = (placement: VideoCta['placement']) =>
    completeVideoCta(
      { label, type, start_s: startS, placement, ...payloadOf(type, null) },
      newItemId,
    );
  const placement = VIDEO_CTA_PLACEMENTS.find(
    (place) => videoCtaConflicts([...ctas, at(place)]).length === videoCtaConflicts(ctas).length,
  );
  return at(placement ?? 'below');
}

export const newMoment = (name: string, atS: number): VideoMoment => ({
  id: newItemId(),
  name,
  at_s: atS,
  once: true,
});

/** For each call to action covered by others: their names. */
export function overlapsOf(ctas: readonly VideoCta[]): ReadonlyMap<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (a: VideoCta | undefined, b: VideoCta | undefined) => {
    if (a !== undefined && b !== undefined) out.set(a.id, [...(out.get(a.id) ?? []), b.label]);
  };
  for (const [i, j] of videoCtaConflicts(ctas)) {
    add(ctas[i], ctas[j]);
    add(ctas[j], ctas[i]);
  }
  return out;
}

/** Items with their place in the stored list, in the order of the video. */
export function byTime<T>(items: readonly T[], at: (item: T) => number): Array<[number, T]> {
  return items
    .map((item, index): [number, T] => [index, item])
    .sort(([, a], [, b]) => at(a) - at(b));
}

/** `items` with the one at `index` replaced. */
export const replaceAt = <T>(items: readonly T[], index: number, item: T): T[] =>
  items.map((current, i) => (i === index ? item : current));

/** Hostname of what was pasted (`https://www.example.com/page` → `www.example.com`), as typed when it is not an address. */
export function hostnameOf(text: string): string {
  const value = text.trim().toLowerCase();
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname;
  } catch {
    return value;
  }
}

/** Name of a new video from its file: `vsl_gennaio-v3.mp4` → `vsl gennaio v3`. */
export const nameFromFile = (filename: string): string =>
  filename
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .slice(0, 200);

/** Address of the page that hosts the video, from its iframe code. */
export function hostedPageUrl(iframe: string): string | null {
  const src = /\ssrc="(https?:\/\/[^"]+)"/.exec(iframe)?.[1];
  return src ?? null;
}

/** Names of what the server says starts after the end of the video (`ctas.0.start_s`). */
export function afterEndNames(
  definition: VideoDefinition,
  warnings: ReadonlyArray<{ readonly path: string }>,
): string[] {
  return warnings.flatMap(({ path }) => {
    const [list, index] = path.replace('chapters.items', 'chapters').split('.');
    const i = Number(index);
    const name =
      list === 'ctas'
        ? definition.ctas[i]?.label
        : list === 'moments'
          ? definition.moments[i]?.name
          : list === 'chapters'
            ? definition.chapters.items[i]?.title
            : undefined;
    return name === undefined ? [] : [name];
  });
}
