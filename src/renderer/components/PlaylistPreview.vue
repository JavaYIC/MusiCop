<script lang="ts">
import { shallowReactive } from 'vue';
import type { Song } from '../../shared/contracts.js';

// Reuse the tint for repeat hovers without keeping evicted playlist entries alive.
const albumColors = shallowReactive(new WeakMap<Song, string | undefined>());
</script>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { playlistPreviewSize, type LocalPlaylist, type Playlist } from '../../shared/contracts.js';
import { coverFor } from '../dom.js';
import { t } from '../i18n.js';
import { sampleMaterialCover } from '../material/colors.js';
import { trackCache } from '../playlist-cache.js';
import CoverArt from './CoverArt.vue';

const { anchor, item } = defineProps<{ anchor: HTMLElement; item: LocalPlaylist | Playlist }>();
const total = 'entries' in item ? item.entries.length : item.trackCount;
const panel = ref<HTMLElement>();
const songs = shallowRef<Song[] | undefined>('entries' in item
  ? item.entries.slice(0, playlistPreviewSize).map(entry => entry.song)
  : undefined);
const unavailable = ref(false);

function sampleAlbum(image: HTMLImageElement) {
  const first = songs.value?.[0];
  if (!first || albumColors.has(first) || !panel.value?.contains(image)) return;
  albumColors.set(first, sampleMaterialCover(image, { themeFallback: true }));
}

async function loadPreview() {
  if ('entries' in item) return;
  const { source, id } = item;
  try {
    const result = await trackCache.preview(source + ':' + id, () => window.music.playlistTracks(source, id, 'preview'));
    if (panel.value) songs.value = result;
  } catch {
    if (panel.value) unavailable.value = true;
  }
}

function place() {
  const el = panel.value!;
  const rect = anchor.getBoundingClientRect();
  const gap = 8;
  // Keep the wider first row beside the card when the window is narrow.
  const sideSpace = Math.max(rect.left, innerWidth - rect.right) - gap * 2;
  el.style.maxWidth = Math.max(242, Math.floor(sideSpace)) + 'px';
  const maxX = innerWidth - el.offsetWidth - gap;
  const maxY = innerHeight - el.offsetHeight - gap;
  let x = rect.right + gap;
  let y = rect.top;
  if (x > maxX) {
    x = rect.left - gap - el.offsetWidth;
    if (x < gap) {
      x = rect.left;
      y = rect.bottom + gap <= maxY ? rect.bottom + gap : rect.top - gap - el.offsetHeight;
    }
  }
  el.style.left = Math.max(gap, Math.min(x, maxX)) + 'px';
  el.style.top = Math.max(gap, Math.min(y, maxY)) + 'px';
}

// The row count can change when a remote playlist finishes loading.
const resize = new ResizeObserver(place);
onMounted(() => {
  place();
  resize.observe(panel.value!);
  void loadPreview();
});
onUnmounted(() => resize.disconnect());
</script>

<template>
  <div id="playlist-preview" ref="panel" class="playlist-preview" role="tooltip" aria-live="polite">
    <ol v-if="songs?.length" class="preview-tracks" :style="{ '--album-color': albumColors.get(songs[0]) }">
      <li v-for="(song, index) in songs" :key="index" class="preview-track">
        <CoverArt v-if="index === 0" class="track-art preview-album" :url="coverFor(song)" :sample="sampleAlbum" />
        <span class="preview-index" aria-hidden="true">{{ String(index + 1).padStart(2, '0') }}</span>
        <span class="preview-song">
          <bdi class="preview-title">{{ song.title }}</bdi>
          <bdi class="preview-artist">{{ song.artist }}</bdi>
        </span>
      </li>
    </ol>
    <p v-else-if="unavailable || (songs && total)" class="preview-message">{{ t('app.playlistFailed') }}</p>
    <p v-else-if="songs" class="preview-message">{{ t('app.playlistEmpty') }}</p>
    <p v-else class="preview-message preview-loading" :style="{ '--rows': Math.min(total || playlistPreviewSize, playlistPreviewSize) }">
      {{ t('app.tracksLoading') }}
    </p>
  </div>
</template>

