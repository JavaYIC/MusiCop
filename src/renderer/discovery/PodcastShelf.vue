<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EpisodeDownload } from '../../shared/podcast-downloads.js';
import type { CatalogControls } from '../track-list.js';
import { t, type Language } from '../i18n.js';
import { formatTime } from '../dom.js';
import { songKey } from '../library.js';
import CoverArt from '../components/CoverArt.vue';
import type { PodcastControls } from './podcast-downloads.js';

const props = defineProps<{ language: Language; downloads: PodcastControls; controls: CatalogControls; detail: boolean }>();
const emit = defineEmits<{ back: [] }>();
const tabs = ['all', 'active', 'completed', 'todo'] as const;
const tab = ref<typeof tabs[number]>('all');
const term = ref('');
const limit = ref(60);
const items = computed(props.downloads.jobs);
const inProgress = (row: EpisodeDownload) => !['paused', 'failed', 'completed'].includes(row.status);
const groups = computed(() => ({
  all: items.value, active: items.value.filter(inProgress),
  completed: items.value.filter(row => row.status === 'completed'),
  todo: items.value.filter(row => row.status === 'failed' || row.status === 'paused'),
}));
const filtered = computed(() => {
  const query = term.value.trim().toLowerCase();
  return groups.value[tab.value].filter(({ episode }) =>
    !query || [episode.title, episode.album, episode.artist].some(value => value.toLowerCase().includes(query)));
});
const playable = computed(() => filtered.value.filter(row => row.status === 'completed'));
const paused = computed(() => groups.value.todo.some(row => row.status === 'paused'));
watch([tab, term], () => { limit.value = 60; });
const size = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MB';
function play(row?: EpisodeDownload) {
  const index = row ? playable.value.indexOf(row) : 0;
  if (index < 0 || !playable.value.length) return;
  props.controls.select(index, playable.value.map(item => ({ song: item.episode, addedAt: 0 })), false);
}
function action(row: EpisodeDownload) {
  const type = props.downloads.command(row);
  if (type !== 'one' && type !== 'verifying') void props.downloads.change({ type, id: row.episode.id });
}
</script>

<template>
  <section class="episode-shelf" :lang="language">
    <div class="episode-toolbar">
      <button class="catalog-back" @click="emit('back')">{{ t(detail ? 'podSave.back' : 'podcasts.back') }}</button>
      <button class="icon-button discover-refresh" :aria-label="t('ui.refresh')" :title="t('ui.refresh')" @click="downloads.refresh"></button>
    </div>
    <header class="discover-top">
      <h1>{{ t('podSave.title') }}</h1>
      <div class="chart-filter">
        <input v-model="term" type="search" maxlength="100" :aria-label="t('podSave.filter')" :placeholder="t('podSave.filter')"
          @keydown.esc.stop="term = ''" />
        <button v-if="term" class="icon-button close-button" :aria-label="t('discover.clear')" @click="term = ''"></button>
      </div>
    </header>
    <div class="episode-location">
      <div>
        <button v-if="downloads.folder()" class="episode-folder" :title="t('podSave.open')"
          @click="downloads.change({ type: 'open' })"><span>{{ downloads.folder() }}</span></button>
        <p>{{ t('podSave.policy') }}</p>
      </div>
      <button class="secondary-button episode-choose" :title="t('podSave.next')" @click="downloads.change({ type: 'choose' })">
        {{ t(downloads.folder() ? 'podSave.move' : 'podSave.root') }}
      </button>
    </div>
    <div class="discover-chips episode-tabs" role="group" :aria-label="t('podSave.title')">
      <button v-for="name in tabs" :key="name" :data-group="name" :aria-pressed="tab === name" @click="tab = name">
        {{ t(`podSave.${name}`) }} <span>{{ groups[name].length }}</span>
      </button>
    </div>
    <div class="catalog-actions">
      <button class="primary-button catalog-play" :disabled="!playable.length" @click="play()">{{ t('ui.playAll') }}</button>
      <button v-if="groups.active.length" class="secondary-button episode-pause" @click="downloads.change({ type: 'pauseAll' })">
        {{ t('podSave.pauseAll') }}
      </button>
      <button v-if="paused" class="secondary-button episode-resume" @click="downloads.change({ type: 'resumeAll' })">
        {{ t('podSave.resumeAll') }}
      </button>
    </div>
    <p v-if="downloads.error()" class="discover-footer" role="alert">{{ t('podSave.error') }}</p>
    <p v-else-if="!filtered.length && downloads.ready()" class="discover-footer" role="status">
      {{ t(items.length ? 'podSave.noMatch' : 'podSave.empty') }}
    </p>
    <div class="episode-jobs" role="list">
      <div v-for="row in filtered.slice(0, limit)" :key="row.episode.id" class="episode-job" role="listitem"
        :data-id="row.episode.id" :data-state="row.status" :data-issue="row.problem"
        :class="{ playing: controls.current().key === songKey(row.episode) }">
        <button class="episode-main" :disabled="row.status !== 'completed'" :title="row.episode.title" @click="play(row)">
          <CoverArt class="coast-art" :url="row.episode.cover" />
          <span class="episode-copy">
            <strong>{{ row.episode.title }}</strong>
            <small>{{ row.episode.album }} · {{ formatTime(row.episode.durationMs / 1000) }}</small>
          </span>
        </button>
        <div class="episode-metrics">
          <span>{{ t(`podSave.${row.status}`) }}
            <span v-if="row.status === 'completed'"> · {{ size(row.total) }}</span>
            <span v-else-if="row.total && !row.problem"> · {{ Math.floor(row.received * 100 / row.total) }}%</span>
          </span>
          <small v-if="row.problem">{{ t(`podSave.${row.problem}`) }}</small>
          <progress v-else-if="row.total && row.status !== 'completed'" :max="row.total" :value="row.received"
            :aria-label="row.episode.title"></progress>
        </div>
        <div class="episode-buttons">
          <button v-if="row.status === 'completed'" class="icon-button" data-job="play"
            :title="t('ui.play')" :aria-label="t('ui.play')" @click="play(row)"></button>
          <button v-if="row.status !== 'verifying'" class="icon-button" :data-job="downloads.command(row)"
            :title="t(`podSave.${downloads.command(row)}`)" :aria-label="t(`podSave.${downloads.command(row)}`)" @click="action(row)"></button>
          <button v-if="row.status === 'completed'" class="icon-button" data-job="forget" :title="t('podSave.forget')"
            :aria-label="t('podSave.forget')" @click="downloads.change({ type: 'forget', id: row.episode.id })"></button>
          <button v-else-if="row.status !== 'verifying'" class="icon-button" data-job="cancel" :title="t('podSave.cancel')"
            :aria-label="t('podSave.cancel')" @click="downloads.change({ type: 'cancel', id: row.episode.id })"></button>
        </div>
      </div>
    </div>
    <button v-if="filtered.length > limit" class="secondary-button load-tracks" @click="limit += 60">{{ t('discover.more') }}</button>
  </section>
</template>
