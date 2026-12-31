<script setup lang="ts">
import type { LyricPreferences } from '../../shared/contracts.js';
import { t } from '../i18n.js';
import { jobMessage, type TaskView, type TaskCommand } from '../lyric-jobs.js';

defineProps<{ settings: LyricPreferences; language: string; task?: TaskView }>();
const emit = defineEmits<{ update: [patch: Partial<LyricPreferences>]; command: [type: TaskCommand] }>();
const plugins = [
  { id: 'timed-lyrics', key: 'timedLyrics', name: 'lyrics.timePlugin', help: 'lyrics.timeHelp' },
  { id: 'word-lyrics', key: 'wordLyrics', name: 'lyrics.studyPlugin', help: 'lyrics.studyHelp' },
] as const;
</script>

<template>
  <section aria-labelledby="lyrics-heading">
    <h2 class="plugin-heading" id="lyrics-heading">{{ t('lyrics.plugins') }}</h2>
    <div v-for="item in plugins" :key="item.id" class="plugin-row" :data-plugin-id="item.id">
      <div>
        <strong :id="item.id + '-label'">{{ t(item.name) }}</strong>
        <p class="plugin-details" :id="item.id + '-help'">{{ t(item.help) }}</p>
      </div>
      <button class="lyric-switch" type="button" role="switch" :id="item.id + '-switch'"
        :aria-labelledby="item.id + '-label'" :aria-describedby="item.id + '-help'"
        :aria-checked="settings[item.key]" @click="emit('update', { [item.key]: !settings[item.key] })" />
    </div>
    <details v-if="task" class="sofa-panel" id="sofa-settings">
      <summary>SOFA · <span role="status">{{ t(jobMessage(task)) }}</span>
        <span v-if="task.queued"> · {{ t('lyrics.queued', { count: task.queued }) }}</span>
      </summary>
      <p class="plugin-details">{{ t('lyrics.generationHelp') }}</p>
      <div class="sofa-actions">
        <button v-if="task.state === 'running'" type="button" id="sofa-cancel" class="secondary-button"
          @click="emit('command', 'cancel')">{{ t('lyrics.cancel') }}</button>
        <template v-else>
          <button type="button" id="sofa-select" class="secondary-button" :disabled="task.choosing"
            @click="emit('command', 'engine')">{{ t('lyrics.engine') }}</button>
          <button type="button" id="sofa-library" class="secondary-button" :disabled="task.choosing || !task.configured"
            @click="emit('command', 'library')">{{ t(task.libraryConfigured ? 'lyrics.libraryReady' : 'lyrics.library') }}</button>
          <button v-if="task.canGenerate" type="button" id="sofa-run" class="secondary-button" :disabled="task.choosing"
            @click="emit('command', 'manual')">{{ t('lyrics.generate') }}</button>
          <button v-if="task.fallback" type="button" id="sofa-pick" class="secondary-button" :disabled="task.choosing"
            :title="task.fallback" @click="emit('command', 'pick')">{{ t('lyrics.pick') }}</button>
        </template>
      </div>
      <p v-if="task.fallback" class="plugin-details">{{ t('lyrics.pickTarget', { title: task.fallback }) }}</p>
      <div class="plugin-row">
        <div>
          <strong id="sofa-auto-label">{{ t('lyrics.auto') }}</strong>
          <p class="plugin-details" id="sofa-auto-help">{{ t('lyrics.autoHelp') }}</p>
        </div>
        <button class="lyric-switch" type="button" id="sofa-auto" role="switch" aria-labelledby="sofa-auto-label"
          aria-describedby="sofa-auto-help" :aria-checked="settings.automaticLyrics"
          :disabled="!settings.automaticLyrics && (!settings.timedLyrics || !task.configured || !task.libraryConfigured)"
          @click="emit('update', { automaticLyrics: !settings.automaticLyrics })" />
      </div>
    </details>
  </section>
</template>

<style>
.plugin-heading { font-size: 14px; font-weight: 660; margin: 22px 0 4px; }
.sofa-panel { margin-top: 12px; font-size: 13px; }
.sofa-panel summary { padding-block: 5px; cursor: pointer; }
.sofa-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.lyric-switch:disabled { opacity: .45; cursor: default; }
.lyric-switch {
  flex: none; padding: 0; width: 40px; height: 24px; border: 0; border-radius: 16px;
  background: var(--muted); display: flex; align-items: center; cursor: pointer;
}
.lyric-switch[aria-checked="true"] { background: var(--accent); }
.lyric-switch::before {
  content: ''; width: 18px; height: 18px; border-radius: 50%; background: white; margin-left: 3px;
  box-shadow: 0 1px 3px #0002;
}
.lyric-switch[aria-checked="true"]::before { transform: translateX(16px); }
.lyric-actions { flex-wrap: wrap; }
.word-indicator {
  color: var(--stage-accent, var(--accent)); font-size: 11px; font-weight: 650;
  padding: 2px 6px; border-radius: 5px; background: color-mix(in srgb, currentColor 8%, transparent);
}
</style>
