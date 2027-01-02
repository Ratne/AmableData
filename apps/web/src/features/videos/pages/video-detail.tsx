import type {
  UpdateVideoInput,
  Video,
  VideoDefinition,
  VideoReadyConfig,
  VideoTemplate,
} from '@amable/api-types';
import { cn, DashboardButton, PageBody, PageToolbar, usePageChrome } from '@amable/ui';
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
import { notifyManager } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  ArrowLeft,
  BookmarkPlus,
  Clapperboard,
  LayoutTemplate,
  Save,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Choice, FormField, Pill } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { useVideoTransfers } from '../../courses/lib/video-uploads';
import { TrashedNotice } from '../../courses/components/common';
import { UnsavedChangesGuard } from '../../courses/components/unsaved-guard';
import {
  useStoreVideo,
  useVideo,
  useVideoEmbed,
  useVideoPermissions,
  useVideos,
  useVideosMutation,
  useVideoTemplates,
} from '../api/hooks';
import { ChaptersTab } from '../components/chapters-tab';
import { ExpiryPill, Notice, PageState, StatusPill } from '../components/common';
import { CtasTab } from '../components/ctas-tab';
import type { DefinitionTabProps } from '../components/definition-tab';
import { EmbedTab, HostedPageLink } from '../components/embed-tab';
import { LookTab } from '../components/look-tab';
import { PauseTab } from '../components/pause-tab';
import { PlaybackForm } from '../components/player-settings';
import { StatsTab } from '../components/stats-tab';
import { VideoFileCard } from '../components/video-file';
import { VideoPreview } from '../components/video-preview';
import {
  afterEndNames,
  changedSections,
  definitionProblems,
  tabOfProblems,
  unsavedAfter,
  type ChangedSections,
} from '../lib/definition';
import { previewConfig, shownDefinition } from '../lib/preview-config';
import { createPreviewControls, PreviewContext } from '../lib/preview-controls';
import { videoTabSearch, type VideoTab } from '../routes';

const TABS = ['playback', 'look', 'ctas', 'chapters', 'pause', 'embed', 'stats'] as const;

export function VideoDetailPage() {
  const { videoId = '' } = useParams({ strict: false }) as { videoId?: string };
  const { t } = useI18n();
  const { slug } = useVideos();
  const navigate = useNavigate();
  const tab: VideoTab = videoTabSearch(useSearch({ strict: false })).tab ?? 'playback';
  const video = useVideo(videoId);
  const openTab = (value: string) =>
    void navigate({
      to: '/t/$tenant/videos/$videoId',
      params: { tenant: slug, videoId },
      search: videoTabSearch({ tab: value }),
    });
  usePageChrome({
    title: video.data?.name ?? t('nav.videos'),
    tabs: TABS.map((value) => ({ value, label: t(`videos.tab.${value}`) })),
    tab,
    onTabChange: openTab,
  });
  return (
    // A failed refresh never takes away the page, with what is still to save in it.
    <PageState isPending={video.isPending} error={video.data === undefined ? video.error : null}>
      {() =>
        video.data === undefined ? null : video.data.deleted_at !== null ? (
          <TrashedNotice message={t('videos.inTrash')} />
        ) : (
          <Editor key={video.data.id} video={video.data} tab={tab} openTab={openTab} />
        )
      }
    </PageState>
  );
}

/** What is still to save; the rest shows as the server has it, read again every few seconds. */
interface Draft {
  readonly name: string | null;
  readonly sections: ChangedSections;
}
const NO_CHANGES: Draft = { name: null, sections: {} };

