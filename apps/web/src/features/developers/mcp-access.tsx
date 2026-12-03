import { DashboardConfirmDialog } from '@amable/ui';
import { Switch } from '@amable/ui/ui/switch';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { useApiMutation } from '../../lib/feature-hooks';
import { isStepUpRequired } from '../../lib/step-up';
import { agentErrorKey } from './agent-keys';
import { devKeys, useDevelopersApi } from './api';

export function McpAccess() {
  const { t } = useI18n();
  const { slug, api } = useDevelopersApi();
  const key = devKeys.mcpAccess(slug);
  const state = useQuery({ queryKey: key, queryFn: api.mcpAccess.get });
  const [target, setTarget] = useState<boolean | null>(null);
  const update = useApiMutation(
    {
      mutationFn: api.mcpAccess.set,
      success: ({ enabled }) =>
        t(enabled ? 'dev.agents.access.restored' : 'dev.agents.access.suspended'),
      onError: isStepUpRequired,
    },
    key,
    (translate, error) => translate(agentErrorKey(error)),
  );

  if (state.isError)
    return (
      <span role="alert" className="text-sm">
        {t(agentErrorKey(state.error))}
      </span>
    );
  if (state.isPending)
    return (
      <span role="status" className="text-sm">
        {t('common.loading')}
      </span>
    );

  return (
    <>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <Switch
          checked={state.data.enabled}
          disabled={update.isPending}
          onCheckedChange={setTarget}
          aria-label={t('dev.agents.access.label')}
        />
        <span aria-live="polite">
          {t(
            update.isPending
              ? 'common.loading'
              : state.data.enabled
                ? 'dev.agents.access.label'
                : 'dev.agents.access.suspended',
          )}
        </span>
      </label>
      <DashboardConfirmDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={t(
          target === true ? 'dev.agents.access.resumeTitle' : 'dev.agents.access.pauseTitle',
        )}
        description={t(
          target === true ? 'dev.agents.access.resumeBody' : 'dev.agents.access.pauseBody',
        )}
        confirmLabel={t(target === true ? 'dev.agents.access.resume' : 'dev.agents.access.pause')}
        cancelLabel={t('common.cancel')}
        tone={target === false ? 'danger' : 'default'}
        onConfirm={() => {
          if (target !== null) update.mutate(target);
        }}
      />
    </>
  );
}
