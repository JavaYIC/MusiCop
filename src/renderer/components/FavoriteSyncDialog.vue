<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import type { Song } from '../../shared/contracts.js';
import type { SyncState } from '../favorite-sync.js';
import { defaultSelection, selectedChanges, syncGroups, type SyncGroup, type SyncPlan } from '../favorite-sync-plan.js';
import { t } from '../i18n.js';
import './favorite-sync.css';

const props = defineProps<{ state?: SyncState; name?: string; language: string }>();
const emit = defineEmits<{ preview: []; apply: [plan: SyncPlan, selection: ReadonlySet<string>]; cancel: [] }>();
const dialog = ref<HTMLDialogElement>();
const heading = ref<HTMLElement>();
const content = ref<HTMLElement>();
const reviewing = ref(false);
const tab = ref<SyncGroup>('local');
const page = ref(0);
const query = ref('');
const selected = shallowRef(new Set<string>());
const pageSize = 32;
const plan = computed(() => props.state?.phase === 'preview' ? props.state.plan : undefined);
const aligned = computed(() => syncGroups.every(key => !plan.value?.[key].length));
const canReview = computed(() => selected.value.size > 0 || plan.value?.historyChanged);
const changes = computed(() => plan.value && selectedChanges(plan.value, selected.value));
const held = computed(() => plan.value?.conflict.filter(row => !selected.value.has(row.id)).length ?? 0);
const filtered = computed(() => {
  const rows = plan.value?.[tab.value] ?? [];
  const search = query.value.trim().toLowerCase();
  if (!search) return rows;
  return rows.filter(row => row.id.includes(search) ||
    [row.song?.title, row.song?.artist, row.song?.album].some(text => text?.toLowerCase().includes(search)));
});
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)));
const visible = computed(() => filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize));
const checked = computed(() => filtered.value.filter(row => selected.value.has(row.id)).length);
const stage = computed(() => reviewing.value && plan.value ? 'review' : props.state?.phase);

watch(plan, next => {
  reviewing.value = false;
  selected.value = next ? defaultSelection(next) : new Set();
  tab.value = next ? syncGroups.find(key => next[key].length) ?? 'local' : 'local';
  query.value = '';
  page.value = 0;
});
watch(tab, () => { query.value = ''; });
watch([query, tab], () => { page.value = 0; });
watch([page, tab, stage], () => { if (content.value) content.value.scrollTop = 0; }, { flush: 'post' });
watch(stage, async next => {
  await nextTick();
  if (!next) { dialog.value?.close(); return; }
  if (!dialog.value?.open) dialog.value?.showModal();
  heading.value?.focus({ preventScroll: true });
}, { flush: 'post' });

