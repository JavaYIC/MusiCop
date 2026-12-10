<script setup lang="ts">
import { shallowRef } from 'vue';

defineProps<{ url?: string; symbol: string }>();
const failedUrl = shallowRef<string>();
</script>

<template>
  <span aria-hidden="true">
    {{ symbol }}
    <img v-if="url && url !== failedUrl" :key="url" :src="url" alt="" loading="lazy" @error="failedUrl = url" />
  </span>
</template>
