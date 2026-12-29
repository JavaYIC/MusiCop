<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Song } from '../../shared/contracts.js';
import type { CatalogControls } from '../track-list.js';
import { t, type Language } from '../i18n.js';
import TrackList from '../components/TrackList.vue';

const props = defineProps<{
  songs: readonly (Song & { publishedAt?: number })[]; controls: CatalogControls; language: Language; filterLabel?: string; episodic?: boolean;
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
</script>

<template>
  <div class="catalog-tracks">
    <div class="catalog-actions">
      <button class="primary-button catalog-play" :disabled="!entries.length"
        @click="controls.select(0, entries, false)">{{ t('ui.playAll') }}</button>
      <button v-if="!episodic" class="secondary-button catalog-shuffle" :disabled="!entries.length"
        @click="controls.shuffle(entries.map(item => item.song))">{{ t('ui.shuffle') }}</button>
      <div class="chart-filter">
        <input v-model="term" type="search" maxlength="100" :placeholder="filterLabel || t('discover.filter')"
          :aria-label="filterLabel || t('discover.filter')" @keydown.esc.stop="term = ''" />
        <button v-if="term" class="icon-button close-button" :aria-label="t('discover.clear')" @click="term = ''"></button>
      </div>
    </div>
    <div v-if="entries.length" class="track-list" role="list" :data-dates="String(!!episodic)">
      <TrackList :entries="entries" :limit="limit" :start="0" :queue="false"
        :current-key="controls.current().key" :current-index="-1" :liked-keys="controls.liked()" :language="language"
        @select="controls.select($event, entries, false)" @enqueue="controls.enqueue"
        @favorite="controls.favorite" @options="controls.options" @more="limit += 100" />
    </div>
    <p v-else class="discover-footer" role="status">{{ t('discover.empty') }}</p>
  </div>
</template>
