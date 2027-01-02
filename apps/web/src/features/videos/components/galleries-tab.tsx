import { VIDEO_GALLERY_MAX_ITEMS, type VideoGallery, type VideoSummary } from '@amable/api-types';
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
import { useQueries, useQuery } from '@tanstack/react-query';
import { Code, LayoutGrid, ListVideo, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { Choice, FormField, SearchInput, useDebounced } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { SortableList } from '../../courses/components/sortable-list';
import {
  useVideoGalleries,
  useVideoList,
  useVideoPermissions,
  useVideos,
  useVideosMutation,
  videoKeys,
} from '../api/hooks';
import { CodeBox, EmptyNote, ErrorNotice, Poster } from './common';

/** Several videos behind one code: a grid, or a player with its list. */
export function GalleriesTab() {
  const { t } = useI18n();
  const { api } = useVideos();
  const { writable } = useVideoPermissions();
  const galleries = useVideoGalleries();
  const [editing, setEditing] = useState<VideoGallery | 'new' | null>(null);
  const [showing, setShowing] = useState<VideoGallery | null>(null);
  const [deleting, setDeleting] = useState<VideoGallery | null>(null);
  const remove = useVideosMutation({
    mutationFn: (gallery: VideoGallery) => api.galleries.remove(gallery.id),
    success: t('videos.gallery.deleted'),
  });
  return (
    <>
      <PageToolbar
        actions={
          writable ? (
            <DashboardButton variant="primary" onClick={() => setEditing('new')}>
              <Plus aria-hidden /> {t('videos.gallery.new')}
            </DashboardButton>
          ) : null
        }
      />
      <PageBody className="grid gap-3 pb-10">
        {galleries.error ? <ErrorNotice error={galleries.error} /> : null}
        {galleries.isPending ? <Skeleton className="h-16 w-full" /> : null}
        {galleries.data?.length === 0 ? <EmptyNote>{t('videos.gallery.empty')}</EmptyNote> : null}
        <ul className="grid gap-2">
          {(galleries.data ?? []).map((gallery) => {
            const Icon = gallery.layout === 'grid' ? LayoutGrid : ListVideo;
            return (
              <li
                key={gallery.id}
                className="flex min-w-0 items-center gap-2 rounded-lg border bg-card p-3"
              >
                <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="ml-1 grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-sm font-medium">{gallery.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {t(`videos.layout.${gallery.layout}`)} ·{' '}
                    {t('videos.count', { count: gallery.items.length })}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0 cursor-pointer"
                  aria-label={t('videos.gallery.codeOf', { name: gallery.name })}
                  onClick={() => setShowing(gallery)}
                >
                  <Code aria-hidden />
                  <span className="hidden sm:inline">{t('videos.tab.embed')}</span>
                </Button>
                {writable ? (
                  <>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 cursor-pointer"
                      aria-label={t('videos.editItem', { name: gallery.name })}
                      onClick={() => setEditing(gallery)}
                    >
                      <Pencil aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 cursor-pointer"
                      aria-label={t('videos.deleteItem', { name: gallery.name })}
                      onClick={() => setDeleting(gallery)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      </PageBody>
      {editing === null ? null : (
        <GalleryDialog
          gallery={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onCreated={setShowing}
        />
      )}
      {showing === null ? null : (
        <GalleryCodeDialog gallery={showing} onClose={() => setShowing(null)} />
      )}
      <DashboardConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        tone="danger"
        title={t('videos.gallery.deleteTitle', { name: deleting?.name ?? '' })}
        description={t('videos.gallery.deleteBody')}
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

function GalleryCodeDialog({ gallery, onClose }: { gallery: VideoGallery; onClose: () => void }) {
  const { t } = useI18n();
  const { slug, api } = useVideos();
  const detail = useQuery({
    queryKey: videoKeys.gallery(slug, gallery.id),
    queryFn: () => api.galleries.get(gallery.id),
  });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('videos.gallery.code')}</DialogTitle>
          <DialogDescription className="truncate">{gallery.name}</DialogDescription>
        </DialogHeader>
        {detail.error ? <ErrorNotice error={detail.error} /> : null}
        {detail.isPending ? <Skeleton className="h-28 w-full" /> : null}
        {detail.data === undefined ? null : (
          <CodeBox label={t('videos.embed.html')} code={detail.data.html} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Names of the videos of a gallery: the last ones at once, any other asked one by one. */
function useVideosById(
  ids: readonly string[],
): (id: string) => VideoSummary | 'missing' | undefined {
  const { slug, api } = useVideos();
  const recent = useVideoList({ per_page: 200 });
  const byId = new Map<string, VideoSummary>(
    (recent.data?.data ?? []).map((video) => [video.id, video]),
  );
  const others = recent.data === undefined ? [] : ids.filter((id) => !byId.has(id));
  const details = useQueries({
    queries: others.map((id) => ({
      queryKey: videoKeys.video(slug, id),
      queryFn: () => api.videos.get(id),
      retry: false,
    })),
  });
  return (id) => {
    const detail = details[others.indexOf(id)];
    if (detail?.isError === true || detail?.data?.deleted_at != null) return 'missing';
    return byId.get(id) ?? detail?.data;
  };
}

function GalleryDialog({
  gallery,
  onClose,
  onCreated,
}: {
  gallery: VideoGallery | null;
  onClose: () => void;
  onCreated: (gallery: VideoGallery) => void;
}) {
  const { t } = useI18n();
  const { api } = useVideos();
  const [name, setName] = useState(gallery?.name ?? '');
  const [layout, setLayout] = useState(gallery?.layout ?? 'grid');
  const [items, setItems] = useState(gallery?.items ?? []);
  const ids = items.map((item) => item.video_id);
  const videoOf = useVideosById(ids);
  const nameOf = (id: string) => {
    const video = videoOf(id);
    return video === undefined
      ? '…'
      : video === 'missing'
        ? t('videos.gallery.missing')
        : video.name;
  };
  const save = useVideosMutation({
    mutationFn: () => {
      const input = { name: name.trim(), layout, items };
      return gallery === null
        ? api.galleries.create(input)
        : api.galleries.update(gallery.id, input);
    },
    success: t('videos.saved'),
    onSuccess: (saved) => {
      onClose();
      if (gallery === null) onCreated(saved);
    },
  });
  return (
    <Dialog open onOpenChange={(open) => (open || save.isPending ? undefined : onClose())}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>
            {gallery === null
              ? t('videos.gallery.new')
              : t('videos.editItem', { name: gallery.name })}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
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
          <FormField label={t('videos.gallery.layout')}>
            {(id) => (
              <Choice
                id={id}
                value={layout}
                options={(['grid', 'playlist'] as const).map((value) => ({
                  value,
                  label: t(`videos.layout.${value}`),
                }))}
                onChange={(next) => setLayout(next === 'playlist' ? 'playlist' : 'grid')}
              />
            )}
          </FormField>
        </div>
        <section className="grid min-w-0 gap-2">
          <h3 className="text-sm font-medium">{t('videos.gallery.videos')}</h3>
          {items.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
              {t('videos.gallery.noVideos')}
            </p>
          ) : (
            <SortableList
              ids={ids}
              className="gap-1.5"
              itemLabel={nameOf}
              onReorder={(next) =>
                setItems(next.flatMap((id) => items.find((item) => item.video_id === id) ?? []))
              }
              renderItem={(id, handle) => {
                const video = videoOf(id);
                const item = items.find((candidate) => candidate.video_id === id);
                return (
                  <div className="flex min-w-0 items-center gap-2 rounded-md border bg-background p-2">
                    {handle}
                    {video === undefined || video === 'missing' ? null : (
                      <Poster video={video} className="hidden w-14 sm:grid" />
                    )}
                    <div className="grid min-w-0 flex-1 gap-1">
                      <span className="truncate text-sm">{nameOf(id)}</span>
                      <Input
                        value={item?.title ?? ''}
                        maxLength={200}
                        className="h-8 text-xs"
                        placeholder={t('videos.gallery.titlePlaceholder')}
                        aria-label={t('videos.gallery.titleOf', { name: nameOf(id) })}
                        onChange={(event) =>
                          setItems(
                            items.map((current) =>
                              current.video_id === id
                                ? { ...current, title: event.target.value }
                                : current,
                            ),
                          )
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 cursor-pointer"
                      aria-label={t('videos.gallery.removeVideo', { name: nameOf(id) })}
                      onClick={() => setItems(items.filter((current) => current.video_id !== id))}
                    >
                      <X aria-hidden />
                    </Button>
                  </div>
                );
              }}
            />
          )}
          {items.length < VIDEO_GALLERY_MAX_ITEMS ? (
            <AddVideos
              chosen={ids}
              onAdd={(id) => setItems([...items, { video_id: id, title: '' }])}
            />
          ) : null}
        </section>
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
            disabled={name.trim() === '' || save.isPending}
            onClick={() => save.mutate(undefined)}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const FOUND = 6;

/** Videos to add, searched on the server. */
function AddVideos({ chosen, onAdd }: { chosen: readonly string[]; onAdd: (id: string) => void }) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  // Enough to fill the list when the first ones are already in the gallery.
  const list = useVideoList({ per_page: 200, ...(q === '' ? {} : { q }) });
  const found = (list.data?.data ?? [])
    .filter((video) => !chosen.includes(video.id))
    .slice(0, FOUND);
  return (
    <div className="grid min-w-0 gap-2 rounded-md border bg-muted/30 p-2">
      <SearchInput value={search} onChange={setSearch} placeholder={t('videos.gallery.search')} />
      {list.isPending ? <Skeleton className="h-9 w-full" /> : null}
      {list.data !== undefined && found.length === 0 ? (
        <p className="p-2 text-xs text-muted-foreground">{t('videos.gallery.nothingToAdd')}</p>
      ) : null}
      <ul className="grid min-w-0 gap-1">
        {found.map((video) => (
          <li key={video.id} className="min-w-0">
            <button
              type="button"
              className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md p-1.5 text-left text-sm hover:bg-muted"
              onClick={() => onAdd(video.id)}
            >
              <Poster video={video} className="w-12" />
              <span className="min-w-0 flex-1 truncate">{video.name}</span>
              <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
