<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Playlist } from '../../shared/contracts.js';
import { cloudSongId } from '../../shared/favorites.js';
import { downloadableEpisode } from '../../shared/podcast-downloads.js';
import { coverFor } from '../dom.js';
import type { HeartState } from '../favorites.js';
import { heartLabel, heartPressed } from '../heart.js';
import { t, type Language } from '../i18n.js';
import { songKey } from '../library.js';
import { favoritePresentation, type TrackAction, type TrackAnchor, type TrackMenuControls } from '../track-menu.js';
import CoverArt from './CoverArt.vue';
import './track-menu.css';

type Branch = 'cloud' | 'local';
const props = defineProps<{
  anchor: TrackAnchor; menu: TrackMenuControls; language: Language; heart: HeartState;
  removable: boolean; downloadable: boolean;
}>();
const emit = defineEmits<{ choose: [action: TrackAction]; close: [] }>();
const api = window.music;
const { song, trigger, point } = props.anchor;
const favorites = computed(props.menu.favorites);
const owner = favorites.value.owner;
const id = cloudSongId(song);
const podcast = song.source === 'podcast';
const downloads = props.menu.podcasts;
if (podcast && downloads && !downloads.ready()) void downloads.refresh();
const command = computed(() => downloads?.command(downloads.find(song.id)) ?? 'one');
const canGenerate = !!api.lyricGeneration && song.durationMs > 0 && (song.source === 'netease' || song.source === 'plugin');
const favorite = computed(() => favoritePresentation(song, props.heart, props.menu.local(song), favorites.value));
const dislike = computed(() => props.menu.disliked(song));
const lists = computed(() => {
  const key = songKey(song);
  return props.menu.lists().map(list => ({ list, has: list.entries.some(row => songKey(row.song) === key) }));
});
const cloud = shallowRef<Playlist[]>();
const loading = ref(false);
const failed = ref(false);
const branch = ref<Branch>();
const main = ref<HTMLElement>();
const sub = ref<HTMLElement>();
const wrapper = ref<HTMLElement>();
const cloudEnabled = computed(() => !!(owner && id && api.ownedPlaylists && api.addPlaylistSong &&
  !favorites.value.accountUnknown && !props.menu.savingCloud()));
let from: HTMLButtonElement | undefined;
let openedAt: DOMRect;
let timer = 0;
let active = true;
let enterAfterLoad = false;

function close(focus = false) {
  if (!active) return;
  active = false;
  clearTimeout(timer);
  emit('close');
  if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
}
function choose(action: TrackAction) {
  if (!active || !trigger.getClientRects().length || favorites.value.owner !== owner) return close();
  if (typeof action !== 'string' && 'cloud' in action && !cloudEnabled.value) return;
  emit('choose', action);
}
function outside(event: Event) {
  if (!(event.target instanceof Node) || wrapper.value?.contains(event.target)) return;
  if (event.type === 'scroll') {
    // A scroll that brought the row into view can be dispatched one frame
    // after contextmenu. Only dismiss if the anchor actually moved.
    if (event.target !== document && !event.target.contains(trigger)) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.width && Math.abs(rect.top - openedAt.top) < 1 && Math.abs(rect.left - openedAt.left) < 1) return;
  }
  close();
}
function dismiss() { close(); }
watch(() => [favorites.value.owner, favorites.value.mode, favorites.value.accountUnknown] as const,
  (current, previous) => { if (current.some((v, i) => v !== previous[i])) close(); });

