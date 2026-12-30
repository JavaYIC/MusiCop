<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../i18n.js';

const props = defineProps<{ prefix: string; identity: string }>();
const open = ref(false);
const panel = ref<HTMLDivElement>();
const toggle = ref<HTMLButtonElement>();

function items(): HTMLButtonElement[] {
  return [...panel.value!.querySelectorAll<HTMLButtonElement>('button:not([disabled])')].filter(el => el.getClientRects().length);
}

function place() {
  if (!open.value || !toggle.value || !panel.value) return;
  const box = toggle.value.getBoundingClientRect();
  if (!box.width || box.bottom < 0 || box.top > innerHeight) return close();
  const surface = panel.value;
  const below = innerHeight - box.bottom - 14;
  const above = box.top - 14;
  const down = below >= surface.scrollHeight || below >= above;
  surface.style.maxHeight = Math.max(0, down ? below : above) + 'px';
  surface.style.left = Math.max(8, Math.min(innerWidth - surface.offsetWidth - 8, box.left - 6)) + 'px';
  surface.style.top = (down ? box.bottom + 4 : box.top - surface.offsetHeight - 4) + 'px';
}

function outside(event: Event) {
  if (event.target instanceof Node && !panel.value?.contains(event.target) && !toggle.value?.contains(event.target)) close();
}
function close(focus = false) {
  open.value = false;
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('focusin', outside, true);
  document.removeEventListener('scroll', place, true);
  window.removeEventListener('resize', place);
  if (focus) toggle.value?.focus({ preventScroll: true });
}
async function show() {
  if (open.value) return close(true);
  open.value = true;
  await nextTick();
  if (!open.value) return;
  place();
  if (!open.value) return;
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  document.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  items()[0]?.focus({ preventScroll: true });
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = items();
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index + (event.key === 'ArrowUp' ? -1 : 1);
  event.preventDefault();
  buttons[(next + buttons.length) % buttons.length]?.focus();
}
function act(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) close(true);
}
watch(() => props.identity, () => close());
onBeforeUnmount(() => close());
</script>

<template>
  <button :id="prefix + '-more-actions'" ref="toggle" type="button" class="sheet-tool sheet-more"
    :aria-label="t('list.more')" :title="t('list.more')" :aria-expanded="open" :aria-controls="prefix + '-options'"
    @click="show" @keydown.down.prevent="!open && show()" @keydown.esc="close()">
    <svg aria-hidden="true" width="26" height="26" viewBox="0 0 26 26" fill="currentColor">
      <circle v-for="n in [5,13,21]" :key="n" :cx="n" cy="13" r="2.35" />
    </svg>
  </button>
  <Teleport to="body">
    <div v-show="open" :id="prefix + '-options'" ref="panel" class="sheet-menu" role="region"
      :aria-label="t('list.more')" @keydown="keydown" @click.capture="act">
      <slot />
    </div>
  </Teleport>
</template>
