<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue';
import type { BarLine, BarSettings } from '../../shared/lyric-bar.js';
import { getLanguage } from '../i18n.js';
import { followGlyphs, timedGlyphs } from './motion.js';
import './surface.css';

const props = defineProps<{
  settings: BarSettings;
  lines: readonly BarLine[];
  timeMs: number;
  playing: boolean;
  waiting: boolean;
  placeholder: string;
  dark: boolean;
  accent: string;
  cover?: { container: string; text: string };
  playerFont?: string;
}>();

const panel = ref<HTMLElement>();
const ruler = ref<HTMLElement>();
const available = ref(0);
const rulerWidth = ref(0);
const stripWidth = ref(0);
const cfg = computed(() => props.settings);
const dots = computed(() => cfg.value.waitingDots && (props.waiting || !props.lines.length));
const current = computed(() => dots.value ? undefined : props.lines.find(line => line.active));
const source = computed(() => cfg.value.wordAnimation ? current.value?.words : undefined);
const glyphs = computed(() => timedGlyphs(source.value));
const fluid = computed(() => cfg.value.adaptiveWidth && !cfg.value.stretchToEdges);
const widest = computed(() => Math.max(rulerWidth.value, stripWidth.value));
const edgeFade = computed(() => cfg.value.fadeEdges && widest.value > available.value);
const follow = computed(() => stripWidth.value > available.value);
const translation = computed(() => {
  const line = current.value;
  return cfg.value.showTranslation && line?.translation !== line?.text ? line?.translation : '';
});
const reading = computed(() => cfg.value.showRomaji && current.value?.pronunciation);
const samples = computed(() => {
  if (dots.value) return '•••';
  if (!props.lines.length) return props.placeholder;
  return [...props.lines.map(line => line.text || '♪'), reading.value, translation.value]
    .filter(Boolean).join('\n');
});

function alpha(hex: string, opacity: number): string {
  const rgb = Number.parseInt(hex.slice(1), 16);
  return `rgb(${rgb >> 16} ${(rgb >> 8) & 255} ${rgb & 255} / ${opacity})`;
}

const surface = computed<CSSProperties>(() => {
  const s = cfg.value;
  const art = s.backgroundMode === 'cover' ? props.cover : undefined;
  const accent = /^#[a-f0-9]{6}$/i.test(props.accent) ? props.accent : '#22c55e';
  const paper = s.backgroundMode === 'custom' ? s.backgroundColor :
    art?.container ?? (props.dark ? '#1e2330' : '#f5f7fa');
  const ink = s.textMode === 'custom' ? s.textColor : s.textMode === 'accent' ? accent :
    art?.text ?? (props.dark ? '#f0f3f6' : '#28354c');
  const rim = s.borderMode === 'custom' ? s.borderColor : s.borderMode === 'text' ? ink : accent;
  const themeHighlight = props.dark && s.wordColor.toLowerCase() === '#22c55e';
  const autoWidth = Math.ceil(widest.value + 2 * (s.innerPadding + s.borderWidth) + 16);
  const outline = alpha(s.outlineColor, s.outlineOpacity);
  const w = s.outlineWidth;
  const radius = s.radius + 'px';
  return {
    width: s.stretchToEdges ? '100%' : (fluid.value ? Math.max(100, autoWidth) : s.fixedWidth) + 'px',
    padding: s.innerPadding + 'px',
    border: `${s.borderWidth}px solid ${alpha(rim, s.borderOpacity)}`,
    borderBottomWidth: (s.attached ? 0 : s.borderWidth) + 'px',
    borderRadius: s.attached ? `${radius} ${radius} 0 0` : radius,
    backgroundColor: alpha(paper, s.backgroundOpacity),
    backgroundClip: s.clipBackground ? 'padding-box' : 'border-box',
    backdropFilter: `blur(${s.blur}px)`,
    WebkitBackdropFilter: `blur(${s.blur}px)`,
    boxShadow: `${s.shadowX}px ${s.shadowY}px ${s.shadowBlur}px ${s.shadowSpread}px ${alpha(s.shadowColor, s.shadowOpacity)}`,
    fontSize: s.fontSize + 'px',
    fontFamily: (s.followPlayerFont ? props.playerFont : s.fontFamily.trim()) || 'inherit',
    textAlign: s.textAlign as CSSProperties['textAlign'],
    color: alpha(ink, s.textOpacity),
    '--mc-outline': s.outline && s.outlineMode === 'shadow'
      ? [w, -w].flatMap(x => [w, -w].map(y => `${x}px ${y}px ${outline}`)).join(',') : 'none',
    '--mc-stroke': s.outline && s.outlineMode === 'stroke' ? `${w}px ${outline}` : '0 transparent',
    '--mc-lift': -s.wordLift + 'px',
    '--mc-light': themeHighlight ? '1' : '1.15',
    '--mc-highlight': themeHighlight ? 'color-mix(in srgb, var(--my-primary, #ededed) 20%, #ededed)' : s.wordColor,
    '--mc-halo': s.wordGlow ? '0 0 12px color-mix(in srgb, var(--mc-highlight) 50%, transparent)' : 'none',
  };
});

