import type { CourseDetail } from '@amable/api-types';
import {
  DashboardButton,
  DashboardConfirmDialog,
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuSeparator,
  DashboardMenuTrigger,
  toast,
} from '@amable/ui';
import { useNavigate } from '@tanstack/react-router';
import { Copy, EyeOff, MoreHorizontal, Rocket, Trash2, UserRoundSearch } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { courseKeys, useCoursePermissions, useCourses, useCoursesMutation } from '../api/hooks';
import { DuplicateCourseDialog } from './course-dialogs';
import { PreviewAsDialog } from './preview-dialog';

/** Header actions of a course: publish / withdraw (`courses:publish`), duplicate, preview, delete. */
export function CourseActions({
  course,
  dirty = false,
}: {
  course: CourseDetail;
  dirty?: boolean;
}) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const { can, writable, publishable } = useCoursePermissions();
  const navigate = useNavigate();
  const [duplicating, setDuplicating] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  // The preview reads a contact: it also needs `contacts:read`.
  const canPreview = can('contacts:read');
  const [deleting, setDeleting] = useState(false);
  const published = course.status === 'published';
  const publish = useCoursesMutation({
    mutationFn: () =>
      published ? api.courses.unpublish(course.id) : api.courses.publish(course.id),
    success: (saved) =>
      t(saved.status === 'published' ? 'courses.course.published' : 'courses.course.unpublished'),
  });
  const restore = useCoursesMutation({
    mutationFn: () => api.courses.restore(course.id),
    success: t('courses.course.restored'),
  });
  const remove = useCoursesMutation({
    mutationFn: () => api.courses.remove(course.id),
    // Not the course itself: it is gone, refetching it would flash "not found".
    invalidate: [
      courseKeys.lists(slug),
      courseKeys.events(slug),
      courseKeys.allEventCourses(slug),
      courseKeys.trash(slug),
    ],
    onSuccess: () => {
      toast.success(t('courses.course.deleted', { title: course.title }), {
        action: { label: t('list.undo'), onClick: () => restore.mutate(undefined) },
      });
      void navigate({ to: '/t/$tenant/courses', params: { tenant: slug }, search: {} });
    },
  });

  return (
    <>
      {publishable ? (
        <DashboardButton
          variant={published ? 'secondary' : 'primary'}
          disabled={publish.isPending || dirty}
          title={dirty ? t('courses.common.saveFirst') : undefined}
          onClick={() => publish.mutate(undefined)}
        >
          {published ? <EyeOff aria-hidden /> : <Rocket aria-hidden />}
          {published ? t('courses.action.unpublish') : t('courses.action.publish')}
        </DashboardButton>
      ) : null}
      <DashboardMenu>
        <DashboardMenuTrigger asChild>
          <DashboardButton
            size="icon"
            aria-label={t('courses.action.more', { title: course.title })}
          >
            <MoreHorizontal aria-hidden />
          </DashboardButton>
        </DashboardMenuTrigger>
        <DashboardMenuContent align="end" className="w-60">
          {writable ? (
            <DashboardMenuItem onSelect={() => setDuplicating(true)} disabled={dirty}>
              <Copy aria-hidden /> {t('courses.action.duplicate')}
            </DashboardMenuItem>
          ) : null}
          <DashboardMenuItem onSelect={() => setPreviewing(true)} disabled={!canPreview}>
            <UserRoundSearch aria-hidden />
            {canPreview ? (
              t('courses.preview.menu')
            ) : (
              <span className="grid">
                {t('courses.preview.menu')}
                <span className="text-[11px] text-muted-foreground">
                  {t('courses.preview.needsContacts')}
                </span>
              </span>
            )}
          </DashboardMenuItem>
          {writable ? (
            <>
              <DashboardMenuSeparator />
              <DashboardMenuItem
                onSelect={() => setDeleting(true)}
                disabled={dirty}
                className="text-destructive"
              >
                <Trash2 aria-hidden /> {t('courses.action.delete')}
              </DashboardMenuItem>
            </>
          ) : null}
        </DashboardMenuContent>
      </DashboardMenu>
      {previewing ? <PreviewAsDialog course={course} onClose={() => setPreviewing(false)} /> : null}
      {duplicating ? (
        <DuplicateCourseDialog
          course={course}
          onClose={() => setDuplicating(false)}
          onDuplicated={(copy) => {
            setDuplicating(false);
            void navigate({
              to: '/t/$tenant/courses/$courseId',
              params: { tenant: slug, courseId: copy.id },
              search: {},
            });
          }}
        />
      ) : null}
      <DashboardConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t('courses.course.deleteTitle', { title: course.title })}
        description={t('courses.course.deleteBody')}
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => {
          setDeleting(false);
          remove.mutate(undefined);
        }}
      />
    </>
  );
}
