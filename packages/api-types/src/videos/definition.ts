import { LOCALE_SETTINGS } from '@amable/i18n/locale';
import { z } from 'zod';

/**
 * Settings of a video (playback, controls, look, chapters, calls to action,
 * moments, expiry, allowed domains), stored as one JSON document on the video.
 * The public page never receives it whole: see `publicVideoDefinition`.
 */

export const VIDEO_DEFINITION_VERSION = 1;
export const VIDEO_MAX_CTAS = 50;
export const VIDEO_MAX_MOMENTS = 50;
export const VIDEO_MAX_CHAPTERS = 100;
export const VIDEO_MAX_DOMAINS = 50;
export const VIDEO_CTA_HTML_MAX = 20_000;
const MAX_SECONDS = 86_400;

/** Stable id of a call to action or moment: renaming it keeps its statistics. */
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const videoItemIdSchema = z.string().regex(ITEM_ID_RE);

const seconds = z.number().min(0).max(MAX_SECONDS);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected #rrggbb');
const text = (max: number) => z.string().trim().max(max);
/** Web links, paths, anchors, mail and phone links: never a script. */
const linkSchema = z
  .string()
  .trim()
  .max(2000)
  .regex(/^(?:https?:\/\/[^\s]+|\/(?!\/)[^\s]*|#[^\s]*|mailto:[^\s]+|tel:[^\s]+)$/i, 'expected a link');
const optionalLink = z.union([z.literal(''), linkSchema]);
const imageUrl = z.union([
  z.literal(''),
  z.string().trim().max(2000).regex(/^https?:\/\/[^\s"'<>\\]+$/i, 'expected an image URL'),
]);

/** Hostname, a subdomain included: `example.com` also allows `www.example.com` and `go.example.com`. */
const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63})$/, 'expected a domain such as example.com');

export const VIDEO_AUTOPLAY_MODES = ['muted', 'sound', 'off'] as const;
export const VIDEO_RESUME_MODES = ['ask', 'auto', 'off'] as const;
export const VIDEO_SEEKING_MODES = ['never', 'returning', 'always'] as const;
/** `linear` is the real time; the others run ahead at the start and always end with the video. */
export const VIDEO_BAR_CURVES = ['linear', 'light', 'medium', 'strong'] as const;
export const VIDEO_LANGUAGES = LOCALE_SETTINGS;

export const videoPlaybackSchema = z.strictObject({
  /** `muted`: starts silent with a prompt over it; `sound`: tries with audio, else as `muted`. */
  autoplay: z.enum(VIDEO_AUTOPLAY_MODES),
  /** What a click on the silent preview does. */
  on_unmute: z.enum(['restart', 'continue']),
  resume: z.enum(VIDEO_RESUME_MODES),
  /** Pauses when the visitor leaves the browser tab. */
  smart_pause: z.boolean(),
  /** Back on the tab: asks, or plays again on its own. */
  smart_pause_return: z.enum(['ask', 'auto']),
  loop: z.boolean(),
  /** Share of the video that counts as completed. */
  completion_percent: z.number().int().min(50).max(100),
});

export const videoControlsSchema = z.strictObject({
  play: z.boolean(),
  rewind: z.boolean(),
  volume: z.boolean(),
  time: z.boolean(),
  speed: z.boolean(),
  quality: z.boolean(),
  captions: z.boolean(),
  fullscreen: z.boolean(),
  bar: z.boolean(),
  bar_curve: z.enum(VIDEO_BAR_CURVES),
  /** Who can move along the video; `returning`: who already watched part of it in another visit. */
  seeking: z.enum(VIDEO_SEEKING_MODES),
});

export const videoAppearanceSchema = z.strictObject({
  primary: color,
  on_primary: color,
  bar: color,
  controls: color,
  overlay: z.enum(['dark', 'light']),
  radius: z.number().int().min(0).max(40),
  play_size: z.enum(['small', 'medium', 'large']),
  /** Language of the built-in texts; `auto` follows the browser of the visitor. */
  language: z.enum(VIDEO_LANGUAGES),
});

/** Texts of the player; empty uses the built-in one in the language of the visitor. */
export const VIDEO_TEXT_KEYS = [
  'unmute_title',
  'unmute_subtitle',
  'resume_title',
  'resume_continue',
  'resume_restart',
  'pause_title',
  'pause_continue',
] as const;
export const videoTextsSchema = z.strictObject({
  unmute_title: text(120),
  unmute_subtitle: text(120),
  resume_title: text(120),
  resume_continue: text(60),
  resume_restart: text(60),
  pause_title: text(120),
  pause_continue: text(60),
});

export const videoChapterSchema = z.strictObject({ title: text(120).min(1), start_s: seconds });
export type VideoChapter = z.infer<typeof videoChapterSchema>;

export const videoChaptersSchema = z.strictObject({
  items: z.array(videoChapterSchema).max(VIDEO_MAX_CHAPTERS),
  show: z.enum(['menu', 'below', 'off']),
  /** A chapter can be clicked even when the visitor cannot move along the bar. */
  seek: z.boolean(),
});

export const VIDEO_CTA_TYPES = ['button', 'html', 'form', 'product'] as const;
export type VideoCtaType = (typeof VIDEO_CTA_TYPES)[number];
export const VIDEO_CTA_PLACEMENTS = ['below', 'overlay_bottom', 'overlay_center'] as const;
export type VideoCtaPlacement = (typeof VIDEO_CTA_PLACEMENTS)[number];

export const videoCtaButtonSchema = z.strictObject({
  text: text(120).min(1),
  subtext: text(160),
  url: linkSchema,
  new_tab: z.boolean(),
  color: color,
  text_color: color,
  size: z.enum(['medium', 'large']),
});
export const videoCtaHtmlSchema = z.strictObject({
  content: z.string().min(1).max(VIDEO_CTA_HTML_MAX),
  /** Shown in a sandboxed frame: its code cannot touch the page. */
  isolated: z.boolean(),
});
export const videoCtaFormSchema = z.strictObject({
  form_id: z.string().min(1).max(64),
  /** The video goes on after the form is sent. */
  resume_on_submit: z.boolean(),
});
/** A checkout of the workspace, opened over the page by its button. */
export const videoCtaProductSchema = z.strictObject({
  checkout_id: z.string().min(1).max(64),
  text: text(120).min(1),
  subtext: text(160),
  color: color,
  text_color: color,
});
export const videoCountdownSchema = z.strictObject({
  /** `relative`: minutes from when this visitor first saw it; `absolute`: the same deadline for everyone. */
  kind: z.enum(['relative', 'absolute']),
  minutes: z.number().int().min(1).max(10_080),
  deadline: z.iso.datetime({ offset: true }).nullable(),
  text: text(160),
  on_expire: z.enum(['hide', 'text', 'redirect']),
  expired_text: text(200),
  url: optionalLink,
});
export type VideoCountdown = z.infer<typeof videoCountdownSchema>;

export const videoCtaSchema = z.strictObject({
  id: videoItemIdSchema,
  /** Name in the reports, never shown to the visitors. */
  label: text(120).min(1),
  type: z.enum(VIDEO_CTA_TYPES),
  start_s: seconds,
  /** Null: until the end. */
  end_s: seconds.nullable(),
  placement: z.enum(VIDEO_CTA_PLACEMENTS),
  pause_on_show: z.boolean(),
  /** Once shown it stays when the visitor goes back or returns later. */
  sticky: z.boolean(),
  /** Still there when the video ends. */
  after_end: z.boolean(),
  /** Only in the first visit that reaches it. */
  once: z.boolean(),
  /** The one named by `type` is required. */
  button: videoCtaButtonSchema.nullable(),
  html: videoCtaHtmlSchema.nullable(),
  form: videoCtaFormSchema.nullable(),
  product: videoCtaProductSchema.nullable(),
  countdown: videoCountdownSchema.nullable(),
});
export type VideoCta = z.infer<typeof videoCtaSchema>;

export const videoMomentSchema = z.strictObject({
  id: videoItemIdSchema,
  /** Name used by automations and by the page script. */
  name: text(80).min(1),
  at_s: seconds,
  /** One time per visitor, not at every visit. */
  once: z.boolean(),
});
export type VideoMoment = z.infer<typeof videoMomentSchema>;

/** Shown over the video when the visitor pauses it. */
export const videoExitSchema = z.strictObject({
  enabled: z.boolean(),
  image_url: imageUrl,
  title: text(160),
  subtitle: text(300),
  button_text: text(80),
  button_url: optionalLink,
  new_tab: z.boolean(),
});

export const videoExpirySchema = z.strictObject({
  at: z.iso.datetime({ offset: true }).nullable(),
  mode: z.enum(['message', 'redirect']),
  text: text(300),
  url: optionalLink,
});

/** The reusable part of the settings: what a template stores. */
export const videoPlayerSettingsSchema = z.strictObject({
  playback: videoPlaybackSchema,
  controls: videoControlsSchema,
  appearance: videoAppearanceSchema,
  texts: videoTextsSchema,
});
export type VideoPlayerSettings = z.infer<typeof videoPlayerSettingsSchema>;

const definitionObject = z.strictObject({
  schema_version: z.literal(VIDEO_DEFINITION_VERSION),
  ...videoPlayerSettingsSchema.shape,
  /** Empty: the frame made by the processing. */
  poster_url: imageUrl,
  chapters: videoChaptersSchema,
  ctas: z.array(videoCtaSchema).max(VIDEO_MAX_CTAS),
  moments: z.array(videoMomentSchema).max(VIDEO_MAX_MOMENTS),
  exit: videoExitSchema,
  expiry: videoExpirySchema,
  /** Websites that may show the video; empty: any. */
  allowed_domains: z.array(domainSchema).max(VIDEO_MAX_DOMAINS),
});

/** When a call to action is on screen, on the timeline of the video. */
const windowOf = (cta: Pick<VideoCta, 'start_s' | 'end_s'>): [number, number] => [
  cta.start_s,
  cta.end_s ?? Number.POSITIVE_INFINITY,
];

/** Pairs of calls to action that would cover each other: same place, overlapping times. */
export function videoCtaConflicts(
  ctas: ReadonlyArray<Pick<VideoCta, 'start_s' | 'end_s' | 'placement'>>,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  ctas.forEach((a, i) => {
    ctas.slice(i + 1).forEach((b, offset) => {
      if (a.placement !== b.placement) return;
      const [fromA, toA] = windowOf(a);
      const [fromB, toB] = windowOf(b);
      if (fromA < toB && fromB < toA) out.push([i, i + 1 + offset]);
    });
  });
  return out;
}

export const videoDefinitionSchema = definitionObject.superRefine((def, ctx) => {
  const issue = (path: Array<string | number>, message: string) =>
    ctx.addIssue({ code: 'custom', path, message });
  def.ctas.forEach((cta, i) => {
    if (cta.end_s !== null && cta.end_s <= cta.start_s) issue(['ctas', i, 'end_s'], 'must be after start_s');
    if (cta[cta.type] === null) issue(['ctas', i, cta.type], `required when type is ${cta.type}`);
    const countdown = cta.countdown;
    if (countdown?.kind === 'absolute' && countdown.deadline === null)
      issue(['ctas', i, 'countdown', 'deadline'], 'required when kind is absolute');
    if (countdown?.on_expire === 'redirect' && countdown.url === '')
      issue(['ctas', i, 'countdown', 'url'], 'required when on_expire is redirect');
  });
  for (const [, b] of videoCtaConflicts(def.ctas))
    issue(['ctas', b, 'start_s'], 'overlaps another call to action in the same place');
  if (def.expiry.mode === 'redirect' && def.expiry.at !== null && def.expiry.url === '')
    issue(['expiry', 'url'], 'required when mode is redirect');
  const unique = (list: ReadonlyArray<{ id: string }>, key: string) => {
    const seen = new Set<string>();
    list.forEach((item, i) => {
      if (seen.has(item.id)) issue([key, i, 'id'], 'duplicate id');
      seen.add(item.id);
    });
  };
  unique(def.ctas, 'ctas');
  unique(def.moments, 'moments');
});
export type VideoDefinition = z.infer<typeof videoDefinitionSchema>;

/** A call to action as sent by a client: what is left out gets its default, `id` is made by the server. */
export const videoCtaInputSchema = videoCtaSchema
  .partial()
  .extend({
    label: videoCtaSchema.shape.label,
    type: videoCtaSchema.shape.type,
    start_s: videoCtaSchema.shape.start_s,
    button: videoCtaButtonSchema.partial().required({ text: true, url: true }).nullable().optional(),
    html: videoCtaHtmlSchema.partial().required({ content: true }).nullable().optional(),
    form: videoCtaFormSchema.partial().required({ form_id: true }).nullable().optional(),
    product: videoCtaProductSchema.partial().required({ checkout_id: true, text: true }).nullable().optional(),
    countdown: videoCountdownSchema.partial().nullable().optional(),
  })
  .strict();
export type VideoCtaInput = z.infer<typeof videoCtaInputSchema>;
export const videoMomentInputSchema = videoMomentSchema.partial().required({ name: true, at_s: true });

const playerPatchShape = {
  playback: videoPlaybackSchema.partial().optional(),
  controls: videoControlsSchema.partial().optional(),
  appearance: videoAppearanceSchema.partial().optional(),
  texts: videoTextsSchema.partial().optional(),
};
export const videoPlayerSettingsPatchSchema = z.strictObject(playerPatchShape);
export type VideoPlayerSettingsPatch = z.infer<typeof videoPlayerSettingsPatchSchema>;

/**
 * Changes to the settings: each section given is merged into the stored one,
 * lists (`ctas`, `moments`, `chapters.items`, `allowed_domains`) are replaced
 * whole. The result is checked as a whole (times, overlaps, required parts).
 */
export const videoDefinitionPatchSchema = z.strictObject({
  ...playerPatchShape,
  poster_url: imageUrl.optional(),
  chapters: videoChaptersSchema.partial().optional(),
  ctas: z.array(videoCtaInputSchema).max(VIDEO_MAX_CTAS).optional(),
  moments: z.array(videoMomentInputSchema).max(VIDEO_MAX_MOMENTS).optional(),
  exit: videoExitSchema.partial().optional(),
  expiry: videoExpirySchema.partial().optional(),
  allowed_domains: z.array(domainSchema).max(VIDEO_MAX_DOMAINS).optional(),
});
export type VideoDefinitionPatch = z.infer<typeof videoDefinitionPatchSchema>;

// --------------------------------------------------------------- defaults

export const VIDEO_PLAYER_DEFAULTS: VideoPlayerSettings = {
  playback: {
    autoplay: 'muted',
    on_unmute: 'restart',
    resume: 'ask',
    smart_pause: true,
    smart_pause_return: 'ask',
    loop: false,
    completion_percent: 95,
  },
  controls: {
    play: true,
    rewind: false,
    volume: true,
    time: false,
    speed: false,
    quality: false,
    captions: true,
    fullscreen: false,
    bar: true,
    bar_curve: 'medium',
    seeking: 'never',
  },
  appearance: {
    primary: '#e8a34e',
    on_primary: '#1d1408',
    bar: '#e8a34e',
    controls: '#0c0d12',
    overlay: 'dark',
    radius: 12,
    play_size: 'medium',
    language: 'auto',
  },
  texts: {
    unmute_title: '',
    unmute_subtitle: '',
    resume_title: '',
    resume_continue: '',
    resume_restart: '',
    pause_title: '',
    pause_continue: '',
  },
};

const CTA_DEFAULTS: Omit<VideoCta, 'id' | 'label' | 'type' | 'start_s'> = {
  end_s: null,
  placement: 'below',
  pause_on_show: false,
  sticky: true,
  after_end: true,
  once: false,
  button: null,
  html: null,
  form: null,
  product: null,
  countdown: null,
};
const BUTTON_COLORS = { color: '#d44f11', text_color: '#ffffff' };
const COUNTDOWN_DEFAULTS: VideoCountdown = {
  kind: 'relative',
  minutes: 15,
  deadline: null,
  text: '',
  on_expire: 'hide',
  expired_text: '',
  url: '',
};

export const defaultVideoDefinition = (): VideoDefinition => ({
  schema_version: VIDEO_DEFINITION_VERSION,
  ...VIDEO_PLAYER_DEFAULTS,
  poster_url: '',
  chapters: { items: [], show: 'menu', seek: false },
  ctas: [],
  moments: [],
  exit: {
    enabled: false,
    image_url: '',
    title: '',
    subtitle: '',
    button_text: '',
    button_url: '',
    new_tab: false,
  },
  expiry: { at: null, mode: 'message', text: '', url: '' },
  allowed_domains: [],
});

/** A call to action with every field, from what a client sent. */
export function completeVideoCta(input: VideoCtaInput, newId: () => string): VideoCta {
  const { id, button, html, form, product, countdown, ...rest } = input;
  return {
    ...CTA_DEFAULTS,
    ...dropUndefined(rest),
    id: id ?? newId(),
    label: input.label,
    type: input.type,
    start_s: input.start_s,
    button: button ? { subtext: '', new_tab: false, size: 'large', ...BUTTON_COLORS, ...button } : null,
    html: html ? { isolated: false, ...html } : null,
    form: form ? { resume_on_submit: true, ...form } : null,
    product: product ? { subtext: '', ...BUTTON_COLORS, ...product } : null,
    countdown: countdown ? { ...COUNTDOWN_DEFAULTS, ...dropUndefined(countdown) } : null,
  };
}

/** `undefined` never overwrites a stored value. */
function dropUndefined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as { [K in keyof T]: Exclude<T[K], undefined> };
}

