import { DashboardConfirmDialog, PageBody } from '@amable/ui';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useState } from 'react';
import { Choice, FormField, SectionCard } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { SwitchRow } from '../../automations/components/form-bits';
import {
  useVideoPermissions,
  useVideos,
  useVideoSettings,
  useVideosMutation,
  useVideoTemplates,
} from '../api/hooks';
import { ErrorNotice, Notice } from './common';

/** Settings of the module, saved as they change. */
export function SettingsTab() {
  const { t } = useI18n();
  const { api } = useVideos();
  const { writable } = useVideoPermissions();
  const settings = useVideoSettings();
  const templates = useVideoTemplates();
  const [confirming, setConfirming] = useState(false);
  const save = useVideosMutation({
    mutationFn: api.settings.update,
    success: t('videos.saved'),
  });
  if (settings.error) {
    return (
      <PageBody className="pt-4">
        <ErrorNotice error={settings.error} />
      </PageBody>
    );
  }
  const data = settings.data;
  const disabled = !writable || save.isPending;
  return (
    <PageBody className="grid max-w-3xl gap-4 pt-4 pb-10">
      {data === undefined ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <SectionCard title={t('videos.settings.newVideos')}>
            <FormField
              label={t('videos.settings.defaultTemplate')}
              hint={t('videos.settings.defaultTemplateHint')}
              className="sm:max-w-sm"
            >
              {(id) => (
                <Choice
                  id={id}
                  value={data.default_template_id}
                  disabled={disabled || templates.isPending}
                  noneLabel={t('videos.template.builtIn')}
                  options={(templates.data ?? []).map((template) => ({
                    value: template.id,
                    label: template.name,
                  }))}
                  onChange={(default_template_id) => save.mutate({ default_template_id })}
                />
              )}
            </FormField>
          </SectionCard>
          <SectionCard title={t('videos.settings.viewers')}>
            <div className="grid gap-3">
              <SwitchRow
                label={t('videos.settings.trustEmail')}
                checked={data.trust_email_param}
                disabled={disabled}
                onChange={(checked) =>
                  checked ? setConfirming(true) : save.mutate({ trust_email_param: false })
                }
              />
              <p className="text-xs text-muted-foreground">{t('videos.settings.trustEmailBody')}</p>
              {data.trust_email_param ? (
                <Notice>{t('videos.settings.trustEmailRisk')}</Notice>
              ) : null}
            </div>
          </SectionCard>
        </>
      )}
      <DashboardConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('videos.settings.trustEmailConfirm')}
        description={t('videos.settings.trustEmailRisk')}
        confirmLabel={t('videos.settings.trustEmailEnable')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          setConfirming(false);
          save.mutate({ trust_email_param: true });
        }}
      />
    </PageBody>
  );
}