function toggle(id: string): void {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function toggleGroup(): void {
  if (tab.value !== 'local' && tab.value !== 'cloud') return;
  const next = new Set(selected.value);
  const clear = checked.value === filtered.value.length;
  for (const row of filtered.value) {
    if (clear) next.delete(row.id);
    else next.add(row.id);
  }
  selected.value = next;
}

function cancel(): void {
  if (reviewing.value && plan.value) reviewing.value = false;
  else emit('cancel');
}

function trackInfo(song: Song): string {
  const secs = Math.round(song.durationMs / 1000);
  const duration = secs > 0 ? Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') : '';
  return [song.artist, song.album, duration, song.source === 'netease' && '#' + song.id].filter(Boolean).join(' · ');
}
</script>

<template>
  <dialog ref="dialog" class="dialog fav-dialog" id="favorite-sync-dialog" :lang="language"
    :data-stage="stage" :data-result="state?.phase === 'result' ? state.reason : undefined"
    aria-labelledby="sync-heading" @cancel.prevent="cancel()">
    <template v-if="state">
      <header class="sync-header">
        <div class="sync-eyebrow">
          <i class="fav-icon" aria-hidden="true"></i>{{ t('sync.title') }}
          <span :title="name">{{ t('fav.linked', { name: name ?? '' }) }}</span>
        </div>
        <h2 id="sync-heading" ref="heading" tabindex="-1">
          <template v-if="state.phase === 'reading'">{{ t('sync.reading') }}</template>
          <template v-else-if="state.phase === 'applying'">{{ t(state.stopping ? 'sync.stopping' : `sync.${state.step}`) }}</template>
          <template v-else-if="state.phase === 'result'">{{ t(state.reason === 'done' ? 'sync.complete' : 'sync.attention') }}</template>
          <template v-else-if="reviewing">{{ t(selected.size ? 'sync.reviewTitle' : 'sync.recordTitle') }}</template>
          <template v-else>{{ t('sync.preview') }}<small>{{ t('sync.shared', { n: state.plan.shared }) }}</small></template>
        </h2>
      </header>
      <template v-if="plan && changes">
        <div v-if="!reviewing" class="sync-workspace">
          <div class="sync-groups" role="group" :aria-label="t('sync.preview')">
            <button v-for="key in syncGroups" :key="key" type="button" :data-group="key" :aria-pressed="tab === key"
              @click="tab = key">
              <i class="fav-icon" aria-hidden="true"></i>
              <span>{{ t(`sync.group.${key}`) }}</span>
              <strong>{{ plan[key].length }}</strong>
            </button>
          </div>
          <p v-if="aligned" class="sync-help">{{ t(plan.shared ? 'sync.aligned' : 'sync.noSongs') }}</p>
          <p v-else-if="tab === 'conflict' && plan.conflict.length" class="sync-help">{{ t('sync.keep') }}</p>
          <p v-else-if="!changes.valid" class="sync-help error">{{ t('sync.capacity', { n: plan.capacity }) }}</p>
          <p v-else-if="plan.capacity < plan.local.length && tab === 'local'" class="sync-help">{{ t('sync.subset', { n: plan.capacity }) }}</p>
          <p v-else class="sync-help">{{ t(plan.hasHistory ? 'sync.safe' : 'sync.initial') }}</p>
          <div class="sync-tools">
            <label v-if="(tab === 'local' || tab === 'cloud') && filtered.length">
              <input id="sync-bulk" type="checkbox" :checked="checked === filtered.length"
                :indeterminate="checked > 0 && checked < filtered.length" @change="toggleGroup">
              {{ t('sync.selectAll', { n: filtered.length }) }}
            </label>
            <input v-if="plan[tab].length > 10" v-model="query" id="sync-search" type="search"
              :aria-label="t('sync.search')" :placeholder="t('sync.search')" maxlength="120">
            <button v-if="selected.size || plan.cloud.length || (plan.local.length && plan.local.length <= plan.capacity)"
              type="button" class="text-button" id="sync-clear" @click="selected = selected.size ? new Set() : defaultSelection(plan)">
              {{ t(selected.size ? 'sync.clear' : 'sync.restore') }}
            </button>
          </div>
          <div ref="content" class="sync-list" tabindex="0" :aria-label="t(`sync.group.${tab}`)" role="region">
            <label v-for="item in visible" :key="item.id" :data-sync-id="item.id" class="sync-track"
              :data-reason="item.reason" :data-to="item.to" :data-selected="!!item.to && selected.has(item.id)">
              <input v-if="item.to" type="checkbox" :checked="selected.has(item.id)" @change="toggle(item.id)">
              <i v-else class="fav-icon" aria-hidden="true"></i>
              <span class="sync-copy">
                <strong>{{ item.song?.title ?? t('sync.unknownSong', { id: item.id }) }}</strong>
                <small v-if="item.song">{{ trackInfo(item.song) }}</small>
                <small v-if="item.reason === 'edition' && item.counterpart" class="sync-reason">
                  {{ t('sync.edition', { other: trackInfo(item.counterpart) }) }}
                </small>
                <small v-else-if="item.reason" class="sync-reason">{{ t(`sync.${item.reason}`) }}</small>
              </span>
              <span v-if="item.to && tab === 'conflict'" class="sync-side">{{ t(`sync.group.${item.to}`) }}</span>
            </label>
            <p v-if="!visible.length" class="sync-empty">
              {{ t(aligned && plan.shared ? 'sync.history' : query ? 'sync.noMatches' : 'sync.empty') }}
            </p>
          </div>
          <div class="sync-pager" v-if="pageCount > 1">
            <button type="button" class="text-button" :disabled="page === 0" @click="page--">{{ t('sync.previous') }}</button>
            <span>{{ page + 1 }} / {{ pageCount }}</span>
            <button type="button" class="text-button" :disabled="page + 1 === pageCount" @click="page++">{{ t('sync.next') }}</button>
          </div>
        </div>
        <div v-else class="sync-body">
          <div v-if="selected.size" class="sync-totals">
            <div v-for="key in (['local', 'cloud'] as const)" :key="key" :data-direction="key">
              <i class="fav-icon" aria-hidden="true"></i>
              <span>{{ t(`sync.group.${key}`) }}</span>
              <strong>+{{ changes[key].length }}</strong>
            </div>
          </div>
          <p v-if="held || plan.skipped.length">{{ t('sync.hold', { n: held, skipped: plan.skipped.length }) }}</p>
          <p>{{ t('sync.safe') }}</p>
          <p>{{ t('sync.history') }}</p>
        </div>
        <footer>
          <span v-if="!reviewing" class="sync-selection" role="status" :class="{ error: !changes.valid }">
            {{ changes.valid ? t('sync.selection', { local: changes.local.length, cloud: changes.cloud.length })
              : t('sync.capacity', { n: plan.capacity }) }}
          </span>
          <button :class="canReview ? 'text-button' : 'primary-button'" id="sync-cancel" type="button" @click="cancel()">
            {{ t(reviewing ? 'sync.back' : canReview ? 'fav.cancel' : 'sync.close') }}
          </button>
          <button v-if="!reviewing && canReview" id="sync-review" type="button" class="primary-button" :disabled="!changes.valid" @click="reviewing = true">
            {{ t(selected.size ? 'sync.review' : 'sync.record') }}
          </button>
          <button v-else-if="reviewing" id="sync-apply" type="button" class="primary-button" :disabled="!changes.valid"
            @click="emit('apply', plan, selected)">
            {{ selected.size ? t('sync.add', { n: selected.size }) : t('sync.record') }}
          </button>
        </footer>
      </template>
      <template v-else-if="state.phase === 'result'">
        <div class="sync-body" role="status">
          <strong v-if="state.selected">{{ t('sync.confirmed', { local: state.local, cloud: state.cloud }) }}</strong>
          <p v-if="state.selected > state.local + state.cloud">
            {{ t('sync.remaining', { pending: state.submitted - state.cloud, left: state.selected - state.local - state.cloud }) }}
          </p>
          <p>{{ t(`sync.result.${state.reason}`) }}</p>
        </div>
        <footer>
          <button class="text-button" id="sync-again" type="button" @click="emit('preview')">{{ t('sync.again') }}</button>
          <button class="primary-button" id="sync-close" type="button" @click="emit('cancel')">{{ t('sync.close') }}</button>
        </footer>
      </template>
      <template v-else-if="state.phase === 'reading' || state.phase === 'applying'">
        <div class="sync-body" role="status">
          <div class="sync-progress">
            <progress :max="state.total || 1" :value="state.total ? state.count : undefined" :aria-label="t('sync.title')"></progress>
            <span v-if="state.total">{{ state.count }} / {{ state.total }}</span>
          </div>
          <p>{{ t(state.phase === 'reading' ? 'sync.readOnly' : 'sync.noUndo') }}</p>
        </div>
        <footer>
          <button type="button" id="sync-stop" class="secondary-button"
            :disabled="state.phase === 'applying' && state.stopping" @click="emit('cancel')">
            {{ t(state.phase === 'reading' ? 'fav.cancel' : 'sync.stop') }}
          </button>
        </footer>
      </template>
    </template>
  </dialog>
</template>
