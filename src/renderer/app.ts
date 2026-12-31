import { computed, createApp, h, nextTick, shallowRef, type VNode } from 'vue';
import type { DesktopCommand, DesktopOffsetChange, DesktopWindowState, LibraryEntry, LocalPlaylist, Playlist, PluginInfo, RendererMusicApi, Song, UiAppearance, UserLibrary } from '../shared/contracts.js';
import { AppearanceController } from './appearance.js';
import { NowPage } from './refined/now-page.js';
import PlaylistActions from './components/PlaylistActions.vue';
import type { TrackMenuControls } from './track-menu.js';
import PlaylistCatalog from './components/PlaylistCatalog.vue';
import PlaylistPage from './components/PlaylistPage.vue';
import type { PlaylistPageInfo } from './playlist-page.js';
import { playlistEntries } from '../shared/playlist-detail.js';
import { adaptiveMinimum, fitMiniWidth, miniLayout } from '../shared/mini-layout.js';
import CoastHome from './components/CoastHome.vue';
import ChartBrowser from './components/ChartBrowser.vue';
import PlaylistSquare from './discovery/PlaylistSquare.vue';
import ArtistBrowser from './discovery/ArtistBrowser.vue';
import LocalBrowser from './discovery/LocalBrowser.vue';
import type { ArtistDetail, Podcast } from '../shared/discovery.js';
import PodcastBrowser from './discovery/PodcastBrowser.vue';
import { createPodcastDownloads } from './discovery/podcast-downloads.js';
import { chartSongIndex, type ChartEntry } from '../shared/charts.js';
import PluginList from './components/PluginList.vue';
import LyricPlugins from './components/LyricPlugins.vue';
import PalettePlugin from './components/PalettePlugin.vue';
import { connectPalette } from './palette/controller.js';
import { lyricPreferences } from './lyrics.js';
import { activeCue } from '../shared/lyric-display.js';
import { lyricJobs } from './lyric-jobs.js';
import { clearWords, renderWords, syncWords } from './timed-lyrics.js';
import type { LyricPreferences } from '../shared/contracts.js';
import SidebarPlaylists from './components/SidebarPlaylists.vue';
import { trackLists, type CatalogControls } from './track-list.js';
import { trackCache } from './playlist-cache.js';
import { dismissPlaylistPreview } from './playlist-hover.js';
import { bindSearch } from './search-history.js';
import { bindQueuePanel } from './queue-panel.js';
import './shell-chrome.css';
import './library-player.css';
import { coverFor, errorDetail, get, message } from './dom.js';
import { clearLocalization, getLanguage, localize, localizeAttribute, onLanguageChange, t, translateApiMessage, type MessageKey } from './i18n.js';
import { Library, songKey } from './library.js';
import { Favorites } from './favorites.js';
import { heartLabel, heartPressed } from './heart.js';
import FavoritePanel from './components/FavoritePanel.vue';
import { Login } from './login.js';
import { Player } from './player.js';
import { flushSaves, SaveQueue } from './save-queue.js';
import { mountUpdater } from './update.js';

declare global {
  interface Window {
    music: RendererMusicApi;
    onDesktopLyricsOffset?(listener: (change: DesktopOffsetChange) => void): void;
  }
}

const primaryViews = ['charts', 'square', 'artists', 'podcasts', 'playlists', 'collection', 'recent', 'files', 'plugins'] as const;
type Route =
  | { view: 'home' | typeof primaryViews[number] }
  | { view: 'search'; query: string }
  | { view: 'artist' | 'album'; detail: ArtistDetail }
  | { view: 'podcast'; show: Podcast }
  | { view: 'remote'; playlist: Playlist; origin?: 'home' | 'charts' | 'square' }
  | { view: 'local'; id: string };

const api = window.music;
const root = document.documentElement;
const searchInput = get<HTMLInputElement>('search-input');
const playSamples = get<HTMLButtonElement>('play-samples');
const refreshButton = get<HTMLButtonElement>('refresh-playlists');
const queueDialog = get<HTMLDialogElement>('queue-dialog');
const actions = shallowRef<InstanceType<typeof PlaylistActions>>();
const installButton = get<HTMLButtonElement>('install-plugin');
const routes: Route[] = [{ view: 'home' }];
const viewIds = ['search', ...primaryViews] as const;
const apiMessages = new Map<string, { raw: string; error: boolean }>();
let elapsedRoute = 0;
let routeIndex = 0;
let route: Route = routes[0];
const playlistList = shallowRef<readonly Playlist[]>([]);
const pluginList = shallowRef<readonly PluginInfo[]>([]);
const pluginBusy = shallowRef(false);
const blankPage: PlaylistPageInfo = { kind: 'remote', identity: '', title: '', rows: [] };
const detail = shallowRef<PlaylistPageInfo>(blankPage);
const collection = shallowRef<PlaylistPageInfo>({ ...blankPage, kind: 'favorites' });
let homeSongs: Song[] | undefined;
let noticeTimer: number | undefined;
let pluginRequest = 0;
let lastPlayed = '';
let desktopSnapshot = '';

const state = await api.uiState();
const palette = connectPalette(api);
let awaitingAccountCover = !!state.library.lastSelection?.fromAccount;
const storageBanner = get('storage-warning');
const storageRetry = get<HTMLButtonElement>('retry-storage');
const failedSaves = new Set<string>();
let changedWhileReadOnly = false;
function storageChanged(section: string, failed: boolean): void {
  if (failed) failedSaves.add(section);
  else failedSaves.delete(section);
  storageBanner.hidden = !failedSaves.size;
  if (failedSaves.size) localize(get('storage-message'), 'app.unsaved');
  else notify(t('app.saved'));
}
const appearanceWrites = new SaveQueue<UiAppearance>(value => api.saveAppearance(value),
  failed => storageChanged('appearance', failed));
const libraryWrites = new SaveQueue<UserLibrary>(value => api.saveLibrary(value),
  failed => storageChanged('library', failed));
async function flushChanges(): Promise<boolean> {
  checkpointPlayback();
  const saved = await flushSaves(appearanceWrites, libraryWrites);
  return saved && !changedWhileReadOnly;
}
storageRetry.addEventListener('click', async () => {
  storageRetry.disabled = true;
  try { await flushChanges(); }
  finally { storageRetry.disabled = false; }
});
const appearances = new AppearanceController(state.appearance, (appearance) => {
  if (state.storageStatus === 'unavailable') changedWhileReadOnly = true;
  else appearanceWrites.submit(appearance);
  const next = lyricPreferences(appearance);
  if ((Object.keys(next) as (keyof LyricPreferences)[]).some(key => lyricSettings.value[key] !== next[key])) {
    lyricSettings.value = next;
    player.lyricsPanel.update(next);
  }
  nowPage.apply();
  publishTimeline();
});
const language = shallowRef(getLanguage());
if (state.storageStatus === 'unavailable') {
  storageBanner.hidden = false;
  storageRetry.hidden = true;
  localize(get('storage-message'), 'app.storageUnavailable');
} else if (state.storageStatus === 'recovered') notify(t('app.storageRecovered'));
const library = new Library(state.library, value => {
  if (state.storageStatus === 'unavailable') changedWhileReadOnly = true;
  else libraryWrites.submit(value);
}, libraryChanged, () => notify(t('app.limitReached')));
const likedEntries = shallowRef(library.value.liked);
const localKeys = computed(() => new Set(likedEntries.value.map(({ song }) => songKey(song))));
const favorites = new Favorites(api, state, library,
  async () => !changedWhileReadOnly && await libraryWrites.flush(),
  favoriteChanged, key => notify(t(`fav.${key}`)));
