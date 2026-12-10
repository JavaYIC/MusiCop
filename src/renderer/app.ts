import { computed, createApp, h, nextTick, shallowRef, type VNode } from 'vue';
import type { Account, DesktopCommand, DesktopOffsetChange, LibraryEntry, Playlist, PluginInfo, RendererMusicApi, Song } from '../shared/contracts.js';
import { AppearanceController } from './appearance.js';
import PlaylistCatalog from './components/PlaylistCatalog.vue';
import PluginList from './components/PluginList.vue';
import SidebarPlaylists from './components/SidebarPlaylists.vue';
import TrackList from './components/TrackList.vue';
import { errorDetail, formatTime, get, message, setImage } from './dom.js';
import { clearLocalization, getLanguage, localize, localizeAttribute, onLanguageChange, t, translateApiMessage, type MessageKey } from './i18n.js';
import { Library, songKey } from './library.js';
import { Login } from './login.js';
import { Player } from './player.js';
import { mountUpdater } from './update.js';

declare global {
  interface Window {
    music: RendererMusicApi;
    onDesktopLyricsOffset?(listener: (change: DesktopOffsetChange) => void): void;
  }
}

type Route =
  | { view: 'home' | 'playlists' | 'collection' | 'recent' | 'plugins' }
  | { view: 'search'; query: string }
  | { view: 'remote'; playlist: Playlist }
  | { view: 'local'; id: string };

const api = window.music;
const root = document.documentElement;
const searchInput = get<HTMLInputElement>('search-input');
const searchHistory = get('search-history');
const playlistFilter = get<HTMLInputElement>('playlist-filter');
const playlistTracks = get('playlist-tracks');
const refreshButton = get<HTMLButtonElement>('refresh-playlists');
const playPlaylist = get<HTMLButtonElement>('play-playlist');
const shufflePlaylist = get<HTMLButtonElement>('playlist-shuffle');
const locateButton = get<HTMLButtonElement>('playlist-locate');
const playlistPin = get<HTMLButtonElement>('playlist-pin');
const queueDialog = get<HTMLDialogElement>('queue-dialog');
const actionDialog = get<HTMLDialogElement>('action-dialog');
const actionBody = get('action-body');
const installButton = get<HTMLButtonElement>('install-plugin');
const routes: Route[] = [{ view: 'home' }];
const viewIds = ['search', 'playlists', 'collection', 'recent', 'plugins'] as const;
const trackCache = new Map<string, Song[]>();
const apiMessages = new Map<string, { raw: string; error: boolean; prefix?: MessageKey }>();
let elapsedRoute = 0;
let routeIndex = 0;
let route: Route = routes[0];
const playlistList = shallowRef<readonly Playlist[]>([]);
const pluginList = shallowRef<readonly PluginInfo[]>([]);
let detailEntries: LibraryEntry[] = [];
let homeSongs: Song[] | undefined;
let account: Account | null = null;
let pluginBusy = false;
let noticeTimer: number | undefined;
let locateTimer: number | undefined;
let lastPlayed = '';
let desktopSnapshot = '';
let menuTarget: HTMLElement | undefined;

const state = await api.uiState();
const appearances = new AppearanceController(state.appearance, (appearance) => {
  void api.saveAppearance(appearance).catch(() => notify(t('app.saveAppearanceFailed')));
  publishTimeline();
});
const language = shallowRef(getLanguage());
const library = new Library(api, libraryChanged, () => notify(t('app.saveLibraryFailed')));
library.value = state.library;
const likedEntries = shallowRef(library.value.liked);
const likedKeys = computed(() => new Set(likedEntries.value.map(({ song }) => songKey(song))));
const playhead = shallowRef<{ key?: string; index: number }>({ index: -1 });
const localPlaylists = shallowRef(library.value.lists);
const pinnedPlaylists = shallowRef(library.value.pinned);
const activeLocalPlaylist = shallowRef<string>();
const activePinnedPlaylist = shallowRef<string>();
const player = new Player(api, notify, renderQueue, trackChanged, publishTimeline);
const login = new Login(api, () => {
  void updateAccount();
  playlistList.value = [];
  for (const key of trackCache.keys()) if (key.startsWith('netease:')) trackCache.delete(key);
  if (route.view === 'remote' && route.playlist.source === 'netease') navigate({ view: 'playlists' });
  else if (route.view === 'playlists') renderRoute();
}, notify, () => player.retryAfterLogin());

