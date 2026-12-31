<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type { RendererMusicApi, Song } from '../../shared/contracts.js';
import type { LocalCatalog, FolderAction } from '../../shared/local-music.js';
import type { CatalogControls } from '../track-list.js';
import type { TrackMenuControls } from '../track-menu.js';
import { t, type Language } from '../i18n.js';
import { coverFor } from '../dom.js';
import CoverArt from '../components/CoverArt.vue';
import CatalogTracks from './CatalogTracks.vue';

const props = defineProps<{
  trackMenu: TrackMenuControls;
  active: boolean; load: NonNullable<RendererMusicApi['localMusic']>; controls: CatalogControls; language: Language;
}>();
const tabs = ['tracks', 'artist', 'album'] as const;
const tabName = { tracks: 'localMusic.tracks', artist: 'artists.title', album: 'artists.album' } as const;
const tab = ref<typeof tabs[number]>('tracks');
const data = shallowRef<LocalCatalog>();
const root = ref('');
const busy = ref(false);
const failed = ref(false);
const managing = ref(false);
const removal = ref('');
const group = ref<string>();
const filter = ref('');
const groupLimit = ref(72);
watch([root, tab, filter], () => { groupLimit.value = 72; });
const tracks = computed(() => (data.value?.tracks ?? []).filter(item => !root.value || root.value === item.folderId));
const formats = computed(() => {
  const counts = new Map<string, number>();
  for (const { format } of tracks.value) counts.set(format, (counts.get(format) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
});

const songs = computed(() => tracks.value.map(entry => entry.song));
const grouped = computed(() => {
  const by = tab.value;
  const groups = new Map<string, Song[]>();
  if (by !== 'tracks') for (const song of songs.value) {
    const name = song[by];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(song);
  }
  return groups;
});
const nameOf = (key: string) => key || t(tab.value === 'artist' ? 'localMusic.unknownArtist' : 'localMusic.unknownAlbum');
const matches = computed(() => {
  const text = filter.value.trim().toLowerCase();
  return [...grouped.value].filter(([key]) => key.toLowerCase().includes(text))
    .sort(([a], [b]) => a.localeCompare(b, props.language, { numeric: true }));
});
const visible = computed(() => group.value === undefined ? songs.value : grouped.value.get(group.value) ?? []);

function resetGroup() {
  filter.value = '';
  group.value = undefined;
}
async function request(action: FolderAction) {
  if (busy.value) return;
  busy.value = true;
  failed.value = false;
  removal.value = '';
  try {
    const result = await props.load(action);
    data.value = result;
    if (!result.folders.some(folder => folder.id === root.value)) root.value = '';
    if (group.value !== undefined && !grouped.value.has(group.value)) resetGroup();
    if (action.type === 'choose' && result.folders.length) managing.value = true;
  } catch { failed.value = true; }
  finally { busy.value = false; }
}
watch(() => props.active, active => {
  if (active && !data.value && !failed.value) void request({ type: 'list' });
  if (!active) removal.value = '';
}, { immediate: true });
</script>

<template>
  <header class="discover-top">
    <h1>{{ t('localMusic.title') }}</h1>
    <span v-if="data" class="discover-meta">
      <span>{{ t(songs.length === 1 ? 'app.oneTrack' : 'app.trackCount', { count: songs.length }) }}</span>
      <span v-for="[ext, count] in formats" :key="ext">{{ ext }} {{ count }}</span>
    </span>
    <div class="library-tools">
      <button class="secondary-button folder-toggle" :aria-expanded="managing"
        @click="managing = !managing; removal = ''">{{ t('localMusic.folders') }}</button>
      <button class="icon-button discover-refresh" :disabled="busy" :title="t('localMusic.refresh')"
        :aria-label="t('localMusic.refresh')" @click="request({ type: 'refresh' })"></button>
    </div>
  </header>

  <section v-if="managing || data && !data.folders.length" class="folder-manager" @keydown.esc="removal = ''">
    <div v-for="folder in data?.folders" :key="folder.id" class="folder-entry">
      <div>
        <strong>{{ folder.name }}</strong>
        <span>{{ folder.offline ? t('localMusic.offline') : t(folder.count === 1 ? 'app.oneTrack' : 'app.trackCount', { count: folder.count }) }}</span>
        <span v-if="folder.inherited">{{ t('localMusic.inherited') }}</span>
      </div>
      <div v-if="removal === folder.id">
        <button class="text-button" @click="removal = ''">{{ t('ui.cancel') }}</button>
        <button class="text-button folder-confirm" @click="request({ type: 'remove', id: folder.id })">{{ t('localMusic.confirm') }}</button>
      </div>
      <button v-else class="text-button folder-remove" :disabled="busy" @click="removal = folder.id">{{ t('localMusic.remove') }}</button>
    </div>
    <p v-if="!data?.folders.length && !busy">{{ t('localMusic.empty') }}</p>
    <div class="folder-hint">
      <button class="primary-button folder-add" :disabled="busy" @click="request({ type: 'choose' })">{{ t('localMusic.choose') }}</button>
      <span>{{ t('localMusic.help') }}</span>
    </div>
  </section>
  <div v-if="busy || failed" class="discover-footer" role="status">
    <span v-if="busy">{{ t('localMusic.scanning') }}</span>
    <template v-else>
      <span>{{ t('localMusic.failed') }}</span>
      <button class="text-button" @click="request({ type: 'refresh' })">{{ t('app.retry') }}</button>
    </template>
  </div>
  <template v-if="data?.folders.length">
    <div v-if="data.folders.length > 1" class="discover-chips folder-filter">
      <button :aria-pressed="!root" @click="root = ''; resetGroup()">{{ t('discover.all') }}</button>
      <button v-for="folder in data.folders" :key="folder.id" :aria-pressed="folder.id === root" :title="folder.name"
        @click="root = folder.id; resetGroup()">{{ folder.name }}</button>
    </div>
    <p v-if="data.skipped" class="discover-meta" role="status">{{ t('localMusic.skipped', { n: data.skipped }) }}</p>
    <p v-if="data.truncated" class="discover-meta" role="status">{{ t('localMusic.truncated') }}</p>
    <div v-if="!songs.length && !busy" class="discover-footer">{{ t('localMusic.noTracks') }}</div>
    <template v-else-if="songs.length">
      <div class="catalog-tabs">
        <button v-for="key in tabs" :key="key" :aria-pressed="tab === key" @click="tab = key; resetGroup()">{{ t(tabName[key]) }}</button>
        <div v-if="tab !== 'tracks' && group === undefined" class="chart-filter">
          <input v-model="filter" type="search" :aria-label="t('localMusic.find')" :placeholder="t('localMusic.find')" maxlength="100" />
          <button v-if="filter" class="icon-button close-button" :aria-label="t('discover.clear')" @click="filter = ''"></button>
        </div>
      </div>
      <template v-if="group !== undefined">
        <button class="catalog-back" @click="group = undefined">{{ t('localMusic.back') }}</button>
        <h2 class="file-heading">{{ nameOf(group) }}</h2>
      </template>
      <CatalogTracks v-if="tab === 'tracks' || group !== undefined" :key="root + tab + group" :songs="visible"
        :language="language" :controls="controls" :track-menu="trackMenu" :filter-label="t('localMusic.find')" />
      <div v-else-if="matches.length" class="discover-grid file-groups">
        <article v-for="[name, items] in matches.slice(0, groupLimit)" :key="name" class="chart-card">
          <button class="album-open" :title="nameOf(name)" @click="group = name">
            <CoverArt class="coast-art" :class="{ round: tab === 'artist' }" :url="coverFor(items[0])" />
            <span class="discover-name">{{ nameOf(name) }}</span>
            <span class="discover-meta">{{ t(items.length === 1 ? 'app.oneTrack' : 'app.trackCount', { count: items.length }) }}</span>
          </button>
        </article>
      </div>
      <p v-else class="discover-footer">{{ t('discover.empty') }}</p>
      <div v-if="group === undefined && matches.length > groupLimit" class="discover-footer">
        <button class="secondary-button discover-more" @click="groupLimit += 72">{{ t('discover.more') }}</button>
      </div>
    </template>
  </template>
</template>
