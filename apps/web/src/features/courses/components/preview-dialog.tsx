import type { CourseDetail, CoursePreview } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useMutation } from '@tanstack/react-query';
import { CircleCheck, CircleMinus } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { ContactPicker, type PickedContact } from '../../commerce/components/contact-picker';
import { useCourses } from '../api/hooks';
import { hiddenReasons, previewSummary, type PreviewLesson } from '../lib/preview';
import { ErrorNotice, Pill } from './common';

/**
 * "Anteprima come contatto": what one contact would see of the course in the
 * portal, lesson by lesson, and why a lesson stays hidden. Read only (no
 * session, no progress); the server records the preview in the audit log.
 */
export function PreviewAsDialog({
  course,
  onClose,
}: {
  course: CourseDetail;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const [contact, setContact] = useState<PickedContact | null>(null);
  const preview = useMutation({
    mutationFn: (contactId: string) => api.courses.previewAs(course.id, contactId),
  });
  const pick = (next: PickedContact | null) => {
    setContact(next);
    preview.reset();
    if (next !== null) preview.mutate(next.id);
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('courses.preview.title')}</DialogTitle>
          <DialogDescription>{t('courses.preview.body')}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <ContactPicker value={contact} onChange={pick} />
          {preview.isPending ? (
            <div className="grid gap-2" aria-busy="true">
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : null}
          {preview.error ? <ErrorNotice error={preview.error} /> : null}
          {preview.data !== undefined && contact !== null ? (
            <PreviewResult
              preview={preview.data}
              name={contact.name || contact.email || t('courses.preview.thisContact')}
            />
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('courses.action.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewResult({ preview, name }: { preview: CoursePreview; name: string }) {
  const { t } = useI18n();
  const summary = previewSummary(preview);
  const course = preview.course;
  return (
    <div className="grid min-w-0 gap-3" data-testid="course-preview">
      <div className="grid gap-1 rounded-lg border bg-muted/40 p-3 text-sm">
        <p className="font-medium">
          {course.status === 'draft'
            ? t('courses.preview.courseDraft')
            : course.visible
              ? t('courses.preview.sees', {
                  name,
                  visible: summary.visibleLessons,
                  total: summary.lessons,
                })
              : t('courses.preview.seesNothing', { name })}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('courses.preview.catalog', { count: summary.catalogCourses })}
        </p>
      </div>
      {course.modules.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('courses.module.empty')}</p>
      ) : (
        <ul className="grid gap-2">
          {course.modules.map((module) => (
            <li key={module.id} className="rounded-lg border">
              <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{module.title}</span>
                <Pill tone={module.visible ? 'success' : 'neutral'}>
                  {module.visible ? t('courses.preview.visible') : t('courses.preview.hidden')}
                </Pill>
              </div>
              {module.lessons.length === 0 ? (
                <p className="px-3 py-2 text-sm text-muted-foreground">
                  {t('courses.lesson.empty')}
                </p>
              ) : (
                <ul className="grid gap-1 p-2">
                  {module.lessons.map((lesson) => (
                    <PreviewLessonRow
                      key={lesson.id}
                      lesson={lesson}
                      courseStatus={course.status}
                    />
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PreviewLessonRow({
  lesson,
  courseStatus,
}: {
  lesson: PreviewLesson;
  courseStatus: CoursePreview['course']['status'];
}) {
  const { t } = useI18n();
  const reasons = hiddenReasons(courseStatus, lesson);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1 py-1 text-sm">
      {lesson.visible ? (
        <CircleCheck className="size-4 shrink-0 text-emerald-600" aria-hidden />
      ) : (
        <CircleMinus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <span className="min-w-0 flex-1 truncate">{lesson.title}</span>
      <span className="flex flex-wrap items-center gap-1">
        {lesson.visible ? (
          <Pill tone="success">
            {t(lesson.access === 'open' ? 'courses.preview.open' : 'courses.preview.granted')}
          </Pill>
        ) : (
          reasons.map((reason) => (
            <Pill key={reason} tone={reason === 'excluded' ? 'danger' : 'neutral'}>
              {t(`courses.preview.reason.${reason}`)}
            </Pill>
          ))
        )}
      </span>
    </li>
  );
}
