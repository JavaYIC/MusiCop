import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import type { LibraryEntry, PlaylistDownloadProgress, Song } from '../shared/contracts.js';
import type { FavoriteRow } from './favorite-index.js';
import type { MessageKey } from './i18n.js';
import { t } from './i18n.js';
import { songKey } from './library.js';

export interface PlaylistPageInfo {
  kind: 'local' | 'remote' | 'demo' | 'chart' | 'favorites';
  identity: string;
  title: string;
  creator?: string;
  cover?: string;
  total?: number;
  back?: MessageKey;
  pinned?: boolean;
  loading?: boolean;
  failure?: string;
  empty?: MessageKey;
  rows: readonly FavoriteRow[];
}

/** Selection belongs to the current view. A saved queue, like or account
 * preference must never be changed by checking rows or downloading them. */
export function usePlaylistDownload(
  identity: () => string,
  rows: () => readonly LibraryEntry[],
  notify: (message: string) => void,
) {
  const api = window.music;
  const selection = shallowRef<ReadonlySet<string>>();
  const progress = shallowRef<PlaylistDownloadProgress>();
  const available = !!api.downloadPlaylist;
  const chosen = computed(() => {
    const selected = selection.value;
    return selected ? rows().filter(row => selected.has(songKey(row.song))) : [];
  });
  const all = computed(() => !!rows().length && chosen.value.length === rows().length);
  let revision = 0;
  let unsubscribe: (() => void) | undefined;
  function toggleAll() {
    if (progress.value) return;
    selection.value = new Set(all.value ? [] : rows().map(row => songKey(row.song)));
  }
  function toggle(song: Song) {
    if (!selection.value || progress.value) return;
    const id = songKey(song);
    const next = new Set(selection.value);
    if (!next.delete(id)) next.add(id);
    selection.value = next;
  }
  function stop() {
    if (progress.value) void api.cancelPlaylistDownload?.().catch(() => notify(t('list.error')));
    else selection.value = undefined;
  }
  function reset() {
    revision++;
    unsubscribe?.();
    unsubscribe = undefined;
    stop();
    progress.value = selection.value = undefined;
  }
  async function download(songs: Song[], single = false) {
    if (!songs.length || progress.value || !api.downloadPlaylist) return;
    const total = songs.length;
    const ids = songs.flatMap(song => song.source === 'netease' ? [song.id] : []);
    if (!ids.length) { notify(t('list.denied')); return; }
    if (single) selection.value = new Set([songKey(songs[0])]);
    const ticket = ++revision;
    progress.value = { saved: 0, skipped: 0, failed: 0, stopped: false, total: ids.length };
    unsubscribe = api.onPlaylistDownload?.(value => { if (ticket === revision) progress.value = value; });
    try {
      const result = await api.downloadPlaylist(ids);
      if (ticket !== revision) return;
      const { saved, failed, stopped } = result;
      const skipped = result.skipped + total - ids.length;
      const message = t('list.results', { saved, failed, skipped });
      notify(stopped ? t('list.stopped') + ' ' + message : message);
      if (!stopped && !single) selection.value = undefined;
    } catch {
      if (ticket === revision) notify(t('list.error'));
    } finally {
      if (ticket === revision) {
        unsubscribe?.();
        unsubscribe = undefined;
        progress.value = undefined;
        if (single) selection.value = undefined;
      }
    }
  }
  function save() { return download(chosen.value.map(row => row.song)); }
  function saveOne(song: Song) {
    if (!selection.value) return download([song], true);
  }
  watch(identity, reset);
  onBeforeUnmount(reset);
  return { available, selection, progress, chosen, all, toggleAll, toggle, stop, save, saveOne };
}
