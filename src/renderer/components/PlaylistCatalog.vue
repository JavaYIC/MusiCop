<script setup lang="ts">
import type { Playlist } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import { vPlaylistPreview } from '../playlist-hover.js';
import { playlistCover, playlistName } from '../playlist-info.js';
import CoverArt from './CoverArt.vue';

defineProps<{ playlists: readonly Playlist[]; language: string }>();
const emit = defineEmits<{ select: [playlist: Playlist] }>();
</script>

<template>
  <button
    v-for="playlist in playlists"
    :key="playlist.source + ':' + playlist.id"
    type="button"
    class="playlist-select"
    v-playlist-preview="playlist"
    @click="emit('select', playlist)"
  >
    <CoverArt class="playlist-art" :url="playlistCover(playlist)" />
    <span class="track-text">
      <span class="track-title">{{ playlistName(playlist) }}</span>
      <span class="track-subtitle">{{ t(playlist.trackCount === 1 ? 'app.oneTrack' : 'app.trackCount', { count: playlist.trackCount }) }}</span>
    </span>
    <span class="playlist-arrow" aria-hidden="true"></span>
  </button>
</template>
