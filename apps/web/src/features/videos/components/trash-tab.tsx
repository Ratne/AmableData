import { PageBody, PageToolbar } from '@amable/ui';
import { Skeleton } from '@amable/ui/ui/skeleton';
import { useState } from 'react';
import { SearchInput, useDebounced } from '../../../components/feature-kit';
import { useI18n } from '../../../i18n';
import { TrashRow } from '../../courses/components/trash';
import {
  useVideoList,
  useVideoPermissions,
  useVideos,
  useVideosMutation,
  VIDEOS_PAGE_SIZE,
} from '../api/hooks';
import { EmptyNote, ErrorNotice } from './common';
import { NumberedPager, useLeaveMissingPage, useNumberedPages } from './numbered-pages';

/** Deleted videos: back with the same embed code for 30 days. */
export function TrashTab() {
  const { t } = useI18n();
  const { api } = useVideos();
  const { writable } = useVideoPermissions();
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const pages = useNumberedPages(q);
  const list = useVideoList({
    trash: 'true',
    page: pages.page,
    per_page: VIDEOS_PAGE_SIZE,
    ...(q === '' ? {} : { q }),
  });
  useLeaveMissingPage(pages, list);
  const restore = useVideosMutation({
    mutationFn: (id: string) => api.videos.restore(id),
    success: t('videos.restored'),
  });
  const videos = list.data?.data ?? [];
  return (
    <>
      <PageToolbar
        filters={
          <SearchInput value={search} onChange={setSearch} placeholder={t('videos.search')} />
        }
      />
      <PageBody className="grid gap-3 pb-10">
        {list.error ? <ErrorNotice error={list.error} /> : null}
        {list.isPending ? <Skeleton className="h-16 w-full" /> : null}
        {list.data !== undefined && videos.length === 0 ? (
          <EmptyNote>{t(q === '' ? 'courses.trash.empty' : 'videos.emptyFiltered')}</EmptyNote>
        ) : null}
        {videos.length > 0 ? (
          <>
            <ul className="grid gap-2">
              {videos.map((video) => (
                <TrashRow
                  key={video.id}
                  title={video.name}
                  deletedAt={video.deleted_at ?? video.updated_at}
                  writable={writable}
                  pending={restore.isPending}
                  onRestore={() => restore.mutate(video.id)}
                />
              ))}
            </ul>
            <NumberedPager pages={pages} list={list} />
          </>
        ) : null}
      </PageBody>
    </>
  );
}
