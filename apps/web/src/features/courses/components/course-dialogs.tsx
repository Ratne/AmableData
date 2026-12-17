import {
  COURSE_TITLE_MAX,
  type CourseDetail,
  type CourseLesson,
  type CourseModule,
} from '@amable/api-types';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { useCourses, useCoursesMutation, useEvents } from '../api/hooks';
import { Choice, FormField } from './common';

/** Small dialogs of the courses pages: new course, duplicate, new lesson, move a lesson. */

function SimpleDialog({
  title,
  description,
  submitLabel,
  canSubmit,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  submitLabel: string;
  canSubmit: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Select of the events, with "Senza evento" (null). */
export function EventSelect({
  id,
  value,
  onChange,
  disabled,
}: {
  id?: string;
  value: string | null;
  onChange: (eventId: string | null) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const events = useEvents();
  const options = (events.data?.items ?? []).map((event) => ({
    value: event.id,
    label: event.title,
  }));
  return (
    <Choice
      id={id}
      value={value}
      options={options}
      onChange={onChange}
      noneLabel={t('courses.event.none')}
      disabled={disabled === true || events.isPending}
    />
  );
}

export function NewCourseDialog({
  eventId,
  onClose,
  onCreated,
}: {
  /** Preselected event (the current filter). */
  eventId: string | null;
  onClose: () => void;
  onCreated: (course: CourseDetail) => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const [title, setTitle] = useState('');
  const [event, setEvent] = useState(eventId);
  const create = useCoursesMutation({
    mutationFn: () => api.courses.create({ title: title.trim(), event_id: event }),
    success: t('courses.course.created'),
    onSuccess: onCreated,
  });
  return (
    <SimpleDialog
      title={t('courses.course.new')}
      submitLabel={t('courses.action.create')}
      canSubmit={title.trim() !== '' && !create.isPending}
      onSubmit={() => create.mutate(undefined)}
      onClose={onClose}
    >
      <FormField label={t('courses.field.title')}>
        {(id) => (
          <Input
            id={id}
            autoFocus
            value={title}
            maxLength={COURSE_TITLE_MAX}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </FormField>
      <FormField label={t('courses.field.event')} hint={t('courses.field.eventHint')}>
        {(id) => <EventSelect id={id} value={event} onChange={setEvent} />}
      </FormField>
    </SimpleDialog>
  );
}

export function DuplicateCourseDialog({
  course,
  onClose,
  onDuplicated,
}: {
  course: CourseDetail;
  onClose: () => void;
  onDuplicated: (copy: CourseDetail) => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const [title, setTitle] = useState(
    t('courses.duplicate.defaultTitle', { title: course.title }).slice(0, COURSE_TITLE_MAX),
  );
  const duplicate = useCoursesMutation({
    mutationFn: () => api.courses.duplicate(course.id, title.trim()),
    success: t('courses.duplicate.done'),
    onSuccess: onDuplicated,
  });
  return (
    <SimpleDialog
      title={t('courses.duplicate.title')}
      description={t('courses.duplicate.body')}
      submitLabel={t('courses.action.duplicate')}
      canSubmit={title.trim() !== '' && !duplicate.isPending}
      onSubmit={() => duplicate.mutate(undefined)}
      onClose={onClose}
    >
      <FormField label={t('courses.field.title')}>
        {(id) => (
          <Input
            id={id}
            autoFocus
            value={title}
            maxLength={COURSE_TITLE_MAX}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </FormField>
    </SimpleDialog>
  );
}

export function NewLessonDialog({
  module,
  onClose,
}: {
  module: CourseModule;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const [title, setTitle] = useState('');
  const create = useCoursesMutation({
    mutationFn: () => api.lessons.create({ module_id: module.id, title: title.trim() }),
    success: t('courses.lesson.created'),
    onSuccess: onClose,
  });
  return (
    <SimpleDialog
      title={t('courses.lesson.new')}
      description={t('courses.lesson.newIn', { module: module.title })}
      submitLabel={t('courses.action.create')}
      canSubmit={title.trim() !== '' && !create.isPending}
      onSubmit={() => create.mutate(undefined)}
      onClose={onClose}
    >
      <FormField label={t('courses.field.title')} hint={t('courses.lesson.draftHint')}>
        {(id) => (
          <Input
            id={id}
            autoFocus
            value={title}
            maxLength={COURSE_TITLE_MAX}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </FormField>
    </SimpleDialog>
  );
}

/** Moves a lesson to another module of the same course (it goes last). */
export function MoveLessonDialog({
  lesson,
  modules,
  onClose,
}: {
  lesson: CourseLesson;
  modules: readonly CourseModule[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const targets = modules.filter((module) => module.id !== lesson.module_id);
  const [target, setTarget] = useState<string | null>(targets[0]?.id ?? null);
  const move = useCoursesMutation({
    mutationFn: () => api.lessons.update(lesson.id, { module_id: target ?? '' }),
    success: t('courses.lesson.moved'),
    onSuccess: onClose,
  });
  return (
    <SimpleDialog
      title={t('courses.lesson.moveTitle', { title: lesson.title })}
      description={t('courses.lesson.moveHint')}
      submitLabel={t('courses.action.move')}
      canSubmit={target !== null && !move.isPending}
      onSubmit={() => move.mutate(undefined)}
      onClose={onClose}
    >
      <FormField label={t('courses.field.module')}>
        {(id) => (
          <Choice
            id={id}
            value={target}
            options={targets.map((module) => ({ value: module.id, label: module.title }))}
            onChange={setTarget}
          />
        )}
      </FormField>
    </SimpleDialog>
  );
}
