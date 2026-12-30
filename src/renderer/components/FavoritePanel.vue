<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { FavoriteMode } from '../../shared/contracts.js';
import { cloudSongId } from '../../shared/favorites.js';
import type { FavoriteAction, FavoriteView } from '../favorites.js';
import { favoriteFilters, type FavoriteFilter } from '../favorite-index.js';
import { t } from '../i18n.js';
import FavoriteChoice from './FavoriteChoice.vue';
import FavoriteSyncDialog from './FavoriteSyncDialog.vue';
import type { SyncPlan } from '../favorite-sync-plan.js';
import './favorites.css';

const props = defineProps<{
  view: FavoriteView;
  name?: string;
  language: string;
  choose: (mode: FavoriteMode, merge?: boolean) => Promise<boolean>;
}>();
const emit = defineEmits<{
  login: []; refresh: []; closeManager: []; select: [action: FavoriteAction]; filter: [filter: FavoriteFilter];
  previewSync: []; applySync: [plan: SyncPlan, selection: ReadonlySet<string>]; cancelSync: [];
}>();
const setup = ref<HTMLDialogElement>();
const manage = ref<HTMLDialogElement>();
const initial = ref<FavoriteMode>();
const initialMerge = ref(false);
const syncIntro = ref(false);
const modes = ['local', 'cloud', 'both'] as const;

async function open(mode: FavoriteMode, merge = props.view.merged, forSync = false): Promise<void> {
  syncIntro.value = forSync;
  initial.value = mode;
  initialMerge.value = mode !== 'both' && merge;
  await nextTick();
  setup.value?.showModal();
}

watch(() => props.view.manager, manager => {
  if (manager && !manage.value?.open) manage.value?.showModal();
  if (!manager) manage.value?.close();
}, { flush: 'post' });
</script>

