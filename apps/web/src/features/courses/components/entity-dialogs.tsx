import type {
  CourseEvent,
  CourseEventDetail,
  CourseModule,
  CourseModuleDetail,
} from '@amable/api-types';
import { DEFAULT_LOCALE, type Locale } from '@amable/i18n/client';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Label } from '@amable/ui/ui/label';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { Switch } from '@amable/ui/ui/switch';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useI18n } from '../../../i18n';
import { useWorkspaceProfile } from '../../workspace/api';
import { courseKeys, useCourses, useCoursesMutation } from '../api/hooks';
import { accessDraft, accessPatch, deletedTags, sameAccess, type AccessDraft } from '../lib/access';
import { coverPatch } from '../lib/media';
import { AccessRulesEditor } from './access-editor';
import { ErrorNotice } from './common';
import { CoverField } from './cover-input';
import { LocaleSwitcher, saveTranslations, TextFields, useTranslationDrafts } from './translations';

/**
 * Create / edit dialogs of events and modules: texts and their translations
 * (when editing), cover (events), "newest first" (modules), access rules.
 */

function EntityDialog({
  title,
  description,
  readOnly,
  canSave,
  saving,
  onSubmit,
  onClose,
  header,
  children,
}: {
  title: string;
  description?: string;
  readOnly: boolean;
  canSave: boolean;
  saving: boolean;
  onSubmit: () => void;
  onClose: () => void;
  /** Above the fields and never disabled (the language switcher). */
  header?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!readOnly && canSave) onSubmit();
  };
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          {header}
          <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
            {children}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {readOnly ? t('courses.action.close') : t('common.cancel')}
            </Button>
            {readOnly ? null : (
              <Button type="submit" disabled={!canSave || saving}>
                {t('common.save')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AccessSection({
  value,
  deleted,
  onChange,
  disabled,
  top = false,
}: {
  value: AccessDraft;
  deleted: ReadonlyMap<string, string>;
  onChange: (next: AccessDraft) => void;
  disabled: boolean;
  top?: boolean;
}) {
  const { t } = useI18n();
  return (
    <section className="grid gap-2 rounded-lg border p-3">
      <h3 className="text-sm font-medium">{t('courses.access.title')}</h3>
      <AccessRulesEditor
        value={value}
        deleted={deleted}
        onChange={onChange}
        disabled={disabled}
        top={top}
      />
    </section>
  );
}

/** Loading state of an edit dialog while its detail (with the translations) arrives. */
function LoadingDialog({
  title,
  error,
  onClose,
}: {
  title: string;
  error: unknown;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {error ? (
          <ErrorNotice error={error} />
        ) : (
          <div className="grid gap-3" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('courses.action.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** New event (`event` undefined) or edit of an event of the list (read again with its translations). */
export function EventDialog({
  event,
  readOnly,
  onClose,
}: {
  event?: CourseEvent;
  readOnly: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const detail = useQuery({
    queryKey: courseKeys.event(slug, event?.id ?? ''),
    queryFn: () => api.events.get(event?.id ?? ''),
    enabled: event !== undefined,
  });
  if (event === undefined) return <EventForm readOnly={readOnly} onClose={onClose} />;
  if (detail.data === undefined)
    return <LoadingDialog title={t('courses.event.edit')} error={detail.error} onClose={onClose} />;
  return <EventForm event={detail.data} readOnly={readOnly} onClose={onClose} />;
}

function EventForm({
  event,
  readOnly,
  onClose,
}: {
  event?: CourseEventDetail;
  readOnly: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  // Events have no language of their own: their base texts are in the workspace language
  // (the default of new courses). Unknown (profile not readable): no translations here.
  const profile = useWorkspaceProfile(slug);
  const base: Locale | null =
    profile.data === undefined ? null : (profile.data.language ?? DEFAULT_LOCALE);
  const [title, setTitle] = useState(event?.title ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [cover, setCover] = useState<string | null>(null);
  const initialAccess = accessDraft(event?.access);
  const deleted = deletedTags(event?.access);
  const [access, setAccess] = useState(initialAccess);
  const translations = useTranslationDrafts(event?.translations, base);
  const image = coverPatch(cover, slug);
  const rules = accessPatch(initialAccess, access, deleted);
  const baseDirty =
    event === undefined ||
    title !== event.title ||
    description !== event.description ||
    cover !== null ||
    !sameAccess(initialAccess, access);
  const save = useCoursesMutation({
    mutationFn: async () => {
      const body = {
        title: title.trim(),
        description: description.trim(),
        ...image.patch,
        ...rules.patch,
      };
      if (event === undefined) {
        await api.events.create(body);
        return;
      }
      if (baseDirty) await api.events.update(event.id, body);
      await saveTranslations(api, 'event', event.id, translations);
    },
    success: t(event === undefined ? 'courses.event.created' : 'courses.event.saved'),
    onSuccess: onClose,
  });
  return (
    <EntityDialog
      title={event === undefined ? t('courses.event.new') : t('courses.event.edit')}
      readOnly={readOnly}
      canSave={
        title.trim() !== '' && image.valid && rules.valid && (baseDirty || translations.dirty)
      }
      saving={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      onClose={onClose}
      header={
        event === undefined ? null : (
          <LocaleSwitcher
            state={translations}
            base={base}
            kind="event"
            entityId={event.id}
            writable={!readOnly}
          />
        )
      }
    >
      <TextFields
        state={translations}
        title={title}
        description={description}
        onTitle={setTitle}
        onDescription={setDescription}
        autoFocus
      />
      <CoverField
        file={event?.image_file ?? null}
        text={cover}
        onTextChange={setCover}
        disabled={readOnly}
      />
      <AccessSection
        value={access}
        deleted={deleted}
        onChange={setAccess}
        disabled={readOnly}
        top
      />
    </EntityDialog>
  );
}

/** New module of a course (`module` undefined) or edit of one (read again with its translations). */
export function ModuleDialog({
  courseId,
  baseLocale,
  module,
  readOnly,
  onClose,
}: {
  courseId: string;
  /** Language of the course: the base of the texts. */
  baseLocale: Locale;
  module?: CourseModule;
  readOnly: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useCourses();
  const detail = useQuery({
    queryKey: courseKeys.module(slug, module?.id ?? ''),
    queryFn: () => api.modules.get(module?.id ?? ''),
    enabled: module !== undefined,
  });
  const props = { courseId, baseLocale, readOnly, onClose };
  if (module === undefined) return <ModuleForm {...props} />;
  if (detail.data === undefined)
    return (
      <LoadingDialog title={t('courses.module.edit')} error={detail.error} onClose={onClose} />
    );
  return <ModuleForm {...props} module={detail.data} />;
}

function ModuleForm({
  courseId,
  baseLocale,
  module,
  readOnly,
  onClose,
}: {
  courseId: string;
  baseLocale: Locale;
  module?: CourseModuleDetail;
  readOnly: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useCourses();
  const [title, setTitle] = useState(module?.title ?? '');
  const [description, setDescription] = useState(module?.description ?? '');
  const [newestFirst, setNewestFirst] = useState(module?.lessons_desc ?? false);
  const initialAccess = accessDraft(module?.access);
  const deleted = deletedTags(module?.access);
  const [access, setAccess] = useState(initialAccess);
  const translations = useTranslationDrafts(module?.translations, baseLocale);
  const rules = accessPatch(initialAccess, access, deleted);
  const baseDirty =
    module === undefined ||
    title !== module.title ||
    description !== module.description ||
    newestFirst !== module.lessons_desc ||
    !sameAccess(initialAccess, access);
  const save = useCoursesMutation({
    mutationFn: async () => {
      const body = {
        title: title.trim(),
        description: description.trim(),
        lessons_desc: newestFirst,
        ...rules.patch,
      };
      if (module === undefined) {
        await api.modules.create({ course_id: courseId, ...body });
        return;
      }
      if (baseDirty) await api.modules.update(module.id, body);
      await saveTranslations(api, 'module', module.id, translations);
    },
    success: t(module === undefined ? 'courses.module.created' : 'courses.module.saved'),
    onSuccess: onClose,
  });
  const switchId = `module-newest-${module?.id ?? 'new'}`;
  return (
    <EntityDialog
      title={module === undefined ? t('courses.module.new') : t('courses.module.edit')}
      readOnly={readOnly}
      canSave={title.trim() !== '' && rules.valid && (baseDirty || translations.dirty)}
      saving={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      onClose={onClose}
      header={
        module === undefined ? null : (
          <LocaleSwitcher
            state={translations}
            base={baseLocale}
            kind="module"
            entityId={module.id}
            writable={!readOnly}
          />
        )
      }
    >
      <TextFields
        state={translations}
        title={title}
        description={description}
        onTitle={setTitle}
        onDescription={setDescription}
        autoFocus
      />
      <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
        <div className="grid gap-0.5">
          <Label htmlFor={switchId} className="cursor-pointer">
            {t('courses.module.newestFirst')}
          </Label>
          <p className="text-xs text-muted-foreground">{t('courses.module.newestFirstHint')}</p>
        </div>
        <Switch
          id={switchId}
          checked={newestFirst}
          onCheckedChange={setNewestFirst}
          className="cursor-pointer"
        />
      </div>
      <AccessSection value={access} deleted={deleted} onChange={setAccess} disabled={readOnly} />
    </EntityDialog>
  );
}
