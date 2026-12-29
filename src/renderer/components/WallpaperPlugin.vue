<script setup lang="ts">
import type { WallpaperCommand, WallpaperScreen, WallpaperView } from '../../shared/wallpaper.js';
import { t } from '../i18n.js';

const props = defineProps<{ state: WallpaperView; busy: boolean; failed: boolean; language: string }>();
const emit = defineEmits<{ command: [action: WallpaperCommand] }>();
const targets = ['primary', 'all', 'selected'] as const;
const matches = ['palette', 'dominant'] as const;
const included = (m: WallpaperScreen) => props.state.target === 'all' ||
  (props.state.target === 'primary' ? m.primary : m.selected);
const label = (m: WallpaperScreen, n: number) => m.primary ? t('wall.main') : t('wall.screen', { n: n + 1 });
</script>

<template>
  <section class="wall" data-plugin-id="cover-wallpaper" :data-state="state.phase" aria-labelledby="wallpaper-label">
    <div class="plugin-row wall-head">
      <div>
        <strong id="wallpaper-label">{{ t('wall.title') }}</strong>
        <p class="plugin-details" id="wallpaper-help">{{ t('wall.help') }}</p>
      </div>
      <button type="button" id="wallpaper-toggle" class="lyric-switch" role="switch"
        :disabled="busy || state.blocked === 'storage'" :aria-checked="state.enabled"
        aria-labelledby="wallpaper-label" aria-describedby="wallpaper-help"
        @click="emit('command', { action: 'enable', value: !state.enabled })" />
    </div>
    <p v-if="failed" class="warn" role="alert">{{ t('wall.saveFailed') }}</p>
    <p v-if="state.blocked" class="warn" role="status">{{ t(`wall.${state.blocked}`) }}</p>
    <div v-if="state.enabled" class="wall-body">
      <div class="wall-tools">
        <span id="wallpaper-status" role="status">{{ t(`wall.${state.phase}`, { done: state.done, total: state.total }) }}</span>
        <span v-if="state.done && state.phase !== 'indexing'" id="wallpaper-total">
          {{ t('wall.count', { n: state.done - state.skipped }) }}
        </span>
        <span v-if="state.skipped">{{ t('wall.skipped', { n: state.skipped }) }}</span>
        <span v-if="state.prepared && state.phase === 'applied'" id="wallpaper-ready">{{ t('wall.ready') }}</span>
        <div class="tools">
          <button type="button" class="secondary-button" id="wallpaper-refresh" :disabled="busy || state.phase === 'indexing'"
            @click="emit('command', { action: 'refresh' })">{{ t('wall.refresh') }}</button>
          <button type="button" class="secondary-button" id="wallpaper-shuffle" :disabled="busy || !state.canShuffle"
            @click="emit('command', { action: 'shuffle' })">{{ t('wall.shuffle') }}</button>
        </div>
      </div>
      <progress v-if="state.phase === 'indexing'" :max="state.total || 1" :value="state.done" aria-labelledby="wallpaper-status" />
      <div class="wall-filters">
        <div class="setting">
          <strong>{{ t('wall.scope') }}</strong>
          <div class="options" role="group" :aria-label="t('wall.scope')">
            <button v-for="item in targets" :key="item" type="button" :data-target="item" :disabled="busy"
              :aria-pressed="state.target === item" @click="emit('command', { action: 'target', value: item })">
              {{ t(`wall.${item}`) }}
            </button>
          </div>
        </div>
        <div class="setting">
          <strong>{{ t('wall.match') }}</strong>
          <div class="options" role="group" :aria-label="t('wall.match')">
            <button v-for="item in matches" :key="item" type="button" :data-match="item" :disabled="busy"
              :aria-pressed="state.match === item" @click="emit('command', { action: 'match', value: item })">
              {{ t(`wall.${item}`) }}
            </button>
          </div>
        </div>
      </div>
      <div class="folder">
        <strong>{{ t('wall.shared') }}</strong>
        <span class="path" :title="state.folder">{{ state.folder ?? t('wall.none') }}</span>
        <button type="button" class="secondary-button" id="wallpaper-choose" :disabled="busy"
          @click="emit('command', { action: 'choose' })">{{ t(state.folder ? 'wall.replace' : 'wall.choose') }}</button>
        <button v-if="state.folder" type="button" class="plain" :disabled="busy"
          @click="emit('command', { action: 'clear' })">{{ t('wall.clear') }}</button>
      </div>
      <p class="plugin-details">{{ t('wall.local') }}</p>
      <p v-if="state.target === 'selected' && !state.screens.some(m => m.selected)" class="hint">{{ t('wall.selectHint') }}</p>
      <ul class="displays">
        <li v-for="(m, i) in state.screens" :key="m.id" class="display" :data-state="m.state" :data-active="included(m)">
          <input v-if="state.target === 'selected'" type="checkbox" :checked="m.selected" :disabled="busy"
            :aria-label="label(m, i)" @change="emit('command', { action: 'select', id: m.id, value: !m.selected })" />
          <div class="shape" aria-hidden="true">
            <span :style="{ aspectRatio: m.width + ' / ' + m.height, width: Math.min(36, 32 * m.width / m.height) + 'px' }" />
          </div>
          <div class="display-info">
            <div class="meta">
              <strong>{{ label(m, i) }}</strong>
              <span>{{ m.width }} × {{ m.height }}</span>
              <span v-if="m.count">{{ t('wall.count', { n: m.count }) }}</span>
            </div>
            <p class="path" :title="m.folder || state.folder">{{ m.folder ?? (state.folder ? t('wall.shared') : t('wall.none')) }}</p>
            <p v-if="m.state !== 'idle' && m.state !== 'noFolder'" class="result" :title="m.image">
              {{ t(`wall.${m.state}`) }}<template v-if="m.image"> · {{ m.image }}</template>
            </p>
          </div>
          <div class="tools">
            <button v-if="m.state === 'protected'" type="button" class="plain resume" :disabled="busy"
              @click="emit('command', { action: 'resume', id: m.id })">{{ t('wall.resume') }}</button>
            <button type="button" class="secondary-button choose-screen" :disabled="busy"
              :aria-label="label(m, i) + ' · ' + t(m.folder ? 'wall.replace' : 'wall.choose')"
              @click="emit('command', { action: 'choose', id: m.id })">{{ t(m.folder ? 'wall.replace' : 'wall.choose') }}</button>
            <button v-if="m.folder" type="button" class="plain reset-screen" :disabled="busy"
              @click="emit('command', { action: 'clear', id: m.id })">{{ t(state.folder ? 'wall.fallback' : 'wall.clear') }}</button>
          </div>
        </li>
      </ul>
      <div class="checks">
        <label><input type="checkbox" id="wallpaper-restore" :disabled="busy" :checked="state.restore"
          @change="emit('command', { action: 'restore', value: !state.restore })" />{{ t('wall.restore') }}</label>
        <label><input type="checkbox" id="wallpaper-restore-exit" :disabled="busy" :checked="state.restoreExit"
          @change="emit('command', { action: 'restoreExit', value: !state.restoreExit })" />{{ t('wall.restoreExit') }}</label>
      </div>
    </div>
    <div v-else-if="state.blocked !== 'storage' && (state.blocked || state.screens.some(m => m.state === 'failed'))" class="tools">
      <span v-if="!state.blocked" class="warn">{{ t('wall.failed') }}</span>
      <button type="button" class="secondary-button" :disabled="busy"
        @click="emit('command', { action: 'refresh' })">{{ t('palette.retry') }}</button>
    </div>
  </section>
