import { computed, onUnmounted, ref, shallowRef, watch } from 'vue';
import type { Playlist, RendererMusicApi, Song } from '../shared/contracts.js';

function section<T>(fetch?: () => Promise<T[]>) {
  const items = shallowRef<T[]>([]);
  const busy = ref(false);
  async function load() {
    if (!fetch || busy.value) return;
    busy.value = true;
    try {
      const next = await fetch();
      if (next.length) items.value = next;
    } catch {
      // A failed section never takes down the other shelves or discards a good batch.
    } finally {
      busy.value = false;
    }
  }
  return { items, busy, load };
}

interface HomeSession {
  api: RendererMusicApi;
  active: boolean;
  connected: boolean;
  samples: readonly Song[];
  fmTracks?: readonly Song[];
  hiddenRecommendations?: ReadonlySet<string>;
}

// The parent keys the component by session. Old requests can only write to
// their detached refs, never to a different account or to persistent storage.
export function useHomeFeed(session: HomeSession) {
  const { api, connected } = session;
  const daily = section<Song>(connected ? api.homeDaily : undefined);
  const stations = section<Song>(connected ? api.homeFM : undefined);
  const releases = section<Song>(api.homeNewSongs);
  const playlists = section<Playlist>(api.homePlaylists);
  const date = shallowRef(new Date());
  const page = ref(0);
  let day = '';
  function refresh() {
    if (!session.active) return;
    const now = new Date();
    if (now.toDateString() !== day) {
      day = now.toDateString();
      date.value = now;
      daily.items.value = [];
      page.value = 0;
    }
    for (const shelf of [daily, releases, playlists]) void shelf.load();
    // A restored radio already owns its queue. Don't consume a batch on the
    // home page while the player is paused or fetching continuations.
    if (!session.fmTracks) void stations.load();
  }
  function checkDay() {
    if (session.active && new Date().toDateString() !== day) refresh();
  }
  watch(() => session.active, checkDay, { immediate: true });
  watch(() => session.active && !session.fmTracks, showPreview => {
    if (showPreview && !stations.items.value.length) void stations.load();
  });
  const timer = window.setInterval(checkDay, 60_000);
  window.addEventListener('focus', checkDay);
  window.addEventListener('online', refresh);
  onUnmounted(() => {
    window.clearInterval(timer);
    window.removeEventListener('focus', checkDay);
    window.removeEventListener('online', refresh);
  });

  const recommended = (song: Song) => song.source !== 'netease' || !session.hiddenRecommendations?.has(song.id);
  const dailySongs = computed(() => daily.items.value.filter(recommended));
  const newSongs = computed(() => releases.items.value.filter(recommended));
  const fm = computed(() => stations.items.value.filter(recommended));
  const hasDaily = computed(() => dailySongs.value.length > 0);
  const personal = computed(() => fm.value.length > 0);
  const songs = computed(() => hasDaily.value ? dailySongs.value : newSongs.value.length ? newSongs.value : session.samples);
  const radio = computed(() => personal.value ? fm.value : songs.value);
  const busy = computed(() => daily.busy.value || releases.busy.value || playlists.busy.value || stations.busy.value);
  const loading = computed(() => !session.active || !hasDaily.value && (daily.busy.value ||
    (!releases.items.value.length && releases.busy.value)));
  const unavailable = computed(() => !busy.value && (!playlists.items.value.length ||
    !releases.items.value.length || (connected && (!hasDaily.value || (!session.fmTracks && !personal.value)))));
  const cards = computed(() => {
    const list = playlists.items.value;
    const start = page.value % (list.length || 1);
    return list.slice(start).concat(list.slice(0, start)).slice(0, 12);
  });
  function rotate(visible: number) {
    const count = playlists.items.value.length;
    if (count > visible) page.value = (page.value + visible) % count;
    else if (count > 1) page.value = (page.value + 1) % count;
    else void playlists.load();
  }
  return { date, songs, hasDaily, radio, personal, cards, releases: newSongs,
    loading, unavailable, refresh, rotate, stations, playlists };
}
