<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { UiAppearance } from '../../shared/contracts.js';
import type { StageLink } from '../../shared/now-playing.js';
import { fields, sections, visibleField, type StageKey, type StageSettings, type StageValue } from '../../shared/refined.js';
import { t } from '../i18n.js';
import { releases } from './changelog.js';
import StageField from './StageField.vue';
import './panel.css';

const props = defineProps<{
  settings: Readonly<StageSettings>; appearance: Readonly<UiAppearance>; zh: boolean; mobile: boolean;
}>();
const emit = defineEmits<{
  change: [key: StageKey, value: StageValue]; open: [kind: StageLink];
  update: [patch: Partial<UiAppearance>]; visibility: [open: boolean];
}>();
const groups = sections.map(([key, cn, en]) => ({
  key, cn, en, title: key === 'experimental' ? '实验性选项' : cn,
  items: fields.filter(f => f.group === key),
}));
const extras = [
  ['inlineLyrics', 'appearance.inlineLyrics'],
  ['timedLyrics', 'lyrics.timePlugin'],
  ['wordLyrics', 'lyrics.studyPlugin'],
] as const;
const dialog = ref<HTMLDialogElement>();
const content = ref<HTMLElement>();
const nav = ref<HTMLElement>();
const selected = ref(0);
const changelog = ref(false);
const button = document.getElementById('now-settings')!;
const controls = () => Array.from(dialog.value!.querySelectorAll<HTMLElement>(
  'button:enabled,input:enabled,summary,[tabindex="0"]')).filter(el => el.getClientRects().length);

function highlight(index: number) {
  selected.value = index;
  const tab = nav.value?.children[index] as HTMLElement | undefined;
  if (tab && nav.value && (tab.offsetTop < nav.value.scrollTop ||
    tab.offsetTop + tab.offsetHeight > nav.value.scrollTop + nav.value.clientHeight)) {
    nav.value.scrollTop = tab.offsetTop - nav.value.clientHeight / 2;
  }
}
function onScroll() {
  const box = content.value;
  if (!box) return;
  const position = box.scrollTop + 44;
  let index = 0;
  for (const item of box.querySelectorAll<HTMLElement>('.rnp-group')) {
    if (item.offsetTop > position) break;
    index++;
  }
  highlight(Math.max(0, index - 1));
}
function navigate(index: number) {
  const box = content.value;
  if (!box) return;
  const top = (box.children[index] as HTMLElement).offsetTop;
  box.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  highlight(index);
}
function arrow(event: KeyboardEvent) {
  const index = Array.from(nav.value!.children).indexOf(event.target as Element);
  const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: sections.length - 1 }[event.key];
  if (to == null) return;
  event.preventDefault();
  const next = (to + sections.length) % sections.length;
  (nav.value!.children[next] as HTMLElement).focus({ preventScroll: true });
  navigate(next);
}
function close(focus = true) {
  if (!dialog.value?.open) return;
  dialog.value.close();
  changelog.value = false;
  button.setAttribute('aria-expanded', 'false');
  emit('visibility', false);
  if (focus) button.focus({ preventScroll: true });
}
function toggle() {
  if (dialog.value?.open) return close();
  dialog.value!.show();
  button.setAttribute('aria-expanded', 'true');
  emit('visibility', true);
  onScroll();
  (nav.value!.children[selected.value] as HTMLElement).focus({ preventScroll: true });
}
function outside(event: Event) {
  if (!dialog.value?.open || event.composedPath().includes(dialog.value) || event.composedPath().includes(button)) return;
  close(false);
}
function keydown(event: KeyboardEvent) {
  if (!dialog.value?.open) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    event.preventDefault();
    close();
  } else if (event.key === 'Tab') {
    const items = controls();
    if (event.shiftKey && document.activeElement === items[0]) {
      event.preventDefault(); items.at(-1)?.focus();
    } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
      event.preventDefault(); items[0]?.focus();
    }
  }
}
function update(key: StageKey, value: StageValue) {
  emit('change', key, value);
  void nextTick(onScroll);
}
onMounted(() => {
  button.setAttribute('aria-controls', 'player-settings-dialog');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', toggle);
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', keydown, true);
});
onBeforeUnmount(() => {
  button.removeEventListener('click', toggle);
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('keydown', keydown, true);
});
defineExpose({ close });
</script>