</template>

<style scoped>
.wall { margin-top: 10px; border-bottom: 1px solid var(--line); container-type: inline-size; }
.wall-head { border: 0; align-items: flex-start; }
.lyric-switch { margin-top: 6px; }
.wall-body { font-size: 13px; padding: 2px 0 18px; }
.wall-tools, .folder, .setting, .meta, .checks, .tools, .wall-filters {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px;
}
.wall-tools, .meta, .path { font-size: 12px; color: var(--muted); }
.wall-tools { margin-bottom: 12px; }
#wallpaper-status, .hint, .result, .resume { color: var(--accent); font-weight: 600; }
#wallpaper-status::before {
  content: ''; display: inline-block; width: 7px; height: 7px; margin: 0 7px 1px 0;
  background: currentColor; border-radius: 50%;
}
progress { width: 100%; height: 6px; margin-bottom: 10px; }
input, progress { accent-color: var(--accent); }
input { flex: none; width: 15px; height: 15px; margin: 0; cursor: pointer; }
.tools { margin-left: auto; gap: 6px; }
button { font-size: 12px; }
.secondary-button { padding: 5px 10px; min-height: 28px; }
.plain { border: 0; padding: 5px; background: transparent; color: var(--muted); }
.plain:hover, .plain.resume { color: var(--accent); }
button:disabled { cursor: default; opacity: .55; }
.wall-filters { justify-content: space-between; gap: 12px; margin: 0 0 13px; }
.options { display: inline-flex; background: var(--surface-hover); border-radius: 10px; padding: 3px; }
.options button { padding: 5px 12px; border: 0; border-radius: 7px; color: var(--muted); background: transparent; }
.options button[aria-pressed=true] { background: var(--surface); color: var(--accent); font-weight: 650; box-shadow: 0 1px 3px #16120e15; }
.folder .path { flex: 1 1 88px; min-width: 0; }
.displays { padding: 0; margin: 13px 0; list-style: none; border: 1px solid var(--line); border-radius: var(--radius-lg); overflow: hidden; }
.displays:empty { display: none; }
.display { display: flex; align-items: center; gap: 8px 14px; padding: 12px 14px; }
.display + .display { border-top: 1px solid var(--line); }
.display[data-active=true] { background: color-mix(in srgb, var(--accent) 4%, transparent); }
.shape { width: 40px; flex: none; display: grid; justify-items: center; gap: 3px; color: var(--muted); }
.shape span { border: 1.5px solid; border-radius: 4px; background: color-mix(in srgb, currentColor 10%, transparent); }
.shape::after { content: ''; width: 14px; height: 2px; border-radius: 1px; background: currentColor; }
[data-active=true] .shape { color: var(--accent); }
.display-info { flex: 1 1 auto; min-width: 0; }
.meta { line-height: 1.6; gap: 3px 10px; font-variant-numeric: tabular-nums; }
.meta strong { font-size: 13px; color: var(--text); }
.path, .result { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; margin: 2px 0 0; font-size: 12px; }
.display .tools { flex: none; }
.warn, [data-state=failed] .result, [data-state=missing] .result { color: var(--danger); font-size: 12px; }
.warn { margin-bottom: 10px; }
.checks { gap: 8px 22px; }
.checks label { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; font-size: 12px; }
@container (max-width: 620px) {
  .display { flex-wrap: wrap; }
  .display-info { flex: 1 1 calc(100% - 100px); }
  .display .tools { max-width: 100%; }
  .options button { padding-inline: 8px; }
}
</style>
