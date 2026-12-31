<script setup lang="ts">
import { computed } from 'vue';
import type { LibraryEntry, Song } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import { songKey } from '../library.js';
import TrackRow from './TrackRow.vue';
import type { HeartLookup } from '../favorites.js';

const props = defineProps<{
  entries: readonly LibraryEntry[];
  limit: number;
  start: number;
  queue: boolean;
  playlist?: boolean;
  contextMenu?: boolean;
  episodes?: import('../discovery/podcast-downloads.js').PodcastControls;
  selection?: ReadonlySet<string>;
  saving?: boolean;
  queueState?: { playing: boolean; words: boolean };
  currentKey: string | undefined;
  currentIndex: number;
  hearts: HeartLookup;
  cloudPage?: string;
  language: string;
}>();
const emit = defineEmits<{ select: [index: number]; favorite: [song: Song]; enqueue: [song: Song];
  options: [song: Song, trigger: HTMLElement, index: number, point?: { x: number; y: number }];
  remove: [index: number]; more: []; earlier: []; cloudMore: [];
  check: [song: Song]; artist: [song: Song]; }>();

const dateFormat = computed(() => new Intl.DateTimeFormat(props.language, { dateStyle: props.playlist ? 'long' : 'short' }));
const visible = computed(() => {
  const occurrences = new Map<string, number>();
  return props.entries.slice(props.start, props.limit).map((entry, position) => {
    const index = props.start + position;
    const identity = songKey(entry.song);
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    return { entry, index, identity, key: JSON.stringify([identity, occurrence]) };
  });
});
</script>

<template>
  <div v-if="start > 0" role="listitem">
    <button class="secondary-button load-tracks" type="button" @click="emit('earlier')">{{ t('app.earlier') }}</button>
  </div>
  <TrackRow
    v-for="row in visible"
    :key="row.key"
    :entry="row.entry"
    :index="row.index"
    :queue="queue"
    :playlist="playlist"
    :context-menu="contextMenu"
    :episodes="episodes"
    :selecting="!!selection"
    :checked="selection?.has(row.identity)"
    :saving="saving"
    :queue-state="(playlist ? row.identity === currentKey : row.index === currentIndex) ? queueState : undefined"
    :active="row.identity === currentKey && (!queue || row.index === currentIndex)"
    :heart="hearts(row.entry.song)"
    :date-format="dateFormat"
    @select="emit('select', row.index)"
    @check="emit('check', row.entry.song)"
    @artist="emit('artist', row.entry.song)"
    @favorite="emit('favorite', row.entry.song)"
    @enqueue="emit('enqueue', row.entry.song)"
    @options="(button, point) => emit('options', row.entry.song, button, row.index, point)"
    @remove="emit('remove', row.index)"
  />
  <div v-if="entries.length > limit" role="listitem">
    <button type="button" class="secondary-button load-tracks" @click="emit('more')">{{ t('app.moreTracks') }}</button>
  </div>
  <div v-else-if="cloudPage" role="listitem">
    <button type="button" id="favorite-more" class="secondary-button load-tracks" @click="emit('cloudMore')">{{ cloudPage }}</button>
  </div>
</template>