<template>
  <dialog id="player-settings-dialog" ref="dialog" class="rnp-settings-menu" :class="{ 'rnp-en': !zh }"
    :aria-label="zh ? '播放页设置' : 'Player settings'" :data-background="settings['background-type']">
    <nav ref="nav" class="rnp-nav" :aria-label="zh ? '设置分类' : 'Settings categories'" @keydown="arrow">
      <button v-for="(group, index) in groups" :key="group.key" type="button" :data-tab="group.key"
        :aria-current="selected === index ? 'true' : undefined" :aria-controls="'rnp-section-' + group.key"
        @click="navigate(index)">{{ zh ? group.cn : group.en }}</button>
    </nav>
    <div ref="content" class="rnp-settings-menu-inner" @scroll.passive="onScroll">
      <section v-for="group in groups" :id="'rnp-section-' + group.key" :key="group.key" class="rnp-group" :data-tab="group.key">
        <h2 class="rnp-group-title">{{ zh ? group.title : group.en }}</h2>
        <p v-if="group.key === 'experimental'" class="rnp-note">
          {{ zh ? '这些选项是实验性的，可能会在下一个版本移除，也可能加入正式功能。请不要过于依赖这些选项。' :
            'These experimental features may change or disappear in future versions.' }}
        </p>
        <template v-for="field in group.items" :key="field.key">
          <StageField v-if="visibleField(field.key, settings)" :field="field" :settings="settings" :zh="zh"
            @change="update" @open="emit('open', $event)" />
        </template>
        <details v-if="group.key === 'misc'" class="rnp-extras">
          <summary>MusiCop</summary>
          <label class="rnp-toggle-row">
            <input type="checkbox" role="switch" class="rnp-checkbox" :checked="appearance.playerTheme === 'app'"
              @change="emit('update', { playerTheme: ($event.target as HTMLInputElement).checked ? 'app' : 'system' })">
            <span>{{ zh ? '颜色模式跟随应用' : 'Follow app color mode' }}</span>
          </label>
          <label v-for="[key, name] in extras.slice(0, mobile ? 3 : 1)" :key="key" class="rnp-toggle-row">
            <input type="checkbox" role="switch" class="rnp-checkbox" :checked="appearance[key] !== false"
              @change="emit('update', { [key]: ($event.target as HTMLInputElement).checked })">
            <span>{{ t(name) }}</span>
          </label>
        </details>
        <div v-if="group.key === 'about'" class="rnp-about">
          <div><span>{{ zh ? '版本' : 'Version' }}</span><strong>2.19.5</strong></div>
          <div><span>{{ zh ? '作者' : 'Author' }}</span><span>solstice23</span></div>
          <div><span>Github</span><button type="button" @click="emit('open', 'project')">{{ zh ? '前往' : 'Visit' }}</button></div>
          <div><span>{{ zh ? '更新日志' : 'Release notes' }}</span>
            <button type="button" :aria-expanded="changelog" @click="changelog = !changelog">{{ changelog ? (zh ? '收起' : 'Hide') : (zh ? '查看' : 'View') }}</button>
          </div>
          <p>RefinedNowPlaying · {{ zh ? 'MusiCop 独立适配' : 'Adapted for MusiCop' }}</p>
          <article v-for="release in changelog ? releases : []" :key="release.version">
            <h3>{{ release.version }}</h3>
            <ul><li v-for="[, text] in release.changes" :key="text">{{ text }}</li></ul>
          </article>
        </div>
      </section>
    </div>
  </dialog>
</template>