function fit(el: HTMLElement, x: number, y: number, alternate: number) {
  const left = x + el.offsetWidth + 8 > innerWidth ? alternate - el.offsetWidth : x;
  el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, left)) + 'px';
  el.style.top = Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, y)) + 'px';
}
function placeBranch() {
  if (!main.value || !sub.value || !from) return;
  const menu = main.value.getBoundingClientRect();
  fit(sub.value, menu.right + 3, from.getBoundingClientRect().top - 6, menu.left - 3);
}
function buttons(pane: HTMLElement) {
  return [...pane.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
}
function focusFirst(pane: HTMLElement) {
  (buttons(pane)[0] ?? pane).focus({ preventScroll: true });
  pane.scrollTop = 0;
}
async function loadCloud() {
  if (!cloudEnabled.value || !owner || !id || !api.ownedPlaylists || loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    const rows = await api.ownedPlaylists(owner, id);
    if (active) cloud.value = rows;
  } catch {
    if (active) failed.value = true;
  } finally {
    loading.value = false;
    await nextTick();
    if (active && branch.value === 'cloud' && sub.value) {
      placeBranch();
      if (enterAfterLoad) focusFirst(sub.value);
    }
  }
}
function collapse(focus = false) {
  clearTimeout(timer);
  branch.value = undefined;
  enterAfterLoad = false;
  if (focus) from?.focus({ preventScroll: true });
}
async function expand(button: HTMLButtonElement, enter = false) {
  clearTimeout(timer);
  if (!active || button.disabled) return;
  from = button;
  branch.value = button.dataset.branch as Branch;
  enterAfterLoad = enter;
  if (branch.value === 'cloud' && !cloud.value && !failed.value) void loadCloud();
  await nextTick();
  if (!sub.value) return;
  placeBranch();
  if (enter) focusFirst(sub.value);
}
function cancelHover() { clearTimeout(timer); }
function hover(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  const item = (event.target as HTMLElement).closest('button');
  clearTimeout(timer);
  if (item === from && branch.value) return;
  // A short grace period lets the pointer move diagonally into either flyout.
  timer = window.setTimeout(() => {
    if (item?.dataset.branch && !item.disabled) void expand(item);
    else collapse();
  }, 140);
}
function press(event: KeyboardEvent) {
  cancelHover();
  if (!main.value) return;
  const nested = sub.value?.contains(event.target as Node);
  const pane = nested ? sub.value! : main.value;
  const button = event.target instanceof HTMLButtonElement ? event.target : undefined;
  if (event.key === 'Tab') { close(true); return; }
  if (event.key === 'Escape' || event.key === 'ArrowLeft') {
    if (branch.value) collapse(true);
    else close(true);
  } else if (event.key === 'ArrowRight' && button?.dataset.branch) {
    void expand(button, true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    if (!nested) collapse();
    const options = buttons(pane);
    const index = button ? options.indexOf(button) : -1;
    const last = options.length - 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last :
      event.key === 'ArrowUp' ? (index <= 0 ? last : index - 1) : (index + 1) % options.length;
    options[next]?.focus();
  } else return;
  event.stopPropagation();
  event.preventDefault();
}

onMounted(() => {
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', 'track-menu');
  const rect = trigger.getBoundingClientRect();
  openedAt = rect;
  const pane = main.value!;
  const y = point?.y ?? (rect.bottom + 4 + pane.offsetHeight <= innerHeight ? rect.bottom + 4 : rect.top - 4 - pane.offsetHeight);
  fit(pane, point?.x ?? rect.left, y, point?.x ?? rect.right);
  if (point) pane.focus({ preventScroll: true });
  else focusFirst(pane);
  for (const name of ['pointerdown', 'focusin', 'scroll']) document.addEventListener(name, outside, true);
  window.addEventListener('resize', dismiss);
  window.addEventListener('blur', dismiss);
});
onBeforeUnmount(() => {
  active = false;
  trigger.removeAttribute('aria-expanded');
  trigger.removeAttribute('aria-controls');
  clearTimeout(timer);
  for (const name of ['pointerdown', 'focusin', 'scroll']) document.removeEventListener(name, outside, true);
  window.removeEventListener('resize', dismiss);
  window.removeEventListener('blur', dismiss);
});
</script>

<template>
  <Teleport to="body">
    <div ref="wrapper" :lang="language" class="track-popovers" role="region" :aria-label="t('app.trackOptions')"
      @contextmenu.prevent @keydown="press">
      <div ref="main" id="track-menu" class="track-popover" role="menu" tabindex="-1"
        :aria-label="t('app.trackActions', { title: song.title })" @pointerover="hover" @scroll="collapse()">
        <div class="track-popover-head" aria-hidden="true">
          <CoverArt :url="coverFor(song)" />
          <div><strong :title="song.title">{{ song.title }}</strong><small :title="song.artist">{{ song.artist }}</small></div>
        </div>
        <hr role="separator" />
        <button role="menuitem" data-command="play" @click="choose('play')">{{ t('ui.play') }}</button>
        <button role="menuitem" data-command="next" @click="choose('next')">{{ t('track.next') }}</button>
        <button role="menuitem" data-command="queue" @click="choose('queue')">{{ t('app.queueSong') }}</button>
        <hr role="separator" />
        <button v-if="podcast" role="menuitem" data-command="audio" :data-episode-command="command"
          :disabled="!downloads?.ready() || downloads.pending() || !downloadableEpisode(song) || command === 'verifying'"
          :title="!downloadableEpisode(song) ? t('podSave.needsId') : undefined"
          @click="choose('audio')">{{ t(`podSave.${command}`) }}</button>
        <button v-else role="menuitem" data-command="audio" :disabled="!downloadable || !id"
          :title="!downloadable || !id ? t('list.denied') : undefined" @click="choose('audio')">{{ t('track.audio') }}</button>
        <button v-if="!podcast" role="menuitem" data-command="lyrics" :disabled="!api.saveLyrics"
          @click="choose('lyrics')">{{ t('track.lyrics') }}</button>
        <button v-if="!podcast" role="menuitem" data-command="generate" :disabled="!canGenerate || menu.generating()"
          @click="choose('generate')">{{ t('track.generate') }}</button>
        <hr role="separator" />
        <button v-if="!podcast" role="menuitem" data-command="cloud" data-branch="cloud" aria-haspopup="menu"
          :aria-expanded="branch === 'cloud'" :aria-controls="branch === 'cloud' ? 'track-destinations' : undefined"
          :disabled="!cloudEnabled" :title="!id ? t('track.noId') : !owner ? t('track.login') : undefined"
          @click="expand($event.currentTarget as HTMLButtonElement, true)">{{ t('track.cloudLists') }}</button>
        <button role="menuitem" data-command="local" data-branch="local" aria-haspopup="menu"
          :aria-expanded="branch === 'local'" :aria-controls="branch === 'local' ? 'track-destinations' : undefined"
          @click="expand($event.currentTarget as HTMLButtonElement, true)">{{ t('track.localLists') }}</button>
        <button role="menuitemcheckbox" data-command="favorite" :data-heart="heart" :aria-checked="heartPressed(heart)"
          :disabled="heart === 'busy' || heart === 'unsupported'" :title="t(heartLabel(heart))" @click="choose('favorite')">
          {{ t(favorite.label) }}<small v-if="favorite.hint">{{ t(favorite.hint) }}</small>
        </button>
        <button v-if="id" role="menuitemcheckbox" data-command="dislike" :aria-checked="dislike"
          :title="t('track.hidden')" @click="choose('dislike')">
          {{ t(dislike ? 'track.undoDislike' : 'track.dislike') }}<small>{{ t('track.recommendations') }}</small>
        </button>
        <template v-if="removable">
          <hr role="separator" />
          <button role="menuitem" data-command="remove" @click="choose('remove')">{{ t('app.removeTrack') }}</button>
        </template>
      </div>
      <div v-if="branch" ref="sub" id="track-destinations" class="track-popover" role="menu" tabindex="-1"
        :data-kind="branch" :aria-label="t(branch === 'local' ? 'track.localLists' : 'track.cloudLists')"
        @pointerenter="cancelHover">
        <template v-if="branch === 'local'">
          <button role="menuitem" data-command="create" @click="choose('create')">{{ t('track.create') }}</button>
          <hr v-if="lists.length" role="separator" />
          <button v-for="{ list, has } in lists" :key="list.id" role="menuitem" :title="list.name"
            :disabled="has" :data-command="has ? 'added' : 'list'" @click="choose({ local: list })">
            <span>{{ list.name }}</span><small v-if="has">{{ t('track.already') }}</small>
          </button>
        </template>
        <template v-else-if="owner">
          <button v-if="failed" role="menuitem" data-command="retry" @click="enterAfterLoad = true; loadCloud()">{{ t('track.cloudRetry') }}</button>
          <button v-else-if="!cloud?.length" role="menuitem" :data-command="loading ? 'loading' : 'list'" disabled>
            {{ t(loading ? 'track.cloudLoading' : 'track.cloudEmpty') }}
          </button>
          <button v-for="list in cloud" :key="list.id" role="menuitem" :title="list.name"
            data-command="list" @click="choose({ cloud: list, owner })">
            <span>{{ list.name }}</span><small>{{ list.trackCount }}</small>
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>
