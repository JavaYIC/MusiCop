<script setup lang="ts">
import { t } from '../i18n.js';
const props = defineProps<{
  items: readonly { id: string; name: string }[];
  activeId?: string;
  kind: 'lists' | 'pinned';
}>();
const emit = defineEmits<{ select: [id: string]; move: [id: string, before: string] }>();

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
  emit('move', props.items[index].id, props.items[step > 0 ? index + 2 : index - 1]?.id ?? '');
}
</script>

<template>
  <button
    v-for="(item, index) in items"
    :key="item.id"
    type="button"
    class="nav-button sidebar-list-button"
    :class="{ active: item.id === activeId }"
    :title="item.name"
    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
    :aria-description="t('app.reorderPlaylist')"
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