const merged = <T extends object>(base: T, patch: object | undefined): T =>
  patch === undefined ? base : { ...base, ...dropUndefined(patch) };

export const mergeVideoPlayerSettings = (
  base: VideoPlayerSettings,
  patch: VideoPlayerSettingsPatch,
): VideoPlayerSettings => ({
  playback: merged(base.playback, patch.playback),
  controls: merged(base.controls, patch.controls),
  appearance: merged(base.appearance, patch.appearance),
  texts: merged(base.texts, patch.texts),
});

/** The settings with the changes applied; still to be checked with `videoDefinitionSchema`. */
export function mergeVideoDefinition(
  base: VideoDefinition,
  patch: VideoDefinitionPatch,
  newId: () => string,
): VideoDefinition {
  return {
    ...base,
    ...mergeVideoPlayerSettings(base, patch),
    poster_url: patch.poster_url ?? base.poster_url,
    chapters: merged(base.chapters, patch.chapters),
    ctas: patch.ctas?.map((cta) => completeVideoCta(cta, newId)) ?? base.ctas,
    moments:
      patch.moments?.map(({ id, once, ...moment }) => ({ id: id ?? newId(), once: once ?? true, ...moment })) ??
      base.moments,
    exit: merged(base.exit, patch.exit),
    expiry: merged(base.expiry, patch.expiry),
    allowed_domains: patch.allowed_domains ?? base.allowed_domains,
  };
}

