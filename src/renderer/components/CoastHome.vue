<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { Playlist, RendererMusicApi, Song } from '../../shared/contracts.js';
import { coverFor } from '../dom.js';
import { useHomeFeed } from '../home-feed.js';
import { t, type Language } from '../i18n.js';
import { songKey } from '../library.js';
import type { HeartLookup } from '../favorites.js';
import { heartAttributes } from '../heart.js';
import { trackCache } from '../playlist-cache.js';
import { vPlaylistPreview } from '../playlist-hover.js';
import { playCountLabel } from '../playlist-info.js';
import CoverArt from './CoverArt.vue';
import TrackList from './TrackList.vue';
import './coast-home.css';

const props = defineProps<{
  api: RendererMusicApi;
  active: boolean;
  connected: boolean;
  samples: readonly Song[];
  language: Language;
  currentKey?: string;
  fmTracks?: readonly Song[];
  hiddenRecommendations?: ReadonlySet<string>;
  playing: boolean;
  hearts: HeartLookup;
  opening?: string;
}>();
const emit = defineEmits<{
  play: [songs: readonly Song[], index: number, personal: boolean];
  playFM: [songs: readonly Song[], index: number];
  nextFM: [];
  toggle: [];
  login: [];
  open: [playlist: Playlist];
  start: [playlist: Playlist];
  favorite: [song: Song];
  enqueue: [song: Song, personal: boolean];
  options: [song: Song, trigger: HTMLElement, personal: boolean];
}>();

const { date, songs, hasDaily, radio: preview, personal: hasStation, cards, releases, loading, unavailable,
  refresh, rotate, stations, playlists } = useHomeFeed(props);
const expanded = ref(false);
const shelf = ref<HTMLElement>();
const playlistCards = computed(() => cards.value.map(list => ({
  list, count: playCountLabel(list.playCount, props.language),
})));

const entries = computed(() => songs.value.map(song => ({ song, addedAt: 0 })));
const dayLabel = computed(() => new Intl.DateTimeFormat(props.language, {
  month: 'long', day: 'numeric', weekday: 'long',
}).format(date.value));
const offline = computed(() => songs.value[0]?.source === 'demo');
const personal = computed(() => !!props.fmTracks || hasStation.value);
const radio = computed(() => props.fmTracks ?? preview.value);
const fmIndex = ref(0);
const fmSong = computed(() => radio.value[fmIndex.value]);
const fmNext = computed(() => radio.value[fmIndex.value + 1] ?? radio.value[0]);
const selected = computed(() => (!personal.value || props.fmTracks) && fmSong.value && props.currentKey === songKey(fmSong.value));
const fmPlaying = computed(() => props.playing && selected.value);
const fmLoading = computed(() => !personal.value && (stations.busy.value || loading.value));
const newOffset = ref(0);
const newSongs = computed(() => releases.value.slice(newOffset.value).concat(releases.value.slice(0, newOffset.value)));
const newPreviews = computed(() => newSongs.value.slice(0, 6));
watch(releases, () => { newOffset.value = 0; });
watch(radio, (next, previous) => {
  if (!props.fmTracks || next[0] !== previous[0] || !next[fmIndex.value]) fmIndex.value = 0;
}, { flush: 'sync' });
watch(() => props.currentKey, key => {
  const index = radio.value.findIndex(song => songKey(song) === key);
  if (index >= 0) fmIndex.value = index;
});

// The same container queries that lay out the shelf decide how many cards
// to warm and how far "换一批" advances. Skip cards hidden on narrow screens.
function visibleCount() {
  return [...(shelf.value?.querySelectorAll('.coast-card') ?? [])].filter(el => el.clientWidth).length;
}
const visible = ref(0);
function measureShelf() {
  visible.value = props.active ? visibleCount() : 0;
}
const resize = new ResizeObserver(measureShelf);
watch(shelf, el => {
  resize.disconnect();
  if (el) resize.observe(el);
}, { flush: 'post' });
watch([cards, () => props.active], measureShelf, { flush: 'post' });
watch([cards, visible], () => {
  trackCache.warmShelf(cards.value.slice(0, visible.value), list =>
    props.api.playlistTracks(list.source, list.id, 'preview'));
}, { flush: 'post' });
onUnmounted(() => {
  resize.disconnect();
  trackCache.stopWarming();
});
function rotateCards(): void {
  rotate(visibleCount());
}
function playRadio(): void {
  if (!fmSong.value) return;
  if (selected.value) emit('toggle');
  else if (personal.value) emit('playFM', radio.value, fmIndex.value);
  else emit('play', radio.value, fmIndex.value, hasDaily.value);
}

