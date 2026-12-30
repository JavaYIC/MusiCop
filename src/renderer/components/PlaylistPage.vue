<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import type { Song } from '../../shared/contracts.js';
import { playlistArtwork, playlistLength, visibleEntries, type DateOrder } from '../../shared/playlist-detail.js';
import { coverFor } from '../dom.js';
import type { FavoriteView } from '../favorites.js';
import { t, translateApiMessage, type Language } from '../i18n.js';
import { songKey } from '../library.js';
import { usePlaylistDownload, type PlaylistPageInfo } from '../playlist-page.js';
import type { TrackControls } from '../track-list.js';
import type { TrackAction, TrackAnchor, TrackMenuControls } from '../track-menu.js';
import TrackMenu from './TrackMenu.vue';
import PlaylistMenu from './PlaylistMenu.vue';
import TrackList from './TrackList.vue';
import './playlist-page.css';

const props = defineProps<{
  page: PlaylistPageInfo;
  language: Language;
  controls: TrackControls;
  trackMenu: TrackMenuControls;
  active: boolean;
  favorites?: FavoriteView;
  cloudPage?: string;
  complete?: (current: () => boolean) => Promise<boolean>;
}>();
const emit = defineEmits<{
  play: [songs: Song[], shuffle: boolean]; back: []; retry: []; pin: [trigger: HTMLElement];
  queue: [songs: Song[]]; copy: [songs: Song[], from: HTMLElement];
  more: []; artist: [song: Song]; notice: [message: string]; resetFilter: [];
}>();
const favorite = computed(() => props.page.kind === 'favorites');
const prefix = computed(() => favorite.value ? 'collection' : 'playlist');
const menuId = computed(() => prefix.value + '-more-actions');
const query = ref('');
const input = ref<HTMLInputElement>();
const order = ref<DateOrder>('original');
const tracks = ref<HTMLElement>();
const start = ref(0);
const limit = ref(100);
const filling = ref(false);
const available = computed(() => props.page.rows);
const filtered = computed(() => visibleEntries(available.value, query.value, order.value));
const currentIndex = computed(() => {
  const key = props.controls.current().key;
  return key ? filtered.value.findIndex(item => songKey(item.song) === key) : -1;
});
const canOrder = computed(() => available.value.some(e => e.addedAt > 0));
const nextOrder = computed<DateOrder>(() => order.value === 'original' ? 'newest' : order.value === 'newest' ? 'oldest' : 'original');
const title = computed(() => {
  void props.language;
  return favorite.value ? t('ui.favorites') : props.page.kind === 'demo' ? t('app.demoTracks') : props.page.title;
});
// Leave the large type on short names. Count half-width Latin glyphs separately
// so mixed-language titles normally fit in two lines without a layout read.
const longTitle = computed(() => Array.from(title.value).reduce(
  (width, glyph) => width + (/^[\u0020-\u007e]$/.test(glyph) ? 0.55 : 1), 0,
) > 15);
const total = computed(() => props.page.total ?? available.value.length);
const time = computed(() => total.value === available.value.length ? playlistLength(available.value) : undefined);
const art = computed(() => playlistArtwork(available.value, coverFor, props.page.cover, props.page.kind === 'chart'));
const broken = ref<string[]>([]);
const covers = computed(() => {
  const loaded = art.value.filter(url => !broken.value.includes(url));
  if (loaded.length) return loaded.length === 4 ? loaded : loaded.slice(0, 1);
  const fallback = props.page.cover;
  return fallback && !broken.value.includes(fallback) ? [fallback] : [];
});
const batch = usePlaylistDownload(() => props.page.identity, () => filtered.value, value => emit('notice', value));
const { selection, progress, chosen, all } = batch;
const anchor = shallowRef<TrackAnchor>();
let sequence = 0;
function openTrackMenu(song: Song, trigger: HTMLElement, index: number, point?: TrackAnchor['point']) {
  if (selection.value || !props.active) return;
  if (document.documentElement.dataset.platform === 'ios') return props.controls.options(song, trigger);
  sequence++;
  anchor.value = { song, trigger, index, point };
}
function runTrackAction(action: TrackAction) {
  const target = anchor.value;
  anchor.value = undefined;
  if (!target || !props.active || selection.value || filtered.value[target.index]?.song !== target.song) return;
  const { song, index, trigger } = target;
  trigger.focus({ preventScroll: true });
  switch (action) {
    case 'play': return props.controls.select(index, filtered.value, false);
    case 'favorite': return props.controls.favorite(song);
    case 'queue': return props.controls.enqueue(song);
    case 'audio':
      if (song.source === 'podcast') return props.trackMenu.podcasts?.single(song);
      return void batch.saveOne(song);
    default: props.trackMenu.run(action, target);
  }
}
watch([() => props.active, () => props.page.identity, query, order, selection, start], () => { anchor.value = undefined; });
watch(filtered, rows => {
  const target = anchor.value;
  if (target && rows[target.index]?.song !== target.song) anchor.value = undefined;
});
const busy = computed(() => filling.value || props.favorites?.page === 'loading' || !!progress.value);
const showHeader = computed(() => filtered.value.length > 0);
const pinLabel = computed(() => {
  void props.language;
  if (props.page.kind === 'local') return t('app.managePlaylist');
  return t(props.page.pinned ? 'app.unpinPlaylist' : 'app.pinPlaylist');
});
const messageText = computed(() => {
  void props.language;
  if (props.page.failure) return translateApiMessage(props.page.failure);
  if (filling.value) return t('list.partial');
  if (available.value.length && query.value.trim() && !showHeader.value && !busy.value) return t('app.noPlaylistMatches');
  if (available.value.length) return '';
  if (props.page.loading) return t('app.tracksLoading');
  return props.page.empty ? t(props.page.empty) : '';
});