<template>
  <Teleport to="#favorite-first-run">
    <section v-if="view.first" class="fav-welcome" :lang="language" aria-labelledby="fav-intro">
      <div>
        <h2 id="fav-intro">{{ t('fav.question') }}</h2>
        <p>{{ t('fav.hint') }}</p>
      </div>
      <div class="fav-picks">
        <button v-for="mode in modes" :key="mode" :data-mode="mode" :disabled="!view.ready || view.busy"
          type="button" :title="t(`fav.${mode}Hint`)" @click="open(mode)">
          <i class="fav-icon" aria-hidden="true"></i>{{ t(`fav.${mode}`) }}
        </button>
      </div>
      <button class="text-button fav-later" type="button" :disabled="!view.ready || view.busy" @click="choose('local')">{{ t('fav.later') }}</button>
    </section>
  </Teleport>
  <Teleport to="#favorite-settings">
    <FavoriteChoice :view="view" :name="name" :choose="choose" :language="language" @login="emit('login')" />
  </Teleport>
  <Teleport to="#favorite-toolbar">
    <button v-if="!view.accountUnknown" id="favorite-sync" type="button" aria-haspopup="dialog"
      :disabled="!view.ready || view.busy || view.readOnly || view.read === 'loading'"
      :title="t(view.readOnly ? 'app.storageUnavailable' : 'sync.title')"
      @click="view.mode === 'both' ? emit('previewSync') : open('both', false, true)">
      <i class="fav-icon" aria-hidden="true"></i>{{ t('sync.open') }}
    </button>
    <button v-if="!view.merged && !view.accountUnknown" id="favorite-merge-open" type="button" aria-haspopup="dialog"
      :disabled="!view.ready || view.busy" @click="open(view.mode, true)">
      <i class="fav-icon" aria-hidden="true"></i>{{ t('fav.merge') }}
    </button>
    <button v-if="view.mode !== 'local' || view.merged || view.accountUnknown" id="favorite-refresh" class="icon-button" type="button"
      :title="t('fav.refresh')" :aria-label="t('fav.refresh')" :disabled="view.busy || view.read === 'loading'"
      @click="emit('refresh')"><i class="fav-icon" aria-hidden="true"></i>{{ t('fav.refresh') }}</button>
    <button id="favorite-configure" type="button" :data-mode="view.mode" aria-haspopup="dialog"
      :title="t('fav.title')" @click="open(view.mode)">
      <i class="fav-icon" aria-hidden="true"></i>{{ t(`fav.${view.mode}`) }}
    </button>
  </Teleport>
  <Teleport to="#favorite-status">
    <div v-if="view.accountUnknown" class="fav-summary" role="status">
      <span class="error">{{ t('fav.accountUnknown') }}</span>
    </div>
  </Teleport>
  <Teleport to="#favorite-filter-host">
    <div v-if="view.merged" class="fav-filter-bar" :lang="language">
      <div id="favorite-filters" role="group" :aria-label="t('fav.filter')">
        <button v-for="filter in favoriteFilters" :key="filter" type="button" :data-filter="filter"
          :aria-pressed="view.filter === filter"
          :disabled="view.counts[filter] == null && filter !== 'all'"
          @click="emit('filter', filter)">
          <span>{{ t(`fav.source.${filter}`) }}</span>
          <span class="fav-count">{{ view.counts[filter] ?? '—' }}</span>
        </button>
      </div>
      <p class="fav-guide">{{ t(`fav.guide.${view.mode}`) }}</p>
    </div>
  </Teleport>
  <Teleport to="#favorite-status">
    <div v-if="!view.accountUnknown && (view.mode !== 'local' || view.merged)" class="fav-summary" role="status" :lang="language">
      <span v-if="view.read === 'loading' || view.page === 'loading'">{{ t('fav.loading') }}</span>
      <span v-else-if="view.read === 'failed'" class="error">{{ t(view.cloudCount == null ? 'fav.unconfirmed' : 'fav.stale') }}</span>
      <span v-else-if="view.page === 'failed'" class="error">{{ t('fav.pageFailed') }}</span>
      <span v-if="view.missing">{{ t('fav.missing', { count: view.missing }) }}</span>
    </div>
  </Teleport>
  <dialog ref="setup" id="favorite-setup" class="dialog fav-dialog" aria-labelledby="fav-heading"
    :lang="language" @close="initial = undefined" @cancel="view.saving && $event.preventDefault()">
    <template v-if="initial">
      <div class="fav-heading">
        <span>{{ t(syncIntro ? 'sync.title' : view.first ? 'fav.first' : 'fav.title') }}</span>
        <h2 id="fav-heading">{{ t('fav.question') }}</h2>
        <p v-if="syncIntro">{{ t('sync.enable') }}</p>
      </div>
      <FavoriteChoice :view="view" :name="name" :choose="choose" :initial="initial" :initial-merge="initialMerge" dialog :language="language"
        @login="emit('login')" @close="setup?.close()" />
    </template>
  </dialog>
  <FavoriteSyncDialog :state="view.sync" :name="name" :language="language"
    @preview="emit('previewSync')" @apply="(plan, selection) => emit('applySync', plan, selection)" @cancel="emit('cancelSync')" />
  <dialog ref="manage" id="favorite-manage" class="dialog fav-dialog" :lang="language" aria-labelledby="fav-song"
    @cancel.prevent="emit('closeManager')">
    <template v-if="view.manager">
      <div class="fav-heading">
        <span>{{ t('fav.manage') }}</span>
        <h2 id="fav-song">{{ view.manager.song.title }}</h2>
        <p>{{ view.manager.song.artist }}</p>
      </div>
      <p class="fav-context">
        {{ t(!cloudSongId(view.manager.song) ? 'fav.unavailable' : view.read !== 'ready' ? 'fav.solo'
          : view.manager.actions.includes('removeBoth') ? 'fav.where'
          : view.manager.actions.includes('addCloud') ? 'fav.here' : 'fav.there') }}
      </p>
      <div class="fav-actions">
        <button v-for="action in view.manager.actions" :key="action" :data-action="action" type="button"
          :data-mode="action.endsWith('Both') ? 'both' : action.endsWith('Cloud') ? 'cloud' : 'local'"
          @click="emit('select', action)">
          <i class="fav-icon" aria-hidden="true"></i>{{ t(`fav.${action}`) }}
        </button>
      </div>
      <footer><button type="button" class="text-button" autofocus @click="emit('closeManager')">{{ t('fav.cancel') }}</button></footer>
    </template>
  </dialog>
</template>
