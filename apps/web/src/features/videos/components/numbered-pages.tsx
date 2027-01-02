import type { VideoList } from '@amable/api-types';
import { useEffect, useState } from 'react';
import { RangePager } from '../../../components/feature-kit';
import { pageRange } from '../../../lib/cursor-pages';
import { VIDEOS_PAGE_SIZE } from '../api/hooks';

/** Numbered pages of a list of videos (1 is the first), back to the first one when the filters change. */

interface NumberedPages {
  readonly page: number;
  readonly setPage: (page: number) => void;
}
interface ListQuery {
  readonly data: VideoList | undefined;
  /** The page asked is loading, the previous one still shows. */
  readonly isPlaceholderData: boolean;
}

export function useNumberedPages(resetKey: string): NumberedPages {
  const [state, setState] = useState({ key: resetKey, page: 1 });
  // State adjusted during render, as in `useCursorPages`.
  if (state.key !== resetKey) setState({ key: resetKey, page: 1 });
  return {
    page: state.key === resetKey ? state.page : 1,
    setPage: (page) => setState({ key: resetKey, page }),
  };
}

/** The last page was emptied (videos deleted or moved): to the last one left. */
export function useLeaveMissingPage({ page, setPage }: NumberedPages, list: ListQuery): void {
  const last =
    list.data === undefined || list.isPlaceholderData
      ? page
      : Math.max(1, Math.ceil(list.data.total / VIDEOS_PAGE_SIZE));
  useEffect(() => {
    if (page > last) setPage(last);
  });
}

export function NumberedPager({
  pages: { page, setPage },
  list: { data, isPlaceholderData },
}: {
  pages: NumberedPages;
  list: ListQuery;
}) {
  const { from, to } = pageRange(page - 1, VIDEOS_PAGE_SIZE, data?.data.length ?? 0);
  return (
    <RangePager
      from={from}
      to={to}
      total={data?.total ?? null}
      hasPrevious={page > 1}
      hasNext={to < (data?.total ?? 0)}
      loading={isPlaceholderData}
      onPrevious={() => setPage(page - 1)}
      onNext={() => setPage(page + 1)}
    />
  );
}
