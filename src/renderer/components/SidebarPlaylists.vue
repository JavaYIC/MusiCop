<script setup lang="ts">
const props = defineProps<{
  items: readonly { id: string; name: string }[];
  activeId?: string;
  kind: 'lists' | 'pinned';
}>();
const emit = defineEmits<{ select: [id: string]; move: [id: string, before: string] }>();

function dragType(): string { return 'text/musicop-' + props.kind; }

function drop(event: DragEvent, before: string): void {
  const moved = event.dataTransfer?.getData(dragType());
  if (!moved) return;
  event.preventDefault();
  emit('move', moved, before);
}
</script>

<template>
  <button
    v-for="item in items"
    :key="item.id"
    type="button"
    class="nav-button sidebar-list-button"
    :class="{ active: item.id === activeId }"
    :title="item.name"
    :aria-label="item.name"
    :aria-current="item.id === activeId ? 'page' : undefined"
    draggable="true"
    @click="emit('select', item.id)"
    @dragstart="$event.dataTransfer?.setData(dragType(), item.id)"
    @dragover="$event.dataTransfer?.types.includes(dragType()) && $event.preventDefault()"
    @drop="drop($event, item.id)"
  ><span class="nav-icon" aria-hidden="true">♫</span><span>{{ item.name }}</span></button>
</template>
