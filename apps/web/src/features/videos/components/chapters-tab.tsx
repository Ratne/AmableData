import {
  VIDEO_CAPTION_MAX_CHARS,
  VIDEO_MAX_CHAPTERS,
  type Video,
  type VideoCaption,
  type VideoChapter,
} from '@amable/api-types';
import { DashboardConfirmDialog } from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { Input } from '@amable/ui/ui/input';
import { FileUp, Plus, Trash2, Upload } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Choice, FormField, SectionCard } from '../../../components/feature-kit';
import { LanguageSelect } from '../../../components/locale/language-select';
import { nativeLanguageName } from '../../../components/locale/languages';
import { useI18n } from '../../../i18n';
import { SwitchRow } from '../../automations/components/form-bits';
import { csvText } from '../../shortlinks/lib/import';
import { useStoreVideo, useVideoDates, useVideos, useVideosMutation } from '../api/hooks';
import { byTime, replaceAt } from '../lib/definition';
import { TimeInput, useProblemText } from './common';
import type { DefinitionTabProps } from './definition-tab';

export function ChaptersTab({ video, ...props }: DefinitionTabProps & { video: Video }) {
  return (
    <div className="grid gap-4">
      <Chapters {...props} />
      <Captions video={video} disabled={props.disabled} />
    </div>
  );
}

