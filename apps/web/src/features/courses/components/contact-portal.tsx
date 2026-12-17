import type { ContactPortal, ContactPortalSession } from '@amable/api-types';
import { DashboardConfirmDialog } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { LogOut, TriangleAlert, Unlink } from 'lucide-react';
import { useId, useState } from 'react';
import { Facts } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import {
  useContactPortal,
  useCourseDates,
  useCoursePermissions,
  useCourses,
  useCoursesMutation,
} from '../api/hooks';
import { lastAccess, sessionState, type SessionState } from '../lib/portal';
import { languageName } from '../lib/translations';
import { ErrorNotice, Pill } from './common';
import { ContactCourseProgress } from './contact-progress';

export interface ContactCoursesPanelProps {
  readonly contactId: string;
}

/**
 * "Corsi" tab of the contact page: the course progress of the contact, then
 * the student portal identity (account, sessions, warnings) with sign out
 * everywhere and unlink.
 */
export function ContactCoursesPanel({ contactId }: ContactCoursesPanelProps) {
  const { t } = useI18n();
  const portal = useContactPortal(contactId);
  const titleId = useId();
  return (
    <div className="grid min-w-0 gap-6">
      <ContactCourseProgress contactId={contactId} />
      <section className="grid min-w-0 gap-3" aria-labelledby={titleId}>
        <h3 id={titleId} className="text-sm font-medium">
          {t('courses.contactPortal.title')}
        </h3>
        {portal.error ? (
          <ErrorNotice error={portal.error} />
        ) : portal.data === undefined ? (
          <Skeleton className="h-28 w-full" />
        ) : (
          <PortalIdentity contactId={contactId} portal={portal.data} />
        )}
      </section>
    </div>
  );
}

const STATE_TONE: Record<SessionState, 'success' | 'neutral'> = {
  active: 'success',
  revoked: 'neutral',
  expired: 'neutral',
};

