<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { premiumTopics, squareFilters, type SquareOrder, type SquarePlaylist } from '../../shared/discovery.js';
import type { Playlist, RendererMusicApi } from '../../shared/contracts.js';
import CoverArt from '../components/CoverArt.vue';
import { t, type Language } from '../i18n.js';
import { trackCache } from '../playlist-cache.js';
import { vPlaylistPreview } from '../playlist-hover.js';
import { playCountLabel } from '../playlist-info.js';
import CatalogFooter from './CatalogFooter.vue';
import { useCatalog } from './use-catalog.js';
import './discovery.css';

const props = defineProps<{
  active: boolean; language: Language; api: RendererMusicApi; opening?: string; session: number;
}>();
const emit = defineEmits<{ open: [playlist: Playlist]; start: [playlist: Playlist] }>();
const orders = ['hot', 'updated', 'quality'] as const;
const orderKeys = { hot: 'square.hot', updated: 'square.updated', quality: 'square.quality' } as const;
const groups = ['square.language', 'square.genre', 'square.scene', 'square.mood'] as const;
const order = ref<SquareOrder | 'updated'>('hot');
// NetEase's "new" directory can be empty even for the all category. Offer
// a local sort of the loaded playlists, without requesting the same pages again.
const directory = computed<SquareOrder>(() => order.value === 'quality' ? 'quality' : 'hot');
const topic = ref('全部');
const expanded = ref(false);
const grid = ref<HTMLElement>();
const frequent = computed(() => {
  const defaults = ['华语', '欧美', '日语', '流行', '轻音乐', '民谣', '古风', '运动'];
  return topic.value === '全部' || defaults.includes(topic.value) ? defaults : [topic.value, ...defaults.slice(0, -1)];
});
const filters = computed(() => squareFilters.map(row => row.filter(tag => order.value !== 'quality' || premiumTopics.has(tag))));
const { items, busy, failure, more, refresh, advance } = useCatalog<SquarePlaylist>(
  () => props.active, () => directory.value + ':' + topic.value,
  async cursor => {
    const page = await props.api.discover({ kind: 'square', order: directory.value, topic: topic.value, cursor });
    if (page.kind !== 'square') throw new Error('Unexpected catalog');
    return page;
  },
);
const ordered = computed(() => order.value === 'updated'
  ? [...items.value].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)) : items.value);
const cards = computed(() => {
  const dates = new Intl.DateTimeFormat(props.language === 'en' ? 'en-GB' : 'zh-CN');
  return ordered.value.map(list => ({
    list, count: playCountLabel(list.playCount, props.language),
    date: order.value === 'updated' && list.updatedAt ? dates.format(list.updatedAt) : undefined,
  }));
});

function chooseOrder(value: typeof orders[number]) {
  if (value === 'quality' && !premiumTopics.has(topic.value)) topic.value = '全部';
  order.value = value;
}
function chooseTopic(value: string) {
  topic.value = value;
  expanded.value = false;
}

// Warm only the actual viewport, plus a row ahead. The shared cache limits
// parallel reads and discards queued work on navigation or account changes.
watch([ordered, grid, () => props.active, () => props.session], ([lists, host, active], _, cleanup) => {
  if (!host || !active || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const visible = new Set<Element>();
  const byCard = new Map(Array.from(host.children, (card, i) => [card, lists[i]]));
  const observer = new IntersectionObserver(events => {
    if (!props.active || lists !== ordered.value) return;
    for (const event of events) {
      if (event.isIntersecting) visible.add(event.target);
      else visible.delete(event.target);
    }
    const shelf = [...byCard].filter(([card]) => visible.has(card)).map(([, list]) => list);
    trackCache.warmShelf(shelf.slice(0, 24), item => props.api.playlistTracks(item.source, item.id, 'preview'));
  }, { root: host.closest('.library'), rootMargin: '0px 0px 100px' });
  for (const card of byCard.keys()) observer.observe(card);
  cleanup(() => { observer.disconnect(); trackCache.stopWarming(); });
}, { flush: 'post' });
</script>

<template>
  <header class="discover-top">
    <h1>{{ t('square.title') }}</h1>
    <div class="chart-order" role="group" :aria-label="t('square.sort')">
      <button v-for="value in orders" :key="value" :aria-pressed="order === value"
        :title="value === 'updated' ? t('square.updateOrder') : undefined"
        @click="chooseOrder(value)">{{ t(orderKeys[value]) }}</button>
    </div>
    <button class="icon-button discover-refresh" :disabled="busy" :title="t('ui.refresh')"
      :aria-label="t('ui.refresh')" @click="refresh"></button>
  </header>
  <div class="square-controls" @keydown.esc="expanded = false">
    <div class="discover-chips square-quick">
      <button :aria-pressed="topic === '全部'" @click="chooseTopic('全部')">{{ t('discover.all') }}</button>
      <button v-for="tag in frequent" :key="tag" :aria-pressed="topic === tag" @click="chooseTopic(tag)">{{ tag }}</button>
      <button class="square-expand" aria-controls="square-topics" :aria-expanded="expanded"
        @click="expanded = !expanded">{{ t('square.categories') }}</button>
    </div>
    <div v-show="expanded" id="square-topics">
      <template v-for="(tags, index) in filters" :key="index">
        <div v-if="tags.length" class="discover-chips">
          <span>{{ t(groups[index]) }}</span>
          <button v-for="tag in tags" :key="tag" :aria-pressed="topic === tag" @click="chooseTopic(tag)">{{ tag }}</button>
        </div>
      </template>
    </div>
  </div>
  <div ref="grid" class="discover-grid" :aria-busy="busy">
    <article v-for="{ list, count, date } in cards" :key="list.id" class="chart-card square-card"
      :data-playlist-id="list.id" v-playlist-preview="list">
      <div class="chart-art">
        <button class="coast-cover chart-open" :title="list.name" :aria-label="list.name" @click="emit('open', list)">
          <CoverArt class="coast-art" :url="list.cover" />
          <span v-if="count" class="coast-count" role="img" :aria-label="count.full" :title="count.full">
            <span class="coast-icon headphones" aria-hidden="true"></span>{{ count.short }}
          </span>
        </button>
        <button class="chart-start" :aria-label="t('home.playList', { name: list.name })"
          :aria-busy="opening === list.id" :disabled="opening === list.id" @click="emit('start', list)">
          <span class="coast-icon" :class="opening === list.id ? 'refresh' : 'play'"></span>
        </button>
      </div>
      <button class="discover-name" :title="list.name" @click="emit('open', list)">{{ list.name }}</button>
      <p class="discover-meta"><span v-if="date">{{ t('square.updateDate', { date }) }}</span>
        <span v-else-if="list.creator">{{ list.creator }}</span>
        <span v-if="list.trackCount">{{ t(list.trackCount === 1 ? 'app.oneTrack' : 'app.trackCount', { count: list.trackCount }) }}</span></p>
    </article>
  </div>
  <CatalogFooter :language="language" :busy="busy" :failure="failure" :more="more" :empty="!items.length" @advance="advance" />
</template>
