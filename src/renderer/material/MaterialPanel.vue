<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { dynamicIds, presets } from '../../shared/material-presets.js';
import type { MaterialPreferences } from '../../shared/material.js';
import { dynamicPalettes, paletteFor, seedFor } from './colors.js';
import type { SkinModel } from './skin.js';
import SchemeTile from './SchemeTile.vue';
import ColorField from './ColorField.vue';

const props = defineProps<{ state: SkinModel }>();
const emit = defineEmits<{
  select: [patch: Partial<MaterialPreferences>];
  default: [];
  visible: [visible: boolean];
}>();
const panel = ref<HTMLDialogElement>();
const visible = ref(false);
const options = computed(() => props.state.options);
const dynamic = computed(() => dynamicPalettes(seedFor(options.value, props.state.cover), options.value.source));
const custom = computed(() => paletteFor({ ...options.value, scheme: 'custom' }, undefined, false));
const label = (cn: string, en: string) => props.state.zh ? cn : en;
const name = (id: string) => id.replace(/^dynamic-/, '').replace(/-/g, ' ').replace(/\b[a-z]/g, c => c.toUpperCase());
const active = (id: string) => props.state.active && options.value.scheme === id;
const audio = document.getElementById('audio') as HTMLAudioElement;
const playerBar = audio.closest<HTMLElement>('.player');
const toggles = [
  ['hideLogo', '隐藏 MusiCop 标志', 'Hide MusiCop logo'],
  ['capsule', '胶囊侧栏', 'Capsule sidebar'],
  ['classicLayout', '使用原有布局', 'Use classic layout'],
  ['floating', '悬浮底栏', 'Floating player bar'],
  ['transparent', '透明框架', 'Transparent frame'],
  ['ignorePlayer', '在播放页保留原有配色', 'Keep original Now Playing colors'],
  ['ignoreComments', '在评论区保留原有配色', 'Keep original comment colors'],
] as const;
const colorKeys = [
  ['primary', '主色', 'Primary'],
  ['secondary', '次色（文字）', 'Secondary (text)'],
  ['background', '背景', 'Background'],
  ['surface', '背景（暗化）', 'Surface'],
] as const;
function progress() {
  const fill = playerBar?.style.getPropertyValue('--fill') || '0%';
  panel.value?.style.setProperty('--my-progress', fill);
}
async function open() {
  if (visible.value) return;
  visible.value = true;
  await nextTick();
  const node = panel.value!;
  node.showModal();
  node.scrollTop = 0;
  emit('visible', true);
  progress();
  audio.addEventListener('timeupdate', progress);
}
function close() {
  visible.value = false;
  emit('visible', false);
  audio.removeEventListener('timeupdate', progress);
}
function outside(event: MouseEvent) {
  const node = panel.value!;
  if (event.target !== node) return;
  const r = node.getBoundingClientRect();
  if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) node.close();
}
function select(scheme: string) {
  emit('select', { scheme });
}
function changeColor(key: typeof colorKeys[number][0], color: string) {
  if (key === 'secondary') emit('select', { secondary: color, linkSecondary: false });
  else emit('select', { [key]: color });
}
onBeforeUnmount(() => audio.removeEventListener('timeupdate', progress));
defineExpose({ open });
</script>

<template>
  <dialog id="material-dialog" ref="panel" aria-labelledby="my-name" @close="close" @click="outside">
    <header class="my-heading">
      <div>
        <h2>{{ label('设置', 'Settings') }}</h2>
        <p id="my-name" lang="en">Material You Theme</p>
      </div>
      <button v-if="state.active" id="my-default" type="button" @click="emit('default')">
        {{ label('恢复默认皮肤', 'Use default skin') }}
      </button>
      <button v-else id="my-enable" type="button" @click="select(options.scheme)">
        {{ label('启用皮肤', 'Enable skin') }}
      </button>
      <button type="button" class="my-close" :aria-label="label('关闭', 'Close')" @click="panel?.close()"></button>
    </header>
    <template v-if="visible">
      <section>
        <h3>{{ label('动态主题', 'Dynamic themes') }}</h3>
        <p class="my-description">{{ options.source === 'cover'
          ? label('根据歌曲封面动态生成配色', 'Generate colors from the current cover')
          : label('根据自定义颜色动态生成配色', 'Generate colors from your custom color') }}</p>
        <div class="my-grid">
          <SchemeTile v-for="id in dynamicIds" :key="id" :id="id" :label="name(id)" :selected="active(id)"
            :colors="dynamic[id.replace(/-auto$/, '-light')]" :split="id.endsWith('-auto') ? dynamic[id.replace(/-auto$/, '-dark')] : undefined"
            @click="select(id)" />
        </div>
      </section>
      <section v-if="options.scheme.startsWith('dynamic-')" class="my-options">
        <h3>{{ label('取色选项', 'Color source') }}</h3>
        <div class="my-row">
          <label for="my-source">{{ label('取色来源', 'Source') }}</label>
          <select id="my-source" :value="options.source"
            @change="emit('select', { source: ($event.target as HTMLSelectElement).value === 'custom' ? 'custom' : 'cover' })">
            <option value="cover">{{ label('当前歌曲封面', 'Current cover') }}</option>
            <option value="custom">{{ label('自定义颜色', 'Custom color') }}</option>
          </select>
        </div>
        <ColorField v-if="options.source === 'custom'" id="seed" :label="label('自定义颜色', 'Custom color')"
          :color="options.seed" @change="value => emit('select', { seed: value })" />
      </section>
      <section>
        <h3>{{ label('普通主题', 'Standard themes') }}</h3>
        <div class="my-grid">
          <SchemeTile v-for="(colors, id) in presets" :key="id" :id="String(id)" :label="name(String(id))"
            :colors="colors" :selected="active(String(id))" @click="select(String(id))" />
        </div>
      </section>
      <section>
        <h3>{{ label('自定义主题', 'Custom theme') }}</h3>
        <div class="my-grid">
          <SchemeTile id="custom" label="Custom" :colors="custom" :selected="active('custom')" @click="select('custom')" />
        </div>
        <div v-if="options.scheme === 'custom'" class="my-options">
          <ColorField v-for="[key, cn, en] in colorKeys" :key="key" :id="key" :label="label(cn, en)"
            :color="custom[key]" @change="value => changeColor(key, value)" />
          <label class="my-check">
            <input type="checkbox" :checked="options.linkSecondary"
              @change="emit('select', { linkSecondary: !options.linkSecondary })" />
            {{ label('次色跟随主色', 'Match secondary to primary') }}
          </label>
          <label class="my-check">
            <input type="checkbox" :checked="options.light" @change="emit('select', { light: !options.light })" />
            {{ label('亮色主题', 'Light theme') }}
          </label>
        </div>
      </section>
      <section class="my-options">
        <template v-for="[key, cn, en] in toggles" :key="key">
          <h3 v-if="key === 'hideLogo'">{{ label('界面', 'Interface') }}</h3>
          <h3 v-if="key === 'ignorePlayer'">{{ label('其他设置', 'Other settings') }}</h3>
          <label v-if="!state.mobile || (key !== 'capsule' && key !== 'floating')" class="my-check">
            <input :id="'my-' + key" type="checkbox" :checked="options[key]" @change="emit('select', { [key]: !options[key] })" />
            {{ label(cn, en) }}
          </label>
        </template>
      </section>
    </template>
  </dialog>
</template>