const favoriteView = shallowRef(favorites.view);
api.onBeforeClose?.(() => {
  favorites.cancelSync();
  return flushChanges();
});
const hearts = shallowRef(favorites.hearts(localKeys.value));
const toggleFavorite = (song: Song) => {
  if (favoriteView.value.accountUnknown) void retryFavoriteAccount();
  else void favorites.toggle(song);
};
const playhead = shallowRef<{ key?: string; index: number }>({ index: -1 });
const playbackActive = shallowRef(false);
const queueWords = shallowRef(false);
const fmTracks = shallowRef<readonly Song[]>();
const localPlaylists = shallowRef(library.value.lists);
const hiddenIds = shallowRef(library.value.hiddenRecommendations);
const hiddenRecommendations = computed(() => new Set(hiddenIds.value));
const pinnedPlaylists = shallowRef(library.value.pinned);
const activeLocalPlaylist = shallowRef<string>();
const activePinnedPlaylist = shallowRef<string>();
let playbackChanged = false;
const player = new Player(api, notify, () => {
  fmTracks.value = player.fmTracks;
  if (playhead.value.index !== player.currentIndex) {
    playhead.value = { key: songKey(player.current), index: player.currentIndex };
  }
  savePlayback();
  renderQueue();
  preparePalette();
}, trackChanged, publishTimeline, library.value.playbackMode, mode => {
  library.rememberMode(mode);
  preparePalette();
}, song => !hiddenRecommendations.value.has(song.id));

function savePlayback(): void {
  playbackChanged = true;
  library.rememberSelection(player.playbackSnapshot());
}

function checkpointPlayback(): void {
  // An untouched profile may still be waiting for account restoration.
  if (playbackChanged) savePlayback();
}

const audio = get<HTMLAudioElement>('audio');
let playbackStarted = false;
function preparePalette(): void {
  const playing = playbackStarted && player.isPlaying && !awaitingAccountCover;
  palette?.prepare(playing ? player.followingSong : undefined, playing);
}
for (const event of ['playing', 'pause', 'ended', 'emptied', 'error']) audio.addEventListener(event, () => {
  playbackStarted = event === 'playing';
  preparePalette();
});
for (const event of ['pause', 'seeked', 'ended']) audio.addEventListener(event, checkpointPlayback);
document.addEventListener('visibilitychange', () => { if (document.hidden) checkpointPlayback(); });
window.addEventListener('pagehide', checkpointPlayback);
window.setInterval(() => { if (player.isPlaying) checkpointPlayback(); }, 30_000);
const lyricSettings = shallowRef(lyricPreferences(state.appearance));
player.lyricsPanel.configure(lyricSettings.value, patch => appearances.update(patch), () => notify(t('lyrics.studyError')));
const nowPage = new NowPage(appearances, player, api, notify);
const jobs = lyricJobs(api, player.lyricsPanel, () => lyricSettings.value, notify, publishTimeline);
if (palette) mountView('palette-plugin', () => h(PalettePlugin, {
  view: palette.view, language: language.value, onCommand: palette.command, onHud: palette.hudCommand, onNotice: notify,
  onWallpaper: palette.wallpaperCommand,
}));
mountView('lyric-plugins', () => h(LyricPlugins, {
  settings: lyricSettings.value, language: language.value,
  task: jobs.view.value, onCommand: jobs.command,
  onUpdate: (patch: Partial<LyricPreferences>) => appearances.update(patch),
}));
const remote = (entry: Route) => entry.view === 'remote' && entry.playlist.source === 'netease';
const fromAccount = (song?: Song) => login.connected && (remote(route) ||
  (route.view === 'collection' && !!song && favorites.fromAccount(song)));
const homeSession = shallowRef(0);
const homeActive = shallowRef(true);
const discoveryView = shallowRef<Route['view']>('home');
const artistDetail = shallowRef<ArtistDetail>();
const podcastDetail = shallowRef<Podcast>();
const catalogScroll = new Map<string, number>();
const detailScroll = new WeakMap<Route, number>();
let displayedRoute = route;
const samples = shallowRef<readonly Song[]>([]);
const openingPlaylist = shallowRef<string>();
let homeActionSong: Song | undefined;
let playlistRequest = 0;
const login = new Login(api, () => {
  favorites.connect(login.current?.id ?? null, favoriteView.value.ready);
  homeSession.value++;
  homeActionSong = undefined;
  cancelPlaylistRequest();
  if (!login.connected) player.signOut();
  playlistList.value = [];
  dismissPlaylistPreview();
  trackCache.clear();
  if (route.view === 'remote' && remote(route)) {
    route = routes[routeIndex] = { view: route.origin === 'charts' || route.origin === 'square' ? route.origin : 'playlists' };
  }
  pruneHistory(remote);
  if (route.view === 'playlists' || route.view === 'charts' || route.view === 'square') renderRoute();
  else updateNavigation();
}, notify, () => player.retryAfterLogin());

let checkingFavorites = false;
async function retryFavoriteAccount(): Promise<void> {
  if (checkingFavorites || !favoriteView.value.accountUnknown) return;
  checkingFavorites = true;
  try {
    await login.initialize();
    favorites.connect(login.current?.id ?? null, false, login.unavailable);
  } finally { checkingFavorites = false; }
}

window.addEventListener('focus', () => { void favorites.refresh(true); });

