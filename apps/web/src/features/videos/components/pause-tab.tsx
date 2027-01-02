import { Input } from '@amable/ui/ui/input';
import { Textarea } from '@amable/ui/ui/textarea';
import { Choice, FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { SwitchRow } from '../../automations/components/form-bits';
import { MediaInput } from '../../landing/components/media-library';
import { fromLocalInput, toLocalInput } from '../../shortlinks/lib/links';
import { useProblemText } from './common';
import type { DefinitionTabProps } from './definition-tab';

const TWO = 'grid gap-4 sm:grid-cols-2';

/** What shows over the paused video, and until when the video can be watched. */
export function PauseTab({ definition, edit, problems, disabled }: DefinitionTabProps) {
  const { t } = useI18n();
  const problem = useProblemText(problems);
  const { exit, expiry } = definition;
  const setExit = (patch: Partial<typeof exit>) =>
    edit((current) => ({ ...current, exit: { ...current.exit, ...patch } }));
  const setExpiry = (patch: Partial<typeof expiry>) =>
    edit((current) => ({ ...current, expiry: { ...current.expiry, ...patch } }));
  // Once out of sight, a wrong address would keep "Salva" off.
  const validUrl = problem('expiry.url') === null ? {} : { url: '' };
  return (
    <div className="grid gap-4">
      <SectionCard title={t('videos.exit.title')}>
        <div className="grid gap-4">
          <SwitchRow
            label={t('videos.exit.enabled')}
            checked={exit.enabled}
            disabled={disabled}
            onChange={(enabled) =>
              setExit({
                enabled,
                ...(problem('exit.image_url') === null ? {} : { image_url: '' }),
                ...(problem('exit.button_url') === null ? {} : { button_url: '' }),
              })
            }
          />
          {exit.enabled ? (
            <>
              <FormField label={t('videos.exit.image')} error={problem('exit.image_url')}>
                {(id) => (
                  <MediaInput
                    id={id}
                    value={exit.image_url}
                    disabled={disabled}
                    onChange={(image_url) => setExit({ image_url: image_url.trim() })}
                  />
                )}
              </FormField>
              <FormField label={t('videos.exit.heading')}>
                {(id) => (
                  <Input
                    id={id}
                    value={exit.title}
                    maxLength={160}
                    disabled={disabled}
                    onChange={(event) => setExit({ title: event.target.value })}
                  />
                )}
              </FormField>
              <FormField label={t('videos.exit.subtitle')}>
                {(id) => (
                  <Textarea
                    id={id}
                    value={exit.subtitle}
                    maxLength={300}
                    rows={2}
                    disabled={disabled}
                    onChange={(event) => setExit({ subtitle: event.target.value })}
                  />
                )}
              </FormField>
              <div className={TWO}>
                <FormField label={t('videos.exit.buttonText')}>
                  {(id) => (
                    <Input
                      id={id}
                      value={exit.button_text}
                      maxLength={80}
                      disabled={disabled}
                      onChange={(event) => setExit({ button_text: event.target.value })}
                    />
                  )}
                </FormField>
                <FormField label={t('videos.exit.buttonUrl')} error={problem('exit.button_url')}>
                  {(id) => (
                    <Input
                      id={id}
                      value={exit.button_url}
                      maxLength={2000}
                      placeholder="https://"
                      disabled={disabled}
                      onChange={(event) => setExit({ button_url: event.target.value })}
                    />
                  )}
                </FormField>
              </div>
              <SwitchRow
                label={t('videos.newTab')}
                checked={exit.new_tab}
                disabled={disabled}
                onChange={(new_tab) => setExit({ new_tab })}
              />
            </>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard title={t('videos.expiry.title')}>
        <div className="grid gap-4">
          <SwitchRow
            label={t('videos.expiry.enabled')}
            checked={expiry.at !== null}
            disabled={disabled}
            onChange={(on) =>
              setExpiry({
                at: on ? new Date(Date.now() + 7 * 86_400_000).toISOString() : null,
                ...validUrl,
              })
            }
          />
          {expiry.at === null ? null : (
            <>
              <div className={TWO}>
                <FormField label={t('videos.expiry.at')}>
                  {(id) => (
                    <Input
                      id={id}
                      type="datetime-local"
                      value={toLocalInput(expiry.at)}
                      disabled={disabled}
                      // Emptied while typing a date: the last valid one stays (the switch removes it).
                      onChange={(event) =>
                        setExpiry({ at: fromLocalInput(event.target.value) ?? expiry.at })
                      }
                    />
                  )}
                </FormField>
                <FormField label={t('videos.expiry.mode')}>
                  {(id) => (
                    <Choice
                      id={id}
                      value={expiry.mode}
                      disabled={disabled}
                      options={(['message', 'redirect'] as const).map((mode) => ({
                        value: mode,
                        label: t(`videos.expiry.${mode}`),
                      }))}
                      onChange={(mode) =>
                        setExpiry({
                          mode: mode === 'redirect' ? 'redirect' : 'message',
                          ...validUrl,
                        })
                      }
                    />
                  )}
                </FormField>
              </div>
              {expiry.mode === 'redirect' ? (
                <FormField label={t('videos.expiry.url')} error={problem('expiry.url')}>
                  {(id) => (
                    <Input
                      id={id}
                      value={expiry.url}
                      maxLength={2000}
                      placeholder="https://"
                      disabled={disabled}
                      onChange={(event) => setExpiry({ url: event.target.value })}
                    />
                  )}
                </FormField>
              ) : (
                <FormField label={t('videos.expiry.text')}>
                  {(id) => (
                    <Textarea
                      id={id}
                      value={expiry.text}
                      maxLength={300}
                      rows={2}
                      disabled={disabled}
                      placeholder={t('videos.text.default')}
                      onChange={(event) => setExpiry({ text: event.target.value })}
                    />
                  )}
                </FormField>
              )}
            </>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
