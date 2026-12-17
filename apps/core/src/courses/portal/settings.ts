import {
  PORTAL_COLOR_RE,
  PORTAL_COMPLETION_DEFAULT,
  type PortalSettings,
  type PortalTexts,
  type UpdatePortalSettingsInput,
} from '@amable/api-types';
import { isLocale, LOCALES } from '@amable/i18n/locale';
import type { CrmContext } from '../../crm/context';

/**
 * Student portal settings, kept as `portal.*` rows of tenant_meta (one JSON
 * value per key, like the other singleton settings). A missing row is the
 * default: the portal starts disabled, with password login allowed and
 * Turnstile off.
 */

const PREFIX = 'portal.';

const PORTAL_DEFAULTS: PortalSettings = {
  enabled: false,
  title: null,
  welcome: null,
  translations: {},
  primary_color: null,
  use_workspace_logo: true,
  default_locale: null,
  password_login: true,
  completion_threshold: PORTAL_COMPLETION_DEFAULT,
  turnstile: false,
};

const KEYS = Object.keys(PORTAL_DEFAULTS) as Array<keyof PortalSettings>;

function parse(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

type Translations = PortalSettings['translations'];

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/**
 * Texts per language, keeping only the supported languages with at least one
 * text: a stored entry of the wrong shape is left out (its language shows the
 * base texts), an empty input entry is dropped.
 */
function translationsOf(value: unknown): Translations {
  const out: Translations = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  const entries = value as Record<string, unknown>;
  for (const locale of LOCALES) {
    const entry = entries[locale];
    if (typeof entry !== 'object' || entry === null) continue;
    const { title, welcome } = entry as Partial<Record<keyof PortalTexts, unknown>>;
    const texts: PortalTexts = { title: text(title), welcome: text(welcome) };
    if (texts.title !== null || texts.welcome !== null) out[locale] = texts;
  }
  return out;
}

/** A stored value of the wrong shape (hand edits, older versions) falls back to the default. */
function valid<K extends keyof PortalSettings>(key: K, value: unknown): value is PortalSettings[K] {
  switch (key) {
    case 'enabled':
    case 'use_workspace_logo':
    case 'password_login':
    case 'turnstile':
      return typeof value === 'boolean';
    case 'title':
    case 'welcome':
      return value === null || typeof value === 'string';
    case 'translations':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'primary_color':
      return value === null || (typeof value === 'string' && PORTAL_COLOR_RE.test(value));
    case 'default_locale':
      return value === null || (typeof value === 'string' && isLocale(value));
    case 'completion_threshold':
      return typeof value === 'number' && value >= 0.5 && value <= 1;
    default:
      return false;
  }
}

export function getPortalSettings(
  ctx: CrmContext,
  _input: Record<string, never> = {},
): PortalSettings {
  const rows = ctx.db.all<{ key: string; value: string }>(
    `SELECT key, value FROM tenant_meta WHERE key >= ? AND key < ?`,
    PREFIX,
    `${PREFIX}￿`,
  );
  const stored = new Map(rows.map((r) => [r.key.slice(PREFIX.length), r.value]));
  const settings: Record<string, unknown> = { ...PORTAL_DEFAULTS };
  for (const key of KEYS) {
    const value = parse(stored.get(key));
    if (valid(key, value)) settings[key] = key === 'translations' ? translationsOf(value) : value;
  }
  return settings as PortalSettings;
}

/** Replaces every setting (the input is already validated by `updatePortalSettingsSchema`). */
export function updatePortalSettings(
  ctx: CrmContext,
  input: UpdatePortalSettingsInput,
): PortalSettings {
  const next: PortalSettings = {
    enabled: input.enabled,
    title: text(input.title),
    welcome: text(input.welcome),
    translations: translationsOf(input.translations),
    primary_color: input.primary_color?.toLowerCase() ?? null,
    use_workspace_logo: input.use_workspace_logo,
    default_locale: input.default_locale ?? null,
    password_login: input.password_login,
    completion_threshold: input.completion_threshold,
    turnstile: input.turnstile,
  };
  for (const key of KEYS) {
    ctx.db.run(
      `INSERT INTO tenant_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      `${PREFIX}${key}`,
      JSON.stringify(next[key]),
    );
  }
  return getPortalSettings(ctx);
}