const searchHistory = bindSearch(library, query => navigate({ view: 'search', query }));
const catalogControls: CatalogControls = {
  current: () => playhead.value,
  queueState: () => ({ playing: playbackActive.value, words: queueWords.value }),
  hearts: () => hearts.value,
  language: () => language.value,
  select: (index, entries, queue) => {
    if (queue && index === player.currentIndex) player.toggle();
    else if (queue) player.select(index);
    else player.playFrom(entries.map(({ song }) => song), index, fromAccount);
  },
  favorite: toggleFavorite,
  enqueue: song => player.enqueue(song, fromAccount(song)),
  options: (song, trigger) => actions.value?.open({
    kind: 'track', song, listId: route.view === 'local' ? route.id : undefined,
  }, trigger),
  remove: index => player.removeAt(index),
  shuffle: songs => player.shuffleFrom(songs, false),
};
const mountTrackList = trackLists(catalogControls);
const searchRows = mountTrackList('search-results');
const homeRecentRows = mountTrackList('home-recent-results');
function addToLocalList(list: LocalPlaylist, songs: Song[]) {
  const added = library.addMany(list.id, songs);
  if (added === undefined) return;
  if (!added) notify(t('app.playlistAlreadyContains'));
  else if (songs.length === 1) notify(t('app.addedToPlaylist', { name: list.name }));
  else notify(t('list.copied', { count: added, name: list.name }));
}
const savingCloud = shallowRef(false);
async function addToCloudList(owner: string, list: Playlist, song: Song) {
  if (savingCloud.value || !api.addPlaylistSong || song.source !== 'netease' || login.current?.id !== owner) return;
  const session = homeSession.value;
  savingCloud.value = true;
  try {
    const result = await api.addPlaylistSong(owner, list.id, song.id);
    if (session !== homeSession.value || owner !== login.current?.id) return;
    if (openingPlaylist.value === list.id) cancelPlaylistRequest();
    trackCache.invalidate('netease:' + list.id);
    dismissPlaylistPreview();
    if (result.status !== 'unconfirmed') {
      playlistList.value = playlistList.value.map(row => row.source === 'netease' && row.id === list.id
        ? { ...row, trackCount: result.count } : row);
    }
    if (route.view === 'remote' && route.playlist.source === 'netease' && route.playlist.id === list.id) {
      void showRemote(route.playlist, ++elapsedRoute);
    }
    notify(t(result.status === 'added' ? 'track.cloudSaved' : result.status === 'exists' ? 'app.playlistAlreadyContains'
      : 'track.cloudUncertain', { name: list.name }));
  } catch {
    if (session === homeSession.value) notify(t('track.cloudFailed'));
  } finally {
    savingCloud.value = false;
  }
}
const trackMenu: TrackMenuControls = {
  podcasts: createPodcastDownloads(api, notify),
  favorites: () => favoriteView.value,
  local: song => localKeys.value.has(songKey(song)),
  lists: () => localPlaylists.value,
  disliked: song => hiddenRecommendations.value.has(song.id),
  generating: () => !!jobs.view.value?.choosing || jobs.view.value?.state === 'running',
  savingCloud: () => savingCloud.value,
  run(action, { song, trigger }) {
    if (typeof action !== 'string') {
      if ('local' in action) addToLocalList(action.local, [song]);
      else void addToCloudList(action.owner, action.cloud, song);
      return;
    }
    switch (action) {
      case 'create': return actions.value?.open({ kind: 'name', songs: [song] }, trigger);
      case 'remove':
        if (route.view === 'local') actions.value?.open({ kind: 'removeTrack', listId: route.id, song }, trigger);
        return;
      case 'next':
        cancelPlaylistRequest();
        return player.playNext(song, fromAccount(song));
      case 'lyrics': return void jobs.save(song);
      case 'generate': {
        const session = homeSession.value;
        return void jobs.generate(song, () => session === homeSession.value);
      }
      case 'dislike': {
        const hidden = library.toggleDislike(song);
        if (hidden !== undefined) notify(t(hidden ? 'track.hidden' : 'track.unhidden'));
      }
    }
  },
};
const pageActions = {
  controls: catalogControls,
  trackMenu,
  onPlay: (songs: Song[], shuffle: boolean) => {
    if (shuffle) player.shuffleFrom(songs, fromAccount);
    else player.playFrom(songs, 0, fromAccount);
  },
  onQueue: (songs: Song[]) => player.enqueueMany(songs, fromAccount),
  onCopy: (songs: Song[], from: HTMLElement) => actions.value?.open({ kind: 'choose', songs }, from),
  onNotice: notify,
  onArtist(song: Song) {
    if (song.source !== 'netease' || !song.artistId) return;
    const artist = { id: song.artistId, name: song.artist, songs: 0, albums: 0 };
    navigate({ view: 'artist', detail: { artist } });
  },
};
mountView('playlist-detail', () => h(PlaylistPage, {
  ...pageActions, page: detail.value, language: language.value,
  active: discoveryView.value === 'local' || discoveryView.value === 'remote',
  onBack: backFromList, onPin: changePin, onRetry: renderRoute,
}));
mountView('collection-view', () => {
  const view = favoriteView.value;
  return h(PlaylistPage, {
    ...pageActions, page: collection.value, language: language.value, favorites: view,
    active: discoveryView.value === 'collection',
    cloudPage: favorites.more && view.page !== 'loading' ? t(view.page === 'failed' ? 'app.retry' : 'fav.more') : undefined,
    onMore: () => { void favorites.loadPage(); },
    onResetFilter: () => favorites.setFilter('all'),
    complete: current => favorites.completeList(() => route.view === 'collection' && current()),
  });
});
// The collection menu and status hosts must exist before the favorites dialog teleports into them.
mountView('favorite-dialogs', () => h(FavoritePanel, {
  view: favoriteView.value, name: login.current?.name, language: language.value,
  choose: (mode, merge) => favorites.choose(mode, merge), onLogin: () => login.open(),
  onPreviewSync: () => { void favorites.previewSync(); },
  onApplySync: (plan, selection) => { void favorites.applySync(plan, selection); },
  onCancelSync: () => favorites.cancelSync(),
  onFilter: filter => favorites.setFilter(filter),
  onRefresh: () => {
    if (favoriteView.value.accountUnknown) void retryFavoriteAccount();
    else void favorites.refresh();
  },
  onCloseManager: () => favorites.closeManager(),
  onSelect: action => { void favorites.select(action); },
}));
const recentRows = mountTrackList('recent-results');
const queueRows = mountTrackList('queue-results', true);
for (const type of ['playing', 'pause', 'ended', 'emptied']) {
  audio.addEventListener(type, () => { playbackActive.value = player.isPlaying; });
}
if (api.homeNewSongs) {
  mountView('coast-home', () => h(CoastHome, {
    key: homeSession.value,
    api, connected: login.connected, active: homeActive.value && homeSession.value > 0,
    samples: samples.value, language: language.value, currentKey: playhead.value.key,
    fmTracks: fmTracks.value, hiddenRecommendations: hiddenRecommendations.value,
    playing: playbackActive.value, hearts: hearts.value, opening: openingPlaylist.value,
    onLogin: () => login.open(),
    onOpen: playlist => navigate({ view: 'remote', playlist, origin: 'home' }),
    onStart: startPlaylist,
    onPlayFM: (songs, index) => {
      if (!login.connected) return;
      cancelPlaylistRequest();
      player.playFM(songs, index);
    },
    onNextFM: () => {
      if (!fmTracks.value) return;
      cancelPlaylistRequest();
      player.next();
    },
    onPlay: (songs, index, personal) => {
      cancelPlaylistRequest();
      player.playFrom(songs, index, personal);
    },
    onToggle: () => { cancelPlaylistRequest(); player.toggle(); },
    onFavorite: toggleFavorite,
    onEnqueue: (song, personal) => player.enqueue(song, personal),
    onOptions: (song, trigger, personal) => {
      homeActionSong = personal ? song : undefined;
      actions.value?.open({ kind: 'track', song }, trigger);
    },
  }));
}

function openChart(playlist: Playlist): void {
  navigate({ view: 'remote', playlist, origin: 'charts' });
}

mountView('charts-view', () => h(ChartBrowser, {
  active: discoveryView.value === 'charts', load: api.charts, language: language.value,
  opening: openingPlaylist.value, onOpen: openChart, onStart: startPlaylist,
}));
mountView('square-view', () => h(PlaylistSquare, {
  active: discoveryView.value === 'square', api, language: language.value, session: homeSession.value,
  opening: openingPlaylist.value, onStart: startPlaylist,
  onOpen: playlist => navigate({ view: 'remote', playlist, origin: 'square' }),
}));
mountView('artists-view', () => h(ArtistBrowser, {
  api, active: discoveryView.value === 'artists', language: language.value, controls: catalogControls, detail: artistDetail.value,
  onOpen: detail => navigate({ view: detail.album ? 'album' : 'artist', detail }),
  onBack: () => {
    if (routeIndex > 0) stepRoute(-1);
    else navigate({ view: 'artists' });
  },
}));

mountView('podcasts-view', () => h(PodcastBrowser, {
  trackMenu,
  api, active: discoveryView.value === 'podcasts', language: language.value, controls: catalogControls, show: podcastDetail.value,
  onOpen: show => navigate({ view: 'podcast', show }),
  onBack: () => {
    if (routeIndex > 0) stepRoute(-1);
    else navigate({ view: 'podcasts' });
  },
}));
if (api.localMusic) {
  const load = api.localMusic;
  mountView('files-view', () => h(LocalBrowser, {
    load, active: discoveryView.value === 'files', language: language.value, controls: catalogControls, trackMenu,
  }));
} else get('nav-files').hidden = true;

function cancelPlaylistRequest(): void {
  playlistRequest++;
  openingPlaylist.value = undefined;
}

async function startPlaylist(playlist: Playlist, entry?: ChartEntry): Promise<void> {
  const request = ++playlistRequest;
  const selection = playhead.value;
  const key = playlist.source + ':' + playlist.id;
  openingPlaylist.value = playlist.id;
  try {
    const cached = route.view === 'charts' ? undefined : trackCache.get(key);
    const songs = cached ?? await trackCache.read(key, () => api.playlistTracks(playlist.source, playlist.id));
    if (request !== playlistRequest || selection !== playhead.value) return;
    if (!songs.length) { notify(t('app.playlistEmpty')); return; }
    trackCache.set(key, songs);
    const index = entry ? chartSongIndex(songs, entry) : 0;
    if (index < 0) {
      openChart(playlist);
      notify(t('charts.changed'));
      return;
    }
    player.playFrom(songs, index, login.connected);
  } catch {
    if (request === playlistRequest) notify(t('app.playlistFailed'));
  } finally {
    if (request === playlistRequest) openingPlaylist.value = undefined;
  }
}