function Editor({
  video,
  tab,
  openTab,
}: {
  video: Video;
  tab: VideoTab;
  openTab: (tab: VideoTab) => void;
}) {
  const { t } = useI18n();
  const { slug, api } = useVideos();
  const { can, writable } = useVideoPermissions();
  const store = useStoreVideo();
  const embed = useVideoEmbed(video.id);
  const [draft, setDraft] = useState(NO_CHANGES);
  const [dialog, setDialog] = useState<'saveTemplate' | 'applyTemplate' | null>(null);
  // For the changes that arrive later (an image just uploaded): the video of that moment.
  const latest = useRef(video);
  useEffect(() => {
    latest.current = video;
  });
  const name = draft.name ?? video.name;
  const definition = useMemo(
    () => ({ ...video.definition, ...draft.sections }),
    [video.definition, draft.sections],
  );
  const patch = changedSections(video.definition, definition);
  const renamed = name.trim() !== video.name;
  const dirty = renamed || Object.keys(patch).length > 0;
  const problems = useMemo(() => definitionProblems(definition), [definition]);

  const save = useVideosMutation({
    mutationFn: (changes: UpdateVideoInput) => api.videos.update(video.id, changes),
    invalidate: [],
    success: t('videos.saved'),
    onSuccess: (next, sent) =>
      void store(next).then(() =>
        // After the page has received the saved video: the old one never shows in between.
        notifyManager.schedule(() =>
          setDraft((current) => ({
            name: current.name?.trim() === sent.name ? null : current.name,
            sections: unsavedAfter(current.sections, sent.definition ?? {}),
          })),
        ),
      ),
  });
  const disabled = !writable || save.isPending;
  const edit: DefinitionTabProps['edit'] = (change) =>
    setDraft((current) => {
      const base = latest.current.definition;
      return {
        ...current,
        sections: changedSections(base, change({ ...base, ...current.sections })),
      };
    });
  const tabProps: DefinitionTabProps = { definition, edit, problems, disabled };

  const controls = useState(createPreviewControls)[0];
  const config = usePreviewConfig(video, definition, problems);
  const late = afterEndNames(video.definition, video.warnings);
  const wrongTab = tabOfProblems(problems);

  return (
    <PreviewContext.Provider value={config === null ? null : controls}>
      <UnsavedChangesGuard dirty={dirty} keptAcrossTabs />
      <PageToolbar
        filters={
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button asChild size="icon" variant="ghost" className="size-8 shrink-0">
              <Link
                to="/t/$tenant/videos"
                params={{ tenant: slug }}
                aria-label={t('videos.back')}
                title={t('videos.back')}
              >
                <ArrowLeft aria-hidden />
              </Link>
            </Button>
            <Input
              value={name}
              maxLength={200}
              disabled={disabled}
              aria-label={t('videos.field.name')}
              aria-invalid={name.trim() === '' || undefined}
              className="h-8 w-full min-w-0 sm:w-72"
              onChange={(event) => {
                const next = event.target.value;
                setDraft((current) => ({ ...current, name: next === video.name ? null : next }));
              }}
            />
            <span className="hidden items-center gap-1.5 sm:flex">
              <StatusPill status={video.status} />
              <ExpiryPill at={video.expires_at} />
            </span>
          </div>
        }
        actions={
          writable ? (
            <>
              {wrongTab === null ? null : (
                <button type="button" className="cursor-pointer" onClick={() => openTab(wrongTab)}>
                  <Pill tone="danger">
                    <TriangleAlert aria-hidden /> {t('videos.toFix')}
                  </Pill>
                </button>
              )}
              <DashboardButton
                variant="primary"
                disabled={!dirty || name.trim() === '' || problems.size > 0 || save.isPending}
                onClick={() =>
                  save.mutate({
                    ...(renamed ? { name: name.trim() } : {}),
                    ...(Object.keys(patch).length === 0 ? {} : { definition: patch }),
                  })
                }
              >
                <Save aria-hidden /> {t('common.save')}
              </DashboardButton>
            </>
          ) : null
        }
      />
      <PageBody className="grid gap-4 pb-10">
        {late.length === 0 ? null : (
          <Notice>
            {t('videos.afterEnd', { names: late.map((item) => `«${item}»`).join(', ') })}
          </Notice>
        )}
        {tab === 'stats' ? (
          <StatsTab videoId={video.id} name={video.name} />
        ) : (
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
            {/* On a phone: preview, settings, then the file, unless there is still one to upload. */}
            <aside className="contents lg:sticky lg:top-4 lg:order-last lg:grid lg:min-w-0 lg:gap-3">
              <div className="grid min-w-0 gap-3">
                {config === null ? (
                  <NoPreview video={video} />
                ) : (
                  <>
                    <VideoPreview config={config} controls={controls} />
                    {/* With allowed domains the page only works in a frame on those websites. */}
                    {video.definition.allowed_domains.length > 0 ? null : (
                      <div className="flex justify-end">
                        <HostedPageLink embed={embed.data} />
                      </div>
                    )}
                  </>
                )}
              </div>
              <div className={cn('min-w-0', config !== null && 'order-last lg:order-none')}>
                <VideoFileCard video={video} writable={writable} />
              </div>
            </aside>
            <div className="min-w-0">
              {tab === 'playback' || tab === 'look' ? (
                <div className="mb-4 flex flex-wrap gap-2">
                  {writable ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="cursor-pointer"
                        onClick={() => setDialog('applyTemplate')}
                      >
                        <LayoutTemplate aria-hidden /> {t('videos.template.apply')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="cursor-pointer"
                        disabled={problems.size > 0}
                        onClick={() => setDialog('saveTemplate')}
                      >
                        <BookmarkPlus aria-hidden /> {t('videos.template.saveAs')}
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
              {tab === 'playback' ? (
                <PlaybackForm
                  value={definition}
                  problems={problems}
                  disabled={disabled}
                  onChange={({ playback, controls: buttons, appearance, texts }) =>
                    edit((current) => ({
                      ...current,
                      playback,
                      controls: buttons,
                      appearance,
                      texts,
                    }))
                  }
                />
              ) : null}
              {tab === 'look' ? <LookTab {...tabProps} canUpload={can('pages:write')} /> : null}
              {tab === 'ctas' ? (
                <CtasTab {...tabProps} durationS={video.duration_s} canHtml={can('videos:html')} />
              ) : null}
              {tab === 'chapters' ? <ChaptersTab {...tabProps} video={video} /> : null}
              {tab === 'pause' ? <PauseTab {...tabProps} /> : null}
              {tab === 'embed' ? <EmbedTab {...tabProps} videoId={video.id} /> : null}
            </div>
          </div>
        )}
      </PageBody>
      {dialog === 'saveTemplate' ? (
        <SaveTemplateDialog definition={definition} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'applyTemplate' ? (
        <ApplyTemplateDialog
          onClose={() => setDialog(null)}
          onApply={({ settings }) => {
            edit((current) => ({ ...current, ...settings }));
            setDialog(null);
          }}
        />
      ) : null}
    </PreviewContext.Provider>
  );
}

/** What the preview shows: the last settings that were valid. */
function usePreviewConfig(
  video: Video,
  definition: VideoDefinition,
  problems: ReturnType<typeof definitionProblems>,
): VideoReadyConfig | null {
  const { slug, api } = useVideos();
  const last = useRef(video.definition);
  const shown = shownDefinition(definition, problems);
  useEffect(() => {
    if (shown !== null) last.current = shown;
  });
  return previewConfig(slug, api, video, shown ?? last.current);
}

function NoPreview({ video }: { video: Video }) {
  const { t } = useI18n();
  const sending = useVideoTransfers(video.id).size > 0;
  return (
    <div className="grid aspect-video place-items-center rounded-xl border border-dashed bg-muted/40 p-6 text-center">
      <div className="grid justify-items-center gap-2 text-sm text-muted-foreground">
        <Clapperboard className="size-8" aria-hidden />
        {t(
          sending || video.status === 'processing'
            ? 'videos.preview.soon'
            : video.status === 'failed'
              ? 'videos.preview.failed'
              : 'videos.preview.noFile',
        )}
      </div>
    </div>
  );
}

function SaveTemplateDialog({
  definition: { playback, controls, appearance, texts },
  onClose,
}: {
  definition: VideoDefinition;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useVideos();
  const [name, setName] = useState('');
  const save = useVideosMutation({
    mutationFn: () =>
      api.templates.create({
        name: name.trim(),
        settings: { playback, controls, appearance, texts },
      }),
    success: t('videos.template.saved'),
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => (open || save.isPending ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() !== '') save.mutate(undefined);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('videos.template.saveAs')}</DialogTitle>
            <DialogDescription>{t('videos.template.body')}</DialogDescription>
          </DialogHeader>
          <FormField label={t('videos.field.name')}>
            {(id) => (
              <Input
                id={id}
                value={name}
                maxLength={200}
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </FormField>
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
              type="submit"
              className="cursor-pointer"
              disabled={name.trim() === '' || save.isPending}
            >
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The settings of a template into the draft: nothing is stored until "Salva". */
function ApplyTemplateDialog({
  onClose,
  onApply,
}: {
  onClose: () => void;
  onApply: (template: VideoTemplate) => void;
}) {
  const { t } = useI18n();
  const templates = useVideoTemplates();
  const [id, setId] = useState<string | null>(null);
  const template = templates.data?.find((item) => item.id === id);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('videos.template.apply')}</DialogTitle>
          <DialogDescription>{t('videos.template.applyBody')}</DialogDescription>
        </DialogHeader>
        {templates.data?.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('videos.template.empty')}</p>
        ) : (
          <FormField label={t('videos.field.template')}>
            {(fieldId) => (
              <Choice
                id={fieldId}
                value={id}
                noneLabel={t('videos.template.choose')}
                disabled={templates.isPending}
                options={(templates.data ?? []).map((item) => ({
                  value: item.id,
                  label: item.name,
                }))}
                onChange={setId}
              />
            )}
          </FormField>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="cursor-pointer" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            className="cursor-pointer"
            disabled={template === undefined}
            onClick={() => {
              if (template !== undefined) onApply(template);
            }}
          >
            {t('videos.template.applySubmit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
