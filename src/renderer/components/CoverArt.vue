<script setup lang="ts">
import { computed, shallowRef } from 'vue';

const { url, sample } = defineProps<{ url?: string; sample?: (image: HTMLImageElement) => void }>();
const failedUrl = shallowRef<string>();
const displayOnly = shallowRef<string>();
const canSample = computed(() => sample && url !== displayOnly.value);

function onError() {
  // A CDN may allow display but disallow reading pixels. Fall back to an ordinary image once.
  if (canSample.value && url?.startsWith('https://')) displayOnly.value = url;
  else failedUrl.value = url;
}
</script>

<template>
  <span aria-hidden="true">
    <img v-if="url && url !== failedUrl" :key="canSample ? 'sample:' + url : url"
      :crossorigin="canSample ? 'anonymous' : undefined" :src="url" alt="" loading="lazy" decoding="async"
      referrerpolicy="no-referrer" @load="canSample && sample?.($event.target as HTMLImageElement)" @error="onError" />
  </span>
</template>
