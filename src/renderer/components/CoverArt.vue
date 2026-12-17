<script setup lang="ts">
import { shallowRef } from 'vue';

defineProps<{ url?: string }>();
const failedUrl = shallowRef<string>();
</script>

<template>
  <span aria-hidden="true">
    <img v-if="url && url !== failedUrl" :key="url" :src="url" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" @error="failedUrl = url" />
  </span>
</template>
