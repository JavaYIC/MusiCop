<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { playlistPreviewSize, type LocalPlaylist, type Playlist, type Song } from '../../shared/contracts.js';
import { getLanguage, t } from '../i18n.js';
import { trackCache } from '../playlist-cache.js';
import { playCountLabel, playlistCover, playlistName } from '../playlist-info.js';

const { anchor, item } = defineProps<{ anchor: HTMLElement; item: LocalPlaylist | Playlist }>();
const name = playlistName(item);
const cover = playlistCover(item);
const total = 'entries' in item ? item.entries.length : item.trackCount;
const count = t(total === 1 ? 'app.oneTrack' : 'app.trackCount', { count: total });
const creator = 'creator' in item ? item.creator : undefined;
const plays = 'playCount' in item ? playCountLabel(item.playCount, getLanguage())?.full : undefined;
const panel = ref<HTMLElement>();
const coverFailed = ref(false);
const songs = shallowRef<Song[] | undefined>('entries' in item
  ? item.entries.slice(0, playlistPreviewSize).map(entry => entry.song)
  : undefined);
const unavailable = ref(false);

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
  <div id="playlist-preview" ref="panel" class="playlist-preview" role="tooltip">
    <div class="preview-caption">
      <img v-if="cover && !coverFailed" class="preview-image" :src="cover" alt="" decoding="async"
        referrerpolicy="no-referrer" @error="coverFailed = true" />
      <span v-else class="preview-mark" aria-hidden="true">{{ Array.from(name)[0] || '♪' }}</span>
      <div class="preview-info">
        <strong class="preview-name">{{ name }}</strong>
        <small v-if="creator || plays">
          <span v-if="creator">{{ creator }}</span>
          <span v-if="plays">{{ plays }}</span>
        </small>
      </div>
      <span v-if="total || 'entries' in item || songs?.length === 0" class="preview-count">{{ count }}</span>
    </div>
    <div class="preview-body" aria-live="polite">
      <ol v-if="songs?.length" class="preview-tracks">
        <li v-for="(song, index) in songs" :key="index" class="preview-track">
          <span class="preview-index" aria-hidden="true">{{ String(index + 1).padStart(2, '0') }}</span>
          <bdi class="preview-title">{{ song.title }}</bdi>
          <bdi class="preview-artist">{{ song.artist }}</bdi>
        </li>
      </ol>
      <p v-else-if="unavailable || (songs && total)" class="preview-message">{{ t('app.playlistFailed') }}</p>
      <p v-else-if="songs" class="preview-message">{{ t('app.playlistEmpty') }}</p>
      <p v-else class="preview-message preview-loading" :style="{ '--rows': Math.min(total || playlistPreviewSize, playlistPreviewSize) }">
        {{ t('app.tracksLoading') }}
      </p>
    </div>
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
  position: fixed;
  z-index: 40;
  pointer-events: none;
  --row: clamp(26px, 8vh, 36px);
  width: min(360px, 100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: hidden;
  border: 1px solid var(--appearance-border);
  border-radius: 12px;
  color: var(--text);
  background: var(--surface);
  box-shadow: 0 20px 50px #0003, 0 3px 10px #0001;
}
.preview-caption {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 13px 15px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(108deg, var(--wash), var(--surface));
  font-size: 12px;
  color: var(--muted);
}
.preview-mark, .preview-image {
  width: 42px;
  height: 42px;
  flex: none;
  border-radius: 8px;
}
.preview-mark { display: grid; place-items: center; background: var(--surface); font-size: 19px; color: var(--accent); }
.preview-info { min-width: 0; flex: 1; }
.preview-name, .preview-info small span, .preview-title, .preview-artist {
  display: block;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preview-name { font-weight: 600; font-size: 14px; color: var(--text); }
.preview-info small { display: flex; gap: 10px; font-size: inherit; margin-top: 2px; }
.preview-info small span + span { flex-shrink: 0; }
.preview-count { font-variant-numeric: tabular-nums; }
.preview-body { padding: 6px 15px; }
.preview-tracks { list-style: none; padding: 0; margin: 0; }
.preview-track {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) fit-content(40%);
  gap: 10px;
  align-items: center;
  height: var(--row);
}
.preview-index { color: var(--accent); font: 550 11px/1.2 "Segoe UI", sans-serif; font-variant-numeric: tabular-nums; }
.preview-title { font-size: 13px; font-weight: 500; }
.preview-artist { font-size: 12px; color: var(--muted); text-align: end; }
.preview-message { display: grid; place-items: center; height: calc(var(--row) * 2); color: var(--muted); font-size: 13px; }
.preview-loading { height: calc(var(--row) * var(--rows)); }
@media (prefers-reduced-motion: no-preference) {
  .hover-highlight {
    transition: transform .4s cubic-bezier(.22, 1.2, .36, 1), width .4s ease, height .4s ease, opacity .2s ease;
  }
  .playlist-preview { animation: playlist-appear .16s ease-out; }
}
@keyframes playlist-appear { from { opacity: 0; transform: translateY(5px); } }
</style>
