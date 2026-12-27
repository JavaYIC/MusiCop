<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watchEffect } from 'vue';
import type { BarLine, BarSettings } from '../../shared/lyric-bar.js';
import BarSurface from './BarSurface.vue';

const props = defineProps<{
  settings: BarSettings;
  zh: boolean;
  timed?: boolean;
  accent: string;
  dark: boolean;
  cover?: { container: string; text: string };
  playerFont?: string;
}>();

const demo = computed<BarLine[]>(() => {
  const text = '把星光写进旋律里';
  const current: BarLine = {
    index: 1, active: true, text, translation: 'Write the stars into the melody',
    pronunciation: 'Bǎ xīng guāng xiě jìn xuán lǜ lǐ',
    words: props.timed === false ? undefined : Array.from(text, (letter, index) => ({
      text: letter, startTime: 600 + index * 650, duration: 650,
    })),
  };
  return props.settings.surroundingLines ? [
    { index: 0, active: false, text: '风吹过长长的街' }, current,
    { index: 2, active: false, text: '让歌声沿着夜色远行' },
  ] : [current];
});
const waiting = ref(false);
const box = ref<HTMLElement>();
const inView = ref(false);
const foreground = ref(!document.hidden);
const clock = ref(0);
const placement = { left: 'flex-start', top: 'flex-start', right: 'flex-end', bottom: 'flex-end' };
const align = (value: string) => placement[value as keyof typeof placement] ?? 'center';
let observer: IntersectionObserver | undefined;
function updateVisibility() { foreground.value = !document.hidden; }
onMounted(() => {
  observer = new IntersectionObserver(([entry]) => {
    inView.value = entry.isIntersecting && entry.intersectionRatio > 0;
  });
  observer.observe(box.value!);
  document.addEventListener('visibilitychange', updateVisibility);
});
onUnmounted(() => {
  observer?.disconnect();
  document.removeEventListener('visibilitychange', updateVisibility);
});

watchEffect(cleanup => {
  if (!inView.value || !foreground.value || waiting.value || !props.settings.wordAnimation || props.timed === false) return;
  const origin = performance.now();
  let frame: number;
  const tick = (time: number) => {
    clock.value = Math.max(0, time - origin) % 7000;
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  cleanup(() => cancelAnimationFrame(frame));
});
</script>

<template>
  <section>
    <div class="bar-tools">
      <span class="appearance-hint">
        {{ timed === false ? (zh ? '逐字歌词已关闭，按行预览' : 'Word timing is off. Previewing whole lines.')
          : (zh ? '实时预览 · 示例歌词' : 'Live preview · Sample lyrics') }}
      </span>
      <button class="appearance-action" type="button" id="lyric-bar-preview-toggle"
        :aria-pressed="waiting" @click="waiting = !waiting">
        {{ waiting ? (zh ? '预览歌词' : 'Preview lyrics') : (zh ? '预览等待状态' : 'Preview waiting') }}
      </button>
    </div>
    <div ref="box" class="bar-demo" data-testid="lyric-bar-preview" aria-hidden="true"
      :class="{ 'bar-demo-dark': dark, 'bar-demo-attached': settings.attached }"
      :style="{ justifyContent: align(settings.positionX), alignItems: align(settings.positionY) }">
      <BarSurface :settings="settings" :lines="waiting ? [] : demo" :time-ms="clock"
        :playing="inView && foreground" :waiting="waiting" :dark="dark" :accent="accent"
        :cover="cover" :player-font="playerFont" placeholder="" />
    </div>
  </section>
</template>
