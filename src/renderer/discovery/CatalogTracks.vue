<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type { Song } from '../../shared/contracts.js';
import type { CatalogControls } from '../track-list.js';
import { t, type Language } from '../i18n.js';
import TrackList from '../components/TrackList.vue';
import TrackMenu from '../components/TrackMenu.vue';
import type { TrackAction, TrackAnchor, TrackMenuControls } from '../track-menu.js';
import { songKey } from '../library.js';
import { downloadableEpisode, podcastBatchLimit } from '../../shared/podcast-downloads.js';

const props = defineProps<{
  songs: readonly (Song & { publishedAt?: number })[]; controls: CatalogControls; language: Language; filterLabel?: string; episodic?: boolean;
  trackMenu?: TrackMenuControls;
}>();
const term = ref('');
const limit = ref(100);
const entries = computed(() => {
  const text = term.value.trim().toLowerCase();
  const filtered = text ? props.songs.filter(song =>
    [song.title, song.artist, song.album].some(value => value.toLowerCase().includes(text))) : props.songs;
  return filtered.map(song => ({ song, addedAt: props.episodic ? song.publishedAt ?? 0 : 0 }));
});
watch(term, () => { limit.value = 100; });
const downloads = computed(() => props.episodic ? props.trackMenu?.podcasts : undefined);
const anchor = shallowRef<TrackAnchor>();
const selection = shallowRef<Set<string>>();
let sequence = 0;
const eligible = computed(() => entries.value.map(row => row.song)
  .filter(song => downloadableEpisode(song) && !downloads.value?.find(song.id)));
const chosen = computed(() => eligible.value.filter(song => selection.value?.has(songKey(song))));
const all = computed(() => chosen.value.length > 0 && chosen.value.length === Math.min(eligible.value.length, podcastBatchLimit));
function selectAll() {
  selection.value = new Set(all.value ? [] : eligible.value.slice(0, podcastBatchLimit).map(songKey));
}
function check(song: Song) {
  if (!selection.value || !downloadableEpisode(song) || downloads.value?.find(song.id)) return;
  const result = new Set(chosen.value.map(songKey));
  if (!result.delete(songKey(song)) && result.size < podcastBatchLimit) result.add(songKey(song));
  selection.value = result;
}
async function save() {
  const before = selection.value;
  if (await downloads.value?.add(chosen.value) && before === selection.value) selection.value = undefined;
}
function options(song: Song, trigger: HTMLElement, index: number, point?: TrackAnchor['point']) {
  if (!props.trackMenu) return props.controls.options(song, trigger);
  if (selection.value) return;
  sequence++;
  anchor.value = { song, trigger, index, point };
}
function choose(action: TrackAction) {
  const target = anchor.value;
  anchor.value = undefined;
  if (!target || !props.trackMenu || entries.value[target.index]?.song !== target.song) return;
  const { song, index, trigger } = target;
  trigger.focus({ preventScroll: true });
  switch (action) {
    case 'play': return props.controls.select(index, entries.value, false);
    case 'queue': return props.controls.enqueue(song);
    case 'favorite': return props.controls.favorite(song);
    case 'audio': return downloads.value?.single(song);
    default: props.trackMenu.run(action, target);
  }
}
watch([term, downloads], () => { selection.value = undefined; anchor.value = undefined; });
watch(entries, () => { anchor.value = undefined; });
</script>

<template>
  <div class="catalog-tracks">
    <div v-if="downloads && selection" class="catalog-actions episode-selection" @keydown.esc.stop="selection = undefined">
      <button class="secondary-button episode-select-all" :disabled="downloads.pending() || !eligible.length"
        @click="selectAll">{{ all ? t('podSave.clear') : eligible.length > podcastBatchLimit
          ? t('podSave.limit', { n: podcastBatchLimit }) : t('list.selectAll') }}</button>
      <button class="primary-button episode-begin" :disabled="!chosen.length || downloads.pending()"
        @click="save">{{ t('podSave.begin', { n: chosen.length }) }}</button>
      <button class="secondary-button episode-cancel" :disabled="downloads.pending()" @click="selection = undefined">{{ t('ui.cancel') }}</button>
      <small v-if="eligible.length > podcastBatchLimit">{{ t('podSave.max', { n: podcastBatchLimit }) }}</small>
    </div>
    <div v-else class="catalog-actions">
      <button class="primary-button catalog-play" :disabled="!entries.length"
        @click="controls.select(0, entries, false)">{{ t('ui.playAll') }}</button>
      <button v-if="!episodic" class="secondary-button catalog-shuffle" :disabled="!entries.length"
        @click="controls.shuffle(entries.map(item => item.song))">{{ t('ui.shuffle') }}</button>
      <button v-if="downloads" class="secondary-button episode-download" :disabled="!eligible.length || !downloads.ready()"
        @click="selection = new Set()">{{ t('list.download') }}</button>
      <div class="chart-filter">
        <input v-model="term" type="search" maxlength="100" :placeholder="filterLabel || t('discover.filter')"
          :aria-label="filterLabel || t('discover.filter')" @keydown.esc.stop="term = ''" />
        <button v-if="term" class="icon-button close-button" :aria-label="t('discover.clear')" @click="term = ''"></button>
      </div>
    </div>
    <div v-if="entries.length" class="track-list" role="list" :data-dates="String(!!episodic)">
      <TrackList :entries="entries" :limit="limit" :start="0" :queue="false"
        :context-menu="!!trackMenu"
        :episodes="downloads" :selection="selection" :saving="downloads?.pending()" @check="check"
        :current-key="controls.current().key" :current-index="-1" :hearts="controls.hearts()" :language="language"
        @select="controls.select($event, entries, false)" @enqueue="controls.enqueue"
        @favorite="controls.favorite" @options="options" @more="limit += 100" />
    </div>
    <p v-else class="discover-footer" role="status">{{ t('discover.empty') }}</p>
  </div>
  <TrackMenu v-if="trackMenu && anchor" :key="sequence" :anchor="anchor" :menu="trackMenu" :language="language"
    :heart="controls.hearts()(anchor.song)" :removable="false" :downloadable="false"
    @close="anchor = undefined" @choose="choose" />
</template>
