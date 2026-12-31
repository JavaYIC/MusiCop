<script setup lang="ts">
import { computed } from 'vue';
import type { FavoriteRow } from '../favorite-index.js';
import { coverFor, formatTime } from '../dom.js';
import { t } from '../i18n.js';
import CoverArt from './CoverArt.vue';
import type { HeartState } from '../favorites.js';
import { heartAttributes } from '../heart.js';
import { downloadableEpisode } from '../../shared/podcast-downloads.js';

const props = defineProps<{
  entry: FavoriteRow & { chartRank?: number };
  index: number;
  active: boolean;
  heart: HeartState;
  queue: boolean;
  playlist?: boolean;
  contextMenu?: boolean;
  episodes?: import('../discovery/podcast-downloads.js').PodcastControls;
  selecting?: boolean;
  checked?: boolean;
  saving?: boolean;
  queueState?: { playing: boolean; words: boolean };
  dateFormat: Intl.DateTimeFormat;
}>();
const emit = defineEmits<{ select: []; check: []; artist: []; favorite: []; enqueue: [];
  options: [trigger: HTMLElement, point?: { x: number; y: number }]; remove: [] }>();
const desktop = document.documentElement.dataset.platform !== 'ios';
const download = computed(() => props.episodes?.find(props.entry.song.id));
const checkLabel = computed(() => t(props.episodes ? 'podSave.select' : 'list.select', { title: props.entry.song.title }));
const artistLink = computed(() => props.playlist && !props.selecting && props.entry.song.artistId && props.entry.song.artist);
function contextOptions(event: MouseEvent) {
  if ((!props.playlist && !props.contextMenu) || props.selecting || !(event.currentTarget instanceof HTMLElement)) return;
  const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.row-options');
  if (!trigger) return;
  event.preventDefault();
  emit('options', trigger, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
}

const labels = computed(() => {
  const { song, addedAt } = props.entry;
  const dateFormat = props.dateFormat;
  return {
    play: t(props.queue && props.queueState?.playing ? 'app.pauseTrack' : 'app.playTrack', { title: song.title, artist: song.artist }),
    favorite: heartAttributes(props.heart, song.title),
    enqueue: t('app.enqueueTrack', { title: song.title }),
    options: t('app.trackActions', { title: song.title }),
    remove: t('app.removeFromQueue', { title: song.title }),
    date: addedAt ? dateFormat.format(addedAt) : props.playlist ? '—' : '',
  };
});
</script>

<template>
  <div
    class="track-row"
    role="listitem"
    :class="{ playing: active, 'is-selected': checked, 'sheet-selecting': selecting }"
    :data-song-id="entry.song.id"
    :data-rank="entry.chartRank"
    :data-source="entry.song.source"
    :data-queue-index="queue ? index : undefined"
    @contextmenu="contextOptions"
  >
    <button
      type="button"
      class="track-select"
      :title="selecting ? checkLabel : labels.play"
      :aria-pressed="selecting ? checked : undefined"
      :disabled="selecting && (saving || (!!episodes && (!!download || !downloadableEpisode(entry.song))))"
      :aria-current="active ? 'true' : undefined"
      @click="selecting ? emit('check') : emit('select')"
    >
      <span class="sr-only">{{ selecting ? checkLabel : t(queue && queueState?.playing ? 'ui.pause' : 'ui.play') }}</span>
      <span v-if="entry.chartRank" class="sr-only">{{ t('charts.rank', { rank: entry.chartRank }) }}</span>
      <span class="track-number" aria-hidden="true">
        <span v-if="selecting" class="sheet-check" :class="{ checked }"></span>
        <template v-else>
          <span class="track-digit">{{ entry.chartRank ?? index + 1 }}</span>
          <span class="track-wave" aria-hidden="true"><i></i><i></i><i></i></span>
        </template>
      </span>
      <CoverArt class="track-art" :url="coverFor(entry.song)" />
      <span class="track-text" :class="{ 'fav-track': entry.favoriteSource }">
        <span v-if="queue" class="queue-caption">
          <span class="track-title">{{ entry.song.title }}</span>
          <span v-if="entry.song.durationMs" class="queue-extra queue-badge">{{ formatTime(entry.song.durationMs / 1000) }}</span>
          <span v-if="queueState?.words" class="queue-extra queue-badge queue-words">{{ t('ui.queueWords') }}</span>
        </span>
        <span v-else-if="playlist" class="sheet-row-title">
          <span class="track-title">{{ entry.song.title }}<span v-if="entry.song.alias" class="sheet-alias"> ({{ entry.song.alias }})</span></span>
          <small v-if="entry.song.catalogueQuality" class="sheet-quality" :title="t('list.quality')">{{ entry.song.catalogueQuality }}</small>
          <small v-if="queueState?.words" class="sheet-quality">{{ t('list.word') }}</small>
        </span>
        <span v-else class="track-title">{{ entry.song.title }}</span>
        <span class="track-subtitle" :class="{ 'sheet-link-placeholder': artistLink }">
          <span v-if="download" class="episode-status">{{ t(`podSave.${download.status}`) }} · </span>{{ entry.song.artist }}
        </span>
        <span v-if="entry.favoriteSource" class="fav-origin" :data-origin="entry.favoriteSource"
          :title="t(`fav.source.${entry.favoriteSource}`)">
          <i class="fav-icon" aria-hidden="true"></i>{{ t(`fav.source.${entry.favoriteSource}`) }}
        </span>
      </span>
      <span class="track-album">{{ entry.song.source === 'demo' ? t('app.demoTracks') : entry.song.album }}</span>
      <span class="track-date">{{ labels.date }}</span>
      <span class="track-duration">{{ entry.song.durationMs ? formatTime(entry.song.durationMs / 1000) : '' }}</span>
    </button>
    <button v-if="artistLink" type="button" class="sheet-artist" :title="entry.song.artist" @click="emit('artist')">{{ entry.song.artist }}</button>
    <button
      v-if="!selecting"
      type="button"
      class="icon-button row-favorite"
      :class="{ 'queue-extra': queue }"
      v-bind="labels.favorite"
      @click="emit('favorite')"
    ></button>
    <template v-if="!queue && !selecting">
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
        :aria-haspopup="(playlist || contextMenu) && desktop ? 'menu' : 'dialog'"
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
