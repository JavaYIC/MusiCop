import { computed, shallowRef } from 'vue';
import type { RendererMusicApi, Song } from '../../shared/contracts.js';
import { downloadableEpisode, type DownloadAction, type DownloadShelf, type EpisodeDownload } from '../../shared/podcast-downloads.js';
import { t } from '../i18n.js';

export type PodcastControls = NonNullable<ReturnType<typeof createPodcastDownloads>>;

export function createPodcastDownloads(api: RendererMusicApi, notice: (message: string) => void) {
  if (!api.podcastDownloads) return;
  const request = api.podcastDownloads;
  const shelf = shallowRef<DownloadShelf>({ revision: -1, folder: '', items: [] });
  const byId = computed(() => new Map(shelf.value.items.map(job => [job.episode.id, job])));
  const pending = shallowRef(false);
  const error = shallowRef(false);
  const jobs = () => shelf.value.items;
  const find = (id: string) => byId.value.get(id);
  let refreshing: Promise<boolean> | undefined;

  api.onPodcastDownload?.(update => {
    const current = shelf.value;
    if (update.revision <= current.revision) return;
    const index = current.items.findIndex(item => item.episode.id === update.id);
    if (index === -1) return;
    const items = current.items.slice();
    items[index] = { episode: items[index].episode, ...update.state };
    shelf.value = { ...current, items, revision: update.revision };
  });

  async function change(action: DownloadAction) {
    try {
      const result = await request(action);
      if (result.revision >= shelf.value.revision) shelf.value = result;
      error.value = false;
      return !result.cancelled;
    } catch {
      error.value = true;
      notice(t('podSave.error'));
      return false;
    }
  }

  function refresh() {
    return refreshing ??= change({ type: 'list' }).finally(() => { refreshing = undefined; });
  }

  async function add(songs: readonly Song[]) {
    if (pending.value) return false;
    pending.value = true;
    try {
      if (shelf.value.revision === -1 && !await refresh()) return false;
      const episodes = songs.filter(downloadableEpisode).filter(item => !find(item.id)).map(item => ({ ...item }));
      if (!episodes.length) return false;
      if (!await change({ type: 'add', episodes })) return false;
      notice(t('podSave.queuedNotice', { n: episodes.length }));
      return true;
    } finally { pending.value = false; }
  }

  function command(item?: EpisodeDownload) {
    switch (item?.status) {
      case 'completed': return 'reveal';
      case 'failed': return 'retry';
      case 'paused': return 'resume';
      case 'downloading': case 'checking': case 'queued': return 'pause';
      case 'verifying': return 'verifying';
      default: return 'one';
    }
  }
  function single(song: Song) {
    if (!downloadableEpisode(song)) return;
    const type = command(find(song.id));
    if (type === 'one') void add([song]);
    else if (type !== 'verifying') void change({ type, id: song.id });
  }

  return { jobs, find, change, refresh, add, command, single, folder: () => shelf.value.folder,
    ready: () => shelf.value.revision >= 0, pending: () => pending.value, error: () => error.value };
}
