<script setup lang="ts">
import { computed } from 'vue';
import type { StageLink } from '../../shared/now-playing.js';
import { type StageSettings, type StageValue, type StageKey, fields } from '../../shared/refined.js';
import FontChooser from './FontChooser.vue';

const props = defineProps<{ field: typeof fields[number]; settings: Readonly<StageSettings>; zh: boolean }>();
const emit = defineEmits<{ change: [key: StageKey, value: StageValue]; open: [kind: StageLink] }>();

const notes: Partial<Record<StageKey, [string, string]>> = {
  'enable-progressbar-preview': ['鼠标悬停在进度条上时显示对应歌词', 'Hover over the progress bar to preview the lyric.'],
  'album-size': ['可能带来更慢的加载速度', 'Higher resolutions can be slower to load.'],
  'static-fluid': ['减少流体背景的性能开销', 'Reduce resource use by freezing the fluid background.'],
  'lyric-glow': ['在句末长音单词播放时显示发光动画', 'Glow on sustained notes at the end of a phrase.'],
  'partial-bg': ['该选项为旧版本遗留选项，不保证兼容性。后续将不会维护。', 'Legacy inset background. Compatibility may vary.'],
  'fluid-max-framerate': ['仅在动态流体开启时生效', 'Only affects animated fluid backgrounds.'],
  'fluid-blur': ['仅在流体开启时生效', 'Only affects fluid backgrounds.'],
  'hide-entire-bottombar-when-idle': ['鼠标不动时隐藏整个底栏，仅在 "不自动隐藏底栏" 关闭时生效', 'Only takes effect when Keep controls visible is off.'],
  'presentation-mode': ['隐藏一切多余元素', 'Hide extra controls until you leave the player.'],
};
const marks: Partial<Record<StageKey, string[]>> = {
  'album-size': ['200', '400', '600', '800'],
  'fluid-max-framerate': ['5', '10', '30', '60', '∞'],
  'fluid-blur': ['32', '64', '128'],
};
const id = computed(() => 'rnp-' + props.field.key);
const label = computed(() => props.zh ? props.field.label : props.field.en);
const value = computed(() => props.settings[props.field.key]);
const note = computed(() => notes[props.field.key]?.[props.zh ? 0 : 1]);
const offset = computed(() => props.field.key === 'lyric-offset');
const ratio = computed(() => {
  const field = props.field;
  return field.type === 'range' ? (Number(value.value) - field.min) / (field.max - field.min) * 100 + '%' : '0%';
});
const output = computed(() => {
  const k = props.field.key, n = Number(value.value);
  if (offset.value) return (n > 0 ? '+' : '') + n / 1000 + 's';
  if (marks[k] && k !== 'album-size') return marks[k]![n];
  if (k.includes('-size-em')) return n + 'em';
  if (k.startsWith('bg-dim') || k === 'bg-opacity') return n + '%';
  return String(n) + (['album-size', 'bg-blur', 'bg-blur-for-none-bg-mask', 'lyric-font-size'].includes(k) ? 'px' : '');
});
const tip = computed(() => Number(value.value) === 0 ? (props.zh ? '未设置' : 'Off') :
  Number(value.value) > 0 ? (props.zh ? '歌词提前' : 'Earlier') : (props.zh ? '歌词滞后' : 'Later'));
function change(next: StageValue) { emit('change', props.field.key, next); }
function input(event: Event) {
  const target = event.target as HTMLInputElement;
  change(target.type === 'checkbox' ? target.checked : target.valueAsNumber);
}
</script>

<template>
  <div :class="['rnp-field', 'rnp-' + field.type, { 'with-note': !!note }]" :data-setting="field.key">
    <label v-if="field.type === 'toggle'" class="rnp-toggle-row">
      <input :id="id" class="rnp-checkbox" type="checkbox" role="switch" :checked="!!value"
        :aria-describedby="note ? id + '-note' : undefined" @change="input">
      <span>{{ label }}</span>
    </label>
    <template v-else-if="field.type === 'select'">
      <div :id="id + '-label'" class="rnp-choice-label">{{ label }}</div>
      <div class="rnp-select-group" role="group" :aria-labelledby="id + '-label'">
        <button v-for="[key, cn, en] in field.options" :key="key" type="button" :value="key"
          :aria-pressed="key === value" @click="change(key)">{{ zh ? cn : en }}</button>
      </div>
    </template>
    <template v-else-if="field.type === 'range'">
      <div class="rnp-range-label">
        <label :for="id">{{ label }}</label>
        <button type="button" class="rnp-reset" :aria-label="(zh ? '重置' : 'Reset ') + label"
          :title="zh ? '恢复默认值' : 'Reset to default'" @click="change(field.initial)"></button>
        <output :for="id">{{ output }}</output>
      </div>
      <input :id="id" type="range" class="rnp-slider" :min="field.min" :max="field.max" :step="field.step"
        :value="Number(value)" :aria-valuetext="output" :style="{ '--rnp-fill': ratio }"
        :aria-describedby="note ? id + '-note' : undefined" @input="input" @dblclick="change(field.initial)">
      <div v-if="marks[field.key]" class="rnp-ticks" aria-hidden="true">
        <span v-for="tick in marks[field.key]" :key="tick">{{ tick }}</span>
      </div>
      <div v-if="offset" class="rnp-offset">
        <button type="button" :aria-label="zh ? '歌词滞后 0.1 秒' : 'Delay by 0.1 s'" :disabled="value === field.min"
          @click="change(Number(value) - 100)">-</button>
        <span>{{ tip }}</span>
        <button type="button" :aria-label="zh ? '歌词提前 0.1 秒' : 'Advance by 0.1 s'" :disabled="value === field.max"
          @click="change(Number(value) + 100)">+</button>
      </div>
    </template>
    <FontChooser v-else :zh="zh" :family="String(value)" @change="change" @open="emit('open', $event)" />
    <p v-if="note" :id="id + '-note'" class="rnp-note">{{ note }}</p>
  </div>
</template>
