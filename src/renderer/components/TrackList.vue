<script setup lang="ts">
import { computed } from 'vue';
import type { LibraryEntry, Song } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import { songKey } from '../library.js';
import TrackRow from './TrackRow.vue';

const props = defineProps<{
  entries: readonly LibraryEntry[];
  limit: number;
  queue: boolean;
  currentKey: string | undefined;
  currentIndex: number;
  likedKeys: ReadonlySet<string>;
  language: string;
}>();
const emit = defineEmits<{ select: [index: number]; favorite: [song: Song]; enqueue: [song: Song]; more: [] }>();

const dateFormat = computed(() => new Intl.DateTimeFormat(props.language, { dateStyle: 'short' }));
const visible = computed(() => {
  const occurrences = new Map<string, number>();
  return props.entries.slice(0, props.limit).map((entry, index) => {
    const identity = songKey(entry.song);
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    return { entry, index, identity, key: JSON.stringify([identity, occurrence]) };
  });
});
</script>

<template>
  <TrackRow
    v-for="row in visible"
    :key="row.key"
    :entry="row.entry"
    :index="row.index"
    :queue="queue"
    :active="row.identity === currentKey && (!queue || row.index === currentIndex)"
    :liked="likedKeys.has(row.identity)"
    :date-format="dateFormat"
    @select="emit('select', row.index)"
    @favorite="emit('favorite', row.entry.song)"
    @enqueue="emit('enqueue', row.entry.song)"
  />
  <button
    v-if="entries.length > limit"
    type="button"
    class="secondary-button load-tracks"
    :title="t('app.moreTracks')"
    :aria-label="t('app.moreTracks')"
    @click="emit('more')"
  >{{ t('app.more') }}</button>
</template>
