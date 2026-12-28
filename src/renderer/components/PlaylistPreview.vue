<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import type { LocalPlaylist, Playlist } from '../../shared/contracts.js';
import { getLanguage, t } from '../i18n.js';
import { playCountLabel, playlistCover, playlistName } from '../playlist-info.js';

const { anchor, item } = defineProps<{ anchor: HTMLElement; item: LocalPlaylist | Playlist }>();
const name = playlistName(item);
const cover = playlistCover(item);
const tracks = 'entries' in item ? item.entries.length : item.trackCount;
const count = t(tracks === 1 ? 'app.oneTrack' : 'app.trackCount', { count: tracks });
const creator = 'creator' in item ? item.creator : undefined;
const plays = 'playCount' in item ? playCountLabel(item.playCount, getLanguage())?.full : undefined;
const panel = ref<HTMLElement>();
const failed = ref(false);
const loaded = ref(false);
const started = performance.now();
let timer: number;

function reveal() {
  const delay = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500;
  timer = window.setTimeout(() => { loaded.value = true; }, Math.max(0, delay - (performance.now() - started)));
}
onUnmounted(() => window.clearTimeout(timer));

onMounted(() => {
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
});
</script>

<template>
  <div id="playlist-preview" ref="panel" class="playlist-preview" role="tooltip">
    <div class="preview-stage" aria-hidden="true">
      <span v-if="!loaded" class="preview-mark">{{ Array.from(name)[0] || '♪' }}</span>
      <template v-if="cover && !failed">
        <img v-if="loaded" class="preview-blur" :src="cover" alt="" referrerpolicy="no-referrer" />
        <img class="preview-image" :class="{ loaded }" :src="cover" alt="" decoding="async"
          referrerpolicy="no-referrer" @load="reveal" @error="failed = true" />
      </template>
    </div>
    <div class="preview-caption">
      <strong class="preview-name">{{ name }}</strong>
      <span class="preview-count">{{ count }}</span>
      <small v-if="creator || plays">
        <span v-if="creator">{{ creator }}</span>
        <span v-if="plays">{{ plays }}</span>
      </small>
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
  width: min(320px, 100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: hidden;
  border: 1px solid var(--appearance-border);
  border-radius: 12px;
  color: var(--text);
  background: var(--surface);
  box-shadow: 0 20px 50px #0003, 0 3px 10px #0001;
}
.preview-stage {
  position: relative;
  display: grid;
  place-items: center;
  isolation: isolate;
  overflow: hidden;
  aspect-ratio: 16 / 10;
  max-height: calc(100vh - 108px);
  background: linear-gradient(145deg, var(--wash), var(--surface-hover));
}
.preview-mark, .preview-image {
  width: 32px;
  height: 32px;
  border-radius: 7px;
  background: var(--surface);
}
.preview-mark { display: grid; place-items: center; font-size: 19px; font-weight: 600; color: var(--accent); }
.preview-image { position: absolute; background: none; }
.preview-image.loaded { height: 100%; width: 100%; object-fit: contain; border-radius: 0; }
.preview-blur { position: absolute; inset: 0; z-index: -1; filter: blur(22px) brightness(.78); transform: scale(1.3); }
.preview-caption {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 3px 12px;
  padding: 8px 12px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.preview-name {
  color: var(--text);
  font-weight: 600;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.preview-caption small { grid-column: 1 / -1; display: flex; gap: 12px; font-size: inherit; white-space: nowrap; }
.preview-caption small span:first-child { text-overflow: ellipsis; overflow: hidden; }
.preview-caption small span + span { margin-left: auto; }
@media (prefers-reduced-motion: no-preference) {
  .hover-highlight {
    transition: transform .4s cubic-bezier(.22, 1.2, .36, 1), width .4s ease, height .4s ease, opacity .2s ease;
  }
  .playlist-preview { animation: playlist-appear .16s ease-out; }
  .preview-image.loaded, .preview-blur { animation: playlist-reveal .25s ease; }
}
@keyframes playlist-appear { from { opacity: 0; transform: translateY(5px); } }
@keyframes playlist-reveal { from { opacity: 0; } }
</style>
