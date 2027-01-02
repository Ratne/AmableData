import {
  VIDEO_AUTOPLAY_MODES,
  VIDEO_BAR_CURVES,
  VIDEO_LANGUAGES,
  VIDEO_PRESETS,
  VIDEO_RESUME_MODES,
  VIDEO_SEEKING_MODES,
  VIDEO_TEXT_KEYS,
  mergeVideoPlayerSettings,
  type VideoPlayerSettings,
} from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Input } from '@amable/ui/ui/input';
import type { ReactNode } from 'react';
import { Choice, FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { NumberInput, SwitchRow } from '../../automations/components/form-bits';
import type { VideoProblems } from '../lib/definition';
import { ColorInput, useProblemText } from './common';

/**
 * Forms of the reusable player settings, shared by the video editor and the
 * templates: playback and controls, then look and texts.
 */

export interface PlayerFormProps {
  readonly value: VideoPlayerSettings;
  readonly onChange: (value: VideoPlayerSettings) => void;
  readonly problems: VideoProblems;
  readonly disabled: boolean;
}

const TWO = 'grid gap-4 sm:grid-cols-2';
const BUTTONS = [
  'play',
  'rewind',
  'volume',
  'time',
  'speed',
  'quality',
  'captions',
  'fullscreen',
] as const;
const COLORS = ['primary', 'on_primary', 'bar', 'controls'] as const;
const PRESETS = Object.keys(VIDEO_PRESETS) as Array<keyof typeof VIDEO_PRESETS>;
/** Longest texts of the buttons; the titles take 120 characters. */
const SHORT_TEXTS: readonly string[] = ['resume_continue', 'resume_restart', 'pause_continue'];

export function PlaybackForm({ value, onChange, problems, disabled }: PlayerFormProps) {
  const { t } = useI18n();
  const problem = useProblemText(problems);
  const { playback, controls } = value;
  const setPlayback = (patch: Partial<typeof playback>) =>
    onChange({ ...value, playback: { ...playback, ...patch } });
  const setControls = (patch: Partial<typeof controls>) =>
    onChange({ ...value, controls: { ...controls, ...patch } });
  return (
    <div className="grid gap-4">
      <SectionCard title={t('videos.playback.presets')}>
        <div className="grid gap-2 sm:grid-cols-2">
          {PRESETS.map((preset) => (
            <Button
              key={preset}
              type="button"
              variant="outline"
              disabled={disabled}
              className="h-auto cursor-pointer flex-col items-start gap-0.5 px-3 py-2 text-left whitespace-normal"
              onClick={() => onChange(mergeVideoPlayerSettings(value, VIDEO_PRESETS[preset]))}
            >
              <span>{t(`videos.preset.${preset}`)}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {t(`videos.preset.${preset}Hint`)}
              </span>
            </Button>
          ))}
        </div>
      </SectionCard>

      <SectionCard title={t('videos.playback.start')}>
        <div className="grid gap-4">
          <div className={TWO}>
            <FormField
              label={t('videos.playback.autoplay')}
              hint={
                playback.autoplay === 'sound' ? t('videos.playback.autoplaySoundHint') : undefined
              }
            >
              {(id) => (
                <Choice
                  id={id}
                  value={playback.autoplay}
                  disabled={disabled}
                  options={VIDEO_AUTOPLAY_MODES.map((mode) => ({
                    value: mode,
                    label: t(`videos.autoplay.${mode}`),
                  }))}
                  onChange={(next) =>
                    setPlayback({ autoplay: next as (typeof VIDEO_AUTOPLAY_MODES)[number] })
                  }
                />
              )}
            </FormField>
            {playback.autoplay === 'off' ? null : (
              <FormField label={t('videos.playback.onUnmute')}>
                {(id) => (
                  <Choice
                    id={id}
                    value={playback.on_unmute}
                    disabled={disabled}
                    options={(['restart', 'continue'] as const).map((mode) => ({
                      value: mode,
                      label: t(`videos.onUnmute.${mode}`),
                    }))}
                    onChange={(next) =>
                      setPlayback({ on_unmute: next === 'continue' ? 'continue' : 'restart' })
                    }
                  />
                )}
              </FormField>
            )}
            <FormField label={t('videos.playback.resume')}>
              {(id) => (
                <Choice
                  id={id}
                  value={playback.resume}
                  disabled={disabled}
                  options={VIDEO_RESUME_MODES.map((mode) => ({
                    value: mode,
                    label: t(`videos.resume.${mode}`),
                  }))}
                  onChange={(next) =>
                    setPlayback({ resume: next as (typeof VIDEO_RESUME_MODES)[number] })
                  }
                />
              )}
            </FormField>
            <FormField
              label={t('videos.playback.completion')}
              error={problem('playback.completion_percent')}
            >
              {() => (
                <NumberInput
                  value={playback.completion_percent}
                  min={50}
                  max={100}
                  disabled={disabled}
                  ariaLabel={t('videos.playback.completion')}
                  className="h-9"
                  onChange={(next) => setPlayback({ completion_percent: next ?? 0 })}
                />
              )}
            </FormField>
          </div>
          <SwitchRow
            label={t('videos.playback.smartPause')}
            checked={playback.smart_pause}
            disabled={disabled}
            onChange={(smart_pause) => setPlayback({ smart_pause })}
          />
          {playback.smart_pause ? (
            <FormField label={t('videos.playback.smartPauseReturn')} className="sm:max-w-sm">
              {(id) => (
                <Choice
                  id={id}
                  value={playback.smart_pause_return}
                  disabled={disabled}
                  options={(['ask', 'auto'] as const).map((mode) => ({
                    value: mode,
                    label: t(`videos.smartPause.${mode}`),
                  }))}
                  onChange={(next) =>
                    setPlayback({ smart_pause_return: next === 'auto' ? 'auto' : 'ask' })
                  }
                />
              )}
            </FormField>
          ) : null}
          <SwitchRow
            label={t('videos.playback.loop')}
            checked={playback.loop}
            disabled={disabled}
            onChange={(loop) => setPlayback({ loop })}
          />
        </div>
      </SectionCard>

      <SectionCard title={t('videos.controls.title')}>
        <div className="grid gap-4">
          <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {BUTTONS.map((key) => (
              <SwitchRow
                key={key}
                label={t(`videos.controls.${key}`)}
                checked={controls[key]}
                disabled={disabled}
                onChange={(checked) => setControls({ [key]: checked })}
              />
            ))}
            <SwitchRow
              label={t('videos.controls.bar')}
              checked={controls.bar}
              disabled={disabled}
              onChange={(bar) => setControls({ bar })}
            />
          </div>
          <div className={TWO}>
            {controls.bar ? (
              <FormField
                label={t('videos.controls.barCurve')}
                hint={
                  controls.bar_curve === 'linear' ? undefined : t('videos.controls.barCurveHint')
                }
              >
                {(id) => (
                  <Choice
                    id={id}
                    value={controls.bar_curve}
                    disabled={disabled}
                    options={VIDEO_BAR_CURVES.map((curve) => ({
                      value: curve,
                      label: t(`videos.barCurve.${curve}`),
                    }))}
                    onChange={(next) =>
                      setControls({ bar_curve: next as (typeof VIDEO_BAR_CURVES)[number] })
                    }
                  />
                )}
              </FormField>
            ) : null}
            <FormField label={t('videos.controls.seeking')}>
              {(id) => (
                <Choice
                  id={id}
                  value={controls.seeking}
                  disabled={disabled}
                  options={VIDEO_SEEKING_MODES.map((mode) => ({
                    value: mode,
                    label: t(`videos.seeking.${mode}`),
                  }))}
                  onChange={(next) =>
                    setControls({ seeking: next as (typeof VIDEO_SEEKING_MODES)[number] })
                  }
                />
              )}
            </FormField>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}

/** `children`: what only a video has (its poster), after the look. */
export function LookForm({
  value,
  onChange,
  problems,
  disabled,
  children,
}: PlayerFormProps & { children?: ReactNode }) {
  const { t } = useI18n();
  const problem = useProblemText(problems);
  const { appearance, texts } = value;
  const setAppearance = (patch: Partial<typeof appearance>) =>
    onChange({ ...value, appearance: { ...appearance, ...patch } });
  return (
    <div className="grid gap-4">
      <SectionCard title={t('videos.look.title')}>
        <div className={TWO}>
          {COLORS.map((key) => (
            <FormField
              key={key}
              label={t(`videos.look.${key}`)}
              error={problem(`appearance.${key}`)}
            >
              {(id) => (
                <ColorInput
                  id={id}
                  value={appearance[key]}
                  disabled={disabled}
                  onChange={(color) => setAppearance({ [key]: color })}
                />
              )}
            </FormField>
          ))}
          <FormField label={t('videos.look.overlay')}>
            {(id) => (
              <Choice
                id={id}
                value={appearance.overlay}
                disabled={disabled}
                options={(['dark', 'light'] as const).map((overlay) => ({
                  value: overlay,
                  label: t(`videos.overlay.${overlay}`),
                }))}
                onChange={(next) => setAppearance({ overlay: next === 'light' ? 'light' : 'dark' })}
              />
            )}
          </FormField>
          <FormField label={t('videos.look.playSize')}>
            {(id) => (
              <Choice
                id={id}
                value={appearance.play_size}
                disabled={disabled}
                options={(['small', 'medium', 'large'] as const).map((size) => ({
                  value: size,
                  label: t(`videos.size.${size}`),
                }))}
                onChange={(next) =>
                  setAppearance({ play_size: next as 'small' | 'medium' | 'large' })
                }
              />
            )}
          </FormField>
          <FormField label={t('videos.look.radius')} error={problem('appearance.radius')}>
            {() => (
              <NumberInput
                value={appearance.radius}
                min={0}
                max={40}
                disabled={disabled}
                ariaLabel={t('videos.look.radius')}
                className="h-9"
                onChange={(radius) => setAppearance({ radius: radius ?? 0 })}
              />
            )}
          </FormField>
          <FormField label={t('videos.look.language')}>
            {(id) => (
              <Choice
                id={id}
                value={appearance.language}
                disabled={disabled}
                options={VIDEO_LANGUAGES.map((language) => ({
                  value: language,
                  label: t(`videos.language.${language}`),
                }))}
                onChange={(next) =>
                  setAppearance({ language: next as (typeof VIDEO_LANGUAGES)[number] })
                }
              />
            )}
          </FormField>
        </div>
      </SectionCard>
      {children}
      <SectionCard title={t('videos.look.texts')}>
        <div className={TWO}>
          {VIDEO_TEXT_KEYS.map((key) => (
            <FormField
              key={key}
              label={t(`videos.text.${key}`)}
              hint={
                key === 'resume_title' ? t('videos.text.timeHint', { time: '{time}' }) : undefined
              }
            >
              {(id) => (
                <Input
                  id={id}
                  value={texts[key]}
                  disabled={disabled}
                  maxLength={SHORT_TEXTS.includes(key) ? 60 : 120}
                  placeholder={t('videos.text.default')}
                  onChange={(event) =>
                    onChange({ ...value, texts: { ...texts, [key]: event.target.value } })
                  }
                />
              )}
            </FormField>
          ))}
        </div>
      </SectionCard>
    </div>
  );
}
