<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { FavoriteMode } from '../../shared/contracts.js';
import type { FavoriteView } from '../favorites.js';
import { t } from '../i18n.js';

const props = defineProps<{
  view: FavoriteView;
  name?: string;
  language: string;
  initial?: FavoriteMode;
  initialMerge?: boolean;
  choose: (mode: FavoriteMode, merge?: boolean) => Promise<boolean>;
  dialog?: boolean;
}>();
const emit = defineEmits<{ login: []; close: [] }>();
const modes = ['local', 'cloud', 'both'] as const;
const draft = ref(props.initial ?? props.view.mode);
const merge = ref(props.initialMerge ?? (draft.value !== 'both' && props.view.merged));
const status = ref<'saved' | 'saveFailed'>();
const waitingForLogin = ref(false);
const signIn = computed(() => (draft.value !== 'local' || merge.value) && !props.view.owner);

function reset(): void {
  draft.value = props.view.mode;
  merge.value = draft.value !== 'both' && props.view.merged;
  status.value = undefined;
  waitingForLogin.value = false;
}
const settings = props.dialog ? null : document.getElementById('appearance-settings-dialog');
onMounted(() => settings?.addEventListener('close', reset));
onUnmounted(() => settings?.removeEventListener('close', reset));
watch([() => props.view.owner, () => props.view.mode, () => props.view.merged], ([owner], [previous]) => {
  // After a QR login keep the user's draft, but still require explicit confirmation.
  if (owner === previous && draft.value === props.view.mode && (draft.value === 'both' || merge.value === props.view.merged)) return;
  if (owner && !previous && waitingForLogin.value) {
    waitingForLogin.value = false;
    status.value = undefined;
    return;
  }
  reset();
});
watch([draft, merge], () => {
  waitingForLogin.value = false;
  status.value = undefined;
});

async function save(): Promise<void> {
  if (signIn.value) {
    waitingForLogin.value = true;
    emit('login');
    return;
  }
  const owner = props.view.owner;
  const saved = await props.choose(draft.value, merge.value && draft.value !== 'both');
  if (props.view.owner !== owner) return;
  status.value = saved ? 'saved' : 'saveFailed';
  if (saved && props.dialog) emit('close');
}
</script>

<template>
  <div class="fav-choice" :lang="language">
    <div class="fav-owner">
      <span>{{ view.owner ? t('fav.linked', { name: name ?? '' }) : t(view.accountUnknown ? 'fav.accountUnknown' : 'fav.guest') }}</span>
      <span>{{ t('fav.localCount', { count: view.localCount }) }}</span>
    </div>
    <div class="fav-options" role="radiogroup" :aria-label="t('fav.title')">
      <label v-for="mode in modes" :key="mode" :data-mode="mode" :class="{ selected: draft === mode }">
        <input v-model="draft" type="radio" :name="dialog ? 'favorite-popup' : 'favorite-settings'" :value="mode"
          :disabled="!view.ready || view.busy" @change="merge = false">
        <i class="fav-icon" aria-hidden="true"></i>
        <span>
          <strong>{{ t(`fav.${mode}`) }} <small v-if="view.mode === mode && !view.first">{{ t('fav.now') }}</small></strong>
          <span>{{ t(`fav.${mode}Hint`) }}</span>
        </span>
      </label>
    </div>
    <div class="fav-display">
      <label v-if="draft !== 'both'" class="fav-merge-choice">
        <span><strong>{{ t('fav.merge') }}</strong><span>{{ t(`fav.merge.${draft}`) }}</span></span>
        <input v-model="merge" type="checkbox" role="switch" :aria-label="t('fav.merge')" :disabled="!view.ready || view.busy">
      </label>
      <p v-else>{{ t('fav.merge.both') }}</p>
      <p v-if="(merge || draft === 'both') && view.counts.all != null && view.counts.common != null && view.read === 'ready'">
        {{ t('fav.overlap', { count: view.counts.all, overlap: view.counts.common }) }}
      </p>
    </div>
    <p class="fav-footnote">{{ t('fav.keep') }} {{ signIn ? t('fav.loginNote') : t('fav.noFiles') }}</p>
    <p v-if="status" role="status" class="fav-feedback" :class="{ error: status === 'saveFailed' }">{{ t(`fav.${status}`) }}</p>
    <footer>
      <button v-if="dialog" class="text-button" type="button" :disabled="view.saving" @click="emit('close')">{{ t('fav.cancel') }}</button>
      <button class="primary-button fav-save" type="button" :disabled="!view.ready || view.busy" @click="save">
        {{ t(!view.ready ? 'fav.reading' : view.saving ? 'fav.saving' : signIn ? 'fav.login' : 'fav.choose') }}
      </button>
    </footer>
  </div>
</template>
