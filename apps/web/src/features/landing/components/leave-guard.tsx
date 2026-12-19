import { DashboardConfirmDialog } from '@amable/ui';
import { useBlocker } from '@tanstack/react-router';
import { useRef } from 'react';
import { useI18n } from '../../../i18n';

/**
 * Leaving an editor inside the app (back arrow, side menu, browser back): the
 * pending draft is saved first, and the user is asked only when that save
 * fails (stale draft, lost lock, network). Closing the tab is covered by the
 * editor's own `beforeunload` warning.
 */
export function LeaveGuard({ dirty, save }: { dirty: boolean; save: () => Promise<boolean> }) {
  const { t } = useI18n();
  const latest = useRef({ dirty, save });
  latest.current = { dirty, save };
  const blocker = useBlocker({
    // Second save: catches what was typed while the first one was in flight (it is a no-op when nothing changed).
    shouldBlockFn: async ({ current, next }) =>
      current.pathname !== next.pathname &&
      latest.current.dirty &&
      !((await latest.current.save()) && (await latest.current.save())),
    enableBeforeUnload: false,
    withResolver: true,
  });
  return (
    <DashboardConfirmDialog
      open={blocker.status === 'blocked'}
      onOpenChange={(open) => (open ? undefined : blocker.reset?.())}
      title={t('landing.editor.leaveTitle')}
      description={t('landing.editor.leaveBody')}
      confirmLabel={t('landing.editor.leaveConfirm')}
      cancelLabel={t('common.cancel')}
      tone="danger"
      onConfirm={() => blocker.proceed?.()}
    />
  );
}
