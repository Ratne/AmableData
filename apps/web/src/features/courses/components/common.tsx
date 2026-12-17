import type { CourseAccess, CourseStatus, CourseVideoSummary } from '@amable/api-types';
import { PageBody } from '@amable/ui';
import { LoaderCircle, TriangleAlert, Video } from 'lucide-react';
import { type ReactNode } from 'react';
import { ApiErrorNotice, Pill, QueryPageState } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { errorMessage } from '../api/hooks';
import { accessSummary } from '../lib/access';
import { lessonVideoBadge } from '../lib/videos';

export { Choice, FormField, Pill, SectionCard } from '../../../components/feature-kit';

export function ErrorNotice({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <ApiErrorNotice
      error={error}
      message={errorMessage(t, error)}
      forbiddenTitle={t('courses.error.forbiddenTitle')}
    />
  );
}

export function PageState(props: {
  isPending: boolean;
  error: unknown;
  children: () => ReactNode;
}) {
  return (
    <QueryPageState {...props} skeletons={2} notice={(error) => <ErrorNotice error={error} />} />
  );
}

/** Page of a course or lesson in the trash: nothing to edit, it comes back from the trash. */
export function TrashedNotice({ message }: { message: string }) {
  return (
    <PageBody className="pt-4">
      <p
        role="status"
        className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground"
      >
        {message}
      </p>
    </PageBody>
  );
}

/** Draft / published badge; `lesson` picks the wording of lessons (grammatical gender in it/es). */
export function StatusPill({ status, lesson = false }: { status: CourseStatus; lesson?: boolean }) {
  const { t } = useI18n();
  return (
    <Pill tone={status === 'published' ? 'success' : 'neutral'}>
      {t(lesson ? `courses.lessonStatus.${status}` : `courses.status.${status}`)}
    </Pill>
  );
}

const VIDEO_BADGE = {
  ready: { icon: Video, tone: 'success' },
  pending: { icon: LoaderCircle, tone: 'info' },
  failed: { icon: TriangleAlert, tone: 'danger' },
} as const;

/** Video state of a lesson row (outline): ready, on its way, or failed; nothing without videos. */
export function VideoBadge({
  videos,
}: {
  videos: ReadonlyArray<Pick<CourseVideoSummary, 'status'>>;
}) {
  const { t } = useI18n();
  const badge = lessonVideoBadge(videos);
  if (badge === null) return null;
  const { icon: Icon, tone } = VIDEO_BADGE[badge];
  return (
    <span className="shrink-0" title={t(`courses.video.badgeHint.${badge}`)}>
      <Pill tone={tone}>
        <Icon aria-hidden />
        {t(`courses.video.badge.${badge}`)}
      </Pill>
    </span>
  );
}

/**
 * Badges of the access rules of a row: restricted to tags, exclusions, a rule on a deleted tag.
 * `compact` (narrow rows): below `sm` only the deleted-tag warning stays, as a labelled icon.
 */
export function AccessBadges({
  access,
  compact = false,
}: {
  access: CourseAccess;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const summary = accessSummary(access);
  if (!summary.restricted && !summary.excludes) return null;
  const pills = (
    <>
      {summary.restricted ? <Pill tone="info">{t('courses.access.badgeTags')}</Pill> : null}
      {summary.excludes ? <Pill tone="neutral">{t('courses.access.badgeExcludes')}</Pill> : null}
      {summary.deletedTag ? <Pill tone="warning">{t('courses.access.badgeDeleted')}</Pill> : null}
    </>
  );
  if (!compact) return pills;
  return (
    <>
      {summary.deletedTag ? (
        <span
          role="img"
          aria-label={t('courses.access.badgeDeleted')}
          title={t('courses.access.badgeDeleted')}
          className="shrink-0 text-amber-700 sm:hidden dark:text-amber-300"
        >
          <TriangleAlert className="size-4" aria-hidden />
        </span>
      ) : null}
      <span className="hidden shrink-0 items-center gap-1 sm:flex">{pills}</span>
    </>
  );
}
