<script setup lang="ts">
import type { PluginInfo } from '../../shared/contracts.js';
import { t } from '../i18n.js';

defineProps<{ plugins: readonly PluginInfo[]; language: string; busy: boolean }>();
const emit = defineEmits<{ uninstall: [plugin: PluginInfo]; toggle: [plugin: PluginInfo] }>();

function details(plugin: PluginInfo): string {
  if (plugin.type === 'lx') {
    return [plugin.version, t('app.lxPlugin'), t(plugin.enabled ? 'app.pluginEnabled' : 'app.pluginDisabled')].join(' · ');
  }
  const kind = t(plugin.type === 'resolver' ? 'app.resolverPlugin' : 'app.catalogPlugin');
  const elements = [plugin.version, kind];
  if (plugin.resolverOrigin) elements.push(plugin.resolverOrigin);
  if (plugin.trackCount) elements.push(t(plugin.trackCount === 1 ? 'app.onePluginTrack' : 'app.pluginTrackCount', { count: plugin.trackCount }));
  return elements.join(' · ');
}
</script>

<template>
  <div v-for="plugin in plugins" :key="plugin.id" class="plugin-row" :data-plugin-id="plugin.id">
    <div>
      <strong>{{ plugin.name }}</strong>
      <p class="plugin-details">{{ details(plugin) }}</p>
    </div>
    <div class="plugin-actions">
      <button
        v-if="plugin.type === 'lx'"
        type="button"
        class="lyric-switch"
        role="switch"
        :disabled="busy"
        :aria-checked="!!plugin.enabled"
        :aria-label="plugin.name"
        :title="t(plugin.enabled ? 'app.disablePlugin' : 'app.enablePlugin', { name: plugin.name })"
        @click="emit('toggle', plugin)"
      />
      <button
        type="button"
        class="secondary-button"
        :disabled="busy"
        :title="t('app.uninstallPlugin', { name: plugin.name })"
        :aria-label="t('app.uninstallPlugin', { name: plugin.name })"
        @click="emit('uninstall', plugin)"
      >{{ t('app.uninstall') }}</button>
    </div>
  </div>
</template>

<style scoped>
.plugin-actions { flex: none; display: flex; align-items: center; gap: 14px; }
</style>
