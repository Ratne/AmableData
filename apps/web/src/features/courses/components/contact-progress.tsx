import type { ContactCourseProgress, ContactLessonProgress } from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ChevronRight, CircleCheck, CircleDashed, CirclePlay } from 'lucide-react';
import { useId, useState } from 'react';
import { useI18n } from '../../../i18n';
import { useContactCourses, useCourseDates, useCourses } from '../api/hooks';
import { formatWatched } from '../lib/stats';
import { ErrorNotice, StatusPill } from './common';
import { ProgressCell } from './course-stats';

/**
 * Course progress of a contact (top of the contact "Corsi" tab): every course
 * the contact started in the portal, latest activity first, with its lessons
 * on demand.
 */
export function ContactCourseProgress({ contactId }: { contactId: string }) {
  const { t } = useI18n();
  const progress = useContactCourses(contactId);
  const titleId = useId();
  return (
    <section className="grid min-w-0 gap-3" aria-labelledby={titleId}>
      <h3 id={titleId} className="text-sm font-medium">
        {t('courses.contactProgress.title')}
      </h3>
      {progress.error ? (
        <ErrorNotice error={progress.error} />
      ) : progress.data === undefined ? (
        <Skeleton className="h-20 w-full" />
      ) : progress.data.courses.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('courses.contactProgress.empty')}</p>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {progress.data.courses.map((course) => (
            <CourseRow key={course.course_id} course={course} />
          ))}
        </ul>
      )}
    </section>
  );
}

function CourseRow({ course }: { course: ContactCourseProgress }) {
  const { t } = useI18n();
  const { slug } = useCourses();
  const dateTime = useCourseDates();
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <li className="grid min-w-0 gap-2 rounded-md border p-3 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <Link
          to="/t/$tenant/courses/$courseId"
          params={{ tenant: slug, courseId: course.course_id }}
          className="min-w-0 truncate font-medium hover:underline"
          title={course.title}
        >
          {course.title}
        </Link>
        {course.status === 'draft' ? <StatusPill status="draft" /> : null}
      </div>
      <ProgressCell
        percent={course.percent}
        completed={course.completed_lessons}
        total={course.published_lessons}
        done={course.completed_at !== null}
        label={t('courses.students.progressLabel', { name: course.title })}
      />
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span>
          {t('courses.contactProgress.watched', { time: formatWatched(course.watched_s) })}
        </span>
        <span>
          {t('courses.contactProgress.lastActivity', { date: dateTime(course.last_activity_at) })}
        </span>
        {course.completed_at === null ? null : (
          <span>
            {t('courses.contactProgress.completedOn', { date: dateTime(course.completed_at) })}
          </span>
        )}
      </p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="justify-self-start"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {open ? t('courses.contactProgress.hideLessons') : t('courses.contactProgress.showLessons')}
      </Button>
      {open ? (
        <ol id={listId} className="grid min-w-0 gap-1">
          {course.lessons.map((lesson) => (
            <LessonRow key={lesson.lesson_id} lesson={lesson} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

function LessonRow({ lesson }: { lesson: ContactLessonProgress }) {
  const { t } = useI18n();
  const dateTime = useCourseDates();
  const state =
    lesson.completed_at !== null
      ? 'completed'
      : lesson.started_at !== null
        ? 'started'
        : 'notStarted';
  const Icon = { completed: CircleCheck, started: CirclePlay, notStarted: CircleDashed }[state];
  const details = [
    t(`courses.contactProgress.lesson.${state}`),
    lesson.completed_at === null ? null : dateTime(lesson.completed_at),
    lesson.completed_by === 'manual' ? t('courses.contactProgress.lesson.byHand') : null,
    lesson.watched_s > 0 ? formatWatched(lesson.watched_s) : null,
    lesson.video_percent === null
      ? null
      : t('courses.contactProgress.lesson.video', { percent: lesson.video_percent }),
  ].filter((part) => part !== null);
  return (
    <li className="flex min-w-0 gap-2 rounded-md bg-muted/40 px-2 py-1.5">
      <Icon
        className={
          state === 'completed'
            ? 'mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400'
            : 'mt-0.5 size-4 shrink-0 text-muted-foreground'
        }
        aria-hidden
      />
      <span className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate" title={lesson.title}>
            {lesson.title}
          </span>
          {lesson.status === 'draft' ? <StatusPill status="draft" lesson /> : null}
        </span>
        <span className="truncate text-xs text-muted-foreground">{lesson.module_title}</span>
        <span className="text-xs text-muted-foreground">{details.join(' · ')}</span>
      </span>
    </li>
  );
}
