<script setup lang="ts">
import { nextTick, ref, shallowRef, useTemplateRef } from 'vue';
import type { LocalPlaylist, Song } from '../../shared/contracts.js';
import { t, type MessageKey } from '../i18n.js';

type Action =
  | { kind: 'track'; song: Song; listId?: string }
  | { kind: 'choose'; songs: Song[] }
  | { kind: 'name'; songs?: Song[]; list?: LocalPlaylist }
  | { kind: 'manage'; list: LocalPlaylist }
  | { kind: 'removeTrack'; song: Song; listId: string }
  | { kind: 'removeList'; list: LocalPlaylist };

defineProps<{ lists: readonly LocalPlaylist[]; language: string }>();
const emit = defineEmits<{
  enqueue: [song: Song];
  add: [list: LocalPlaylist, songs: Song[]];
  create: [name: string, songs?: Song[]];
  rename: [id: string, name: string];
  removeTrack: [id: string, song: Song];
  removeList: [id: string];
}>();
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const input = useTemplateRef<HTMLInputElement>('input');
const step = shallowRef<Action>();
const name = ref('');
const previous: Action[] = [];
let trigger: HTMLElement | undefined;

function heading(action: Action): MessageKey {
  switch (action.kind) {
    case 'track': return 'app.trackOptions';
    case 'choose': return 'app.addToPlaylist';
    case 'name': return action.list ? 'app.renamePlaylist' : 'app.newPlaylist';
    case 'manage': return 'app.managePlaylist';
    case 'removeTrack': return 'app.removeTrack';
    case 'removeList': return 'app.removePlaylist';
  }
}

function show(action: Action): void {
  step.value = action;
  if (action.kind === 'name') name.value = action.list?.name ?? '';
  void nextTick(() => {
    const panel = dialog.value;
    if (!panel || step.value !== action) return;
    if (!panel.open) panel.showModal();
    panel.scrollTop = 0;
    panel.querySelector<HTMLElement>('#action-body :is(input,button)')?.focus();
  });
}

function open(action: Action, from: HTMLElement): void {
  trigger = from;
  previous.length = 0;
  show(action);
}
defineExpose({ open });

function advance(action: Action): void {
  if (step.value) previous.push(step.value);
  show(action);
}

function back(): void {
  const action = previous.pop();
  if (action) show(action);
  else dialog.value?.close();
}

function reset(): void {
  if (dialog.value?.open) return;
  previous.length = 0;
  step.value = undefined;
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  trigger = undefined;
}

function save(): void {
  const action = step.value;
  if (action?.kind !== 'name') return;
  const value = name.value.trim();
  if (!value) {
    input.value?.setCustomValidity(t('app.invalidName'));
    input.value?.reportValidity();
    return;
  }
  dialog.value?.close();
  if (action.list) emit('rename', action.list.id, value);
  else emit('create', value, action.songs);
}

function confirmRemoval(): void {
  const action = step.value;
  dialog.value?.close();
  if (action?.kind === 'removeList') emit('removeList', action.list.id);
  if (action?.kind === 'removeTrack') emit('removeTrack', action.listId, action.song);
}
</script>

<template>
  <dialog id="action-dialog" ref="dialog" class="dialog action-dialog" :lang="language"
    aria-labelledby="action-heading" :aria-describedby="step?.kind === 'removeList' || step?.kind === 'removeTrack' ? 'action-confirmation' : undefined"
    @close="reset">
    <template v-if="step">
      <div class="dialog-header">
        <button v-if="previous.length && step.kind !== 'removeList' && step.kind !== 'removeTrack'"
          class="icon-button" id="action-back" type="button" :aria-label="t('ui.back')" @click="back"></button>
        <h2 id="action-heading" aria-live="polite">{{ t(heading(step)) }}</h2>
        <button type="button" class="icon-button close-button" id="action-close" :aria-label="t('ui.close')" @click="dialog?.close()"></button>
      </div>
      <div id="action-body">
        <template v-if="step.kind === 'track'">
          <button class="action-choice song-action song-copy" @click="advance({ kind: 'choose', songs: [step.song] })">{{ t('ui.addToPlaylist') }}</button>
          <button class="action-choice song-action song-queue" @click="dialog?.close(); emit('enqueue', step.song)">{{ t('app.queueSong') }}</button>
          <button v-if="step.listId" class="action-choice song-action song-delete action-danger"
            @click="advance({ kind: 'removeTrack', listId: step.listId, song: step.song })">{{ t('app.removeTrack') }}</button>
        </template>
        <template v-else-if="step.kind === 'choose'">
          <button class="action-choice" @click="advance({ kind: 'name', songs: step.songs })">{{ t('app.createPlaylistChoice') }}</button>
          <button v-for="list in lists" :key="list.id" class="action-choice" :title="list.name"
            @click="dialog?.close(); emit('add', list, step.songs)">{{ list.name }}</button>
        </template>
        <form v-else-if="step.kind === 'name'" class="action-form" @submit.prevent="save">
          <label for="new-list-name">{{ t('app.playlistName') }}</label>
          <input id="new-list-name" ref="input" v-model="name" required maxlength="48" @input="input?.setCustomValidity('')" />
          <button type="submit" class="primary-button">{{ t(step.list ? 'app.save' : 'app.create') }}</button>
        </form>
        <template v-else-if="step.kind === 'manage'">
          <button class="action-choice" @click="advance({ kind: 'name', list: step.list })">{{ t('app.renamePlaylist') }}</button>
          <button class="action-choice action-danger" @click="advance({ kind: 'removeList', list: step.list })">{{ t('app.removePlaylist') }}</button>
        </template>
        <template v-else>
          <p class="dialog-copy" id="action-confirmation">{{ step.kind === 'removeList'
            ? t('app.confirmRemovePlaylist', { name: step.list.name })
            : t('app.confirmRemoveTrack', { title: step.song.title }) }}</p>
          <div class="confirmation-actions">
            <button class="secondary-button" id="action-cancel" @click="back">{{ t('ui.cancel') }}</button>
            <button class="secondary-button action-danger" id="action-confirm" @click="confirmRemoval">{{ t(heading(step)) }}</button>
          </div>
        </template>
      </div>
    </template>
  </dialog>
</template>
