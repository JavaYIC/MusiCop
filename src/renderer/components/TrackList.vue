<script setup lang="ts">
import { computed } from 'vue';
import type { LibraryEntry, Song } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import { songKey } from '../library.js';
import TrackRow from './TrackRow.vue';

const props = defineProps<{
  entries: readonly LibraryEntry[];
  limit: number;
  start: number;
  queue: boolean;
  queueState?: { playing: boolean; words: boolean };
  currentKey: string | undefined;
  currentIndex: number;
  likedKeys: ReadonlySet<string>;
  language: string;
}>();
const emit = defineEmits<{ select: [index: number]; favorite: [song: Song]; enqueue: [song: Song];
  options: [song: Song, trigger: HTMLElement]; remove: [index: number]; more: []; earlier: []; }>();

const dateFormat = computed(() => new Intl.DateTimeFormat(props.language, { dateStyle: 'short' }));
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
    :queue-state="row.index === currentIndex ? queueState : undefined"
    :active="row.identity === currentKey && (!queue || row.index === currentIndex)"
    :liked="likedKeys.has(row.identity)"
    :date-format="dateFormat"
    @select="emit('select', row.index)"
    @favorite="emit('favorite', row.entry.song)"
    @enqueue="emit('enqueue', row.entry.song)"
    @options="emit('options', row.entry.song, $event)"
    @remove="emit('remove', row.index)"
  />
  <div v-if="entries.length > limit" role="listitem">
    <button type="button" class="secondary-button load-tracks" @click="emit('more')">{{ t('app.moreTracks') }}</button>
  </div>
</template>
