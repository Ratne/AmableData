import { DashboardConfirmDialog } from '@amable/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PauseCircle } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { useMe } from '../../lib/api';
import { useApiMutation } from '../../lib/feature-hooks';
import { isStepUpRequired } from '../../lib/step-up';
import { devKeys, useDevelopersApi } from './api';

/** Tells workspace owners that scheduled sends are paused and lets them resume. */
export function OutboundHoldBanner() {
  const { t } = useI18n();
  const { slug, api } = useDevelopersApi();
  const me = useMe();
  const queryClient = useQueryClient();
  const key = devKeys.outboundHold(slug);
  const hold = useQuery({
    queryKey: key,
    queryFn: api.outboundHold.get,
    enabled: me.data?.memberships.some((m) => m.slug === slug && m.role === 'owner') ?? false,
    refetchInterval: 60_000,
    retry: false,
  });
  // The generation the owner is confirming: later agent changes need a new confirmation.
  const [confirming, setConfirming] = useState<number | null>(null);
  const resume = useApiMutation(
    {
      mutationFn: api.outboundHold.resume,
      success: t('dev.outboundHold.resumed'),
      onError: (error) => {
        void queryClient.invalidateQueries({ queryKey: key });
        return isStepUpRequired(error);
      },
    },
    key,
    (translate, error) =>
      translate(
        typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'outbound_hold_generation_changed'
          ? 'dev.outboundHold.changed'
          : 'dev.outboundHold.failed',
      ),
  );
  const state = hold.data;
  if (state?.held !== true) return null;

  return (
    <>
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-200"
      >
        <PauseCircle className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          {t(state.restoring === undefined ? 'dev.outboundHold.paused' : 'dev.outboundHold.restoring')}
        </span>
        {state.restoring === undefined ? (
          <button
            type="button"
            disabled={resume.isPending}
            onClick={() => setConfirming(state.generation)}
            className="cursor-pointer font-medium underline underline-offset-2 disabled:cursor-default disabled:opacity-60"
          >
            {t(resume.isPending ? 'common.loading' : 'dev.outboundHold.resume')}
          </button>
        ) : null}
      </div>
      <DashboardConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t('dev.outboundHold.confirmTitle')}
        description={t('dev.outboundHold.confirmBody')}
        confirmLabel={t('dev.outboundHold.resume')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          if (confirming !== null) resume.mutate(confirming);
        }}
      />
    </>
  );
}
