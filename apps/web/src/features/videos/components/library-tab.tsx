import { VIDEO_STATUSES, type VideoStatus, type VideoSummary } from '@amable/api-types';
import {
  cn,
  DashboardButton,
  DashboardFilterMenu,
  ListTable,
  PageBody,
  PageToolbar,
  toast,
  type ListTableColumn,
  type ListTableRowAction,
} from '@amable/ui';
import { Button } from '@amable/ui/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@amable/ui/ui/dialog';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChartNoAxesColumn, Code, Eye, FolderInput, Folders, Plus } from 'lucide-react';
import { useState } from 'react';
import { Choice, FormField, SearchInput, useDebounced } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { listTableLabels } from '../../../lib/labels';
import { formatDuration } from '../../courses/lib/videos';
import {
  errorMessage,
  useVideoDates,
  useVideoFolders,
  useVideoList,
  useVideoPermissions,
  useVideos,
  useVideosMutation,
  videoKeys,
  VIDEOS_PAGE_SIZE,
} from '../api/hooks';
import { ErrorNotice, ExpiryPill, Poster, StatusPill } from './common';
import { FoldersDialog } from './folders-dialog';
import { NewVideoDialog } from './new-video-dialog';
import { NumberedPager, useLeaveMissingPage, useNumberedPages } from './numbered-pages';
import type { VideoTab } from '../routes';

