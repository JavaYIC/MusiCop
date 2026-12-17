<script setup lang="ts">
import type { Playlist } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import CoverArt from './CoverArt.vue';

defineProps<{ playlists: readonly Playlist[]; language: string }>();
const emit = defineEmits<{ select: [playlist: Playlist] }>();

function label(playlist: Playlist): string {
  return playlist.source === 'demo' && playlist.id === 'offline' ? t('app.demoTracks') : playlist.name;
}
</script>

<template>
  <button
    v-for="playlist in playlists"
    :key="playlist.source + ':' + playlist.id"
    type="button"
    class="playlist-select"
    :title="label(playlist)"
    @click="emit('select', playlist)"
  >
    <CoverArt class="playlist-art" :url="playlist.source === 'demo' ? './demo-morning.webp' : playlist.cover" />
    <span class="track-text">
      <span class="track-title">{{ label(playlist) }}</span>
      <span class="track-subtitle">{{ t(playlist.trackCount === 1 ? 'app.oneTrack' : 'app.trackCount', { count: playlist.trackCount }) }}</span>
    </span>
    <span class="playlist-arrow" aria-hidden="true"></span>
  </button>
</template>
