<script setup lang="ts">
import { nextTick } from 'vue';
import type { LocalPlaylist, Playlist } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import { vPlaylistPreview } from '../playlist-hover.js';
type SidebarPlaylist = LocalPlaylist | Playlist;

const props = defineProps<{
  items: readonly SidebarPlaylist[];
  activeId?: string;
  kind: 'lists' | 'pinned';
}>();
const emit = defineEmits<{ select: [id: string]; move: [id: string, before: string] }>();

function trackCount(item: SidebarPlaylist): number {
  return 'entries' in item ? item.entries.length : item.trackCount;
}

function description(count: number): string {
  return t(count === 1 ? 'app.oneTrack' : 'app.trackCount', { count }) + ' · ' + t('app.reorderPlaylist');
}

function dragType(): string { return 'text/musicop-' + props.kind; }

function drop(event: DragEvent, index: number): void {
  const moved = event.dataTransfer?.getData(dragType());
  if (!moved) return;
  event.preventDefault();
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  emit('move', moved, props.items[index + Number(after)]?.id ?? '');
}

function reorder(event: KeyboardEvent, index: number): void {
  if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const step = event.key === 'ArrowUp' ? -1 : 1;
  if (!props.items[index + step]) return;
  const button = event.currentTarget as HTMLButtonElement;
  emit('move', props.items[index].id, props.items[step > 0 ? index + 2 : index - 1]?.id ?? '');
  // Re-inserting a keyed button can move keyboard focus back to the document.
  void nextTick(() => {
    if (document.activeElement === document.body && button.isConnected) button.focus({ preventScroll: true });
    if (document.activeElement === button) button.scrollIntoView({ block: 'nearest' });
  });
}
</script>

<template>
  <button
    v-for="(item, index) in items"
    :key="item.id"
    type="button"
    class="nav-button sidebar-list-button"
    :class="{ active: item.id === activeId }"
    v-playlist-preview="item"
    :data-count="trackCount(item)"
    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
    :aria-description="description(trackCount(item))"
    @keydown="reorder($event, index)"
    :aria-label="item.name"
    :aria-current="item.id === activeId ? 'page' : undefined"
    draggable="true"
    @click="emit('select', item.id)"
    @dragstart="$event.dataTransfer?.setData(dragType(), item.id)"
    @dragover="$event.dataTransfer?.types.includes(dragType()) && $event.preventDefault()"
    @drop="drop($event, index)"
  ><span class="nav-icon" aria-hidden="true"></span><span>{{ item.name }}</span></button>
</template>
