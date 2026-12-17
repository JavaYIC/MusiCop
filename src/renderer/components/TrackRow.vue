<script setup lang="ts">
import { computed } from 'vue';
import type { LibraryEntry } from '../../shared/contracts.js';
import { coverFor, formatTime } from '../dom.js';
import { t } from '../i18n.js';
import CoverArt from './CoverArt.vue';

const props = defineProps<{
  entry: LibraryEntry;
  index: number;
  active: boolean;
  liked: boolean;
  queue: boolean;
  dateFormat: Intl.DateTimeFormat;
}>();
const emit = defineEmits<{ select: []; favorite: []; enqueue: []; options: [trigger: HTMLElement]; remove: [] }>();

const labels = computed(() => {
  const { song, addedAt } = props.entry;
  const dateFormat = props.dateFormat;
  return {
    play: t('app.playTrack', { title: song.title, artist: song.artist }),
    favorite: t(props.liked ? 'app.unfavoriteTrack' : 'app.favoriteTrack', { title: song.title }),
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
      <span class="sr-only">{{ t('ui.play') }}</span>
      <span class="track-number" aria-hidden="true">
        <span class="track-digit">{{ index + 1 }}</span>
        <span class="track-wave" aria-hidden="true"><i></i><i></i><i></i></span>
      </span>
      <CoverArt class="track-art" :url="coverFor(entry.song)" />
      <span class="track-text">
        <span class="track-title">{{ entry.song.title }}</span>
        <span class="track-subtitle">{{ entry.song.artist }}</span>
      </span>
      <span class="track-album">{{ entry.song.source === 'demo' ? t('app.demoTracks') : entry.song.album }}</span>
      <span class="track-date">{{ labels.date }}</span>
      <span class="track-duration">{{ entry.song.durationMs ? formatTime(entry.song.durationMs / 1000) : '' }}</span>
    </button>
    <template v-if="!queue">
      <button
        type="button"
        class="icon-button row-favorite"
        :title="labels.favorite"
        :aria-label="labels.favorite"
        :aria-pressed="liked"
        @click="emit('favorite')"
      ></button>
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
      v-else
      type="button"
      class="icon-button row-remove"
      :title="labels.remove"
      :aria-label="labels.remove"
      @click="emit('remove')"
    ></button>
  </div>
</template>
