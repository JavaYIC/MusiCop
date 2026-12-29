<script setup lang="ts">
import { computed } from 'vue';
import { paletteAddress, type PaletteCommand } from '../../shared/palette.js';
import type { PaletteView } from '../palette/controller.js';
import { copyText } from '../clipboard.js';
import { t } from '../i18n.js';

const props = defineProps<{ view: PaletteView; language: string }>();
const emit = defineEmits<{ command: [action: PaletteCommand]; notice: [message: string] }>();
const enabled = computed(() => props.view.status !== 'off');
const retryable = computed(() => ['occupied', 'unavailable'].includes(props.view.status));
const swatches = computed(() => {
  const values = props.view.colors.map(({ weight }) => weight * 1000);
  const units = values.map(Math.floor);
  const remaining = 1000 - units.reduce((sum, value) => sum + value, 0);
  const order = values.map((value, index) => ({ index, tail: value - units[index] }));
  for (const { index } of order.sort((a, b) => b.tail - a.tail).slice(0, remaining)) units[index]++;
  return props.view.colors.map(({ hex }, i) => ({ hex, percent: units[i] / 10 + '%' }));
});
async function copyAddress() {
  emit('notice', t(await copyText(paletteAddress) ? 'palette.copied' : 'palette.copyFailed'));
}
</script>

<template>
  <section aria-labelledby="palette-heading">
    <h2 class="plugin-heading" id="palette-heading">{{ t('palette.section') }}</h2>
    <div class="plugin-row palette-row" data-plugin-id="cover-palette-bridge" :data-state="view.status">
      <div class="share-content">
        <strong id="palette-label">{{ t('palette.title') }}</strong>
        <p class="plugin-details" id="palette-help">{{ t('palette.help') }}</p>
        <p v-if="view.failed" role="alert" class="plugin-details">{{ t('palette.failed') }}</p>
        <template v-if="enabled">
          <div class="share-endpoint">
            <span id="palette-status" role="status">{{ t(`palette.${view.status}`) }}</span>
            <code id="palette-address">{{ paletteAddress }}</code>
            <button type="button" id="palette-copy" class="secondary-button" @click="copyAddress">{{ t('palette.copy') }}</button>
            <button v-if="retryable" type="button" id="palette-retry" class="secondary-button" :disabled="view.busy"
              @click="emit('command', 'retry')">{{ t('palette.retry') }}</button>
          </div>
          <ul v-if="swatches.length" id="palette-swatches" class="swatches">
            <li v-for="item of swatches" :key="item.hex">
              <span aria-hidden="true" :style="{ backgroundColor: item.hex }" />
              <code>{{ item.hex }}</code>
              <small>{{ item.percent }}</small>
            </li>
          </ul>
          <p v-else class="plugin-details">{{ t(view.loading ? 'palette.loading' : 'palette.empty') }}</p>
        </template>
      </div>
      <button type="button" id="palette-toggle" class="lyric-switch" role="switch" :disabled="view.busy"
        aria-labelledby="palette-label" aria-describedby="palette-help" :aria-checked="enabled"
        @click="emit('command', enabled ? 'disable' : 'enable')" />
    </div>
  </section>
</template>

<style scoped>
.palette-row { align-items: flex-start; }
.palette-row .lyric-switch { margin-top: 6px; }
.share-content { min-width: 0; }
.share-endpoint { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; margin: 12px 0; font-size: 12px; }
.share-endpoint code { user-select: text; overflow-wrap: anywhere; color: var(--muted); }
[data-state="listening"] #palette-status { color: var(--accent); font-weight: 650; }
.share-endpoint .secondary-button { font-size: 12px; padding: 5px 10px; min-height: 28px; }
.swatches { display: flex; flex-wrap: wrap; gap: 12px 20px; list-style: none; padding: 0; margin: 12px 0 3px; }
.swatches li { display: grid; grid-template-columns: 28px auto; align-items: center; column-gap: 8px; }
.swatches span { grid-row: span 2; width: 28px; height: 28px; border-radius: 9px; box-shadow: inset 0 0 0 1px var(--line); }
.swatches code { font-size: 12px; user-select: text; }
.swatches small { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--muted); }
</style>