let action = 0;
let searchTimer = 0;
function resetWindow() { start.value = 0; limit.value = 100; }
function invalidate() { action++; filling.value = false; clearTimeout(searchTimer); }
watch(() => props.page.identity, () => {
  invalidate();
  resetWindow();
  order.value = 'original';
  query.value = '';
  broken.value = [];
});
watch([query, order], () => {
  invalidate();
  resetWindow();
  if (query.value.trim() && props.cloudPage && props.favorites?.page !== 'failed') {
    searchTimer = window.setTimeout(() => { void complete(); }, 260);
  }
});
watch(() => filtered.value.length, count => { if (start.value >= count) resetWindow(); });
onBeforeUnmount(invalidate);

async function complete() {
  clearTimeout(searchTimer);
  if (!props.complete || !props.cloudPage) return true;
  const ticket = ++action;
  filling.value = true;
  try {
    const loaded = await props.complete(() => ticket === action);
    await nextTick();
    if (ticket !== action) return false;
    if (!loaded) emit('notice', t('list.incomplete'));
    return loaded;
  } finally {
    if (action === ticket) filling.value = false;
  }
}
async function play(shuffle: boolean) {
  if (busy.value || !await complete() || !filtered.value.length) return;
  emit('play', filtered.value.map(({ song }) => song), shuffle);
}
async function addSongs(target: 'queue' | 'copy') {
  if (busy.value || !await complete()) return;
  const rows = selection.value ? chosen.value : filtered.value;
  if (!rows.length) return;
  const songs = rows.map(row => row.song);
  if (target === 'queue') emit('queue', songs);
  else {
    const trigger = document.getElementById(menuId.value);
    if (trigger) emit('copy', songs, trigger);
  }
}
async function selectBatch(everything = false) {
  if (busy.value || !await complete() || !filtered.value.length) return;
  selection.value = new Set();
  if (everything) batch.toggleAll();
}
function more(cloud = false) {
  limit.value = cloud ? Math.max(limit.value, filtered.value.length + 100) : limit.value + 100;
  if (props.cloudPage && (cloud || filtered.value.length < limit.value)) emit('more');
}
async function locate() {
  const index = currentIndex.value;
  if (index < 0) return;
  if (index < start.value || index >= limit.value) {
    start.value = Math.max(0, index - 40);
    limit.value = start.value + 100;
  }
  await nextTick();
  const target = tracks.value?.querySelector<HTMLButtonElement>('.playing .track-select');
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'center' });
}
function manage() {
  const trigger = document.getElementById(menuId.value);
  if (trigger) emit('pin', trigger);
}
function clearSearch() {
  query.value = '';
  input.value?.focus({ preventScroll: true });
}
</script>

