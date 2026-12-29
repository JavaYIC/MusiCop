<script setup lang="ts">
import { ref, watch } from 'vue';
import { podcastCategories, type Podcast, type PodcastEpisode } from '../../shared/discovery.js';
import type { RendererMusicApi } from '../../shared/contracts.js';
import { t, type Language } from '../i18n.js';
import type { CatalogControls } from '../track-list.js';
import CoverArt from '../components/CoverArt.vue';
import CatalogFooter from './CatalogFooter.vue';
import CatalogTracks from './CatalogTracks.vue';
import CatalogSearch from './CatalogSearch.vue';
import { useCatalog } from './use-catalog.js';

const props = defineProps<{
  active: boolean; language: Language; api: RendererMusicApi; show?: Podcast; controls: CatalogControls;
}>();
const emit = defineEmits<{ open: [show: Podcast]; back: [] }>();
const labels = ['podcasts.music', 'podcasts.popular', 'podcasts.talk', 'podcasts.emotions', 'podcasts.knowledge',
  'podcasts.life', 'podcasts.story', 'podcasts.history', 'podcasts.drama', 'podcasts.comedy', 'podcasts.anime'] as const;
const category = ref<number>(2);
const query = ref('');
const ascending = ref(false);
watch(() => props.show?.id, () => { ascending.value = false; });
const { items, busy, failure, more, refresh, advance } = useCatalog<Podcast>(
  () => props.active && !props.show, () => category.value + ':' + query.value,
  async cursor => {
    const page = await props.api.discover({ kind: 'podcasts', category: category.value, query: query.value, cursor });
    if (page.kind !== 'podcasts') throw new Error('Unexpected podcast catalog');
    return page;
  },
);
const { items: episodes, busy: loading, failure: issue, more: hasMore, advance: loadMore, refresh: reload } = useCatalog<PodcastEpisode>(
  () => props.active && !!props.show, () => props.show?.id + ':' + ascending.value,
  async cursor => {
    const page = await props.api.discover({ kind: 'episodes', id: props.show!.id, cursor, ascending: ascending.value });
    if (page.kind !== 'episodes') throw new Error('Unexpected episode catalog');
    return page;
  },
);
</script>

<template>
  <div v-show="!show">
    <header class="discover-top">
      <h1>{{ t('podcasts.title') }}</h1>
      <CatalogSearch :key="category" :label="t('podcasts.search')" :query="query" @search="query = $event" />
      <button class="icon-button discover-refresh" :title="t('ui.refresh')" :aria-label="t('ui.refresh')"
        :disabled="busy" @click="refresh"></button>
    </header>
    <div class="discover-chips podcast-categories">
      <button v-for="(id, index) in podcastCategories" :key="id" :aria-pressed="!query && category === id"
        @click="category = id; query = ''">{{ t(labels[index]) }}</button>
    </div>
    <div class="podcast-grid" :aria-busy="busy">
      <button v-for="item in items" :key="item.id" class="podcast-card" :data-podcast-id="item.id"
        :title="item.name" @click="emit('open', item)">
        <CoverArt class="coast-art" :url="item.cover" />
        <span class="podcast-copy">
          <span class="podcast-info">
            <span v-if="item.category">{{ item.category }}</span>
            <span v-if="item.episodes">{{ t('podcasts.episodes', { n: item.episodes }) }}</span>
          </span>
          <strong>{{ item.name }}</strong>
          <span class="podcast-host">{{ item.host }}</span>
        </span>
      </button>
    </div>
    <CatalogFooter :language="language" :empty="!items.length" :busy="busy" :more="more" :failure="failure" @advance="advance" />
  </div>
  <div v-if="show" class="podcast-detail">
    <button class="catalog-back" @click="emit('back')">{{ t('podcasts.back') }}</button>
    <header class="catalog-hero">
      <CoverArt class="coast-art" :url="show.cover" />
      <div>
        <span class="catalog-kind">{{ show.category || t('podcasts.title') }}</span>
        <h1>{{ show.name }}</h1>
        <p class="discover-meta"><span>{{ show.host }}</span>
          <span v-if="show.episodes">{{ t('podcasts.episodes', { n: show.episodes }) }}</span></p>
        <p v-if="show.summary" class="podcast-description" :title="show.summary">{{ show.summary }}</p>
      </div>
    </header>
    <div class="discover-top episode-header">
      <h2>{{ t('podcasts.available') }}</h2>
      <div class="chart-order" role="group" :aria-label="t('podcasts.available')">
        <button :aria-pressed="!ascending" @click="ascending = false">{{ t('podcasts.newest') }}</button>
        <button :aria-pressed="ascending" @click="ascending = true">{{ t('podcasts.oldest') }}</button>
      </div>
      <button class="icon-button discover-refresh" :title="t('ui.refresh')" :aria-label="t('ui.refresh')"
        :disabled="loading" @click="reload"></button>
    </div>
    <CatalogTracks v-if="episodes.length" :songs="episodes" :controls="controls" :language="language"
      :filter-label="t('podcasts.filter')" episodic />
    <p v-else-if="!issue && !loading" class="discover-footer">{{ t('podcasts.none') }}</p>
    <CatalogFooter :language="language" :empty="!episodes.length && !!issue" :busy="loading" :more="hasMore"
      :failure="issue" @advance="loadMore" />
  </div>
</template>
