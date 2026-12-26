<script setup lang="ts">
import { computed, ref } from 'vue';
import { fontNames } from '../../shared/refined.js';
import type { StageLink } from '../../shared/now-playing.js';

const props = defineProps<{ zh: boolean; family: string }>();
const emit = defineEmits<{ change: [value: string]; open: [kind: StageLink] }>();
const presets = [
  ['MISans', 'MiSans Medium, MiSans', 'misans'],
  ['思源黑体', 'Source Han Sans SC VF, Source Han Sans CN, Noto Sans, 思源黑体, Source Han Sans VF, Source Han Sans', 'sans'],
  ['思源宋体', 'Source Han Serif SC VF, Source Han Serif CN, Noto Serif, 思源宋体, Source Han Serif VF, Source Han Serif', 'serif'],
  ['苹方', 'PingFang SC, 苹方 常规', ''],
  ['微软雅黑', 'Microsoft YaHei UI, Microsoft YaHei', ''],
  ['微软正黑', 'Microsoft JhengHei UI, Microsoft JhengHei', ''],
] as const;
const suggestions = Array.from(new Set([...presets.flatMap(p => fontNames(p[1])),
  'Arial', 'Calibri', 'Helvetica Neue', 'Georgia', 'SimHei', 'SimSun', 'KaiTi', 'Segoe UI', 'system-ui']));
const list = computed(() => fontNames(props.family));
const input = ref('');
const error = ref(false);

function add() {
  if (!input.value.trim()) return;
  const added = fontNames(input.value);
  error.value = !added.length || new Set([...list.value, ...added]).size > 12;
  if (error.value) return;
  emit('change', [...list.value, ...added].join(', '));
  input.value = '';
}
function key(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault();
    add();
  } else if (event.key === 'Backspace' && !input.value) emit('change', list.value.slice(0, -1).join(', '));
}
</script>

<template>
  <div class="rnp-font-editor">
    <label for="rnp-font-family">{{ zh ? '选择字体' : 'Choose fonts' }}</label>
    <div class="rnp-font-input">
      <button v-for="name in list" :key="name" type="button" :title="zh ? '移除 ' + name : 'Remove ' + name"
        @click="emit('change', list.filter(n => n !== name).join(', '))">{{ name }} ×</button>
      <input id="rnp-font-family" v-model="input" list="rnp-font-list" maxlength="1024" autocomplete="off"
        :aria-invalid="error" :placeholder="zh ? '输入名称后回车' : 'Type and press Enter'" @keydown="key" @change="add">
      <datalist id="rnp-font-list"><option v-for="name in suggestions" :key="name" :value="name" /></datalist>
    </div>
    <p v-if="error" role="alert">{{ zh ? '请输入有效字体名，最多 12 项。' : 'Enter up to 12 valid font names.' }}</p>
    <p>{{ zh ? '某些字体可能不在列表中，需要手动输入' : 'Type the name if a font is missing from the list.' }}</p>
    <p>{{ zh ? '如果顺序在前的字体缺少某些字符，则会使用顺序在后的字体，依次顺延' : 'Missing characters use the next font in the list.' }}</p>
    <div class="rnp-font-heading">{{ zh ? '字体预设' : 'Font presets' }}</div>
    <div v-for="[title, family, link] in presets" :key="title" class="rnp-font-preset">
      <span>{{ title }}</span>
      <button v-if="link" type="button" :title="zh ? '前往字体发布页' : 'Visit publisher'"
        :aria-label="(zh ? '字体发布页 ' : 'Publisher page for ') + title" @click="emit('open', link)">↗</button>
      <button type="button" :aria-pressed="family === props.family" :aria-label="(zh ? '应用 ' : 'Apply ') + title"
        @click="emit('change', family)">{{ zh ? '应用' : 'Apply' }}</button>
    </div>
  </div>
</template>
