<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { FavoriteMode } from '../../shared/contracts.js';
import type { FavoriteView } from '../favorites.js';
import { t } from '../i18n.js';

const props = defineProps<{
  view: FavoriteView;
  name?: string;
  language: string;
  initial?: FavoriteMode;
  choose: (mode: FavoriteMode) => Promise<boolean>;
  dialog?: boolean;
}>();
const emit = defineEmits<{ login: []; close: [] }>();
const modes = ['local', 'cloud', 'both'] as const;
const draft = ref(props.initial ?? props.view.mode);
const status = ref<'saved' | 'saveFailed'>();
const waitingForLogin = ref(false);
const signIn = computed(() => draft.value !== 'local' && !props.view.owner);

watch(() => props.view.owner, owner => {
  // After a QR login keep the user's draft, but still require explicit confirmation.
  if (!owner || !waitingForLogin.value) draft.value = props.view.mode;
  waitingForLogin.value = false;
  status.value = undefined;
});
watch(() => props.view.mode, mode => { draft.value = mode; });
watch(draft, () => { status.value = undefined; });

async function save(): Promise<void> {
  if (signIn.value) {
    waitingForLogin.value = true;
    emit('login');
    return;
  }
  const owner = props.view.owner;
  const saved = await props.choose(draft.value);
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
        <input v-model="draft" type="radio" :name="dialog ? 'favorite-popup' : 'favorite-settings'" :value="mode" :disabled="!view.ready || view.busy">
        <i class="fav-icon" aria-hidden="true"></i>
        <span>
          <strong>{{ t(`fav.${mode}`) }} <small v-if="view.mode === mode && !view.first">{{ t('fav.now') }}</small></strong>
          <span>{{ t(`fav.${mode}Hint`) }}</span>
        </span>
      </label>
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
