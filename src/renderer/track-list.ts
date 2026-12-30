import { createApp, h, shallowRef } from 'vue';
import type { LibraryEntry, Song } from '../shared/contracts.js';
import { get } from './dom.js';
import TrackList from './components/TrackList.vue';
import type { HeartLookup } from './favorites.js';

export interface TrackControls {
  current: () => { key?: string; index: number };
  queueState: () => { playing: boolean; words: boolean };
  hearts: () => HeartLookup;
  language: () => string;
  select: (index: number, entries: readonly LibraryEntry[], queue: boolean) => void;
  enqueue: (song: Song) => void;
  favorite: (song: Song) => void;
  options: (song: Song, trigger: HTMLElement) => void;
  remove: (index: number) => void;
}

export interface CatalogControls extends TrackControls {
  shuffle: (songs: Song[]) => void;
}

export function trackLists(actions: TrackControls) {
  return function mount(id: string, queue = false, cloudPage?: { label(): string; more(): void }) {
    const host = get(id);
    host.setAttribute('role', 'list');
    const rows = shallowRef<readonly LibraryEntry[]>([]);
    const start = shallowRef(0);
    const end = shallowRef(100);
    const select = (index: number) => actions.select(index, rows.value, queue);
    const more = () => {
      end.value += 100;
      // Local rows can leave only a few cached tracks past the current page.
      // Fill the rest on the same click without fetching while a full page is ready.
      if (rows.value.length < end.value && cloudPage?.label()) cloudPage.more();
    };
    const earlier = () => { start.value = Math.max(0, start.value - 100); };
    createApp({ render: () => h(TrackList, {
      entries: rows.value,
      start: start.value,
      limit: end.value,
      currentKey: actions.current().key,
      currentIndex: queue ? actions.current().index : -1,
      queueState: queue ? actions.queueState() : undefined,
      hearts: actions.hearts(),
      cloudPage: cloudPage?.label(),
      onCloudMore: () => {
        // One click both fetches a page and makes room for it in the visible window.
        end.value = Math.max(end.value, rows.value.length + 100);
        cloudPage?.more();
      },
      language: actions.language(),
      queue,
      onSelect: select,
      onFavorite: actions.favorite,
      onEnqueue: actions.enqueue,
      onOptions: actions.options,
      onRemove: actions.remove,
      onMore: more,
      onEarlier: earlier,
    }) }).mount(host);

    return (entries: readonly LibraryEntry[], dates = false, focus = -1, preserve = false) => {
      host.dataset.dates = String(dates);
      if (!preserve || start.value >= entries.length || (focus >= 0 && (focus < start.value || focus >= end.value))) {
        start.value = Math.max(0, focus - 40);
        end.value = start.value + 100;
      }
      rows.value = entries;
    };
  };
}
