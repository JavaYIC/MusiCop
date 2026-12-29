<script setup lang="ts">
import { ref, watch } from 'vue';
import { t } from '../i18n.js';

const props = defineProps<{ label: string; query: string }>();
const emit = defineEmits<{ search: [value: string] }>();
const input = ref<HTMLInputElement>();
const draft = ref(props.query);
watch(() => props.query, value => { draft.value = value; });
function clear() {
  draft.value = '';
  emit('search', '');
  input.value?.focus();
}
function changed(event: Event) {
  if (!(event.target as HTMLInputElement).value && props.query) clear();
}
</script>

<template>
  <form role="search" class="chart-filter" @submit.prevent="emit('search', draft.trim())">
    <input v-model="draft" ref="input" type="search" :placeholder="label" :aria-label="label"
      autocomplete="off" maxlength="80" @keydown.esc.stop="clear" @input="changed" />
    <button v-if="draft || query" type="button" class="icon-button close-button" :aria-label="t('discover.clear')" @click="clear"></button>
    <button class="icon-button catalog-submit" type="submit" :aria-label="label"></button>
  </form>
</template>
