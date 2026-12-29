<script setup lang="ts">
import { t, type Language } from '../i18n.js';
defineProps<{ language: Language; busy: boolean; empty: boolean; more: boolean; failure?: 'refresh' | 'more' }>();
defineEmits<{ advance: [] }>();
</script>

<template>
  <div v-if="busy || empty || more || failure" class="discover-footer" role="status">
    <span v-if="busy" class="discover-loading">{{ t('discover.loading') }}</span>
    <template v-else-if="failure">
      <span>{{ t(empty ? 'discover.error' : failure === 'more' ? 'discover.moreError' : 'discover.stale') }}</span>
      <button class="text-button" @click="$emit('advance')">{{ t('app.retry') }}</button>
    </template>
    <span v-else-if="empty && !more">{{ t('discover.empty') }}</span>
    <button v-else class="secondary-button discover-more" @click="$emit('advance')">{{ t('discover.more') }}</button>
  </div>
</template>