<template>
  <div class="playlist-page" :lang="language" :data-page="page.kind">
    <header class="sheet-heading">
      <div :id="prefix + '-art'" class="sheet-art" :class="{ mosaic: covers.length === 4, heart: favorite }"
        role="img" :aria-label="t('list.artwork')">
        <img v-for="url in covers" :key="url" :src="url" alt="" decoding="async" referrerpolicy="no-referrer"
          @error="broken.push(url)" />
      </div>
      <div class="sheet-name">
        <p>{{ t('list.type') }}</p>
        <h1 :id="prefix + '-title'" :title="title" :data-long="longTitle || undefined">{{ title }}</h1>
        <p :id="prefix + '-meta'" class="sheet-meta">
          <strong v-if="page.creator">{{ page.creator }}</strong>
          <span v-if="page.creator" aria-hidden="true">·</span>
          <span>{{ t(total === 1 ? 'list.one' : 'list.tracks', { count: total }) }}<template v-if="time">{{ language === 'en' ? ', ' : '，' }}{{ t(time.hours ? 'list.hours' : 'list.length', time) }}</template></span>
        </p>
      </div>
    </header>
    <div class="playlist-actions">
      <button :id="'play-' + prefix" class="sheet-play" type="button" :title="t('ui.playAll')" :aria-label="t('ui.playAll')"
        :disabled="busy || !showHeader" @click="play(false)">
        <svg width="28" height="28" viewBox="0 0 28 28" fill="currentColor" aria-hidden="true"><path d="M8 4.96a1 1 0 0 1 1.5-.87l15 9.04a1 1 0 0 1 0 1.74l-15 9.04A1 1 0 0 1 8 23.04Z"/></svg>
      </button>
      <button :id="prefix + '-shuffle'" class="sheet-tool" type="button" :title="t('ui.shuffle')" :aria-label="t('ui.shuffle')"
        :disabled="busy || !showHeader" @click="play(true)">
        <svg viewBox="0 0 32 32" class="sheet-line" aria-hidden="true">
          <path d="M2.5 7h3c4 0 6.1 3.1 7.9 5.9m5.4 7.3c2.6 3.8 4.7 5.3 8.1 5.3h2M2.5 25.5h3.1c4.3 0 6.8-4.2 10.4-9.3S21.8 7 26.7 7h2.1M23.5 1.7 29 7l-5.5 5.4M23.5 20.2l5.5 5.3-5.5 5"/>
        </svg>
      </button>
      <button v-if="batch.available" :id="prefix + '-download'" type="button" class="sheet-tool"
        :aria-label="t('list.download')" :title="t('list.download')" :aria-pressed="!!selection" :disabled="busy || !showHeader"
        @click="selection ? batch.stop() : selectBatch()">
        <svg viewBox="0 0 32 32" class="sheet-line" aria-hidden="true">
          <path d="M16 2v18m-7-7 7 7 7-7M2.5 20.5v5.1a3.8 3.8 0 0 0 3.8 3.8h19.4a3.8 3.8 0 0 0 3.8-3.8v-5.1"/>
        </svg>
      </button>
      <PlaylistMenu :prefix="prefix" :identity="page.identity">
        <button v-if="currentIndex >= 0" :id="prefix + '-locate'" type="button" class="sheet-find"
          :title="t('ui.locateTrack')" @click="locate">{{ t('ui.locateTrack') }}</button>
        <button v-if="page.kind === 'local' || page.pinned !== undefined" id="playlist-pin" type="button"
          :title="pinLabel" :aria-pressed="page.pinned" @click="manage">{{ pinLabel }}</button>
        <button :id="prefix + '-queue'" class="song-action song-queue" type="button"
          :disabled="busy || !showHeader || (!!selection && !chosen.length)" @click="addSongs('queue')">{{ t('list.queue') }}</button>
        <button :id="prefix + '-copy'" class="song-action song-copy" type="button"
          :disabled="busy || !showHeader || (!!selection && !chosen.length)" @click="addSongs('copy')">{{ t('list.copy') }}</button>
        <button v-if="batch.available" :id="prefix + '-download-all'" type="button" class="sheet-save"
          :disabled="busy || !showHeader" @click="selectBatch(true)">{{ t('list.downloadAll') }}</button>
        <template v-if="favorite">
          <div id="favorite-toolbar"></div>
          <div id="favorite-filter-host"></div>
        </template>
        <button v-if="page.back" id="playlist-back" type="button" @click="emit('back')">{{ t(page.back) }}</button>
      </PlaylistMenu>
      <button v-if="favorites?.merged && favorites.filter !== 'all'" type="button" class="sheet-filtered" @click="emit('resetFilter')">
        {{ t(('fav.source.' + favorites.filter) as 'fav.source.local' | 'fav.source.common' | 'fav.source.cloud') }}<span aria-hidden="true">×</span>
      </button>
      <label class="playlist-filter">
        <input :id="prefix + '-filter'" ref="input" v-model="query" type="search" maxlength="100" autocomplete="off"
          :disabled="!available.length || !!progress" :placeholder="t('list.search')" :aria-label="t('list.searchLabel')" />
        <button v-if="query" type="button" class="sheet-clear" :aria-label="t('list.clear')" @click.prevent="clearSearch"></button>
      </label>
    </div>
    <div v-if="selection" class="sheet-batch">
      <template v-if="progress">
        <span role="status">{{ t('list.progress', { done: progress.saved + progress.skipped + progress.failed, count: progress.total }) }}</span>
        <button type="button" class="secondary-button" @click="batch.stop">{{ t('list.stop') }}</button>
      </template>
      <template v-else>
        <label><input type="checkbox" :checked="all" :indeterminate="!!chosen.length && !all" @change="batch.toggleAll" /> {{ t('list.selectAll') }}</label>
        <span>{{ t('list.selected', { count: chosen.length }) }}</span>
        <button type="button" class="primary-button" :disabled="!chosen.length" @click="batch.save">{{ t('list.begin') }}</button>
        <button type="button" class="secondary-button" :disabled="!chosen.length" @click="addSongs('copy')">{{ t('list.copy') }}</button>
        <button type="button" class="text-button" @click="batch.stop">{{ t('list.cancel') }}</button>
        <span class="sheet-policy">{{ t('list.policy') }}</span>
      </template>
    </div>
    <div v-if="favorite" id="favorite-status"></div>
    <p :id="favorite ? 'collection-message' : 'playlist-detail-message'" class="view-message" role="status"
      :hidden="!messageText" :data-tone="page.failure ? 'error' : 'normal'">{{ messageText }}</p>
    <button v-if="!favorite" id="playlist-detail-retry" type="button" class="secondary-button retry-button"
      :hidden="!page.failure" @click="emit('retry')">{{ t('app.retry') }}</button>
    <div :id="prefix + '-headers'" class="track-header" :hidden="!showHeader" data-dates="true">
      <span class="header-number">#</span>
      <span class="header-title">{{ t('list.title') }}</span>
      <span class="header-album">{{ t('ui.album') }}</span>
      <button v-if="canOrder" type="button" class="header-date" :data-order="order" :title="t(('list.' + nextOrder) as 'list.newest' | 'list.oldest' | 'list.original')"
        @click="order = nextOrder">{{ t('ui.dateAdded') }}</button>
      <span v-else class="header-date">{{ t('ui.dateAdded') }}</span>
      <span class="header-duration" role="img" :aria-label="t('ui.duration')" :title="t('ui.duration')"></span>
    </div>
    <div :id="favorite ? 'collection-results' : 'playlist-tracks'" ref="tracks" role="list" class="track-list"
      data-dates="true" :aria-busy="page.loading || undefined" :class="{ 'has-songs': showHeader }">
      <TrackList :entries="filtered" :limit="limit" :start="start" :queue="false" playlist :selection="selection"
        :saving="!!progress" :current-key="controls.current().key" :current-index="-1" :queue-state="controls.queueState()"
        :hearts="controls.hearts()" :language="language" :cloud-page="cloudPage"
        @select="index => controls.select(index, filtered, false)" @check="batch.toggle" @artist="song => emit('artist', song)"
        @favorite="controls.favorite" @enqueue="controls.enqueue" @options="openTrackMenu"
        @earlier="start = Math.max(0, start - 100)" @more="more()" @cloud-more="more(true)" />
    </div>
  </div>
  <TrackMenu v-if="anchor" :key="sequence" :anchor="anchor" :menu="trackMenu" :language="language"
    :heart="controls.hearts()(anchor.song)" :removable="page.kind === 'local'" :downloadable="batch.available"
    @close="anchor = undefined" @choose="runTrackAction" />
</template>