function Chapters({ definition, edit, problems, disabled }: DefinitionTabProps) {
  const { t } = useI18n();
  const problem = useProblemText(problems);
  const { chapters } = definition;
  const set = (patch: Partial<typeof chapters>) =>
    edit((current) => ({ ...current, chapters: { ...current.chapters, ...patch } }));
  const { items } = chapters;
  return (
    <SectionCard
      title={t('videos.chapters.title')}
      actions={
        disabled || items.length >= VIDEO_MAX_CHAPTERS ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() =>
              set({
                items: [
                  ...items,
                  {
                    title: t('videos.chapters.newTitle', { n: items.length + 1 }),
                    // After the last one: chapters are usually written in order.
                    start_s:
                      items.length === 0
                        ? 0
                        : Math.min(86_400, Math.max(...items.map((item) => item.start_s)) + 60),
                  },
                ],
              })
            }
          >
            <Plus aria-hidden /> {t('videos.chapters.add')}
          </Button>
        )
      }
    >
      <div className="grid gap-4">
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('videos.chapters.empty')}</p>
        ) : (
          <>
            <ul className="grid gap-2">
              {byTime(items, (chapter) => chapter.start_s).map(([index, chapter]) => {
                const change = (patch: Partial<VideoChapter>) =>
                  set({ items: replaceAt(items, index, { ...chapter, ...patch }) });
                const wrong = problem(`chapters.items.${String(index)}.title`);
                return (
                  // Chapters have no id: their place in the stored list does not move while editing.
                  <li key={index} className="flex min-w-0 flex-wrap items-center gap-2">
                    <div className="w-36">
                      <TimeInput
                        value={chapter.start_s}
                        disabled={disabled}
                        ariaLabel={t('videos.chapters.start')}
                        onChange={(start_s) => change({ start_s: start_s ?? 0 })}
                      />
                    </div>
                    <Input
                      value={chapter.title}
                      maxLength={120}
                      disabled={disabled}
                      aria-label={t('videos.chapters.name')}
                      aria-invalid={wrong !== null || undefined}
                      className="h-9 min-w-40 flex-1"
                      onChange={(event) => change({ title: event.target.value })}
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 cursor-pointer"
                      disabled={disabled}
                      aria-label={t('videos.deleteItem', { name: chapter.title })}
                      onClick={() => set({ items: items.filter((_, i) => i !== index) })}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                    {wrong === null ? null : (
                      <p className="basis-full text-xs text-destructive" role="alert">
                        {wrong}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <FormField label={t('videos.chapters.show')} className="sm:max-w-sm">
              {(id) => (
                <Choice
                  id={id}
                  value={chapters.show}
                  disabled={disabled}
                  options={(['menu', 'below', 'off'] as const).map((show) => ({
                    value: show,
                    label: t(`videos.chapters.${show}`),
                  }))}
                  onChange={(show) => set({ show: show as typeof chapters.show })}
                />
              )}
            </FormField>
            <SwitchRow
              label={t('videos.chapters.seek')}
              checked={chapters.seek}
              disabled={disabled}
              onChange={(seek) => set({ seek })}
            />
            {chapters.show === 'menu' &&
            !chapters.seek &&
            definition.controls.seeking !== 'always' ? (
              <p className="text-xs text-muted-foreground" role="status">
                {t('videos.chapters.menuHidden')}
              </p>
            ) : null}
          </>
        )}
      </div>
    </SectionCard>
  );
}

/** Saved as soon as the file is chosen, unlike the settings around them. */
function Captions({ video, disabled }: { video: Video; disabled: boolean }) {
  const { t } = useI18n();
  const { api } = useVideos();
  const { date } = useVideoDates();
  const store = useStoreVideo();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<VideoCaption | null>(null);
  const remove = useVideosMutation({
    mutationFn: (caption: VideoCaption) => api.captions.remove(video.id, caption.locale),
    invalidate: [],
    success: t('videos.captions.deleted'),
    onSuccess: store,
  });
  return (
    <SectionCard
      title={t('videos.captions.title')}
      actions={
        disabled ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer"
            onClick={() => setAdding(true)}
          >
            <Upload aria-hidden /> {t('videos.captions.add')}
          </Button>
        )
      }
    >
      {video.captions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('videos.captions.empty')}</p>
      ) : (
        <ul className="grid gap-2">
          {video.captions.map((caption) => (
            <li
              key={caption.locale}
              className="flex min-w-0 items-center gap-3 rounded-lg border p-2.5"
            >
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                {caption.locale}
              </span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-sm font-medium">{caption.label}</span>
                <span className="text-xs text-muted-foreground">
                  {t('videos.updatedOn', { date: date(caption.updated_at) })}
                </span>
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 shrink-0 cursor-pointer"
                disabled={disabled || remove.isPending}
                aria-label={t('videos.deleteItem', { name: caption.label })}
                onClick={() => setDeleting(caption)}
              >
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding ? <CaptionDialog video={video} onClose={() => setAdding(false)} /> : null}
      <DashboardConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        tone="danger"
        title={t('videos.captions.deleteTitle', { name: deleting?.label ?? '' })}
        description={t('videos.captions.deleteBody')}
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          if (deleting !== null) remove.mutate(deleting);
          setDeleting(null);
        }}
      />
    </SectionCard>
  );
}

function CaptionDialog({ video, onClose }: { video: Video; onClose: () => void }) {
  const { t, locale: uiLocale } = useI18n();
  const { api } = useVideos();
  const store = useStoreVideo();
  const [locale, setLocale] = useState<string>(uiLocale);
  const [typedLabel, setTypedLabel] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  // Visitors read the menu of the player in their own language.
  const label = typedLabel ?? (nativeLanguageName(locale) || locale);
  const problem =
    file === null
      ? null
      : file.content.trim() === '' || !file.content.includes('-->')
        ? t('videos.captions.notCaptions')
        : file.content.length > VIDEO_CAPTION_MAX_CHARS
          ? t('videos.captions.tooLong')
          : null;
  const save = useVideosMutation({
    mutationFn: (content: string) =>
      api.captions.put(video.id, locale, { label: label.trim(), content }),
    invalidate: [],
    success: t('videos.captions.saved'),
    onSuccess: (saved) => {
      store(saved);
      onClose();
    },
  });
  const valid = file !== null && problem === null && label.trim() !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) save.mutate(file.content);
  };
  return (
    <Dialog open onOpenChange={(open) => (open || save.isPending ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{t('videos.captions.add')}</DialogTitle>
          </DialogHeader>
          <FormField label={t('videos.captions.file')} error={problem}>
            {(id) => (
              <label className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed p-3 text-sm focus-within:border-primary">
                <FileUp className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate">
                  {file === null ? t('videos.captions.pick') : file.name}
                </span>
                <input
                  id={id}
                  type="file"
                  accept=".vtt,.srt,text/vtt"
                  className="sr-only"
                  onChange={(event) => {
                    const picked = event.target.files?.[0];
                    event.target.value = '';
                    if (picked === undefined) return;
                    void picked
                      .arrayBuffer()
                      // Old .srt files are not in UTF-8.
                      .then((bytes) => setFile({ name: picked.name, content: csvText(bytes) }));
                  }}
                />
              </label>
            )}
          </FormField>
          <FormField label={t('videos.captions.language')}>
            {(id) => (
              <LanguageSelect id={id} value={locale} onChange={setLocale} allowEmpty={false} />
            )}
          </FormField>
          <FormField label={t('videos.captions.label')} hint={t('videos.captions.labelHint')}>
            {(id) => (
              <Input
                id={id}
                value={label}
                maxLength={60}
                onChange={(event) => setTypedLabel(event.target.value)}
              />
            )}
          </FormField>
          {video.captions.some((caption) => caption.locale === locale) ? (
            <p className="text-xs text-muted-foreground">{t('videos.captions.replaces')}</p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="cursor-pointer"
              disabled={save.isPending}
              onClick={onClose}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" className="cursor-pointer" disabled={!valid || save.isPending}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
