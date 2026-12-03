import { clamp, safeColor } from './attrs';

/** Visual settings of the rendered email: defaults, then the workspace brand, then the document. */
export interface EmailTheme {
  /** Fixed content width in pixels. */
  readonly width: number;
  readonly backgroundColor: string;
  readonly contentBackgroundColor: string;
  readonly textColor: string;
  readonly mutedTextColor: string;
  readonly linkColor: string;
  readonly borderColor: string;
  /** Brand colors that sections and columns can use by name. */
  readonly primaryColor: string;
  readonly softColor: string;
  readonly buttonColor: string;
  readonly buttonTextColor: string;
  readonly buttonRadius: number;
  readonly fontFamily: string;
  readonly logoUrl: string | null;
  readonly logoWidth: number;
}

export const DEFAULT_EMAIL_THEME: EmailTheme = {
  width: 600,
  backgroundColor: '#f4f4f5',
  contentBackgroundColor: '#ffffff',
  textColor: '#161616',
  mutedTextColor: '#737373',
  linkColor: '#2563eb',
  borderColor: '#e7e7e7',
  primaryColor: '#2563eb',
  softColor: '#eef4ff',
  buttonColor: '#2563eb',
  buttonTextColor: '#ffffff',
  buttonRadius: 8,
  fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  logoUrl: null,
  logoWidth: 160,
};

/** Fonts every mail client has: web fonts do not load in most of them. */
export const EMAIL_FONTS = {
  system: DEFAULT_EMAIL_THEME.fontFamily,
  arial: 'Arial, Helvetica, sans-serif',
  verdana: 'Verdana, Geneva, sans-serif',
  trebuchet: "'Trebuchet MS', Tahoma, sans-serif",
  georgia: "Georgia, 'Times New Roman', serif",
  times: "'Times New Roman', Times, serif",
} as const;
export type EmailFont = keyof typeof EMAIL_FONTS;

/** Style of the emails of a workspace (email settings) or of one document (`doc.attrs.theme`). */
export interface EmailBrand {
  readonly primary_color?: string | null;
  readonly soft_color?: string | null;
  readonly button_color?: string | null;
  readonly button_text_color?: string | null;
  readonly button_radius?: number | null;
  readonly page_color?: string | null;
  readonly text_color?: string | null;
  readonly font?: EmailFont | null;
  readonly logo_url?: string | null;
  readonly logo_width?: number | null;
}

/** The theme a stored brand stands for. Documents are not validated on save: unusable values are ignored. */
export function brandTheme(brand: unknown): Partial<EmailTheme> {
  if (typeof brand !== 'object' || brand === null) return {};
  const value = brand as Readonly<Record<string, unknown>>;
  const theme: { -readonly [K in keyof EmailTheme]?: EmailTheme[K] } = {};
  const color = (key: keyof EmailBrand): string | undefined => {
    const raw = value[key];
    return (typeof raw === 'string' && safeColor(raw, '')) || undefined;
  };
  const number = (key: keyof EmailBrand, min: number, max: number): number | undefined => {
    const raw = value[key];
    return typeof raw === 'number' && Number.isFinite(raw)
      ? clamp(Math.round(raw), min, max)
      : undefined;
  };
  const primary = color('primary_color');
  if (primary !== undefined) {
    theme.primaryColor = primary;
    theme.linkColor = primary;
  }
  const soft = color('soft_color');
  if (soft !== undefined) theme.softColor = soft;
  const button = color('button_color');
  if (button !== undefined) theme.buttonColor = button;
  const buttonText = color('button_text_color');
  if (buttonText !== undefined) theme.buttonTextColor = buttonText;
  const page = color('page_color');
  if (page !== undefined) theme.backgroundColor = page;
  const textColor = color('text_color');
  if (textColor !== undefined) theme.textColor = textColor;
  const radius = number('button_radius', 0, 40);
  if (radius !== undefined) theme.buttonRadius = radius;
  const font = value['font'];
  if (typeof font === 'string' && Object.hasOwn(EMAIL_FONTS, font)) {
    theme.fontFamily = EMAIL_FONTS[font as EmailFont];
  }
  const logo = value['logo_url'];
  if (typeof logo === 'string' && /^https?:\/\/[^{}]+$/i.test(logo.trim()))
    theme.logoUrl = logo.trim();
  const logoWidth = number('logo_width', 24, 536);
  if (logoWidth !== undefined) theme.logoWidth = logoWidth;
  return theme;
}

const THEME_COLORS = {
  primary: 'primaryColor',
  soft: 'softColor',
  button: 'buttonColor',
} as const satisfies Record<string, keyof EmailTheme>;

/** A literal color or a brand color by name; anything else gives `fallback`. */
export function themeColor<T extends string | undefined>(
  value: string | null,
  theme: EmailTheme,
  fallback: T,
): string | T {
  if (value === null) return fallback;
  return Object.hasOwn(THEME_COLORS, value)
    ? theme[THEME_COLORS[value as keyof typeof THEME_COLORS]]
    : safeColor(value, '') || fallback;
}

/** The editor used to store its own blue on every button, chosen or not: that pair means "not chosen". */
export function isUnsetButton(background: string | null, text: string | null): boolean {
  return background?.toLowerCase() === '#2563eb' && text?.toLowerCase() === '#ffffff';
}

export function buttonColors(
  background: string | null,
  text: string | null,
  theme: EmailTheme,
): { readonly background: string; readonly text: string } {
  const unset = isUnsetButton(background, text);
  return {
    background: unset ? theme.buttonColor : themeColor(background, theme, theme.buttonColor),
    text: unset ? theme.buttonTextColor : themeColor(text, theme, theme.buttonTextColor),
  };
}