mountView('playlist-results', () => h(PlaylistCatalog, {
  playlists: playlistList.value,
  language: language.value,
  onSelect: playlist => navigate({ view: 'remote', playlist }),
}));
mountView('plugins-results', () => h(PluginList, {
  plugins: pluginList.value,
  language: language.value,
  busy: pluginBusy.value,
  onToggle: togglePlugin,
  onUninstall: uninstallPlugin,
}));
for (const id of ['sidebar-local-playlists', 'catalog-local']) mountView(id, () => h(SidebarPlaylists, {
  items: localPlaylists.value,
  activeId: activeLocalPlaylist.value,
  kind: 'lists',
  onSelect: id => navigate({ view: 'local', id }),
  onMove: (id, before) => library.move('lists', id, before),
}));
mountView('sidebar-pinned-playlists', () => h(SidebarPlaylists, {
  items: pinnedPlaylists.value,
  activeId: activePinnedPlaylist.value,
  kind: 'pinned',
  onSelect: id => {
    const playlist = pinnedPlaylists.value.find(item => item.id === id);
    if (playlist) navigate({ view: 'remote', playlist });
  },
  onMove: (id, before) => library.move('pinned', id, before),
}));

function mountView(id: string, render: () => VNode): void {
  createApp({ render }).mount(get(id));
}

function notify(text: string, action?: { label: string; run: () => void }): void {
  window.clearTimeout(noticeTimer);
  const notice = get('notice');
  message(notice, text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-button';
    button.style.pointerEvents = 'auto';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      window.clearTimeout(noticeTimer);
      message(notice);
      action.run();
    }, { once: true });
    notice.append(button);
  }
  noticeTimer = window.setTimeout(() => message(notice), action ? 12_000 : 4800);
}

function showText(id: string, key?: MessageKey, error = false): void {
  apiMessages.delete(id);
  const element = get(id);
  element.classList.toggle('empty-state', !!key && ['app.searchEmpty', 'app.noDemoTracks', 'app.collectionEmpty',
    'app.recentEmpty', 'app.queueEmpty', 'app.playlistEmpty', 'app.noPlugins', 'app.noPlaylistMatches'].includes(key));
  if (key) {
    localize(element, key);
    element.hidden = false;
    element.dataset.tone = error ? 'error' : 'normal';
  } else {
    clearLocalization(element);
    message(element);
  }
}

function showApiText(id: string, raw: string, error: boolean): void {
  apiMessages.set(id, { raw, error });
  const element = get(id);
  element.classList.remove('empty-state');
  clearLocalization(element);
  message(element, translateApiMessage(raw), error);
}

function showApiError(id: string, error: unknown, fallback: MessageKey): void {
  const detail = errorDetail(error);
  if (detail) showApiText(id, detail, true);
  else showText(id, fallback, true);
}

function asEntries(songs: readonly Song[], ranked = false): LibraryEntry[] {
  return songs.map((song, index) => ({ song, addedAt: 0, ...(ranked && { chartRank: index + 1 }) }));
}

function fireWindow(command: DesktopCommand): void {
  const previous = root.dataset.windowMode;
  if (['normal', 'classic', 'strip', 'cover', 'wide'].includes(command)) root.dataset.windowMode = command;
  void api.desktopCommand(command).catch(() => {
    if (root.dataset.windowMode === command) root.dataset.windowMode = previous;
    notify(t('app.windowFailed'));
  });
}

const miniShell = document.querySelector<HTMLElement>('.app-shell')!;
let miniPixels: DesktopWindowState['miniPixels'];

// Zoom only this surface. Electron's per-origin zoom also changes the color strip
// and the desktop lyrics, which share the app://player origin.
function syncMiniLayout(): void {
  const { windowMode } = root.dataset;
  const pixels = windowMode !== 'normal' && devicePixelRatio !== 1 ? miniPixels : undefined;
  if (pixels) root.style.setProperty('--mini-zoom', String(1 / devicePixelRatio));
  else root.style.removeProperty('--mini-zoom');
  // Chromium may round the viewport out by one pixel. Do not let that pixel
  // switch layouts at a breakpoint or push the bottom/right outline off screen.
  const limit = (target: number, viewport: number) =>
    Math.abs(target - viewport * devicePixelRatio) <= 2 ? target + 'px' : '';
  root.style.setProperty('--mini-max-width', pixels ? limit(pixels.width, innerWidth) : '');
  root.style.setProperty('--mini-max-height', pixels ? limit(pixels.height, innerHeight) : '');
  if (windowMode !== 'strip' && windowMode !== 'cover' && windowMode !== 'wide') {
    delete root.dataset.miniLayout;
    return;
  }
  const { clientWidth: width, clientHeight: height } = miniShell;
  // Native resizing can deliver the rejected width to Chromium for one frame.
  // Keep both the controls and the queue inside the strip while it catches up.
  const layout = miniLayout(fitMiniWidth({ width, height }, miniPixels));
  if (layout === 'strip') root.style.setProperty('--mini-max-width', adaptiveMinimum.width + 'px');
  if (root.dataset.miniLayout !== layout) root.dataset.miniLayout = layout;
}
window.addEventListener('resize', syncMiniLayout);

function openMini(): void {
  const { miniStyle, miniVariant } = appearances.value;
  fireWindow(miniStyle === 'classic' ? 'classic' : miniVariant);
}

// Keep the existing download control and its permissions in both layouts.
// The DOM order also determines tab navigation.
function positionDownload(now: boolean): void {
  if (root.dataset.platform === 'ios') return;
  const download = get('download-track');
  if (now) get('main-add-playlist').after(download);
  else get('show-queue').before(download);
}

function toggleNow(open: boolean): void {
  if (open && root.dataset.windowMode !== 'normal') fireWindow('normal');
  get('now-title').setAttribute('aria-level', open ? '1' : '2');
  root.dataset.presentation = open ? 'now' : 'library';
  positionDownload(open);
  nowPage.setPage(open);
  if (open) {
    get('close-now').focus({ preventScroll: true });
    requestAnimationFrame(() => player.centerLyrics());
  }
  publishTimeline();
}

let lyricFrame = 0;
let lyricsVisible = false;
let nextDesktopCue: number | undefined;
const inline = get('cover-lyric');
let inlineWords: ReturnType<Player['lyricAt']>['words'];
function paintingBar(): boolean {
  return root.dataset.presentation === 'library' && root.dataset.windowMode === 'normal' && appearances.lyricBar.visible;
}
function paintCurrentWords(): void {
  lyricFrame = 0;
  const bar = paintingBar();
  const panel = player.lyricsPanel;
  if (!panel.hasTimestamps || !player.isPlaying || document.hidden) return;
  const elapsed = player.elapsed;
  if (bar) appearances.lyricBar.syncPlayback(panel, elapsed, true, player.current?.title);
  if (panel.timed || root.dataset.presentation === 'now') panel.sync(elapsed);
  if (root.dataset.presentation === 'now') {
    if (appearances.current.playerDisplay === 'cover') syncCover(elapsed);
    else if (!audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) panel.approachNext(audio.playbackRate);
  }
  lyricFrame = requestAnimationFrame(paintCurrentWords);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) publishTimeline(); });

