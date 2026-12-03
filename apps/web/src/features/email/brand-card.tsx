import type { EmailBrandInput } from '@amable/api-types';
import { EmailPreview, type JSONContent } from '@amable/editor';
import { brandTheme, DEFAULT_EMAIL_THEME } from '@amable/email-render';
import type { MessageKey } from '@amable/i18n';
import { Button } from '@amable/ui/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@amable/ui/ui/card';
import { Input } from '@amable/ui/ui/input';
import { Label } from '@amable/ui/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@amable/ui/ui/select';
import { useMemo } from 'react';
import { useI18n } from '../../i18n';
import { MediaInput } from '../landing/components/media-library';
import { useWorkspaceProfile } from '../workspace/api';
import { useEmailApi } from './api';

const COLORS = [
  ['primary_color', 'editor.primaryColor', 'primaryColor'],
  ['soft_color', 'editor.softColor', 'softColor'],
  ['button_color', 'editor.buttonColor', 'buttonColor'],
  ['button_text_color', 'editor.buttonTextColor', 'buttonTextColor'],
  ['page_color', 'editor.pageColor', 'backgroundColor'],
  ['text_color', 'editor.textColor', 'textColor'],
] as const satisfies readonly (readonly [keyof EmailBrandInput, MessageKey, string])[];

const FONTS = {
  system: null,
  arial: 'Arial',
  verdana: 'Verdana',
  trebuchet: 'Trebuchet MS',
  georgia: 'Georgia',
  times: 'Times New Roman',
} as const satisfies Record<NonNullable<EmailBrandInput['font']>, string | null>;

const CONTEXT = { contact: { first_name: 'Ada' } };

/** Colors, font and logo of every email of the workspace, with a live sample. */
export function BrandCard({
  value,
  onChange,
  disabled,
}: {
  value: EmailBrandInput;
  onChange: (brand: EmailBrandInput) => void;
  disabled: boolean;
}) {
  const { t, locale } = useI18n();
  const { slug } = useEmailApi();
  const workspaceColor = useWorkspaceProfile(slug).data?.primary_color ?? null;
  const theme = useMemo(() => ({ ...DEFAULT_EMAIL_THEME, ...brandTheme(value) }), [value]);
  const set = (patch: EmailBrandInput) => onChange({ ...value, ...patch });
  const sample = useMemo<JSONContent>(() => {
    const text = (key: MessageKey) => [{ type: 'text', text: t(key) }];
    return {
      type: 'doc',
      content: [
        ...(theme.logoUrl === null ? [] : [{ type: 'image', attrs: { logo: true } }]),
        { type: 'heading', attrs: { level: 1 }, content: text('email.brand.sampleTitle') },
        { type: 'paragraph', content: text('email.brand.sampleText') },
        {
          type: 'emailButton',
          attrs: { label: t('email.brand.sampleButton'), href: 'https://example.com' },
        },
        {
          type: 'emailSection',
          attrs: { backgroundColor: 'soft' },
          content: [{ type: 'paragraph', content: text('email.brand.sampleSoft') }],
        },
        {
          type: 'emailSection',
          attrs: { backgroundColor: 'primary', textColor: '#ffffff' },
          content: [{ type: 'paragraph', content: text('email.brand.samplePrimary') }],
        },
      ],
    };
  }, [t, theme.logoUrl]);
  const options = useMemo(
    () => ({ lang: locale, theme, unsubscribeLabel: t('editor.unsubscribeDefault') }),
    [locale, t, theme],
  );

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>{t('email.brand.title')}</CardTitle>
        <CardDescription>{t('email.brand.description')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-2">
        <fieldset disabled={disabled} className="grid min-w-0 content-start gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {COLORS.map(([key, label, themeKey]) => (
              <div key={key} className="flex items-center gap-3">
                <input
                  id={`brand-${key}`}
                  type="color"
                  className="h-9 w-12 cursor-pointer rounded-md border bg-transparent p-1"
                  value={theme[themeKey]}
                  onChange={(e) => set({ [key]: e.target.value })}
                />
                <Label htmlFor={`brand-${key}`}>{t(label)}</Label>
              </div>
            ))}
          </div>
          {workspaceColor !== null && workspaceColor !== value.primary_color ? (
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              onClick={() => set({ primary_color: workspaceColor, button_color: workspaceColor })}
            >
              <span
                className="size-4 rounded-full border"
                style={{ backgroundColor: workspaceColor }}
              />
              {t('email.brand.useWorkspaceColor')}
            </Button>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="brand-font">{t('editor.font')}</Label>
              <Select
                value={value.font ?? 'system'}
                onValueChange={(font) => set({ font: font as keyof typeof FONTS })}
                disabled={disabled}
              >
                <SelectTrigger id="brand-font">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(FONTS).map(([font, name]) => (
                    <SelectItem key={font} value={font}>
                      {name ?? t('editor.fontSystem')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="brand-radius">{t('editor.buttonRadius')} (px)</Label>
              <Input
                id="brand-radius"
                type="number"
                min={0}
                max={40}
                value={value.button_radius ?? ''}
                placeholder={String(DEFAULT_EMAIL_THEME.buttonRadius)}
                onChange={(e) =>
                  set({ button_radius: e.target.value === '' ? null : Number(e.target.value) })
                }
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="brand-logo">{t('email.brand.logo')}</Label>
            <MediaInput
              id="brand-logo"
              forEmail
              disabled={disabled}
              value={value.logo_url ?? ''}
              onChange={(url) => set({ logo_url: url === '' ? null : url })}
            />
          </div>
          {theme.logoUrl === null ? null : (
            <div className="grid gap-1.5 sm:w-1/2">
              <Label htmlFor="brand-logo-width">{t('email.brand.logoWidth')}</Label>
              <Input
                id="brand-logo-width"
                type="number"
                min={24}
                max={536}
                value={value.logo_width ?? ''}
                placeholder={String(DEFAULT_EMAIL_THEME.logoWidth)}
                onChange={(e) =>
                  set({ logo_width: e.target.value === '' ? null : Number(e.target.value) })
                }
              />
            </div>
          )}
          {Object.values(value).some((entry) => entry !== null) ? (
            <Button
              type="button"
              variant="ghost"
              className="justify-self-start"
              onClick={() => onChange({})}
            >
              {t('email.brand.reset')}
            </Button>
          ) : null}
        </fieldset>
        <EmailPreview doc={sample} context={CONTEXT} options={options} />
      </CardContent>
    </Card>
  );
}
