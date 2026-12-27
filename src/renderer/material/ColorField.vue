<script setup lang="ts">
const props = defineProps<{ id: string; label: string; color: string }>();
const emit = defineEmits<{ change: [value: string] }>();
function hexInput(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const hex = input.value.trim().replace(/^#/, '').toLowerCase();
  if (/^[a-f0-9]{6}$/.test(hex)) emit('change', '#' + hex);
  input.value = /^[a-f0-9]{6}$/.test(hex) ? '#' + hex : props.color;
}
function channel(index: number): number {
  return parseInt(props.color.slice(1 + 2 * index, 3 + 2 * index), 16);
}
function rgbInput(index: number, event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const value = input.valueAsNumber;
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    input.value = String(channel(index));
    return;
  }
  const start = 1 + index * 2;
  emit('change', props.color.slice(0, start) + value.toString(16).padStart(2, '0') + props.color.slice(start + 2));
}
</script>

<template>
  <div class="my-color-row">
    <label :for="'my-' + id + '-color'">{{ label }}</label>
    <div class="my-color-fields">
      <input type="color" :id="'my-' + id + '-color'" :value="color"
        @change="emit('change', ($event.target as HTMLInputElement).value)" />
      <input type="text" :id="'my-' + id + '-hex'" class="my-hex" :value="color" :aria-label="label + ' HEX'"
        :spellcheck="false" maxlength="7" @change="hexInput" @keydown.enter.prevent="hexInput" />
      <label v-for="(name, i) in ['R', 'G', 'B']" :key="name">
        {{ name }}<input type="number" min="0" max="255" :aria-label="label + ' ' + name" :value="channel(i)"
          @change="rgbInput(i, $event)" @keydown.enter.prevent="rgbInput(i, $event)" />
      </label>
    </div>
  </div>
</template>