// A late FM response may update its own preview, but must not take over a
// different song, page or account after the user moved on.
let intent = 0;
watch(() => [props.active, props.currentKey, props.playing, !!props.fmTracks], () => { intent++; });
onUnmounted(() => { intent++; });
async function nextRadio(play: boolean): Promise<void> {
  const request = ++intent;
  if (play && props.fmTracks) {
    fmIndex.value = 0;
    emit('nextFM');
    return;
  }
  const batch = radio.value;
  if (!props.fmTracks && fmIndex.value + 1 >= batch.length && personal.value) await stations.load();
  if (request !== intent || !props.active || !radio.value.length) return;
  fmIndex.value = batch === radio.value ? (fmIndex.value + 1) % batch.length : 0;
  if (play && personal.value) emit('playFM', radio.value, fmIndex.value);
  else if (play) emit('play', radio.value, fmIndex.value, hasDaily.value);
}
</script>

<template>
  <div class="coast-top">
    <section class="coast-hero" :aria-busy="loading">
      <div class="coast-date"><span class="coast-icon calendar"></span>{{ dayLabel }}</div>
      <h1>{{ t(hasDaily ? 'home.daily' : offline && !loading ? 'app.demoTracks' : 'home.new') }}</h1>
      <p>{{ loading ? t('app.tracksLoading') : songs.length ?
        t('home.subtitle', { song: songs[0].title, count: songs.length }) : t('app.noDemoTracks') }}</p>
      <div class="coast-controls">
        <button id="coast-play" :disabled="loading || !songs.length" @click="emit('play', songs, 0, hasDaily)">
          <span class="coast-icon play"></span>{{ t('ui.playAll') }}
        </button>
        <button id="coast-list" :aria-label="t('home.songs')" :title="t(expanded ? 'home.hide' : 'home.songs')"
          :aria-expanded="expanded" aria-controls="coast-tracks" :disabled="loading || !songs.length" @click="expanded = !expanded">
          <span class="coast-icon list"></span>
        </button>
      </div>
    </section>
    <section class="coast-radio" :aria-busy="fmLoading">
      <CoverArt class="coast-blur" :url="coverFor(fmSong)" />
      <div class="coast-controls">
        <h2 class="coast-fm-label"><span class="coast-icon radio"></span>{{ t(personal ? 'home.personal' :
          offline && !fmLoading ? 'home.offline' : 'home.radio') }}</h2>
        <button id="coast-fm-swap" :aria-label="t('home.swap')" :title="t('home.swap')"
          :disabled="fmLoading || (fmTracks ? fmTracks.length < 2 : stations.busy.value) || !fmSong" @click="nextRadio(false)">
          <span class="coast-icon refresh"></span>
        </button>
      </div>
      <button class="coast-sleeves" :aria-label="t(fmPlaying ? 'ui.pause' : 'ui.play')"
        :disabled="fmLoading || !fmSong" @click="playRadio">
        <CoverArt :url="coverFor(fmNext)" />
        <CoverArt :url="coverFor(fmSong)" />
      </button>
      <div class="coast-controls">
        <div class="coast-caption" aria-live="polite">
          <b>{{ fmLoading ? t('app.tracksLoading') : fmSong?.title }}</b>
          <small v-if="!fmLoading">{{ fmSong?.artist }}</small>
        </div>
        <button id="coast-fm-play" :aria-label="t(fmPlaying ? 'ui.pause' : 'ui.play')" :disabled="fmLoading || !fmSong" @click="playRadio">
          <span class="coast-icon" :class="fmPlaying ? 'pause' : 'play'"></span>
        </button>
        <button id="coast-fm-next" :aria-label="t('ui.next')" :title="t('ui.next')"
          :disabled="fmLoading || (!fmTracks && stations.busy.value) || !fmSong" @click="nextRadio(true)">
          <span class="coast-icon next"></span>
        </button>
      </div>
    </section>
  </div>
  <div v-if="active && (!connected || unavailable)" class="coast-status">
    <button v-if="!connected" @click="emit('login')">{{ t('home.login') }}</button>
    <span v-else-if="!hasDaily">{{ t('home.dailyHint') }}</span>
    <span v-else-if="!personal">{{ t('home.fmHint') }}</span>
    <button v-if="unavailable" @click="refresh">{{ t('home.retry') }}</button>
  </div>
  <section id="coast-tracks" v-if="expanded">
    <div id="coast-track-rows" class="track-list" role="list" data-dates="false">
      <TrackList :entries="entries" :start="0" :limit="entries.length" :queue="false" :current-key="currentKey"
        :current-index="-1" :hearts="hearts" :language="language"
        @select="emit('play', songs, $event, hasDaily)" @favorite="emit('favorite', $event)"
        @enqueue="emit('enqueue', $event, hasDaily)" @options="(song, trigger) => emit('options', song, trigger, hasDaily)" />
    </div>
  </section>
  <div class="coast-heading">
    <h2>{{ t('home.playlists') }}</h2>
    <button id="coast-rotate" :disabled="playlists.busy.value || !cards.length" @click="rotateCards">
      <span class="coast-icon refresh"></span>{{ t('home.rotate') }}
    </button>
  </div>
  <div v-if="cards.length" ref="shelf" class="coast-shelf">
    <div v-for="{ list, count } in playlistCards" :key="list.id" v-playlist-preview="list" class="coast-card">
      <button class="coast-open" @click="emit('open', list)">
        <span class="coast-cover">
          <CoverArt class="coast-art" :url="list.cover" />
          <span v-if="count" class="coast-count" role="img" :aria-label="count.full">
            <span class="coast-icon headphones" aria-hidden="true"></span>{{ count.short }}
          </span>
        </span>
        <b>{{ list.name }}</b>
        <small>{{ list.creator || (list.trackCount ? t(list.trackCount === 1 ? 'app.oneTrack' : 'app.trackCount', { count: list.trackCount }) : '') }}</small>
      </button>
      <button class="coast-start" :aria-label="t('home.playList', { name: list.name })"
        :aria-busy="opening === list.id" :disabled="opening === list.id" @click="emit('start', list)">
        <span class="coast-icon" :class="opening === list.id ? 'refresh' : 'play'"></span>
      </button>
    </div>
  </div>
  <p v-else class="coast-message" role="status">{{ t(playlists.busy.value ? 'app.playlistsLoading' : 'home.unavailable') }}</p>
  <template v-if="newPreviews.length">
    <div class="coast-heading">
      <h2>{{ t('home.latest') }}</h2>
      <button v-if="releases.length > 6" @click="newOffset = (newOffset + 6) % releases.length">
        <span class="coast-icon refresh"></span>{{ t('home.rotate') }}
      </button>
    </div>
    <div class="coast-releases">
      <div v-for="(song, index) in newPreviews" :key="songKey(song)" class="coast-song">
        <button :title="t('app.playTrack', { title: song.title, artist: song.artist })"
          :aria-current="songKey(song) === currentKey ? 'true' : undefined" @click="emit('play', newSongs, index, false)">
          <CoverArt class="coast-art" :url="coverFor(song)" />
          <span class="coast-caption"><b>{{ song.title }}</b><small>{{ song.artist }}</small></span>
        </button>
        <button class="icon-button row-favorite" v-bind="heartAttributes(hearts(song), song.title)"
          @click="emit('favorite', song)"></button>
      </div>
    </div>
  </template>
</template>