function publishTimeline(): void {
  const song = player.current;
  nowPage.timeline();
  const playing = player.isPlaying;
  queueWords.value = player.lyricsPanel.hasWordTiming;
  if (!playing || root.dataset.presentation !== 'now') player.lyricsPanel.cancelApproach();
  if (root.dataset.playbackActive !== String(playing)) root.dataset.playbackActive = String(playing);
  const elapsed = player.elapsed;
  appearances.lyricBar.syncPlayback(player.lyricsPanel, elapsed, playing, song?.title);
  syncCover(elapsed);
  if (!lyricFrame && playing && !document.hidden && player.lyricsPanel.hasTimestamps) {
    lyricFrame = requestAnimationFrame(paintCurrentWords);
  }
  if (song && playing && songKey(song) !== lastPlayed) {
    lastPlayed = songKey(song);
    library.play(song);
  }
  publishDesktopLine();
}

// Selecting a new line and updating its words must use the same audio sample.
// A timeupdate can be several syllables apart, even while frames are smooth.
function syncCover(elapsed: number): void {
  const settings = appearances.current;
  const show = root.dataset.presentation === 'now' && settings.playerDisplay === 'cover' && settings.inlineLyrics;
  const line = show ? player.lyricsPanel.activeAt(elapsed) : undefined;
  if (!line?.text) {
    if (!inline.hidden) inline.hidden = true;
    return;
  }
  if (line.words !== inlineWords || (!line.words && inline.textContent !== line.text)) {
    inlineWords = line.words;
    if (line.words) renderWords(inline, line.words);
    else {
      clearWords(inline);
      inline.textContent = line.text;
    }
  }
  if (line.words) syncWords(inline, elapsed + player.lyricsPanel.offset);
  if (inline.hidden) inline.hidden = false;
}

function publishDesktopLine(): void {
  window.clearTimeout(nextDesktopCue);
  nextDesktopCue = undefined;
  const settings = appearances.current;
  const offsetMs = settings.desktopOffsetMs;
  const panel = player.lyricsPanel;
  const position = player.elapsed - offsetMs / 1000;
  const seconds = position + panel.offset;
  const desktopLine = panel.activeAt(position);
  const playing = player.isPlaying && !audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
  // The independent window can stay visible when the main window has no
  // animation frames. Wake once at the next line, then re-read the media clock.
  if (lyricsVisible && playing && audio.playbackRate > 0 && panel.hasTimestamps) {
    const times = panel.barTimes;
    const next = times[activeCue(times, seconds) + 1];
    const delay = (next - seconds) * 1000 / audio.playbackRate;
    if (delay > 0 && delay < 2_147_483_647) {
      nextDesktopCue = window.setTimeout(publishDesktopLine, Math.max(8, Math.ceil(delay)));
    }
  }
  const snapshot = {
    title: player.current?.title ?? '',
    line: desktopLine.text,
    translation: desktopLine.translation,
    timing: lyricsVisible && desktopLine.words ? {
      words: desktopLine.words, seconds, playing,
    } : undefined,
    offsetMs,
    theme: appearances.theme,
    accent: root.style.getPropertyValue('--accent') || settings.accent,
    language: getLanguage(),
  };
  const value = JSON.stringify(snapshot);
  if (value !== desktopSnapshot) {
    desktopSnapshot = value;
    void api.publishDesktopLyrics(snapshot).catch(() => {});
  }
}

for (const event of ['waiting', 'seeking', 'ratechange']) {
  audio.addEventListener(event, () => {
    player.lyricsPanel.cancelApproach();
    if (lyricsVisible) publishDesktopLine();
  });
}

function trackChanged(keepHistory = false): void {
  const song = player.current;
  if (!keepHistory) {
    lastPlayed = '';
    savePlayback();
  }
  appearances.setArtwork(coverFor(song));
  if (!keepHistory) awaitingAccountCover = false;
  if (!awaitingAccountCover) palette?.select(song);
  preparePalette();
  nowPage.onTrack(song);
  root.dataset.hasTrack = 'true';
  playhead.value = { key: songKey(song), index: player.currentIndex };
  if (queueDialog.open && player.currentIndex >= 0) {
    // Natural advance and shuffle can leave the window of mounted queue rows.
    const rows = get('queue-results');
    if (!rows.querySelector('[data-queue-index="' + player.currentIndex + '"]')) renderQueue();
    void nextTick(() => rows.querySelector('.playing')?.scrollIntoView({ block: 'nearest' }));
  }
  fmTracks.value = player.fmTracks;
  updateFavorite();
  publishTimeline();
}

function favoriteChanged(): void {
  const previous = favoriteView.value;
  const view = favorites.view;
  const reset = previous.owner !== view.owner || previous.mode !== view.mode ||
    previous.merged !== view.merged || previous.filter !== view.filter;
  favoriteView.value = view;
  // Progress does not change a row. Keep a large collection out of the per-track update path.
  if (!reset && previous.sync?.phase === view.sync?.phase &&
      (view.sync?.phase === 'reading' || view.sync?.phase === 'applying')) return;
  hearts.value = favorites.hearts(localKeys.value);
  updateFavorite();
  if (route.view === 'collection') {
    if (reset) get('collection-view').parentElement!.scrollTop = 0;
    renderPersonal('collection', !reset, false);
  }
  else if (reset) collection.value = { ...blankPage, kind: 'favorites' };
}

function updateFavorite(): void {
  const button = get<HTMLButtonElement>('main-favorite');
  const song = player.current;
  const heart = song ? hearts.value(song) : 'empty';
  button.disabled = !song || heart === 'busy';
  button.dataset.heart = heart;
  button.setAttribute('aria-pressed', heartPressed(heart));
  const label = heartLabel(heart);
  localizeAttribute(button, 'title', label);
  localizeAttribute(button, 'aria-label', label);
  get<HTMLButtonElement>('main-add-playlist').disabled = !song;
}

function renderQueue(): void {
  if (!queueDialog.open) return;
  const count = player.queue.length;
  get<HTMLButtonElement>('clear-queue').disabled = !count;
  showText('queue-message', count ? undefined : 'app.queueEmpty');
  const label = get('queue-count');
  label.hidden = !count;
  localize(label, count === 1 ? 'app.oneTrack' : 'app.trackCount', { count });
  queueRows(player.queue.slice(), false, player.currentIndex, true);
}

