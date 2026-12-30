<script setup lang="ts">
import { computed } from 'vue';
import type { FavoriteRow } from '../favorite-index.js';
import { coverFor, formatTime } from '../dom.js';
import { t } from '../i18n.js';
import CoverArt from './CoverArt.vue';
import type { HeartState } from '../favorites.js';
import { heartAttributes } from '../heart.js';

const props = defineProps<{
  entry: FavoriteRow & { chartRank?: number };
  index: number;
  active: boolean;
  heart: HeartState;
  queue: boolean;
  queueState?: { playing: boolean; words: boolean };
  dateFormat: Intl.DateTimeFormat;
}>();
const emit = defineEmits<{ select: []; favorite: []; enqueue: []; options: [trigger: HTMLElement]; remove: [] }>();

const labels = computed(() => {
  const { song, addedAt } = props.entry;
  const dateFormat = props.dateFormat;
  return {
    play: t(props.queueState?.playing ? 'app.pauseTrack' : 'app.playTrack', { title: song.title, artist: song.artist }),
    favorite: heartAttributes(props.heart, song.title),
    enqueue: t('app.enqueueTrack', { title: song.title }),
    options: t('app.trackActions', { title: song.title }),
    remove: t('app.removeFromQueue', { title: song.title }),
    date: addedAt ? dateFormat.format(addedAt) : '',
  };
});
</script>

<template>
  <div
    class="track-row"
    role="listitem"
    :class="{ playing: active }"
    :data-song-id="entry.song.id"
    :data-rank="entry.chartRank"
    :data-source="entry.song.source"
    :data-queue-index="queue ? index : undefined"
  >
    <button
      type="button"
      class="track-select"
      :title="labels.play"
      :aria-current="active ? 'true' : undefined"
      @click="emit('select')"
    >
      <span class="sr-only">{{ t(queueState?.playing ? 'ui.pause' : 'ui.play') }}</span>
      <span v-if="entry.chartRank" class="sr-only">{{ t('charts.rank', { rank: entry.chartRank }) }}</span>
      <span class="track-number" aria-hidden="true">
        <span class="track-digit">{{ entry.chartRank ?? index + 1 }}</span>
        <span class="track-wave" aria-hidden="true"><i></i><i></i><i></i></span>
      </span>
      <CoverArt class="track-art" :url="coverFor(entry.song)" />
      <span class="track-text" :class="{ 'fav-track': entry.favoriteSource }">
        <span v-if="queue" class="queue-caption">
          <span class="track-title">{{ entry.song.title }}</span>
          <span v-if="entry.song.durationMs" class="queue-extra queue-badge">{{ formatTime(entry.song.durationMs / 1000) }}</span>
          <span v-if="queueState?.words" class="queue-extra queue-badge queue-words">{{ t('ui.queueWords') }}</span>
        </span>
        <span v-else class="track-title">{{ entry.song.title }}</span>
        <span class="track-subtitle">{{ entry.song.artist }}</span>
        <span v-if="entry.favoriteSource" class="fav-origin" :data-origin="entry.favoriteSource">
          <i class="fav-icon" aria-hidden="true"></i>{{ t(`fav.source.${entry.favoriteSource}`) }}
        </span>
      </span>
      <span class="track-album">{{ entry.song.source === 'demo' ? t('app.demoTracks') : entry.song.album }}</span>
      <span class="track-date">{{ labels.date }}</span>
      <span class="track-duration">{{ entry.song.durationMs ? formatTime(entry.song.durationMs / 1000) : '' }}</span>
    </button>
    <button
      type="button"
      class="icon-button row-favorite"
      :class="{ 'queue-extra': queue }"
      v-bind="labels.favorite"
      @click="emit('favorite')"
    ></button>
    <template v-if="!queue">
      <button
        type="button"
        class="icon-button add-queue"
        :title="labels.enqueue"
        :aria-label="labels.enqueue"
        @click="emit('enqueue')"
      ></button>
      <button
        type="button"
        class="icon-button row-options"
        :title="labels.options"
        :aria-label="labels.options"
        aria-haspopup="dialog"
        @click="emit('options', $event.currentTarget as HTMLElement)"
      ></button>
    </template>
    <button
      v-if="queue"
      type="button"
      class="icon-button queue-extra queue-toggle"
      :data-playing="!!queueState?.playing"
      :title="labels.play"
      :aria-label="labels.play"
      @click="emit('select')"
    ></button>
    <button
      v-if="queue"
      type="button"
      class="icon-button row-remove"
      :title="labels.remove"
      :aria-label="labels.remove"
      @click="emit('remove')"
    ></button>
  </div>
</template>