let sizes: ResizeObserver;
let strip: HTMLElement | null = null;
let paint: ReturnType<typeof followGlyphs> | undefined;
function tick() { paint?.(props.timeMs, follow.value, available.value); }
function refresh() {
  if (!panel.value) return;
  if (strip) sizes.unobserve(strip);
  strip = panel.value.querySelector<HTMLElement>('.mc-bar-strip');
  stripWidth.value = 0;
  paint = undefined;
  if (!strip || !glyphs.value.length) return;
  sizes.observe(strip);
  paint = followGlyphs(strip, glyphs.value);
  tick();
}
onMounted(() => {
  sizes = new ResizeObserver(entries => {
    for (const entry of entries) {
      if (entry.target === panel.value) available.value = entry.contentRect.width;
      if (entry.target === ruler.value) rulerWidth.value = entry.contentRect.width;
      if (entry.target === strip) stripWidth.value = entry.contentRect.width;
    }
  });
  sizes.observe(panel.value!);
  sizes.observe(ruler.value!);
  refresh();
});
onBeforeUnmount(() => sizes.disconnect());
watch([glyphs, () => current.value?.index], refresh, { flush: 'post' });
watch([() => props.timeMs, follow, available, stripWidth], tick, { flush: 'post' });
</script>

<template>
  <div ref="panel" class="mc-bar-surface" :style="surface" :data-adaptive="fluid"
    :data-frosted="settings.frosted" :class="{ 'mc-bar-fade': edgeFade, 'is-paused': !playing }">
    <div v-if="dots" class="mc-bar-dots" role="status" :aria-label="getLanguage() === 'en' ? 'Waiting for lyrics' : '等待歌词'">
      <i v-for="i in 3" :key="i"></i>
    </div>
    <div v-else-if="!lines.length" class="mc-bar-original mc-bar-placeholder">{{ placeholder }}</div>
    <template v-else>
      <div v-for="line in lines" :key="line.index" class="mc-bar-line" :class="{ 'is-current': line.active }">
        <div v-if="line.active && glyphs.length" class="mc-bar-original mc-bar-timed"
          :class="{ 'mc-bar-pan': follow }" :aria-label="line.text">
          <span v-memo="[glyphs, line.index]" class="mc-bar-strip"><span v-for="(g, i) in glyphs" :key="i"
            class="mc-bar-char" :data-glyph="g.text"><span>{{ g.text }}</span></span></span>
        </div>
        <div v-else class="mc-bar-original">{{ line.text || '♪' }}</div>
        <div v-if="line.active && reading" class="mc-bar-pronunciation">{{ reading }}</div>
        <div v-if="line.active && translation" class="mc-bar-translation">{{ translation }}</div>
      </div>
    </template>
    <span ref="ruler" class="mc-bar-ruler" aria-hidden="true" :data-text="samples"></span>
  </div>
</template>