function updateNavigation(): void {
  homeActive.value = route.view === 'home';
  if (route.view === 'artist' || route.view === 'album') {
    discoveryView.value = 'artists';
    artistDetail.value = route.detail;
  } else if (route.view === 'podcast') {
    discoveryView.value = 'podcasts';
    podcastDetail.value = route.show;
  } else {
    discoveryView.value = route.view;
    if (route.view === 'artists') artistDetail.value = undefined;
    if (route.view === 'podcasts') podcastDetail.value = undefined;
  }
  get('coast-home').hidden = !api.homeNewSongs || !homeActive.value;
  const catalogOrigin = route.view === 'remote' && route.origin !== 'home' ? route.origin : undefined;
  const pinnedRoute = route.view === 'remote' && !catalogOrigin ? route.playlist.id : undefined;
  for (const key of viewIds) {
    const active = discoveryView.value === key || (key === 'search' && route.view === 'home') ||
      (key === 'playlists' && (route.view === 'remote' || route.view === 'local'));
    get(key + '-view').hidden = !active;
    const link = get('nav-' + key);
    const activeNav = catalogOrigin ? key === catalogOrigin : active && !(key === 'search' && route.view === 'search') &&
      !((pinnedRoute && library.value.pinned.some(item => item.id === pinnedRoute)) || route.view === 'local');
    link.classList.toggle('active', activeNav);
    if (activeNav) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  get<HTMLButtonElement>('nav-back').disabled = routeIndex <= 0;
  get<HTMLButtonElement>('nav-forward').disabled = routeIndex >= routes.length - 1;
}

function navigate(next: Route): void {
  if (JSON.stringify(route) !== JSON.stringify(next)) {
    routes.splice(routeIndex + 1, routes.length, next);
    if (routes.length > 100) routes.shift();
    routeIndex = routes.length - 1;
  }
  route = next;
  renderRoute();
}

function stepRoute(delta: number): void {
  const next = routes[routeIndex + delta];
  if (!next) return;
  routeIndex += delta;
  route = next;
  renderRoute();
}

function pruneHistory(remove: (entry: Route) => boolean): void {
  for (let index = routes.length - 1; index >= 0; index--) {
    if (index === routeIndex || !remove(routes[index])) continue;
    routes.splice(index, 1);
    if (index < routeIndex) routeIndex--;
  }
}

function renderRoute(): void {
  const ticket = ++elapsedRoute;
  cancelPlaylistRequest();
  const scroller = get('charts-view').parentElement!;
  const previous = displayedRoute.view;
  if (previous === 'charts' || previous === 'square' || previous === 'artists' || previous === 'podcasts' || previous === 'files') {
    catalogScroll.set(previous, scroller.scrollTop);
  }
  if (previous === 'artist' || previous === 'album' || previous === 'podcast') detailScroll.set(displayedRoute, scroller.scrollTop);
  displayedRoute = route;
  toggleNow(false);
  updateNavigation();
  renderSidebar();
  get('search-retry').hidden = true;
  get('search-results').removeAttribute('aria-busy');
  const scrollTop = detailScroll.get(route) ?? catalogScroll.get(route.view) ?? 0;
  scroller.scrollTo(0, scrollTop);
  if (discoveryView.value === 'artists' || discoveryView.value === 'podcasts') void nextTick(() => {
    if (ticket === elapsedRoute) scroller.scrollTo(0, scrollTop);
  });
  if (route.view !== 'remote' && route.view !== 'local' && !get('playlist-detail').hidden) {
    // Release the previous list's rows and metadata, including private tracks
    // when leaving an account playlist. A return visit reuses the bounded cache.
    get('playlist-detail').hidden = true;
    detail.value = blankPage;
  }
  if (previous === 'collection' && route.view !== 'collection') {
    collection.value = { ...blankPage, kind: 'favorites' };
  }
  if (route.view === 'home') void showHome(ticket);
  if (route.view === 'search') void runSearch(route.query, ticket);
  if (route.view === 'playlists') void listPlaylists(ticket);
  if (route.view === 'remote') void showRemote(route.playlist, ticket);
  if (route.view === 'local') showLocal(route.id);
  if (route.view === 'collection' || route.view === 'recent') renderPersonal(route.view);
  if (route.view === 'plugins') void listPlugins();
  searchHistory.close();
}

function renderSidebar(): void {
  localPlaylists.value = library.value.lists;
  get('no-local-lists').hidden = localPlaylists.value.length > 0;
  pinnedPlaylists.value = library.value.pinned;
  activeLocalPlaylist.value = route.view === 'local' ? route.id : undefined;
  activePinnedPlaylist.value = route.view === 'remote' && (!route.origin || route.origin === 'home') ? route.playlist.id : undefined;
  get('sidebar-pinned-playlists').parentElement?.classList.toggle('empty-group', pinnedPlaylists.value.length === 0);
}

function readResults(songs: Song[]): void {
  playSamples.hidden = route.view !== 'home' || !songs.length;
  searchRows(asEntries(songs));
}

function updateHomeRecent(): void {
  const recent = library.value.recent;
  get('home-recent').hidden = route.view !== 'home' || !recent.length;
  if (route.view === 'home') homeRecentRows(recent.slice(0, 5));
}

async function showHome(ticket: number): Promise<void> {
  searchInput.value = '';
  get('search-view').dataset.home = 'true';
  updateHomeRecent();
  localize(get('search-heading'), 'app.demoTracks');
  get('show-sample').hidden = true;
  if (homeSongs) { readResults(homeSongs); showText('search-message', homeSongs.length ? undefined : 'app.noDemoTracks'); return; }
  readResults([]);
  showText('search-message', 'app.tracksLoading');
  get('search-results').setAttribute('aria-busy', 'true');
  try {
    const songs = await api.playlistTracks('demo', 'offline');
    homeSongs = songs;
    samples.value = songs;
    if (ticket !== elapsedRoute) return;
    readResults(songs);
    showText('search-message', songs.length ? undefined : 'app.noDemoTracks');
  } catch (error) {
    if (ticket !== elapsedRoute) return;
    showApiError('search-message', error, 'app.loadDemoFailed');
    get('search-retry').hidden = false;
  } finally {
    if (ticket === elapsedRoute) get('search-results').removeAttribute('aria-busy');
  }
}

async function runSearch(query: string, ticket: number): Promise<void> {
  searchInput.value = query;
  get('search-view').dataset.home = 'false';
  get('home-recent').hidden = true;
  localize(get('search-heading'), 'app.searchResults');
  get('show-sample').hidden = false;
  if (api.homeNewSongs) localize(get('show-sample'), 'home.back');
  readResults([]);
  showText('search-message', 'app.searching');
  get('search-results').setAttribute('aria-busy', 'true');
  try {
    const result = await api.search(query);
    if (ticket !== elapsedRoute) return;
    readResults(result.songs);
    const empty = result.songs.length ? undefined : 'app.searchEmpty';
    if (result.onlineNotice) {
      showApiText('search-message', result.onlineNotice, !result.songs.length);
      get('search-retry').hidden = false;
    } else showText('search-message', empty);
  } catch (error) {
    if (ticket !== elapsedRoute) return;
    showApiError('search-message', error, 'app.searchFailed');
    get('search-retry').hidden = false;
  } finally {
    if (ticket === elapsedRoute) get('search-results').removeAttribute('aria-busy');
  }
}

async function listPlaylists(ticket: number): Promise<void> {
  get('playlist-catalog').hidden = false;
  get('playlist-detail').hidden = true;
  get('playlist-login').hidden = login.connected;
  refreshButton.hidden = !login.connected;
  refreshButton.disabled = true;
  get('playlist-results').setAttribute('aria-busy', 'true');
  showText('playlist-message', playlistList.value.length ? undefined : 'app.playlistsLoading');
  try {
    const { items, onlineNotice } = await api.playlists();
    if (ticket !== elapsedRoute) return;
    playlistList.value = items;
    if (onlineNotice) {
      refreshButton.hidden = false;
      showApiText('playlist-message', onlineNotice, true);
    } else showText('playlist-message', login.connected ? undefined : 'app.playlistsLoginPrompt');
  } catch (error) {
    if (ticket !== elapsedRoute) return;
    showApiError('playlist-message', error, 'app.playlistsFailed');
    refreshButton.hidden = false;
  } finally {
    if (ticket === elapsedRoute) {
      refreshButton.disabled = false;
      get('playlist-results').removeAttribute('aria-busy');
    }
  }
}

function openDetail(page: PlaylistPageInfo): void {
  get('playlist-detail').toggleAttribute('data-chart', page.kind === 'chart');
  get('playlist-catalog').hidden = true;
  get('playlist-detail').hidden = false;
  refreshButton.hidden = true;
  detail.value = page;
}

async function showRemote(playlist: Playlist, ticket: number): Promise<void> {
  const demo = playlist.source === 'demo' && playlist.id === 'offline';
  const origin = route.view === 'remote' ? route.origin : undefined;
  const ranked = origin === 'charts';
  const key = playlist.source + ':' + playlist.id;
  const cached = trackCache.get(key);
  openDetail({
    kind: ranked ? 'chart' : demo ? 'demo' : 'remote', identity: key,
    title: playlist.name, creator: playlist.creator ?? (demo ? 'MusiCop' : undefined),
    cover: demo ? './demo-morning.webp' : playlist.cover,
    back: origin === 'square' ? 'square.back' : ranked ? 'charts.back' : origin === 'home' ? 'home.back' : 'ui.backToPlaylists',
    pinned: playlist.source === 'netease' ? library.value.pinned.some(p => p.id === playlist.id) : undefined,
    total: cached?.length ?? playlist.trackCount, rows: cached ? playlistEntries(cached, ranked) : [],
    loading: true, empty: 'app.playlistEmpty',
  });
  try {
    const tracks = demo && homeSongs ? homeSongs :
      await trackCache.read(key, () => api.playlistTracks(playlist.source, playlist.id));
    if (elapsedRoute !== ticket) return;
    trackCache.set(key, tracks);
    detail.value = { ...detail.value, loading: false, rows: playlistEntries(tracks, ranked), total: tracks.length };
  } catch (error) {
    if (elapsedRoute !== ticket) return;
    detail.value = { ...detail.value, loading: false, failure: errorDetail(error) || t('app.playlistFailed') };
  }
}

function showLocal(id: string): void {
  const list = library.playlist(id);
  if (!list) {
    route = routes[routeIndex] = { view: 'playlists' };
    renderRoute();
    return;
  }
  openDetail({ kind: 'local', identity: 'local:' + id, title: list.name, creator: login.current?.name || 'MusiCop',
    rows: list.entries, back: 'ui.backToPlaylists', empty: 'app.playlistEmpty' });
}

function renderPersonal(view: 'collection' | 'recent', preserve = false, refresh = !preserve): void {
  if (view === 'recent') {
    const entries = library.value.recent;
    showText('recent-message', entries.length ? undefined : 'app.recentEmpty');
    recentRows(entries, true, -1, preserve);
    return;
  }
  if (refresh) void favorites.refresh(true);
  const rows = favorites.entries();
  const { mode, merged, read, filter, counts, cloudCount, owner } = favorites.view;
  const empty = merged ? counts[filter] === 0 && (filter === 'local' || read === 'ready')
    : !rows.length && (mode === 'local' || (read === 'ready' && cloudCount === 0));
  collection.value = {
    kind: 'favorites', title: '', identity: JSON.stringify([owner, mode, merged, filter]),
    creator: login.current?.name || 'MusiCop',
    total: merged ? counts[filter] : mode === 'local' ? rows.length : cloudCount,
    empty: !empty ? undefined : filter === 'all' ? 'app.collectionEmpty' : `fav.none.${filter}`,
    rows,
  };
  void favorites.loadPage(true);
}

function updatePin(): void {
  if (route.view !== 'remote' || route.playlist.source !== 'netease') return;
  const id = route.playlist.id;
  const pinned = library.value.pinned.some(entry => entry.id === id);
  if (detail.value.pinned !== pinned) detail.value = { ...detail.value, pinned };
}

function libraryChanged(): void {
  hiddenIds.value = library.value.hiddenRecommendations;
  if (likedEntries.value !== library.value.liked) {
    likedEntries.value = library.value.liked;
    hearts.value = favorites.hearts(localKeys.value);
    favoriteView.value = favorites.view;
  }
  renderSidebar();
  updateNavigation();
  updateFavorite();
  if (route.view === 'home') updateHomeRecent();
  if (route.view === 'collection' || route.view === 'recent') renderPersonal(route.view, true);
  if (route.view === 'remote') updatePin();
  if (route.view === 'local') {
    const list = library.playlist(route.id);
    if (list && (detail.value.rows !== list.entries || detail.value.title !== list.name)) showLocal(list.id);
  }
}

mountView('playlist-actions-dialog', () => h(PlaylistActions, {
  ref: actions,
  lists: localPlaylists.value,
  language: language.value,
  onEnqueue: song => player.enqueue(song, fromAccount(song) || song === homeActionSong),
  onAdd: addToLocalList,
  onCreate: (name, songs) => {
    const id = library.create(name, songs);
    if (!id) return;
    if (songs) notify(t('app.addedToPlaylist', { name }));
    else navigate({ view: 'local', id });
  },
  onRename: (id, name) => library.rename(id, name),
  onRemoveList: id => {
    library.remove(id);
    route = routes[routeIndex] = { view: 'playlists' };
    pruneHistory(entry => entry.view === 'local' && entry.id === id);
    renderRoute();
    get('catalog-create').focus({ preventScroll: true });
  },
  onRemoveTrack: (id, song) => {
    library.removeTrack(id, song);
    void nextTick(() => get(detail.value.rows.length ? 'playlist-filter' : 'playlist-more-actions').focus({ preventScroll: true }));
  },
}));

async function runPluginAction(fallback: MessageKey, action: () => Promise<void>): Promise<void> {
  if (pluginBusy.value) return;
  pluginBusy.value = true;
  installButton.disabled = true;
  try { await action(); }
  catch (error) { showApiError('plugins-message', error, fallback); }
  finally { pluginBusy.value = false; installButton.disabled = false; }
}

function togglePlugin(plugin: PluginInfo): void {
  if (plugin.type !== 'lx') return;
  void runPluginAction('app.togglePluginFailed', async () => {
    const enabled = !plugin.enabled;
    const changed = await api.setPluginEnabled?.(plugin.id, enabled);
    if (changed && !enabled) player.pluginChanged(plugin.id);
    await listPlugins();
    if (!changed) showText('plugins-message', 'app.togglePluginFailed', true);
  });
}

function uninstallPlugin(plugin: PluginInfo): void {
  if (pluginBusy.value || !window.confirm(t('app.confirmUninstallPlugin', { name: plugin.name }))) return;
  void runPluginAction('app.uninstallPluginFailed', async () => {
    if (await api.uninstallPlugin(plugin.id)) player.pluginChanged(plugin.id);
    await listPlugins();
  });
}

async function listPlugins(): Promise<void> {
  const ticket = ++pluginRequest;
  try {
    const items = await api.plugins();
    if (ticket !== pluginRequest) return;
    pluginList.value = items;
    showText('plugins-message', items.length ? undefined : 'app.noPlugins');
  } catch (error) {
    if (ticket === pluginRequest) showApiError('plugins-message', error, 'app.readPluginsFailed');
  }
}

playSamples.addEventListener('click', () => { if (homeSongs) player.playFrom(homeSongs, 0); });
get('open-recent').addEventListener('click', () => navigate({ view: 'recent' }));
for (const id of ['catalog-create', 'new-playlist']) {
  const button = get(id);
  button.addEventListener('click', () => actions.value?.open({ kind: 'name' }, button));
}
get('show-sample').addEventListener('click', () => navigate({ view: 'home' }));
get('nav-search').addEventListener('click', () => navigate({ view: 'home' }));
get('title-home').addEventListener('click', () => navigate({ view: 'home' }));
for (const view of primaryViews) {
  get('nav-' + view).addEventListener('click', () => navigate({ view }));
}
get('search-retry').addEventListener('click', renderRoute);
get('nav-back').addEventListener('click', () => stepRoute(-1));
get('nav-forward').addEventListener('click', () => stepRoute(1));
function backFromList(): void {
  const previous = routes[routeIndex - 1]?.view;
  const destination = route.view === 'remote' ? route.origin ?? 'playlists' : 'playlists';
  if (previous === destination) stepRoute(-1);
  else navigate({ view: destination });
}
refreshButton.addEventListener('click', () => { void listPlaylists(elapsedRoute); });
get('playlist-login').addEventListener('click', () => login.open());
get('playback-login').addEventListener('click', () => login.open());
get('library-playback-login').addEventListener('click', () => login.open());
function changePin(trigger: HTMLElement): void {
  if (route.view === 'local') {
    const list = library.playlist(route.id);
    if (list) actions.value?.open({ kind: 'manage', list }, trigger);
  }
  if (route.view === 'remote' && route.playlist.source === 'netease') {
    const active = library.togglePin(route.playlist);
    updatePin();
    if (active !== undefined) notify(t(active ? 'app.pinnedPlaylist' : 'app.unpinnedPlaylist'));
  }
}
get('main-favorite').addEventListener('click', () => { if (player.current) toggleFavorite(player.current); });
get('main-add-playlist').addEventListener('click', () => {
  if (player.current) actions.value?.open({ kind: 'choose', songs: [player.current] }, get('main-add-playlist'));
});
get('show-now').addEventListener('click', () => {
  if (root.dataset.miniLayout) restoreMini();
  else toggleNow(true);
});
get('close-now').addEventListener('click', () => {
  toggleNow(false);
  get('show-now').focus({ preventScroll: true });
});
get('window-mini').addEventListener('click', openMini);
get('now-mini').addEventListener('click', openMini);
// Native drag regions stop DOM hover events. Capture the pointer instead so
// moving over the header keeps the same controls visible as moving over the art.
function bindMiniDrag(handle: HTMLElement, command: 'cover-move' | 'cover-resize', classic = false): void {
  let frame = 0;
  handle.addEventListener('pointerdown', event => {
    const active = classic ? root.dataset.windowMode === 'classic' && !!miniPixels
      : !!root.dataset.miniLayout;
    if (!active || event.button !== 0 || !event.isPrimary ||
        (event.target instanceof Element && event.target.closest('button, input, .mini-header-actions, .timeline, .player-options'))) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    fireWindow(command);
  });
  handle.addEventListener('pointermove', event => {
    if (!handle.hasPointerCapture(event.pointerId) || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fireWindow('cover-drag');
    });
  });
  handle.addEventListener('lostpointercapture', event => {
    if (event.target !== handle) return;
    cancelAnimationFrame(frame);
    frame = 0;
    fireWindow('cover-release');
  });
}
bindMiniDrag(document.querySelector<HTMLElement>('.mini-header')!, 'cover-move');
bindMiniDrag(document.querySelector<HTMLElement>('.player')!, 'cover-move', true);
bindMiniDrag(get('mini-resize'), 'cover-resize');
get('mini-layout').addEventListener('click', () => {
  const layout = root.dataset.miniLayout;
  const miniVariant = layout === 'strip' ? 'cover' : layout === 'cover' ? 'wide' : 'strip';
  appearances.update({ miniStyle: 'adaptive', miniVariant });
  fireWindow(miniVariant);
});
function restoreMini(): void {
  fireWindow('normal');
  if (root.dataset.presentation === 'now') requestAnimationFrame(() => player.centerLyrics());
}
get('mini-restore').addEventListener('click', restoreMini);
get('mini-close').addEventListener('click', () => fireWindow('close'));
get('window-minimize').addEventListener('click', () => fireWindow('minimize'));
get('window-maximize').addEventListener('click', () => fireWindow('maximize'));
get('window-close').addEventListener('click', () => fireWindow('close'));
api.onTrayControl?.(action => {
  const controls = { previous: 'previous-track', toggle: 'play-toggle', next: 'next-track' };
  get(controls[action]).click();
});
for (const item of document.querySelectorAll<HTMLElement>('[data-mirror-action]')) {
  item.addEventListener('click', () => {
    const target = item.dataset.mirrorAction;
    if (target) document.getElementById(target)?.click();
  });
}
get('desktop-lyrics-toggle').addEventListener('click', () => { fireWindow('lyrics'); publishTimeline(); });
document.addEventListener('appearance:desktop-lyrics', () => { fireWindow('lyrics'); publishTimeline(); });
window.onDesktopLyricsOffset?.(change => {
  const next = change === 'reset' ? 0 : appearances.value.desktopOffsetMs + change;
  appearances.update({ desktopOffsetMs: Math.max(-5000, Math.min(5000, next)) });
  publishTimeline();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => publishTimeline());
installButton.addEventListener('click', () => {
  void runPluginAction('app.installPluginFailed', async () => {
    const installed = await api.installPlugin();
    if (installed) {
      player.pluginChanged(installed.id);
      await listPlugins();
      notify(t('app.installedPlugin', { name: installed.name }));
    }
  });
});
bindQueuePanel(renderQueue, () => queueRows([]), () => player.clearQueue());
document.addEventListener('keydown', event => {
  if (event.isComposing || event.defaultPrevented) return;
  const modal = document.querySelector('dialog[open]');
  if (!modal && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' &&
      root.dataset.presentation === 'library' && root.dataset.windowMode === 'normal') {
    const filter = document.querySelector<HTMLInputElement>('.playlist-page input[type="search"]:not(:disabled)');
    if (filter?.getClientRects().length) {
      event.preventDefault();
      filter.focus();
      filter.select();
      return;
    }
  }
  if (!modal && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (root.dataset.windowMode !== 'normal') fireWindow('normal');
    toggleNow(false);
    searchInput.focus();
    searchInput.select();
  }
  if (event.key === 'Escape' && !modal) {
    if (root.dataset.miniLayout) restoreMini();
    else if (searchHistory.open) searchHistory.close();
    else if (root.dataset.presentation === 'now' && !nowPage.escape()) get('close-now').click();
  }
  const interactive = event.target instanceof HTMLElement &&
    event.target.closest('input, textarea, button, select, [contenteditable="true"]');
  if (event.code === 'Space' && !event.repeat && !modal && !interactive) {
    event.preventDefault();
    player.toggle();
  }
});

root.dataset.windowMode = 'normal';
root.dataset.presentation = 'library';
positionDownload(false);
const savedSelection = library.value.lastSelection;
const recentSong = library.value.recent[0]?.song;
// Older versions only saved listening history. Never expose an account selection
// before session restoration, or replace a new selection made during login.
player.restoreSelection(savedSelection ?? (recentSong && { song: recentSong, fromAccount: false }),
  false, appearances.current.lyricBar?.enabled);
api.onWindowState?.(({ maximized, lyricsVisible: visible, mode, fullscreen, miniPixels: pixels, trayAvailable }) => {
  lyricsVisible = visible;
  publishTimeline();
  root.dataset.windowMode = mode;
  miniPixels = pixels;
  root.dataset.pixelSizedMini = String(!!pixels);
  syncMiniLayout();
  for (const attribute of ['aria-label', 'title'] as const) {
    localizeAttribute(get('show-now'), attribute, root.dataset.miniLayout ? 'ui.restoreWindow' : 'ui.openNow');
    localizeAttribute(get('window-close'), attribute, trayAvailable ? 'ui.hideToTray' : 'ui.close');
    localizeAttribute(get('mini-close'), attribute, trayAvailable ? 'ui.hideToTray' :
      root.dataset.miniLayout ? 'ui.hideMini' : 'ui.closeMini');
  }
  root.dataset.stageFullscreen = String(!!fullscreen);
  nowPage.setPage(mode === 'normal' && root.dataset.presentation === 'now');
  root.dataset.maximized = String(maximized);
  const label = maximized ? 'ui.restoreWindow' : 'ui.maximize';
  localizeAttribute(get('window-maximize'), 'aria-label', label);
  localizeAttribute(get('window-maximize'), 'title', label);
  get('desktop-lyrics-toggle').setAttribute('aria-pressed', String(lyricsVisible));
});
updateNavigation();
renderSidebar();
updateFavorite();
mountUpdater(api, notify);
onLanguageChange(next => {
  language.value = next;
  window.clearTimeout(noticeTimer);
  message(get('notice'));
  for (const [id, item] of apiMessages) showApiText(id, item.raw, item.error);
  publishTimeline();
});
await showHome(elapsedRoute);
void login.initialize().then(() => {
  favorites.connect(login.current?.id ?? null, false, login.unavailable);
  if (!homeSession.value) homeSession.value = 1;
  // Do not publish temporary fallback artwork while restoring an account queue.
  awaitingAccountCover = false;
  if (login.connected && !playbackChanged &&
      (savedSelection?.fromAccount || savedSelection?.queue?.some(item => item.fromAccount))) {
    player.restoreSelection(savedSelection, true, appearances.current.lyricBar?.enabled);
    renderQueue();
  }
  palette?.select(player.current);
  preparePalette();
});
root.dataset.ready = 'true';
void searchHistory.recommend(api.searchHint);
