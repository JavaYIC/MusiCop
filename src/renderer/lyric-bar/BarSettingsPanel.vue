<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import {
  barLimits, defaultBar, layoutBar, normalizeBar, resetLook, switchLook, type BarSettings,
} from '../../shared/lyric-bar.js';
import BarSettingsPreview from './BarSettingsPreview.vue';
import './panel.css';

const props = defineProps<{ state: {
  settings: BarSettings;
  zh: boolean;
  dark: boolean;
  timed?: boolean;
  accent: string;
  cover?: { container: string; text: string };
  playerFont?: string;
} }>();
const emit = defineEmits<{ change: [value: BarSettings] }>();
const current = computed(() => props.state.settings);
const layout = computed(() => layoutBar(current.value));
const lang = (cn: string, en: string) => props.state.zh ? cn : en;
const confirmReset = ref(false);
const confirmation = ref<HTMLElement>();

type Key = Exclude<keyof BarSettings, 'alternateAppearance'>;
type Choice = [value: string, cn: string, en: string];
type Field = [key: Key, cn: string, en: string, control?: 'color' | 'font' | number | Choice[]];
type Category = { title: [string, string]; description: [string, string]; fields: Field[] };
const theme: Choice = ['auto', '跟随浅色 / 深色', 'Light / dark theme'];
const custom: Choice = ['custom', '自定义', 'Custom'];
const accent: Choice = ['accent', '歌曲主题色', 'Song accent'];
const center: Choice = ['center', '居中', 'Center'];
const sliders: [key: 'blur' | 'backgroundOpacity', cn: string, en: string, step: number][] = [
  ['blur', '背景模糊', 'Background blur', 1],
  ['backgroundOpacity', '背景不透明度', 'Background opacity', 0.01],
];
const categories: Category[] = [
  {
    title: ['背景配色与圆角', 'Background and corners'],
    description: ['选择封面配色后，没有封面的歌曲会沿用当前明暗主题。', 'When artwork is missing, cover colors fall back to the light or dark theme.'],
    fields: [
      ['backgroundMode', '背景配色', 'Background', [theme, ['cover', '跟随歌曲封面', 'From cover'], custom]],
      ['backgroundColor', '自定义背景颜色', 'Background color', 'color'],
      ['radius', '圆角（px）', 'Corner radius (px)', 1],
    ],
  },
  {
    title: ['显示与布局', 'Display and layout'],
    description: ['贴底居中时会锁定位置。关闭横向铺满和自适应后即可调整固定宽度。', 'Docking locks the position. Turn off full width and auto width to set a fixed width.'],
    fields: [
      ['dockCentered', '贴底居中', 'Dock at bottom center'],
      ['positionX', '水平位置', 'Horizontal position', [['left', '居左', 'Left'], center, ['right', '居右', 'Right']]],
      ['positionY', '垂直位置', 'Vertical position', [['top', '居上', 'Top'], center, ['bottom', '居下', 'Bottom']]],
      ['attached', '居下时贴合播放栏', 'Attach to player at bottom'],
      ['stretchToEdges', '横向铺满内容区', 'Full content width'],
      ['adaptiveWidth', '自适应歌词宽度', 'Fit width to lyrics'],
      ['fixedWidth', '固定宽度（px）', 'Fixed width (px)', 1],
      ['innerPadding', '内边距（px）', 'Padding (px)', 1],
      ['mouseThrough', '鼠标穿透', 'Allow clicks through'],
      ['surroundingLines', '三行歌词（显示前后句）', 'Show previous and next lines'],
      ['hideIfEmpty', '无歌词或纯音乐时隐藏', 'Hide for instrumentals or missing lyrics'],
      ['waitingDots', '等待歌词和间奏时显示动态圆点', 'Show animated dots during gaps'],
      ['textAlign', '歌词对齐', 'Text alignment', [['left', '左对齐', 'Left'], center, ['right', '右对齐', 'Right']]],
      ['showTranslation', '显示歌词翻译', 'Show translation'],
      ['showRomaji', '显示罗马音', 'Show romanization'],
      ['fadeEdges', '长歌词边缘渐隐', 'Fade edges of long lines'],
    ],
  },
  {
    title: ['歌词文字', 'Text and highlighting'],
    description: ['有逐字时间时可动态高亮，否则按行显示。不透明度取值为 0 到 1。', 'Timed words can be highlighted individually. Other lyrics display by line. Opacity ranges from 0 to 1.'],
    fields: [
      ['wordAnimation', '逐字歌词动态高亮', 'Animate timed words'],
      ['wordColor', '逐字高亮颜色', 'Highlight color', 'color'],
      ['wordLift', '唱到的字浮动幅度', 'Character lift (px)', 0.5],
      ['wordGlow', '逐字高亮发光', 'Highlight glow'],
      ['fontSize', '字号', 'Font size', 1],
      ['followPlayerFont', '跟随播放页字体', 'Use Now Playing font'],
      ['fontFamily', '自定义字体（留空跟随系统）', 'Font (blank for system)', 'font'],
      ['textMode', '文字配色', 'Text colors', [theme, accent, custom]],
      ['textColor', '自定义文字颜色', 'Text color', 'color'],
      ['textOpacity', '文字不透明度', 'Text opacity', 0.05],
      ['outline', '启用文字描边', 'Outline text'],
      ['outlineMode', '描边方式', 'Outline style', [['shadow', '阴影描边', 'Shadow'], ['stroke', '笔画描边', 'Stroke']]],
      ['outlineWidth', '描边宽度', 'Outline width', 0.1],
      ['outlineColor', '描边颜色', 'Outline color', 'color'],
      ['outlineOpacity', '描边不透明度', 'Outline opacity', 0.05],
    ],
  },
  {
    title: ['边框与阴影', 'Border and shadow'],
    description: ['将边框宽度或阴影不透明度设为 0 可关闭对应效果。不透明度取值为 0 到 1。', 'Set border width or shadow opacity to 0 to turn it off. Opacity ranges from 0 to 1.'],
    fields: [
      ['borderWidth', '边框宽度', 'Border width', 1],
      ['borderMode', '边框配色', 'Border colors', [custom, ['text', '跟随歌词文字', 'Match text'], accent]],
      ['borderColor', '自定义边框颜色', 'Border color', 'color'],
      ['borderOpacity', '边框不透明度', 'Border opacity', 0.05],
      ['clipBackground', '边框与背景分离', 'Exclude border from background'],
      ['shadowX', '阴影水平偏移', 'Horizontal offset', 1],
      ['shadowY', '阴影垂直偏移', 'Vertical offset', 1],
      ['shadowBlur', '阴影模糊', 'Shadow blur', 1],
      ['shadowSpread', '阴影扩展', 'Shadow spread', 1],
      ['shadowColor', '阴影颜色', 'Shadow color', 'color'],
      ['shadowOpacity', '阴影不透明度', 'Shadow opacity', 0.05],
    ],
  },
];