export function LibraryTab() {
  const { t, formatLocale } = useI18n();
  const { slug, api } = useVideos();
  const { writable } = useVideoPermissions();
  const { date } = useVideoDates();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const [folder, setFolder] = useState('all');
  const [status, setStatus] = useState<'all' | VideoStatus>('all');
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);
  const [moving, setMoving] = useState<readonly VideoSummary[] | null>(null);
  const folders = useVideoFolders();
  const folderNames = new Map((folders.data ?? []).map((item) => [item.id, item.name]));
  // A folder deleted meanwhile no longer filters.
  const inFolder =
    folder === 'all' || folder === 'none' || folderNames.has(folder) || folders.isPending
      ? folder
      : 'all';
  const filter = {
    ...(q === '' ? {} : { q }),
    ...(inFolder === 'all' ? {} : { folder_id: inFolder }),
    ...(status === 'all' ? {} : { status }),
  };
  const pages = useNumberedPages(JSON.stringify(filter));
  const list = useVideoList({ ...filter, page: pages.page, per_page: VIDEOS_PAGE_SIZE });
  useLeaveMissingPage(pages, list);

  const onEach = useOnEach();
  const restore = useVideosMutation({
    mutationFn: (ids: string[]) => onEach(ids.map((id) => api.videos.restore(id))),
    success: t('videos.restored'),
  });
  const open = (video: VideoSummary, tab?: Exclude<VideoTab, 'playback'>) =>
    void navigate({
      to: '/t/$tenant/videos/$videoId',
      params: { tenant: slug, videoId: video.id },
      search: tab === undefined ? {} : { tab },
    });
  const copyEmbed = async (video: VideoSummary) => {
    try {
      const embed = await queryClient.fetchQuery({
        queryKey: videoKeys.embed(slug, video.id),
        queryFn: () => api.videos.embed(video.id),
      });
      await navigator.clipboard.writeText(embed.html);
      toast.success(t('videos.embed.copied'));
    } catch (error) {
      toast.error(error instanceof DOMException ? t('common.copyFailed') : errorMessage(t, error));
    }
  };

  const state = (video: VideoSummary) => (
    <>
      <StatusPill status={video.status} />
      <ExpiryPill at={video.expires_at} />
    </>
  );
  const columns: ListTableColumn<VideoSummary>[] = [
    {
      id: 'name',
      header: t('videos.field.video'),
      cell: (video) => (
        <span className="flex min-w-0 items-center gap-3">
          <Poster video={video} className="w-16 sm:w-20" />
          <span className="grid min-w-0 gap-0.5">
            <span className="truncate font-medium" title={video.name}>
              {video.name}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {video.folder_id === null
                ? t('videos.folder.none')
                : (folderNames.get(video.folder_id) ?? '…')}
            </span>
            {/* Without its column there is room for the name on a phone. */}
            <span className="flex flex-wrap gap-1 @md/table:hidden">{state(video)}</span>
          </span>
        </span>
      ),
      // Takes the rest of the row and cuts long names (see the courses list).
      className: 'w-full max-w-0',
    },
    {
      id: 'status',
      header: t('videos.field.status'),
      cell: (video) => <span className="flex flex-col items-start gap-1">{state(video)}</span>,
      hideBelow: 'md',
    },
    {
      id: 'duration',
      header: t('videos.field.duration'),
      cell: (video) => (video.duration_s === null ? '–' : formatDuration(video.duration_s)),
      align: 'right',
      hideBelow: 'lg',
      className: 'tabular-nums',
    },
    {
      id: 'plays',
      header: t('videos.field.plays30'),
      cell: (video) => video.plays.toLocaleString(formatLocale),
      align: 'right',
      hideBelow: 'md',
      className: 'tabular-nums',
    },
    {
      id: 'ctas',
      header: t('videos.field.ctas'),
      cell: (video) => video.cta_count,
      align: 'right',
      hideBelow: 'xl',
      className: 'tabular-nums',
    },
    {
      id: 'created',
      header: t('videos.field.created'),
      cell: (video) => date(video.created_at),
      hideBelow: 'xl',
      className: 'whitespace-nowrap',
    },
  ];
  const rowActions = (): ListTableRowAction<VideoSummary>[] => [
    { id: 'open', label: t('courses.action.open'), icon: Eye, onSelect: (video) => open(video) },
    {
      id: 'stats',
      label: t('videos.tab.stats'),
      icon: ChartNoAxesColumn,
      onSelect: (video) => open(video, 'stats'),
    },
    {
      id: 'embed',
      label: t('videos.embed.copy'),
      icon: Code,
      onSelect: (video) => void copyEmbed(video),
    },
    ...(writable
      ? [
          {
            id: 'move',
            label: t('videos.move.action'),
            icon: FolderInput,
            onSelect: (video: VideoSummary) => setMoving([video]),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageToolbar
        filters={
          <>
            <SearchInput value={search} onChange={setSearch} placeholder={t('videos.search')} />
            <DashboardFilterMenu
              label={t('videos.field.folder')}
              value={inFolder}
              onValueChange={setFolder}
              options={[
                { value: 'all', label: t('videos.folder.all') },
                { value: 'none', label: t('videos.folder.none') },
                ...(folders.data ?? []).map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
            <DashboardFilterMenu
              label={t('videos.field.status')}
              value={status}
              onValueChange={(value) => setStatus(value as 'all' | VideoStatus)}
              options={[
                { value: 'all', label: t('videos.status.all') },
                ...VIDEO_STATUSES.map((value) => ({
                  value,
                  label: t(`videos.status.${value}`),
                })),
              ]}
            />
          </>
        }
        actions={
          writable ? (
            <>
              <DashboardButton variant="secondary" onClick={() => setManaging(true)}>
                <Folders aria-hidden /> {t('videos.folder.manage')}
              </DashboardButton>
              <DashboardButton variant="primary" onClick={() => setCreating(true)}>
                <Plus aria-hidden /> {t('videos.new')}
              </DashboardButton>
            </>
          ) : null
        }
      />
      {list.error ? (
        <PageBody>
          <ErrorNotice error={list.error} />
        </PageBody>
      ) : (
        <ListTable<VideoSummary>
          rows={list.data?.data ?? []}
          getRowId={(video) => video.id}
          getRowLabel={(video) => video.name}
          columns={columns}
          labels={{ ...listTableLabels(t), deleteFailed: t('videos.deleteFailed') }}
          manualSorting
          selectable={writable}
          loading={list.isPending}
          onRowOpen={(video) => open(video)}
          rowActions={rowActions}
          bulkActions={
            writable
              ? [
                  {
                    id: 'move',
                    label: t('videos.move.action'),
                    icon: FolderInput,
                    onSelect: (videos) => setMoving(videos),
                  },
                ]
              : []
          }
          deletion={
            writable
              ? {
                  onDelete: async (selected) => {
                    try {
                      await onEach(selected.map((video) => api.videos.remove(video.id)));
                    } catch (error) {
                      toast.error(errorMessage(t, error));
                      throw error;
                    }
                  },
                  onUndo: async (selected) => {
                    await restore.mutateAsync(selected.map((video) => video.id));
                  },
                  confirm: true,
                }
              : undefined
          }
          emptyState={
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t(Object.keys(filter).length > 0 ? 'videos.emptyFiltered' : 'videos.empty')}
            </p>
          }
          className={cn('px-4', list.isPlaceholderData && 'opacity-70')}
          footer={<NumberedPager pages={pages} list={list} />}
        />
      )}
      {creating ? (
        <NewVideoDialog
          folderId={inFolder === 'all' || inFolder === 'none' ? null : inFolder}
          onClose={() => setCreating(false)}
          onCreated={(video) => {
            setCreating(false);
            void navigate({
              to: '/t/$tenant/videos/$videoId',
              params: { tenant: slug, videoId: video.id },
            });
          }}
        />
      ) : null}
      {managing ? (
        <FoldersDialog folders={folders.data ?? []} onClose={() => setManaging(false)} />
      ) : null}
      {moving === null ? null : (
        <MoveDialog
          videos={moving}
          folders={[...folderNames].map(([value, label]) => ({ value, label }))}
          onClose={() => setMoving(null)}
        />
      )}
    </>
  );
}

/** Waits for every request and refreshes the list, which then shows what was done even if one failed. */
function useOnEach(): (requests: ReadonlyArray<Promise<unknown>>) => Promise<void> {
  const { slug } = useVideos();
  const queryClient = useQueryClient();
  return async (requests) => {
    const results = await Promise.allSettled(requests);
    await queryClient.invalidateQueries({ queryKey: videoKeys.root(slug) });
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  };
}

function MoveDialog({
  videos,
  folders,
  onClose,
}: {
  videos: readonly VideoSummary[];
  folders: ReadonlyArray<{ value: string; label: string }>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { api } = useVideos();
  const [folder, setFolder] = useState<string | null>(videos[0]?.folder_id ?? null);
  const onEach = useOnEach();
  const move = useVideosMutation({
    mutationFn: () =>
      onEach(videos.map((video) => api.videos.update(video.id, { folder_id: folder }))),
    success: t('videos.move.done'),
    onSuccess: onClose,
  });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('videos.move.action')}</DialogTitle>
          <DialogDescription className="truncate">
            {videos.length === 1
              ? (videos[0]?.name ?? '')
              : t('videos.count', { count: videos.length })}
          </DialogDescription>
        </DialogHeader>
        <FormField label={t('videos.field.folder')}>
          {(id) => (
            <Choice
              id={id}
              value={folder}
              noneLabel={t('videos.folder.none')}
              options={folders}
              onChange={setFolder}
            />
          )}
        </FormField>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer"
            disabled={move.isPending}
            onClick={onClose}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            className="cursor-pointer"
            disabled={move.isPending}
            onClick={() => move.mutate(undefined)}
          >
            {t('videos.move.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
