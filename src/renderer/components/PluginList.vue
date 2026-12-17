<script setup lang="ts">
import type { PluginInfo } from '../../shared/contracts.js';
import { t } from '../i18n.js';

defineProps<{ plugins: readonly PluginInfo[]; language: string }>();
const emit = defineEmits<{ uninstall: [plugin: PluginInfo] }>();

function details(plugin: PluginInfo): string {
  const kind = t(plugin.type === 'resolver' ? 'app.resolverPlugin' : 'app.catalogPlugin');
  const elements = [plugin.version, kind];
  if (plugin.resolverOrigin) elements.push(plugin.resolverOrigin);
  if (plugin.trackCount) elements.push(t(plugin.trackCount === 1 ? 'app.onePluginTrack' : 'app.pluginTrackCount', { count: plugin.trackCount }));
  return elements.join(' · ');
}
</script>

<template>
  <div v-for="plugin in plugins" :key="plugin.id" class="plugin-row">
    <div>
      <strong>{{ plugin.name }}</strong>
      <p class="plugin-details">{{ details(plugin) }}</p>
    </div>
    <button
      type="button"
      class="secondary-button"
      :title="t('app.uninstallPlugin', { name: plugin.name })"
      :aria-label="t('app.uninstallPlugin', { name: plugin.name })"
      @click="emit('uninstall', plugin)"
    >{{ t('app.uninstall') }}</button>
  </div>
</template>
