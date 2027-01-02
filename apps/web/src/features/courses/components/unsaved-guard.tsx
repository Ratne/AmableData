import { DashboardConfirmDialog } from '@amable/ui';
import { useBlocker } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useI18n } from '../../../i18n';

/**
 * Unsaved changes: the browser asks before closing the tab, and a dialog asks
 * before any navigation inside the app (links, tabs, back buttons).
 */
export function UnsavedChangesGuard({
  dirty,
  keptAcrossTabs = false,
}: {
  dirty: boolean;
  /** The tabs of this page share the changes: switching between them asks nothing. */
  keptAcrossTabs?: boolean;
}) {
  const { t } = useI18n();
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      dirty && !(keptAcrossTabs && current.pathname === next.pathname),
    enableBeforeUnload: false,
    withResolver: true,
  });
  return (
    <DashboardConfirmDialog
      open={blocker.status === 'blocked'}
      onOpenChange={(open) => (open ? undefined : blocker.reset?.())}
      title={t('courses.unsaved.title')}
      description={t('courses.unsaved.body')}
      confirmLabel={t('courses.unsaved.leave')}
      cancelLabel={t('courses.unsaved.stay')}
      tone="danger"
      onConfirm={() => blocker.proceed?.()}
    />
  );
}
