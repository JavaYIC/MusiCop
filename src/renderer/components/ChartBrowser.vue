<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type { MusicChart, ChartEntry } from '../../shared/charts.js';
import type { Playlist } from '../../shared/contracts.js';
import { t, type Language } from '../i18n.js';
import { playCountLabel } from '../playlist-info.js';
import CoverArt from './CoverArt.vue';
import './charts.css';

const props = defineProps<{
  active: boolean;
  language: Language;
  load: () => Promise<MusicChart[]>;
  opening?: string;
}>();
const emit = defineEmits<{
  open: [playlist: Playlist];
  start: [playlist: Playlist, entry?: ChartEntry];
}>();

const charts = shallowRef<MusicChart[]>([]);
const loading = ref(false);
const failed = ref(false);
const query = ref('');
const popular = ref(false);
const filter = ref<HTMLInputElement>();
let expires = 0;

async function refresh() {
  if (loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    const rows = await props.load();
    if (!rows.length) { failed.value = true; return; }
    charts.value = rows;
    expires = Date.now() + 10 * 60_000;
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

// The overview is public. Keep it in this window only, and never load every
// chart's tracks just to draw the grid or show the three supplied highlights.
watch(() => props.active, active => {
  if (active && Date.now() >= expires && !failed.value) void refresh();
}, { immediate: true });

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const term = computed(() => normalize(query.value));
const sections = computed(() => {
  const rows = charts.value.filter(({ playlist }) => normalize(playlist.name).includes(term.value));
  if (popular.value) rows.sort((a, b) => (b.playlist.playCount ?? 0) - (a.playlist.playCount ?? 0));
  const featured = popular.value ? [] : rows.filter(row => row.preview.length).slice(0, 4);
  const rest = rows.filter(row => !featured.includes(row));
  const section = (list: MusicChart[], expanded: boolean) => ({
    expanded,
    cards: list.map(chart => ({ ...chart, count: playCountLabel(chart.playlist.playCount, props.language) })),
  });
  return [section(featured, true), section(rest, false)].filter(group => group.cards.length);
});

function clearFilter() {
  query.value = '';
  filter.value?.focus();
}
</script>

<template>
  <header class="charts-toolbar">
    <h1>{{ t('charts.title') }}</h1>
    <div class="chart-order" role="group" :aria-label="t('charts.sort')">
      <button :aria-pressed="!popular" @click="popular = false">{{ t('charts.recommended') }}</button>
      <button :aria-pressed="popular" @click="popular = true">{{ t('charts.popular') }}</button>
    </div>
    <div class="chart-filter">
      <input id="chart-search" ref="filter" v-model="query" type="search" maxlength="100" autocomplete="off"
        :placeholder="t('charts.search')" :aria-label="t('charts.search')" @keydown.esc.stop="clearFilter" />
      <button v-if="query" class="icon-button close-button" :aria-label="t('charts.clear')" @click="clearFilter"></button>
    </div>
    <button id="chart-refresh" class="icon-button" :disabled="loading" :aria-label="t('ui.refresh')"
      :title="t('ui.refresh')" @click="refresh"></button>
  </header>

  <div v-if="failed" class="chart-feedback" role="status">
    <span>{{ t(charts.length ? 'charts.stale' : 'charts.failed') }}</span>
    <button class="secondary-button" @click="refresh">{{ t('app.retry') }}</button>
  </div>
  <div v-if="!charts.length && loading" class="chart-wait" role="status">
    <span class="sr-only">{{ t('charts.loading') }}</span>
    <span v-for="i in 4" :key="i" aria-hidden="true"></span>
  </div>
  <div v-else-if="charts.length && !sections.length" class="chart-feedback" role="status">
    {{ t('charts.none') }}
    <button class="text-button" @click="clearFilter">{{ t('charts.clear') }}</button>
  </div>
  <section v-for="{ expanded, cards } in sections" :key="String(expanded)" class="chart-section"
    :class="{ featured: expanded }" :aria-busy="loading">
    <h2 :class="{ 'sr-only': expanded || term || popular }">
      {{ t(term ? 'charts.matches' : expanded ? 'charts.featured' : sections.length === 1 ? 'charts.all' : 'charts.more') }}
      <span>{{ cards.length }}</span>
    </h2>
    <div class="chart-grid">
      <article v-for="{ playlist, update, preview, count } in cards" :key="playlist.id"
        class="chart-card" :data-chart-id="playlist.id">
        <div class="chart-art">
          <button class="coast-cover chart-open" :aria-label="playlist.name" :title="playlist.name" @click="emit('open', playlist)">
            <CoverArt class="coast-art" :url="playlist.cover" />
            <span v-if="count" class="coast-count" role="img" :aria-label="count.full" :title="count.full">
              <span class="coast-icon headphones" aria-hidden="true"></span>{{ count.short }}
            </span>
          </button>
          <button class="chart-start" :aria-label="t('charts.play', { name: playlist.name })"
            :aria-busy="opening === playlist.id" :disabled="opening === playlist.id" @click="emit('start', playlist)">
            <span class="coast-icon" :class="opening === playlist.id ? 'refresh' : 'play'" aria-hidden="true"></span>
          </button>
        </div>
        <div class="chart-body">
          <div class="chart-caption">
            <h3><button :title="playlist.name" @click="emit('open', playlist)">{{ playlist.name }}</button></h3>
            <span v-if="update">{{ update }}</span>
            <span v-else-if="playlist.trackCount">{{ t(playlist.trackCount === 1 ? 'app.oneTrack' : 'app.trackCount', { count: playlist.trackCount }) }}</span>
          </div>
          <ol v-if="expanded" class="chart-leaders">
            <li v-for="entry in preview" :key="entry.rank" :value="entry.rank">
              <button :disabled="opening === playlist.id" :title="entry.title + ' — ' + entry.artist"
                :aria-label="t('charts.rank', { rank: entry.rank }) + ' ' + t('app.playTrack', { title: entry.title, artist: entry.artist })"
                @click="emit('start', playlist, entry)">
                <span class="chart-place">{{ String(entry.rank).padStart(2, '0') }}</span>
                <span class="chart-song">{{ entry.title }}</span>
                <span class="chart-artist">{{ entry.artist }}</span>
              </button>
            </li>
          </ol>
        </div>
      </article>
    </div>
  </section>
</template>
