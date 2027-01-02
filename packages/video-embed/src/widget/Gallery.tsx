import type { VideoGalleryPublic } from '@amable/api-types';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { openDialog } from './dialog';
import { Icon } from './icons';
import type { Strings } from './strings';
import { clock } from './timeline';

type Item = VideoGalleryPublic['items'][number];

/**
 * Videos of a gallery: a grid that opens each one over the page, or one player
 * with the list beside it. `play` puts a player in an element of the page and
 * returns how to take it away.
 */
export function Gallery({
  gallery,
  host,
  strings,
  play,
}: {
  gallery: VideoGalleryPublic;
  host: HTMLElement;
  strings: Strings;
  play: (item: Item, box: HTMLElement, gesture: boolean) => () => void;
}) {
  return gallery.layout === 'grid' ? (
    <Grid items={gallery.items} strings={strings} play={play} />
  ) : (
    <Playlist items={gallery.items} host={host} play={play} />
  );
}

type Play = (item: Item, box: HTMLElement, gesture: boolean) => () => void;

function Thumb({ item }: { item: Item }) {
  return (
    <span class="ag-thumb">
      {item.poster === null ? null : <img src={item.poster} alt="" loading="lazy" />}
      <Icon name="play" />
      {item.duration_s === null ? null : <time>{clock(item.duration_s)}</time>}
    </span>
  );
}

function Grid({ items, strings, play }: { items: readonly Item[]; strings: Strings; play: Play }) {
  const close = useRef<(() => void) | null>(null);
  useEffect(() => () => close.current?.(), []);
  const open = (item: Item) => {
    const box = document.createElement('div');
    let stop: () => void = () => undefined;
    close.current = openDialog(box, {
      label: item.title,
      close: strings.close,
      width: 'min(1100px,calc((100vh - 90px)*1.7778))',
      card: false,
      onClose: () => {
        close.current = null;
        stop();
      },
    });
    stop = play(item, box, true);
  };
  return (
    <div class="ag ag-grid">
      {items.map((item) => (
        <button key={item.embed_id} type="button" onClick={() => open(item)}>
          <Thumb item={item} />
          <b>{item.title}</b>
        </button>
      ))}
    </div>
  );
}

function Playlist({
  items,
  host,
  play,
}: {
  items: readonly Item[];
  host: HTMLElement;
  play: Play;
}) {
  const [at, setAt] = useState(0);
  const chosen = useRef(false);
  const item = items[at];
  // In the page, not in the shadow root: the forms and the scripts of the page find it there.
  useLayoutEffect(() => {
    if (item === undefined) return undefined;
    const box = document.createElement('div');
    box.slot = 'video';
    host.appendChild(box);
    const stop = play(item, box, chosen.current);
    return () => {
      stop();
      box.remove();
    };
  }, [item?.embed_id]);
  return (
    <div class="ag">
      <div class="ag-list">
        <slot name="video" />
        <ol>
          {items.map((entry, i) => (
            <li key={entry.embed_id}>
              <button
                type="button"
                {...(i === at ? { 'aria-current': 'true' } : {})}
                onClick={() => {
                  chosen.current = true;
                  setAt(i);
                }}
              >
                <Thumb item={entry} />
                <b>{entry.title}</b>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
