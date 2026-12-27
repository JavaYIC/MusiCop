<script setup lang="ts">
import type { MaterialPalette } from '../../shared/material-presets.js';
defineProps<{ id: string; label: string; colors: MaterialPalette; split?: MaterialPalette; selected: boolean }>();
function style(palette: MaterialPalette) {
  return {
    '--tile-bg': palette.background, '--tile-surface': palette.surface,
    '--tile-primary': palette.primary, '--tile-label': palette.secondary,
  };
}
</script>

<template>
  <button class="my-tile" type="button" :aria-pressed="selected" :data-scheme="id">
    <span class="my-preview" aria-hidden="true">
      <span v-for="(p, index) in split ? [colors, split] : [colors]" :key="index" class="my-mini" :style="style(p)">
        <span class="my-mini-side"></span>
        <span class="my-mini-main">
          <span class="my-mini-feature"><i v-for="n in 3" :key="n"></i></span>
          <span class="my-mini-list"><i v-for="n in 10" :key="n"></i></span>
        </span>
        <span class="my-mini-bottom"><i></i></span>
      </span>
    </span>
    <span class="my-tile-label">{{ label }}</span>
  </button>
</template>
