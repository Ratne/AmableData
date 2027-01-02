import { VIDEO_PLAYER_DEFAULTS, type VideoTemplate } from '@amable/api-types';
import { DashboardButton, DashboardConfirmDialog, PageBody, PageToolbar } from '@amable/ui';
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
import { Skeleton } from '@amable/ui/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@amable/ui/ui/tabs';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { FormField, Pill } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import {
  useVideoDates,
  useVideoPermissions,
  useVideos,
  useVideoSettings,
  useVideosMutation,
  useVideoTemplates,
} from '../api/hooks';
import { playerProblems } from '../lib/definition';
import { EmptyNote, ErrorNotice } from './common';
import { LookForm, PlaybackForm } from './player-settings';

/** Player settings kept aside, to start new videos from or to apply to the others. */
export function TemplatesTab() {
  const { t } = useI18n();
  const { api } = useVideos();
  const { writable } = useVideoPermissions();
  const { date } = useVideoDates();
  const templates = useVideoTemplates();
  const settings = useVideoSettings();
  const [editing, setEditing] = useState<VideoTemplate | 'new' | null>(null);
  const [deleting, setDeleting] = useState<VideoTemplate | null>(null);
  const remove = useVideosMutation({
    mutationFn: (template: VideoTemplate) => api.templates.remove(template.id),
    success: t('videos.template.deleted'),
  });
  return (
    <>
      <PageToolbar
        actions={
          writable ? (
            <DashboardButton variant="primary" onClick={() => setEditing('new')}>
              <Plus aria-hidden /> {t('videos.template.new')}
            </DashboardButton>
          ) : null
        }
      />
      <PageBody className="grid gap-3 pb-10">
        {templates.error ? <ErrorNotice error={templates.error} /> : null}
        {templates.isPending ? <Skeleton className="h-16 w-full" /> : null}
        {templates.data?.length === 0 ? <EmptyNote>{t('videos.template.empty')}</EmptyNote> : null}
        <ul className="grid gap-2">
          {(templates.data ?? []).map((template) => (
            <li
              key={template.id}
              className="flex min-w-0 items-center gap-3 rounded-lg border bg-card p-3"
            >
              <span
                className="size-8 shrink-0 rounded-md border"
                style={{ backgroundColor: template.settings.appearance.primary }}
                aria-hidden
              />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{template.name}</span>
                  {settings.data?.default_template_id === template.id ? (
                    <Pill tone="info">{t('videos.template.default')}</Pill>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t('videos.updatedOn', { date: date(template.updated_at) })}
                </span>
              </div>
              {writable ? (
                <>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0 cursor-pointer"
                    aria-label={t('videos.editItem', { name: template.name })}
                    onClick={() => setEditing(template)}
                  >
                    <Pencil aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0 cursor-pointer"
                    aria-label={t('videos.deleteItem', { name: template.name })}
                    onClick={() => setDeleting(template)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </PageBody>
      {editing === null ? null : (
        <TemplateDialog
          template={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <DashboardConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        tone="danger"
        title={t('videos.template.deleteTitle', { name: deleting?.name ?? '' })}
        description={t('videos.template.deleteBody')}
        confirmLabel={t('courses.action.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          if (deleting !== null) remove.mutate(deleting);
          setDeleting(null);
        }}
      />
    </>
  );
}

function TemplateDialog({
  template,
  onClose,
}: {
  template: VideoTemplate | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useVideos();
  const [name, setName] = useState(template?.name ?? '');
  const [settings, setSettings] = useState(template?.settings ?? VIDEO_PLAYER_DEFAULTS);
  const problems = useMemo(() => playerProblems(settings), [settings]);
  const save = useVideosMutation({
    mutationFn: () =>
      template === null
        ? api.templates.create({ name: name.trim(), settings })
        : api.templates.update(template.id, { name: name.trim(), settings }),
    success: t('videos.saved'),
    onSuccess: onClose,
  });
  const form = {
    value: settings,
    onChange: setSettings,
    problems,
    disabled: save.isPending,
  };
  return (
    <Dialog open onOpenChange={(open) => (open || save.isPending ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {template === null
              ? t('videos.template.new')
              : t('videos.editItem', { name: template.name })}
          </DialogTitle>
          <DialogDescription>{t('videos.template.body')}</DialogDescription>
        </DialogHeader>
        <FormField label={t('videos.field.name')}>
          {(id) => (
            <Input
              id={id}
              value={name}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </FormField>
        <Tabs defaultValue="playback" className="min-w-0">
          <TabsList className="w-full sm:w-fit">
            <TabsTrigger value="playback" className="cursor-pointer">
              {t('videos.tab.playback')}
            </TabsTrigger>
            <TabsTrigger value="look" className="cursor-pointer">
              {t('videos.tab.look')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="playback" className="pt-2">
            <PlaybackForm {...form} />
          </TabsContent>
          <TabsContent value="look" className="pt-2">
            <LookForm {...form} />
          </TabsContent>
        </Tabs>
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
          <Button
            type="button"
            className="cursor-pointer"
            disabled={name.trim() === '' || problems.size > 0 || save.isPending}
            onClick={() => save.mutate(undefined)}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