const disabled = computed<Partial<Record<Key, boolean>>>(() => {
  const s = current.value;
  return {
    positionX: s.stretchToEdges || s.dockCentered, positionY: s.dockCentered,
    attached: s.dockCentered || s.positionY !== 'bottom', adaptiveWidth: s.stretchToEdges,
    fixedWidth: s.adaptiveWidth || s.stretchToEdges,
    backgroundColor: s.backgroundMode !== 'custom', textColor: s.textMode !== 'custom',
    wordColor: !s.wordAnimation, wordLift: !s.wordAnimation, wordGlow: !s.wordAnimation,
    fontFamily: s.followPlayerFont,
    outlineColor: !s.outline, outlineMode: !s.outline, outlineOpacity: !s.outline, outlineWidth: !s.outline,
    borderMode: !s.borderWidth, borderColor: !s.borderWidth || s.borderMode !== 'custom',
    borderOpacity: !s.borderWidth, clipBackground: !s.borderWidth,
  };
});

function setField(key: Key, value: string | boolean | number) {
  if (value !== current.value[key]) {
    emit('change', normalizeBar({ ...current.value, [key]: value }));
  }
}
function inputNumber(key: Key, event: Event) {
  const input = event.target as HTMLInputElement;
  const number = input.valueAsNumber;
  if (Number.isFinite(number) && input.validity.valid) return setField(key, number);
  if (event.type !== 'change') return;
  // Allow intermediate values like a minus sign, then restore the valid range on commit.
  const normalized = Number.isFinite(number) ? normalizeBar({ ...current.value, [key]: number }) : current.value;
  input.value = String(normalized[key]);
  if (normalized[key] !== current.value[key]) emit('change', normalized);
}
function inputHex(key: Key, event: Event) {
  const input = event.target as HTMLInputElement;
  const value = input.value.trim().replace(/^#/, '');
  if (/^[a-f0-9]{6}$/i.test(value)) {
    input.value = '#' + value.toLowerCase();
    setField(key, input.value);
  } else input.value = String(current.value[key]);
}
function unit(key: 'blur' | 'backgroundOpacity') {
  return key === 'blur' ? current.value.blur + ' px' : Math.round(100 * current.value.backgroundOpacity) + '%';
}
async function askReset() {
  confirmReset.value = !confirmReset.value;
  await nextTick();
  confirmation.value?.scrollIntoView({ block: 'nearest' });
}
function resetAll() {
  confirmReset.value = false;
  emit('change', { ...defaultBar });
}
</script>

<template>
  <div class="mc-bar-options" data-testid="lyric-bar-settings">
    <label class="bar-master" data-setting="enabled">
      <span>
        <strong>{{ lang('悬浮歌词栏', 'Floating lyric bar') }}</strong>
        <span class="appearance-hint">
          {{ current.enabled
            ? lang('在主界面同步显示歌词，设置自动保存。', 'Display synced lyrics in the library. Changes save automatically.')
            : lang('歌词栏已关闭，仍可在下方预览。', 'Hidden in the library. You can still preview it here.') }}
        </span>
      </span>
      <input id="lyric-bar-enabled" type="checkbox" class="appearance-switch" role="switch"
        :aria-label="lang('启用悬浮歌词栏', 'Enable floating lyric bar')" :checked="current.enabled"
        @change="setField('enabled', ($event.target as HTMLInputElement).checked)" />
    </label>
    <label class="bar-master" data-setting="frosted">
      <span>
        <strong>{{ lang('磨砂歌词栏', 'Frosted lyric bar') }}</strong> <small>LyricBarBlur</small>
        <span class="appearance-hint">
          {{ lang('使用半透明背景。磨砂与常规外观分别保存，关闭后恢复常规外观。', 'Use a translucent background. Frosted and standard looks are saved separately.') }}
        </span>
      </span>
      <input id="lyric-bar-frosted" type="checkbox" class="appearance-switch" role="switch"
        :aria-label="lang('磨砂歌词栏', 'Frosted lyric bar')" :checked="current.frosted"
        @change="emit('change', switchLook(current, ($event.target as HTMLInputElement).checked))" />
    </label>
    <BarSettingsPreview v-bind="state" :settings="layout" />
    <div class="bar-look">
      <div v-for="[key, cn, en, step] in sliders" :key="key" class="bar-slider" :data-setting="key">
        <label :for="'lyric-bar-' + key">{{ lang(cn, en) }}</label>
        <input :id="'lyric-bar-' + key" type="range" :min="barLimits[key]?.[0]" :max="barLimits[key]?.[1]"
          :step="step" :value="current[key]" :aria-valuetext="unit(key)" @input="inputNumber(key, $event)" />
        <output :for="'lyric-bar-' + key">{{ unit(key) }}</output>
      </div>
      <p v-if="current.blur && current.backgroundOpacity === 1" class="appearance-hint" role="status">
        {{ lang('降低背景不透明度即可看到模糊效果。', 'Lower the background opacity to see the blur.') }}
      </p>
      <div class="bar-tools">
        <span class="appearance-hint">
          {{ current.frosted ? lang('正在调整磨砂外观', 'Editing frosted look') : lang('正在调整常规外观', 'Editing standard look') }}
        </span>
        <button id="lyric-bar-reset-look" class="appearance-action" type="button" @click="emit('change', resetLook(current))">
          {{ lang('重置当前外观', 'Reset current look') }}
        </button>
      </div>
    </div>
    <details v-for="group in categories" :key="group.title[1]" class="bar-group">
      <summary>{{ lang(...group.title) }}</summary>
      <p class="appearance-hint">{{ lang(...group.description) }}</p>
      <div v-for="[key, cn, en, control] in group.fields" :key="key" class="bar-row"
        :class="{ 'bar-disabled': disabled[key] }" :data-setting="key">
        <label :for="'lyric-bar-' + key">{{ lang(cn, en) }}</label>
        <select v-if="Array.isArray(control)" :id="'lyric-bar-' + key" :value="layout[key]" :disabled="disabled[key]"
          @change="setField(key, ($event.target as HTMLSelectElement).value)">
          <option v-for="[value, zh, english] in control" :key="value" :value="value">{{ lang(zh, english) }}</option>
        </select>
        <input v-else-if="typeof control === 'number'" :id="'lyric-bar-' + key" type="number"
          :disabled="disabled[key]" :min="barLimits[key]?.[0]" :max="barLimits[key]?.[1]" :step="control"
          :value="current[key]" @input="inputNumber(key, $event)" @change="inputNumber(key, $event)" />
        <div v-else-if="control === 'color'" class="bar-color">
          <input type="color" :aria-label="lang(cn + '取色器', en + ' picker')" :disabled="disabled[key]"
            :value="current[key]" @input="setField(key, ($event.target as HTMLInputElement).value)" />
          <input :id="'lyric-bar-' + key" type="text" :spellcheck="false" :disabled="disabled[key]"
            maxlength="7" :value="current[key]" @change="inputHex(key, $event)" @keydown.enter.prevent="inputHex(key, $event)" />
        </div>
        <input v-else-if="control === 'font'" :id="'lyric-bar-' + key" type="text" maxlength="200"
          :disabled="disabled[key]" :value="current[key]" placeholder="Microsoft YaHei"
          @input="setField(key, ($event.target as HTMLInputElement).value)" />
        <input v-else :id="'lyric-bar-' + key" class="appearance-switch" role="switch" type="checkbox"
          :checked="Boolean(layout[key])" :disabled="disabled[key]" @change="setField(key, ($event.target as HTMLInputElement).checked)" />
      </div>
    </details>
    <footer class="bar-tools">
      <span class="appearance-hint">{{ lang('外观参考', 'Inspired by') }} Lukoning / LyricBarBlur</span>
      <button id="lyric-bar-reset" type="button" class="appearance-action" :aria-expanded="confirmReset"
        @click="askReset">{{ lang('恢复歌词栏默认设置', 'Restore lyric bar defaults') }}</button>
    </footer>
    <div v-if="confirmReset" ref="confirmation" class="bar-tools" role="group" :aria-label="lang('确认恢复', 'Confirm reset')">
      <p class="appearance-hint">{{ lang('恢复两套外观、布局与文字的默认设置？', 'Reset both looks, layout and text preferences?') }}</p>
      <button type="button" class="appearance-action" @click="confirmReset = false">{{ lang('取消', 'Cancel') }}</button>
      <button type="button" class="appearance-action" id="lyric-bar-confirm-reset" @click="resetAll">
        {{ lang('恢复默认', 'Restore defaults') }}
      </button>
    </div>
  </div>
</template>