/**
 * Settings read from the database: fields added by later releases get their
 * default. A document that is not valid any more falls back to the defaults
 * rather than hiding the video.
 */
export function readVideoDefinition(raw: unknown): VideoDefinition {
  let missing = 0;
  return read(videoDefinitionSchema, defaultVideoDefinition(), raw, (base, stored) =>
    mergeVideoDefinition(
      base,
      stored as VideoDefinitionPatch,
      () => `item${String((missing += 1))}`,
    ),
  );
}

export const readVideoPlayerSettings = (raw: unknown): VideoPlayerSettings =>
  read(videoPlayerSettingsSchema, VIDEO_PLAYER_DEFAULTS, raw, (base, stored) =>
    mergeVideoPlayerSettings(base, stored as VideoPlayerSettingsPatch),
  );

function read<T>(
  schema: z.ZodType<T>,
  base: T,
  raw: unknown,
  merge: (base: T, stored: object) => unknown,
): T {
  if (typeof raw !== 'object' || raw === null) return base;
  try {
    return schema.parse(merge(base, raw));
  } catch {
    // Not valid, or so broken that it cannot even be merged.
    return base;
  }
}

/** Ready-made player settings of the editor. */
export const VIDEO_PRESETS = {
  /** Sales video: few controls, no seeking. */
  sales: {
    playback: { autoplay: 'muted' },
    controls: { play: true, volume: true, rewind: false, time: false, speed: false, quality: false, fullscreen: false, bar: true, bar_curve: 'medium', seeking: 'never' },
  },
  /** Every control, free seeking, real-time bar. */
  full: {
    playback: { autoplay: 'off' },
    controls: { play: true, volume: true, rewind: true, time: true, speed: true, quality: true, fullscreen: true, bar: true, bar_curve: 'linear', seeking: 'always' },
  },
} as const satisfies Record<string, VideoPlayerSettingsPatch>;

/** What the player on a public page gets: no internal names, no allowed domains. */
export function publicVideoDefinition(def: VideoDefinition) {
  const { allowed_domains: _domains, schema_version: _version, ctas, expiry, ...player } = def;
  return {
    ...player,
    ctas: ctas.map(({ label: _label, ...cta }) => cta),
    expires_at: expiry.at,
  };
}
export type PublicVideoDefinition = ReturnType<typeof publicVideoDefinition>;
export type PublicVideoCta = PublicVideoDefinition['ctas'][number];