const searchRows = mountTrackList('search-results');
const playlistRows = mountTrackList('playlist-tracks');
const favoriteRows = mountTrackList('collection-results');
const recentRows = mountTrackList('recent-results');
const queueRows = mountTrackList('queue-results', true);
mountView('playlist-results', () => h(PlaylistCatalog, {
  playlists: playlistList.value,
  language: language.value,
  onSelect: playlist => navigate({ view: 'remote', playlist }),
}));
mountView('plugins-results', () => h(PluginList, {
  plugins: pluginList.value,
  language: language.value,
  onUninstall: uninstallPlugin,
}));
mountView('sidebar-local-playlists', () => h(SidebarPlaylists, {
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

function mountTrackList(id: string, queue = false) {
  const content = shallowRef<{ entries: readonly LibraryEntry[]; limit: number }>({ entries: [], limit: 100 });
  const host = get(id);
  const select = (index: number) => {
    if (queue) player.select(index);
    else player.playFrom(content.value.entries.map(({ song }) => song), index);
  };
  const favorite = (song: Song) => { library.toggleLiked(song); };
  const enqueue = (song: Song) => player.enqueue(song);
  const more = () => { content.value = { ...content.value, limit: content.value.limit + 100 }; };
  mountView(id, () => h(TrackList, {
    entries: content.value.entries,
    limit: content.value.limit,
    currentKey: playhead.value.key,
    currentIndex: queue ? playhead.value.index : -1,
    likedKeys: likedKeys.value,
    language: language.value,
    queue,
    onSelect: select,
    onFavorite: favorite,
    onEnqueue: enqueue,
    onMore: more,
  }));
  return (entries: readonly LibraryEntry[], dates = false, limit = 100) => {
    host.dataset.dates = String(dates);
    content.value = { entries, limit };
  };
}

function notify(text: string): void {
  window.clearTimeout(noticeTimer);
  message(get('notice'), text);
  noticeTimer = window.setTimeout(() => message(get('notice')), 4800);
}

function showText(id: string, key?: MessageKey, error = false): void {
  apiMessages.delete(id);
  const element = get(id);
  if (key) {
    localize(element, key);
    element.hidden = false;
    element.dataset.tone = error ? 'error' : 'normal';
  } else {
    clearLocalization(element);
    message(element);
  }
}

function showApiText(id: string, raw: string, error: boolean, prefix?: MessageKey): void {
  apiMessages.set(id, { raw, error, prefix });
  const element = get(id);
  clearLocalization(element);
  message(element, [prefix ? t(prefix) : '', translateApiMessage(raw)].filter(Boolean).join(' '), error);
}

function showApiError(id: string, error: unknown, fallback: MessageKey): void {
  const detail = errorDetail(error);
  if (detail) showApiText(id, detail, true);
  else showText(id, fallback, true);
}

function asEntries(songs: readonly Song[]): LibraryEntry[] {
  return songs.map(song => ({ song, addedAt: 0 }));
}

function fireWindow(command: DesktopCommand): void {
  if (['normal', 'classic', 'strip', 'cover', 'wide'].includes(command)) root.dataset.windowMode = command;
  void api.desktopCommand(command).catch(() => notify(t('app.windowFailed')));
}

function openMini(): void {
  const { miniStyle, miniVariant } = appearances.value;
  fireWindow(miniStyle === 'classic' ? 'classic' : miniVariant);
}

function toggleNow(open: boolean): void {
  root.dataset.presentation = open ? 'now' : 'library';
  if (open) requestAnimationFrame(() => player.centerLyrics());
  publishTimeline();
}

function publishTimeline(): void {
  const song = player.current;
  root.dataset.playbackActive = String(player.isPlaying);
  const line = player.lyricAt();
  const inline = get('inline-lyric');
  const showInline = Boolean(song && line.text && appearances.value.inlineLyrics);
  if (inline.textContent !== line.text) inline.textContent = line.text;
  inline.hidden = !showInline;
  if (song && player.isPlaying && songKey(song) !== lastPlayed) {
    lastPlayed = songKey(song);
    library.play(song);
  }

  const offsetMs = appearances.value.desktopOffsetMs;
  const desktopLine = player.lyricAt(offsetMs);
  const snapshot = {
    title: song?.title ?? '',
    line: desktopLine.text,
    translation: desktopLine.translation,
    offsetMs,
    theme: appearances.theme,
    accent: appearances.value.accent,
    language: getLanguage(),
  };
  const value = JSON.stringify(snapshot);
  if (value !== desktopSnapshot) {
    desktopSnapshot = value;
    void api.publishDesktopLyrics(snapshot).catch(() => {});
  }
}

function trackChanged(): void {
  lastPlayed = '';
  const song = player.current;
  appearances.setArtwork(song?.cover);
  playhead.value = { key: song ? songKey(song) : undefined, index: player.currentIndex };
  updateFavorite();
  publishTimeline();
}

function updateFavorite(): void {
  const button = get<HTMLButtonElement>('main-favorite');
  const song = player.current;
  const liked = Boolean(song && likedKeys.value.has(songKey(song)));
  button.disabled = !song;
  button.setAttribute('aria-pressed', String(liked));
  const label = liked ? 'app.unfavorite' : 'app.favorite';
  localizeAttribute(button, 'title', label);
  localizeAttribute(button, 'aria-label', label);
  get<HTMLButtonElement>('main-add-playlist').disabled = !song;
}

function actionButton(label: string, css: string, invoke: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = css;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', invoke);
  return button;
}

function translatedAction(key: MessageKey, css: string, invoke: () => void, textKey = key): HTMLButtonElement {
  const button = actionButton(t(key), css, invoke);
  localize(button, textKey);
  localizeAttribute(button, 'title', key);
  localizeAttribute(button, 'aria-label', key);
  return button;
}

function renderQueue(): void {
  showText('queue-message', player.queue.length ? undefined : 'app.queueEmpty');
  queueRows(asEntries(player.queue));
}

function updateNavigation(): void {
  const pinnedRoute = route.view === 'remote' ? route.playlist.id : undefined;
  for (const key of viewIds) {
    const active = route.view === key || (key === 'search' && route.view === 'home') ||
      (key === 'playlists' && (route.view === 'remote' || route.view === 'local'));
    get(key + '-view').hidden = !active;
    const link = get('nav-' + key);
    const activeNav = active && !(key === 'search' && route.view === 'search') &&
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
    routeIndex += 1;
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

function renderRoute(): void {
  const ticket = ++elapsedRoute;
  toggleNow(false);
  updateNavigation();
  renderSidebar();
  get('search-view').parentElement?.scrollTo(0, 0);
  if (route.view === 'home') void showHome(ticket);
  if (route.view === 'search') void runSearch(route.query, ticket);
  if (route.view === 'playlists') void listPlaylists(ticket);
  if (route.view === 'remote') void showRemote(route.playlist, ticket);
  if (route.view === 'local') showLocal(route.id);
  if (route.view === 'collection' || route.view === 'recent') renderPersonal(route.view);
  if (route.view === 'plugins') void listPlugins();
  hideSearchHistory();
}

function renderSidebar(): void {
  localPlaylists.value = library.value.lists;
  pinnedPlaylists.value = library.value.pinned;
  activeLocalPlaylist.value = route.view === 'local' ? route.id : undefined;
  activePinnedPlaylist.value = route.view === 'remote' ? route.playlist.id : undefined;
  get('sidebar-pinned-playlists').parentElement?.classList.toggle('empty-group', pinnedPlaylists.value.length === 0);
}

function readResults(songs: Song[]): void {
  searchRows(asEntries(songs));
}

async function showHome(ticket: number): Promise<void> {
  searchInput.value = '';
  localize(get('search-heading'), 'app.demoTracks');
  get('show-sample').hidden = true;
  if (homeSongs) { readResults(homeSongs); showText('search-message', homeSongs.length ? undefined : 'app.noDemoTracks'); return; }
  try {
    const songs = await api.playlistTracks('demo', 'offline');
    homeSongs = songs;
    if (ticket !== elapsedRoute) return;
    readResults(songs);
    showText('search-message', songs.length ? undefined : 'app.noDemoTracks');
  } catch (error) {
    if (ticket === elapsedRoute) showApiError('search-message', error, 'app.loadDemoFailed');
  }
}

async function runSearch(query: string, ticket: number): Promise<void> {
  searchInput.value = query;
  localize(get('search-heading'), 'app.searchResults');
  get('show-sample').hidden = false;
  readResults([]);
  showText('search-message', 'app.searching');
  try {
    const result = await api.search(query);
    if (ticket !== elapsedRoute) return;
    readResults(result.songs);
    const empty = result.songs.length ? undefined : 'app.searchEmpty';
    if (result.onlineNotice) showApiText('search-message', result.onlineNotice, false, empty);
    else showText('search-message', empty);
  } catch (error) {
    if (ticket === elapsedRoute) showApiError('search-message', error, 'app.searchFailed');
  }
}

async function listPlaylists(ticket: number): Promise<void> {
  get('playlist-catalog').hidden = false;
  get('playlist-detail').hidden = true;
  get('playlist-login').hidden = login.connected;
  refreshButton.hidden = !login.connected;
  refreshButton.disabled = true;
  showText('playlist-message', playlistList.value.length ? undefined : 'app.playlistsLoading');
  try {
    const { items, onlineNotice } = await api.playlists();
    if (ticket !== elapsedRoute) return;
    playlistList.value = items;
    if (onlineNotice) showApiText('playlist-message', onlineNotice, true);
    else showText('playlist-message', login.connected ? undefined : 'app.playlistsLoginPrompt');
  } catch (error) {
    if (ticket === elapsedRoute) showApiError('playlist-message', error, 'app.playlistsFailed');
  } finally {
    if (ticket === elapsedRoute) refreshButton.disabled = false;
  }
}

function setPlaylistHeader(name: string, cover?: string, creator?: string, demo = false): void {
  get('playlist-catalog').hidden = true;
  get('playlist-detail').hidden = false;
  refreshButton.hidden = true;
  const title = get('playlist-title');
  if (demo) localize(title, 'app.demoTracks');
  else {
    clearLocalization(title);
    title.textContent = name;
  }
  title.dataset.creator = creator ?? '';
  setImage(get<HTMLImageElement>('playlist-art'), cover);
  playlistFilter.value = '';
  detailEntries = [];
  renderDetail();
}

async function showRemote(playlist: Playlist, ticket: number): Promise<void> {
  const demo = playlist.source === 'demo' && playlist.id === 'offline';
  setPlaylistHeader(playlist.name, playlist.cover, playlist.creator ?? (demo ? 'MusiCop' : undefined), demo);
  playlistPin.hidden = playlist.source !== 'netease';
  updatePin();
  const key = playlist.source + ':' + playlist.id;
  const cached = trackCache.get(key);
  if (cached) { detailEntries = asEntries(cached); renderDetail(); }
  else showText('playlist-detail-message', 'app.tracksLoading');
  try {
    const tracks = await api.playlistTracks(playlist.source, playlist.id);
    if (trackCache.size >= 40) trackCache.delete(trackCache.keys().next().value!);
    trackCache.set(key, tracks);
    if (elapsedRoute !== ticket) return;
    detailEntries = asEntries(tracks);
    renderDetail();
  } catch (error) {
    if (elapsedRoute === ticket) showApiError('playlist-detail-message', error, 'app.playlistFailed');
  }
}

function showLocal(id: string): void {
  const list = library.playlist(id);
  if (!list) { navigate({ view: 'playlists' }); return; }
  setPlaylistHeader(list.name, list.entries[0]?.song.cover);
  playlistPin.hidden = false;
  localizeAttribute(playlistPin, 'title', 'app.managePlaylist');
  localizeAttribute(playlistPin, 'aria-label', 'app.managePlaylist');
  clearLocalization(playlistPin);
  playlistPin.textContent = '⋯';
  playlistPin.removeAttribute('aria-pressed');
  detailEntries = list.entries;
  renderDetail();
}

function renderPersonal(view: 'collection' | 'recent'): void {
  const entries = view === 'collection' ? library.value.liked : library.value.recent;
  showText(view + '-message', entries.length ? undefined : view === 'collection' ? 'app.collectionEmpty' : 'app.recentEmpty');
  (view === 'collection' ? favoriteRows : recentRows)(entries, true);
}

function filtered(): LibraryEntry[] {
  const term = playlistFilter.value.trim().toLowerCase();
  if (!term) return detailEntries;
  return detailEntries.filter(({ song }) => [song.title, song.artist, song.album].some(value => value.toLowerCase().includes(term)));
}

function updatePlaylistMeta(): void {
  const duration = detailEntries.reduce((sum, entry) => sum + entry.song.durationMs, 0);
  const creator = route.view === 'local' ? t('app.ownPlaylist') : get('playlist-title').dataset.creator;
  const count = t(detailEntries.length === 1 ? 'app.oneTrack' : 'app.trackCount', { count: detailEntries.length });
  get('playlist-meta').textContent = [creator, count, duration ? formatTime(duration / 1000) : '']
    .filter(Boolean).join(language.value.startsWith('en') ? ', ' : '，');
}

function renderDetail(limit?: number): void {
  const visible = filtered();
  updatePlaylistMeta();
  playPlaylist.disabled = !visible.length;
  shufflePlaylist.disabled = !visible.length;
  playPlaylist.hidden = detailEntries.length === 0;
  shufflePlaylist.hidden = detailEntries.length === 0;
  get('playlist-headers').hidden = !visible.length;
  get('playlist-headers').dataset.dates = String(route.view === 'local');
  showText('playlist-detail-message', visible.length ? undefined :
    playlistFilter.value.trim() ? 'app.noPlaylistMatches' : 'app.playlistEmpty');
  playlistRows(visible, route.view === 'local', limit);
}

function updatePin(): void {
  if (route.view !== 'remote') return;
  const id = route.playlist.id;
  const saved = library.value.pinned.some(entry => entry.id === id);
  playlistPin.setAttribute('aria-pressed', String(saved));
  const label = saved ? 'app.unpinPlaylist' : 'app.pinPlaylist';
  localizeAttribute(playlistPin, 'title', label);
  localizeAttribute(playlistPin, 'aria-label', label);
  clearLocalization(playlistPin);
  playlistPin.textContent = saved ? '★' : '☆';
}

function libraryChanged(): void {
  likedEntries.value = library.value.liked;
  renderSidebar();
  updateNavigation();
  updateFavorite();
  if (route.view === 'collection' || route.view === 'recent') renderPersonal(route.view);
  if (route.view === 'remote') updatePin();
}

function updateHistoryMenu(): void {
  searchHistory.replaceChildren();
  if (!library.value.searchHistory.length) return;
  const heading = document.createElement('p');
  localize(heading, 'app.recentSearches');
  searchHistory.append(heading);
  for (const query of library.value.searchHistory) {
    const item = actionButton(query, 'search-history-item', () => submitSearch(query));
    item.textContent = query;
    searchHistory.append(item);
  }
  searchHistory.hidden = false;
}

function hideSearchHistory(): void { searchHistory.hidden = true; }

function submitSearch(input: string): void {
  const query = input.trim();
  if (!query) return;
  library.rememberSearch(query);
  navigate({ view: 'search', query });
  searchInput.blur();
}

function dialogOpen(title: MessageKey, contents: HTMLElement[], trigger?: HTMLElement): void {
  menuTarget = trigger;
  localize(get('action-heading'), title);
  actionBody.replaceChildren(...contents);
  if (!actionDialog.open) actionDialog.showModal();
}

function playlistName(song?: Song, existing?: string): void {
  const list = existing ? library.playlist(existing) : undefined;
  const form = document.createElement('form');
  form.className = 'action-form';
  const label = document.createElement('label');
  localize(label, 'app.playlistName');
  const input = document.createElement('input');
  input.id = 'new-list-name';
  input.required = true;
  input.maxLength = 48;
  input.value = list?.name ?? '';
  label.htmlFor = input.id;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'primary-button';
  localize(submit, list ? 'app.save' : 'app.create');
  form.append(label, input, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    actionDialog.close();
    if (list) { library.rename(list.id, name); showLocal(list.id); }
    else {
      const id = library.create(name, song);
      if (!song) navigate({ view: 'local', id });
      else notify(t('app.addedToPlaylist', { name }));
    }
  });
  dialogOpen(list ? 'app.renamePlaylist' : 'app.newPlaylist', [form], document.activeElement as HTMLElement | undefined);
  input.focus();
}

function addToPlaylist(): void {
  const song = player.current;
  if (!song) return;
  const buttons = library.value.lists.map(list => {
    const item = actionButton(list.name, 'action-choice', () => {
      actionDialog.close();
      notify(library.add(list.id, song) ? t('app.addedToPlaylist', { name: list.name }) : t('app.playlistAlreadyContains'));
    });
    item.textContent = list.name;
    return item;
  });
  const create = translatedAction('app.newPlaylist', 'action-choice', () => playlistName(song), 'app.createPlaylistChoice');
  dialogOpen('app.addToPlaylist', [...buttons, create], get('main-add-playlist'));
}

function managePlaylist(id: string): void {
  const rename = translatedAction('app.renamePlaylist', 'action-choice', () => playlistName(undefined, id));
  const remove = translatedAction('app.removePlaylist', 'action-choice action-danger', () => {
    const list = library.playlist(id);
    if (!list || !window.confirm(t('app.confirmRemovePlaylist', { name: list.name }))) return;
    library.remove(id);
    actionDialog.close();
    navigate({ view: 'playlists' });
  });
  dialogOpen('app.managePlaylist', [rename, remove], playlistPin);
}

async function updateAccount(): Promise<void> {
  try { account = await api.account(); } catch { account = null; }
  const button = get('account-button');
  if (account?.name) localizeAttribute(button, 'aria-label', 'app.account', { name: account.name });
  else localizeAttribute(button, 'aria-label', 'app.signIn');
}

async function uninstallPlugin(plugin: PluginInfo): Promise<void> {
  if (pluginBusy || !window.confirm(t('app.confirmUninstallPlugin', { name: plugin.name }))) return;
  pluginBusy = true;
  installButton.disabled = true;
  try { await api.uninstallPlugin(plugin.id); await listPlugins(); }
  catch (error) { showApiError('plugins-message', error, 'app.uninstallPluginFailed'); }
  finally { pluginBusy = false; installButton.disabled = false; }
}

async function listPlugins(): Promise<void> {
  try {
    const items = await api.plugins();
    pluginList.value = items;
    showText('plugins-message', items.length ? undefined : 'app.noPlugins');
  } catch (error) {
    showApiError('plugins-message', error, 'app.readPluginsFailed');
  }
}

get('search-form').addEventListener('submit', event => { event.preventDefault(); submitSearch(searchInput.value); });
searchInput.addEventListener('focus', updateHistoryMenu);
get('search-form').parentElement?.addEventListener('focusout', event => {
  if (!(event.relatedTarget instanceof Node) || !get('search-form').parentElement?.contains(event.relatedTarget)) {
    hideSearchHistory();
  }
});
get('show-sample').addEventListener('click', () => navigate({ view: 'home' }));
get('nav-search').addEventListener('click', () => navigate({ view: 'home' }));
get('title-home').addEventListener('click', () => navigate({ view: 'home' }));
for (const view of ['playlists', 'collection', 'recent', 'plugins'] as const) {
  get('nav-' + view).addEventListener('click', () => navigate({ view }));
}
get('new-playlist').addEventListener('click', () => playlistName());
get('nav-back').addEventListener('click', () => stepRoute(-1));
get('nav-forward').addEventListener('click', () => stepRoute(1));
get('playlist-back').addEventListener('click', () => stepRoute(-1));
refreshButton.addEventListener('click', () => { void listPlaylists(elapsedRoute); });
get('playlist-login').addEventListener('click', () => login.open());
get('playback-login').addEventListener('click', () => login.open());
get('library-playback-login').addEventListener('click', () => login.open());
playlistFilter.addEventListener('input', () => renderDetail());
playPlaylist.addEventListener('click', () => player.playFrom(filtered().map(entry => entry.song), 0));
shufflePlaylist.addEventListener('click', () => player.shuffleFrom(filtered().map(entry => entry.song)));
playlistPin.addEventListener('click', () => {
  if (route.view === 'local') managePlaylist(route.id);
  if (route.view === 'remote' && route.playlist.source === 'netease') {
    const active = library.togglePin(route.playlist);
    updatePin();
    notify(t(active ? 'app.pinnedPlaylist' : 'app.unpinnedPlaylist'));
  }
});
get('playlist-detail').addEventListener('pointermove', () => {
  const current = player.current;
  locateButton.hidden = !current || !filtered().some(item => songKey(item.song) === songKey(current));
  window.clearTimeout(locateTimer);
  locateTimer = window.setTimeout(() => { locateButton.hidden = true; }, 3000);
});
locateButton.addEventListener('click', async () => {
  const song = player.current;
  if (!song) return;
  const index = filtered().findIndex(item => songKey(item.song) === songKey(song));
  if (index < 0) return;
  if (index >= 100) {
    renderDetail(index + 12);
    await nextTick();
  }
  playlistTracks.querySelector('.playing')?.scrollIntoView({ block: 'center' });
});
get('main-favorite').addEventListener('click', () => { if (player.current) library.toggleLiked(player.current); });
get('main-add-playlist').addEventListener('click', addToPlaylist);
get('toggle-lyrics').addEventListener('click', () => {
  const toggle = get('toggle-lyrics');
  const hidden = appearances.value.playerDisplay !== 'cover';
  appearances.update({ playerDisplay: hidden ? 'cover' : 'both' });
  toggle.setAttribute('aria-expanded', String(!hidden));
  localize(toggle, hidden ? 'app.showLyrics' : 'app.hideLyrics');
  if (!hidden) requestAnimationFrame(() => player.centerLyrics());
});
get('action-close').addEventListener('click', () => actionDialog.close());
actionDialog.addEventListener('close', () => menuTarget?.focus());
get('show-now').addEventListener('click', () => toggleNow(true));
get('close-now').addEventListener('click', () => toggleNow(false));
get('window-mini').addEventListener('click', openMini);
get('now-mini').addEventListener('click', openMini);
get('mini-layout').addEventListener('click', () => {
  const forms = ['strip', 'cover', 'wide'] as const;
  const miniVariant = forms[(forms.indexOf(appearances.value.miniVariant) + 1) % forms.length];
  appearances.update({ miniStyle: 'adaptive', miniVariant });
  fireWindow(miniVariant);
});
get('mini-restore').addEventListener('click', () => {
  fireWindow('normal');
  if (root.dataset.presentation === 'now') requestAnimationFrame(() => player.centerLyrics());
});
get('mini-close').addEventListener('click', () => fireWindow('close'));
get('window-minimize').addEventListener('click', () => fireWindow('minimize'));
get('window-maximize').addEventListener('click', () => fireWindow('maximize'));
get('window-close').addEventListener('click', () => fireWindow('close'));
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
installButton.addEventListener('click', async () => {
  if (pluginBusy) return;
  pluginBusy = true;
  installButton.disabled = true;
  try {
    const installed = await api.installPlugin();
    if (installed) { await listPlugins(); notify(t('app.installedPlugin', { name: installed.name })); }
  } catch (error) {
    showApiError('plugins-message', error, 'app.installPluginFailed');
  } finally {
    pluginBusy = false;
    installButton.disabled = false;
  }
});
get('show-queue').addEventListener('click', () => { renderQueue(); queueDialog.showModal(); });
get('close-queue').addEventListener('click', () => queueDialog.close());
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
  const modal = document.querySelector('dialog[open]');
  if (event.key === 'Escape' && !modal) {
    if (!searchHistory.hidden) hideSearchHistory();
    else if (root.dataset.presentation === 'now') toggleNow(false);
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
updateNavigation();
renderSidebar();
updateFavorite();
mountUpdater(api, notify);
onLanguageChange(next => {
  language.value = next;
  if (route.view === 'local' || route.view === 'remote') updatePlaylistMeta();
  for (const [id, item] of apiMessages) showApiText(id, item.raw, item.error, item.prefix);
  publishTimeline();
});
await Promise.allSettled([showHome(elapsedRoute), login.initialize(), updateAccount()]);
root.dataset.ready = 'true';
