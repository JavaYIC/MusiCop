<script setup lang="ts">
import type { LyricPreferences } from '../../shared/contracts.js';
import { t } from '../i18n.js';

defineProps<{ settings: LyricPreferences; language: string }>();
const emit = defineEmits<{ update: [patch: Partial<LyricPreferences>] }>();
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
  </section>
</template>

<style>
.plugin-heading { font-size: 14px; font-weight: 660; margin: 22px 0 4px; }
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
#study-toggle, #study-readings, #study-glosses { width: auto; padding-inline: 6px; }
</style>
