<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { artistAreas, artistTypes, type ArtistDetail, type ArtistCard, type AlbumCard } from '../../shared/discovery.js';
import type { RendererMusicApi, Song } from '../../shared/contracts.js';
import type { CatalogControls } from '../track-list.js';
import { t, type Language } from '../i18n.js';
import CoverArt from '../components/CoverArt.vue';
import CatalogTracks from './CatalogTracks.vue';
import CatalogFooter from './CatalogFooter.vue';
import { useCatalog } from './use-catalog.js';

const props = defineProps<{
  api: RendererMusicApi; active: boolean; detail?: ArtistDetail; language: Language; controls: CatalogControls;
}>();
const emit = defineEmits<{ open: [detail: ArtistDetail]; back: [] }>();
const regions = ['discover.all', 'artists.chinese', 'artists.western', 'artists.japanese', 'artists.korean', 'artists.other'] as const;
const kinds = ['discover.all', 'artists.male', 'artists.female', 'artists.group'] as const;
const letters = ['', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'];
const area = ref(-1);
const type = ref(-1);
const initial = ref('');
const input = ref('');
const query = ref('');
const albums = ref(false);
const artist = computed(() => props.detail?.artist);
const album = computed(() => props.detail?.album);

function clearSearch() { input.value = query.value = ''; }
function search() {
  query.value = input.value.trim();
  if (query.value) { area.value = type.value = -1; initial.value = ''; }
}

watch(() => artist.value?.id, () => { albums.value = Boolean(album.value); });
watch(album, current => { if (current) albums.value = true; });

const { items: artists, busy, failure, more, refresh, advance } = useCatalog<ArtistCard>(
  () => props.active && !artist.value,
  () => [area.value, type.value, initial.value, query.value].join(':'),
  async cursor => {
    const page = await props.api.discover({ kind: 'artists', area: area.value, type: type.value,
      initial: initial.value, query: query.value, cursor });
    if (page.kind !== 'artists') throw new Error('Unexpected catalog');
    return page;
  },
);
const { items: releases, busy: listing, failure: listFailure, more: moreAlbums, advance: loadAlbums } = useCatalog<AlbumCard>(
  () => props.active && !!artist.value && albums.value && !album.value,
  () => artist.value?.id ?? '',
  async cursor => {
    const page = await props.api.discover({ kind: 'albums', id: artist.value!.id, cursor });
    if (page.kind !== 'albums') throw new Error('Unexpected albums');
    return page;
  },
);
const recordingKey = computed(() => album.value ? 'album:' + album.value.id : 'artist:' + artist.value?.id);
const { items: songs, busy: reading, failure: trackFailure, refresh: retry } = useCatalog<Song>(
  () => props.active && !!artist.value && (!albums.value || !!album.value),
  () => recordingKey.value,
  async () => {
    const kind = album.value ? 'album' : 'artist';
    const page = await props.api.discover({ kind, id: (album.value ?? artist.value!).id });
    if (page.kind !== kind) throw new Error('Unexpected tracks');
    return page;
  },
);
</script>

<template>
  <div v-show="!artist">
    <header class="discover-top">
      <h1>{{ t('artists.title') }}</h1>
      <form role="search" class="chart-filter" @submit.prevent="search">
        <input v-model="input" type="search" :placeholder="t('artists.search')" :aria-label="t('artists.search')"
          autocomplete="off" maxlength="80" @keydown.esc.stop="clearSearch" @input="!input && clearSearch()" />
        <button v-if="input || query" type="button" class="icon-button close-button" :aria-label="t('discover.clear')" @click="clearSearch"></button>
        <button class="icon-button catalog-submit" type="submit" :aria-label="t('artists.search')"></button>
      </form>
      <button class="icon-button discover-refresh" :disabled="busy" :title="t('ui.refresh')"
        :aria-label="t('ui.refresh')" @click="refresh"></button>
    </header>
    <div class="artist-filters">
      <div class="discover-chips artist-regions">
        <span>{{ t('artists.area') }}</span>
        <button v-for="(value, i) in artistAreas" :key="value" :aria-pressed="area === value"
          @click="clearSearch(); area = value">{{ t(regions[i]) }}</button>
      </div>
      <div class="discover-chips artist-types">
        <span>{{ t('artists.kind') }}</span>
        <button v-for="(value, i) in artistTypes" :key="value" :aria-pressed="type === value"
          @click="clearSearch(); type = value">{{ t(kinds[i]) }}</button>
      </div>
      <div class="discover-chips artist-letters">
        <span>{{ t('artists.initial') }}</span>
        <button v-for="value in letters" :key="value" :aria-pressed="initial === value"
          @click="clearSearch(); initial = value">{{ value || t('discover.all') }}</button>
      </div>
    </div>
    <div class="artist-grid" :aria-busy="busy">
      <button v-for="item in artists" :key="item.id" class="artist-card" :title="item.name"
        :data-artist-id="item.id" @click="emit('open', { artist: item })">
        <CoverArt class="coast-art" :url="item.cover" />
        <span>{{ item.name }}</span>
      </button>
    </div>
    <CatalogFooter :language="language" :busy="busy" :failure="failure" :empty="!artists.length" :more="more" @advance="advance" />
  </div>
  <div v-if="artist" class="artist-detail">
    <button class="catalog-back" @click="emit('back')">{{ t(album ? 'artists.backArtist' : 'artists.back') }}</button>
    <header class="catalog-hero" :class="{ portrait: !album }">
      <CoverArt class="coast-art" :url="album ? album.cover : artist.cover" />
      <div>
        <span class="catalog-kind">{{ t(album ? 'artists.album' : 'artists.title') }}</span>
        <h1>{{ album?.name ?? artist.name }}</h1>
        <p v-if="album" class="discover-meta">
          <span>{{ artist.name }}</span><span v-if="album.year">{{ album.year }}</span>
          <span v-if="album.size">{{ t(album.size === 1 ? 'app.oneTrack' : 'app.trackCount', { count: album.size }) }}</span>
        </p>
        <p v-else class="discover-meta">
          <span v-if="artist.songs">{{ t('artists.songs', { n: artist.songs }) }}</span>
          <span v-if="artist.albums">{{ t('artists.albumCount', { n: artist.albums }) }}</span>
        </p>
      </div>
    </header>
    <div v-if="!album" class="catalog-tabs">
      <button :aria-pressed="!albums" @click="albums = false">{{ t('artists.hot') }}</button>
      <button :aria-pressed="albums" @click="albums = true">{{ t('artists.album') }}</button>
    </div>
    <div v-show="!album && albums">
      <div class="discover-grid album-grid">
        <article v-for="release in releases" :key="release.id" class="chart-card" :data-album-id="release.id">
          <button class="album-open" :title="release.name" @click="emit('open', { artist, album: release })">
            <CoverArt class="coast-art" :url="release.cover" />
            <span class="discover-name">{{ release.name }}</span>
            <span class="discover-meta"><span v-if="release.year">{{ release.year }}</span>
              <span v-if="release.size">{{ t(release.size === 1 ? 'app.oneTrack' : 'app.trackCount', { count: release.size }) }}</span>
            </span>
          </button>
        </article>
      </div>
      <CatalogFooter :language="language" :busy="listing" :failure="listFailure" :empty="!releases.length" :more="moreAlbums" @advance="loadAlbums" />
    </div>
    <template v-if="album || !albums">
      <CatalogTracks v-if="songs.length" :key="recordingKey" :songs="songs" :language="language" :controls="controls" />
      <CatalogFooter :language="language" :busy="reading" :failure="trackFailure" :empty="!songs.length" :more="false" @advance="retry" />
    </template>
  </div>
</template>