function PortalIdentity({ contactId, portal }: { contactId: string; portal: ContactPortal }) {
  const { t, formatLocale } = useI18n();
  const { api } = useCourses();
  const { can } = useCoursePermissions();
  const dateTime = useCourseDates();
  const [confirm, setConfirm] = useState<'revoke' | 'unlink' | null>(null);
  const writable = can('contacts:write');
  const activeSessions = portal.sessions.filter((session) => session.active).length;
  const revoke = useCoursesMutation({
    mutationFn: () => api.portal.revokeSessions(contactId),
    success: (result) => t('courses.contactPortal.revoked', { count: result.revoked }),
  });
  const unlink = useCoursesMutation({
    mutationFn: () => api.portal.resetIdentity(contactId),
    success: t('courses.contactPortal.unlinked'),
  });
  const account = portal.account;
  const last = lastAccess(portal.sessions);

  return (
    <div className="grid min-w-0 gap-4">
      {portal.ambiguous_email ? (
        <Warning
          title={t('courses.contactPortal.ambiguousTitle')}
          body={t('courses.contactPortal.ambiguousBody')}
        />
      ) : null}
      {portal.eligible && portal.link_blocked === 'no_primary_email' ? (
        <Warning
          title={t('courses.contactPortal.noPrimaryTitle')}
          body={t('courses.contactPortal.noPrimaryBody')}
        />
      ) : null}
      {portal.eligible && portal.link_blocked === 'email_in_use' ? (
        <Warning
          title={t('courses.contactPortal.emailInUseTitle')}
          body={t('courses.contactPortal.emailInUseBody')}
        />
      ) : null}

      {account === null ? (
        <p className="text-sm text-muted-foreground">{t('courses.contactPortal.noAccount')}</p>
      ) : null}
      <Facts
        rows={[
          ...(account === null
            ? []
            : ([
                [
                  t('courses.contactPortal.email'),
                  <span className="break-all">{account.email}</span>,
                ],
                [t('courses.contactPortal.linkedSince'), dateTime(account.bound_at)],
                [
                  t('courses.contactPortal.password'),
                  account.has_password
                    ? t('courses.contactPortal.passwordSet')
                    : t('courses.contactPortal.passwordNone'),
                ],
                [
                  t('courses.contactPortal.lastAccess'),
                  last === null ? t('courses.contactPortal.never') : dateTime(last),
                ],
                [
                  t('courses.contactPortal.language'),
                  account.locale === null
                    ? t('courses.contactPortal.languageAuto')
                    : languageName(account.locale, formatLocale, true),
                ],
              ] as const)),
          [
            t('courses.contactPortal.access'),
            portal.eligible
              ? t('courses.contactPortal.accessYes')
              : t('courses.contactPortal.accessNo'),
          ],
        ]}
      />

      {writable ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            // The list holds the newest 50 sessions only: with an account an older one may still be open.
            disabled={(account === null && activeSessions === 0) || revoke.isPending}
            onClick={() => setConfirm('revoke')}
          >
            <LogOut aria-hidden /> {t('courses.contactPortal.revoke')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={account === null || unlink.isPending}
            onClick={() => setConfirm('unlink')}
          >
            <Unlink aria-hidden /> {t('courses.contactPortal.unlink')}
          </Button>
        </div>
      ) : null}

      <div className="grid min-w-0 gap-2">
        <h4 className="text-sm font-medium">
          {t('courses.contactPortal.sessions')}
          {activeSessions > 0 ? (
            <span className="ml-1.5 font-normal text-muted-foreground">
              {t('courses.contactPortal.activeCount', { count: activeSessions })}
            </span>
          ) : null}
        </h4>
        {portal.sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('courses.contactPortal.noSessions')}</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {portal.sessions.map((session) => (
              <SessionRow key={session.id} session={session} masked={portal.masked} />
            ))}
          </ul>
        )}
        {portal.masked && portal.sessions.length > 0 ? (
          <p className="text-xs text-muted-foreground">{t('courses.contactPortal.masked')}</p>
        ) : null}
      </div>

      <DashboardConfirmDialog
        open={confirm === 'revoke'}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={t('courses.contactPortal.revokeTitle')}
        description={t('courses.contactPortal.revokeBody')}
        confirmLabel={t('courses.contactPortal.revoke')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          revoke.mutate(undefined);
          setConfirm(null);
        }}
      />
      <DashboardConfirmDialog
        open={confirm === 'unlink'}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={t('courses.contactPortal.unlinkTitle')}
        description={t('courses.contactPortal.unlinkBody')}
        confirmLabel={t('courses.contactPortal.unlink')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          unlink.mutate(undefined);
          setConfirm(null);
        }}
      />
    </div>
  );
}

function Warning({ title, body }: { title: string; body: string }) {
  return (
    <div
      role="status"
      className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="grid gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-xs">{body}</span>
      </div>
    </div>
  );
}

function SessionRow({ session, masked }: { session: ContactPortalSession; masked: boolean }) {
  const { t } = useI18n();
  const dateTime = useCourseDates();
  const state = sessionState(session);
  const network = [session.ip, session.country].filter((part) => part !== null).join(' · ');
  return (
    <li className="grid min-w-0 gap-0.5 px-3 py-2 text-sm">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium">
          {session.device} · {t(`courses.contactPortal.origin.${session.origin}`)}
        </span>
        <Pill tone={STATE_TONE[state]}>{t(`courses.contactPortal.state.${state}`)}</Pill>
      </div>
      <span className="text-xs text-muted-foreground">
        {t('courses.contactPortal.sessionDates', {
          started: dateTime(session.created_at),
          seen: dateTime(session.last_seen_at),
        })}
      </span>
      {!masked && network !== '' ? (
        <span className="truncate text-xs text-muted-foreground" title={session.user_agent ?? ''}>
          {network}
        </span>
      ) : null}
    </li>
  );
}