<style>
.coast-shelf, .playlist-list, .sidebar-playlists { position: relative; isolation: isolate; }
.hover-highlight {
  position: absolute;
  inset: 0 auto auto 0;
  pointer-events: none;
  z-index: -1;
  opacity: 0;
  border: 1px solid var(--appearance-border);
  border-radius: 12px;
  background: radial-gradient(220px circle at var(--mx, 50%) var(--my, 50%),
    color-mix(in srgb, var(--accent) 19%, var(--surface)),
    color-mix(in srgb, var(--accent) 4%, var(--surface)) 47%, var(--surface) 78%);
  box-shadow: 0 12px 30px -16px #0005;
}
.hover-highlight.shown { opacity: 1; }
.coast-shelf > .hover-highlight { border-radius: clamp(16px, 1.2cqi + 6px, 22px); }
.sidebar-playlists > .hover-highlight { border-radius: 999px; box-shadow: none; }
.playlist-list:has(.hover-highlight.shown) .playlist-select:hover,
.sidebar-playlists:has(.hover-highlight.shown) .sidebar-list-button:not(.active):hover { background: transparent; }

.playlist-preview {
  --row: 52px;
  --lead-row: 68px;
  position: fixed;
  z-index: 40;
  pointer-events: none;
  width: min(352px, 100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--line) 70%, transparent);
  border-radius: 17px;
  color: var(--text);
  background: var(--surface);
  box-shadow: 0 1px 6px #0917271d, 0 6px 22px #08152215, 0 13px 22px #14203124;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.preview-tracks { list-style: none; padding: 0; margin: 0; }
.preview-track {
  display: flex;
  gap: 11px;
  align-items: center;
  height: var(--row);
  margin-inline: 13px 16px;
}
.preview-track:nth-child(n + 3) { border-top: 1px solid color-mix(in srgb, var(--text) 9%, transparent); }
.preview-index { flex: none; font-size: 11px; font-weight: 550; color: var(--muted); }
.preview-song { display: grid; flex: 1; min-width: 0; gap: 1px; }
.preview-title, .preview-artist {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preview-title { font-size: 13.5px; font-weight: 580; }
.preview-artist { font-size: 12px; line-height: 16px; color: var(--muted); }
.preview-track:first-child {
  --lead-seed: var(--album-color, var(--appearance-accent, var(--accent)));
  --lead-ink: oklch(from var(--lead-seed) 84% min(c, 0.1) h);
  height: var(--lead-row);
  margin: 0;
  padding: 0 10px;
  gap: 12px;
  color: color-mix(in srgb, var(--lead-ink) 14%, white);
  background: linear-gradient(124deg,
    oklch(from var(--lead-seed) 31% min(c, 0.065) h),
    oklch(from var(--lead-seed) 21% min(c, 0.025) h) 83%);
}
.preview-track .preview-album {
  flex: none;
  width: 48px;
  height: 48px;
  border-radius: 8px;
  background: #ffffff14;
  color: var(--lead-ink);
}
.preview-album img { position: absolute; inset: 0; }
.preview-track:first-child .preview-song { gap: 3px; }
.preview-track:first-child .preview-title { font-size: 17px; font-weight: 620; }
.preview-track:first-child .preview-artist { color: color-mix(in srgb, var(--lead-ink) 30%, #bec0c6); }
.preview-track:first-child .preview-index {
  order: 1;
  color: var(--lead-ink);
  font: italic 500 30px/1 Georgia, serif;
  letter-spacing: -1px;
}
.preview-message { display: grid; place-items: center; height: calc(var(--row) * 2); padding-inline: 12px; color: var(--muted); font-size: 13px; }
.preview-loading { height: calc(var(--lead-row) + var(--row) * (var(--rows) - 1)); }
@media (min-width: 1100px) and (max-height: 805px) {
  .playlist-preview { --row: 50px; }
}
@media (min-width: 1100px) and (max-height: 775px) {
  .playlist-preview { --row: 48px; }
}
@media (prefers-reduced-motion: no-preference) {
  .hover-highlight {
    transition: transform .4s cubic-bezier(.22, 1.2, .36, 1), width .4s ease, height .4s ease, opacity .2s ease;
  }
  .playlist-preview { animation: playlist-appear .16s ease-out; }
}
@keyframes playlist-appear { from { opacity: 0; transform: translateY(5px); } }
</style>
