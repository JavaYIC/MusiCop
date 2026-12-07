import type { Account, DesktopCommand, DesktopOffsetChange, LibraryEntry, Playlist, PluginInfo, RendererMusicApi, Song } from '../shared/contracts.js';
import { AppearanceController } from './appearance.js';
import { artwork, errorMessage, formatTime, get, message, setImage } from './dom.js';
import { Library, songKey } from './library.js';
import { Login } from './login.js';
import { Player } from './player.js';
import { mountUpdater } from './update.js';

declare global {
  interface Window {
    music: RendererMusicApi;
    onDesktopLyricsOffset(listener: (change: DesktopOffsetChange) => void): void;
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
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short' });
const trackCache = new Map<string, Song[]>();
let elapsedRoute = 0;
let routeIndex = 0;
let route: Route = routes[0];
let playlistList: Playlist[] = [];
let detailEntries: LibraryEntry[] = [];
let trackResults: Song[] = [];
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
  void api.saveAppearance(appearance).catch(() => notify('无法保存外观设置。'));
  publishTimeline();
});
const library = new Library(api, libraryChanged, () => notify('无法保存本地音乐列表。'));
library.value = state.library;
const player = new Player(api, notify, renderQueue, trackChanged, publishTimeline);
const login = new Login(api, () => {
  void updateAccount();
  playlistList = [];
  for (const key of trackCache.keys()) if (key.startsWith('netease:')) trackCache.delete(key);
  if (route.view === 'remote' && route.playlist.source === 'netease') navigate({ view: 'playlists' });
  else if (route.view === 'playlists') renderRoute();
}, notify, () => player.retryAfterLogin());

function notify(text: string): void {
  window.clearTimeout(noticeTimer);
  message(get('notice'), text);
  noticeTimer = window.setTimeout(() => message(get('notice')), 4800);
}

function asEntries(songs: readonly Song[]): LibraryEntry[] {
  return songs.map(song => ({ song, addedAt: 0 }));
}

function fireWindow(command: DesktopCommand): void {
  if (['normal', 'classic', 'strip', 'cover', 'wide'].includes(command)) root.dataset.windowMode = command;
  void api.desktopCommand(command).catch(() => notify('窗口操作未完成。'));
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
  };
  const value = JSON.stringify(snapshot);
  if (value !== desktopSnapshot) {
    desktopSnapshot = value;
    void api.publishDesktopLyrics(snapshot).catch(() => {});
  }
}

function trackChanged(): void {
  lastPlayed = '';
  appearances.setArtwork(player.current?.cover);
  updateActiveTracks();
  updateFavorite();
  publishTimeline();
}

function updateFavorite(): void {
  const button = get<HTMLButtonElement>('main-favorite');
  const song = player.current;
  button.disabled = !song;
  button.setAttribute('aria-pressed', String(Boolean(song && library.liked(song))));
  button.title = song && library.liked(song) ? '取消收藏' : '收藏';
  button.setAttribute('aria-label', button.title);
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

function nameCell(song: Song): HTMLSpanElement {
  const label = document.createElement('span');
  label.className = 'track-text';
  const title = document.createElement('span');
  title.className = 'track-title';
  title.textContent = song.title;
  const artist = document.createElement('span');
  artist.className = 'track-subtitle';
  artist.textContent = song.artist;
  label.append(title, artist);
  return label;
}

function renderTracks(container: HTMLElement, entries: readonly LibraryEntry[], options: { queue?: boolean; dates?: boolean; limit?: number } = {}): void {
  const songs = entries.map(entry => entry.song);
  const limit = options.limit ?? 100;
  container.dataset.dates = String(Boolean(options.dates));
  const rows: HTMLElement[] = entries.slice(0, limit).map(({ song, addedAt }, index) => {
    const row = document.createElement('div');
    row.className = 'track-row';
    row.dataset.songId = song.id;
    row.dataset.source = song.source;
    if (options.queue) row.dataset.queueIndex = String(index);

    const play = actionButton('播放 ' + song.title + '，' + song.artist, 'track-select', () => {
      if (options.queue) player.select(index);
      else player.playFrom(songs, index);
    });
    const number = document.createElement('span');
    number.className = 'track-number';
    const digits = document.createElement('span');
    digits.className = 'track-digit';
    digits.textContent = String(index + 1);
    const wave = document.createElement('span');
    wave.className = 'track-wave';
    wave.setAttribute('aria-hidden', 'true');
    wave.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
    number.append(digits, wave);
    const album = document.createElement('span');
    album.className = 'track-album';
    album.textContent = song.album;
    const date = document.createElement('span');
    date.className = 'track-date';
    date.textContent = addedAt ? dateFormat.format(addedAt) : '';
    const duration = document.createElement('span');
    duration.className = 'track-duration';
    duration.textContent = song.durationMs ? formatTime(song.durationMs / 1000) : '';
    play.append(number, artwork('track-art', '♪', song.cover), nameCell(song), album, date, duration);
    row.append(play);
    if (!options.queue) {
      const heart = actionButton('收藏 ' + song.title, 'icon-button row-favorite', () => {
        library.toggleLiked(song);
        heart.setAttribute('aria-pressed', String(library.liked(song)));
      });
      heart.textContent = '♡';
      heart.setAttribute('aria-pressed', String(library.liked(song)));
      const add = actionButton('将 ' + song.title + ' 加入队列', 'icon-button add-queue', () => player.enqueue(song));
      add.textContent = '+';
      row.append(heart, add);
    }
    return row;
  });

  if (entries.length > limit) {
    const more = actionButton('显示更多歌曲', 'secondary-button load-tracks', () => {
      renderTracks(container, entries, { ...options, limit: limit + 100 });
    });
    more.textContent = '显示更多';
    rows.push(more);
  }
  container.replaceChildren(...rows);
  updateActiveTracks();
}

function updateActiveTracks(): void {
  const current = player.current;
  for (const row of document.querySelectorAll<HTMLElement>('.track-row')) {
    const active = Boolean(current && row.dataset.songId === current.id && row.dataset.source === current.source &&
      (row.dataset.queueIndex === undefined || Number(row.dataset.queueIndex) === player.currentIndex));
    row.classList.toggle('playing', active);
    if (active) row.firstElementChild?.setAttribute('aria-current', 'true');
    else row.firstElementChild?.removeAttribute('aria-current');
    const heart = row.querySelector<HTMLButtonElement>('.row-favorite');
    if (heart) {
      const liked = library.value.liked.some(entry => entry.song.id === row.dataset.songId &&
        entry.song.source === row.dataset.source);
      heart.setAttribute('aria-pressed', String(liked));
    }
  }
}

function renderQueue(): void {
  message(get('queue-message'), player.queue.length ? undefined : '添加歌曲后显示播放队列。');
  renderTracks(get('queue-results'), asEntries(player.queue), { queue: true });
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
  const local = get('sidebar-local-playlists');
  const pinned = get('sidebar-pinned-playlists');
  const make = (id: string, name: string, kind: 'lists' | 'pinned', selected: boolean, open: () => void) => {
    const item = actionButton(name, 'nav-button sidebar-list-button' + (selected ? ' active' : ''), open);
    const mark = document.createElement('span');
    mark.className = 'nav-icon';
    mark.textContent = '♫';
    const label = document.createElement('span');
    label.textContent = name;
    item.append(mark, label);
    if (selected) item.setAttribute('aria-current', 'page');
    item.draggable = true;
    item.addEventListener('dragstart', event => event.dataTransfer?.setData('text/musicop-' + kind, id));
    item.addEventListener('dragover', event => {
      if (event.dataTransfer?.types.includes('text/musicop-' + kind)) event.preventDefault();
    });
    item.addEventListener('drop', event => {
      const moved = event.dataTransfer?.getData('text/musicop-' + kind);
      if (moved) { event.preventDefault(); library.move(kind, moved, id); }
    });
    return item;
  };
  local.replaceChildren(...library.value.lists.map(list => make(
    list.id, list.name, 'lists', route.view === 'local' && route.id === list.id,
    () => navigate({ view: 'local', id: list.id }),
  )));
  pinned.replaceChildren(...library.value.pinned.map(playlist => make(
    playlist.id, playlist.name, 'pinned', route.view === 'remote' && route.playlist.id === playlist.id,
    () => navigate({ view: 'remote', playlist }),
  )));
  pinned.parentElement?.classList.toggle('empty-group', library.value.pinned.length === 0);
}

function readResults(songs: Song[]): void {
  trackResults = songs;
  renderTracks(get('search-results'), asEntries(trackResults));
}

async function showHome(ticket: number): Promise<void> {
  searchInput.value = '';
  get('search-heading').textContent = '离线样曲';
  get('show-sample').hidden = true;
  if (homeSongs) { readResults(homeSongs); message(get('search-message')); return; }
  try {
    const songs = await api.playlistTracks('demo', 'offline');
    homeSongs = songs;
    if (ticket !== elapsedRoute) return;
    readResults(songs);
    message(get('search-message'), songs.length ? undefined : '暂无样曲。');
  } catch (error) {
    if (ticket === elapsedRoute) message(get('search-message'), errorMessage(error, '无法加载离线样曲。'), true);
  }
}

async function runSearch(query: string, ticket: number): Promise<void> {
  searchInput.value = query;
  get('search-heading').textContent = '搜索结果';
  get('show-sample').hidden = false;
  readResults([]);
  message(get('search-message'), '正在搜索…');
  try {
    const result = await api.search(query);
    if (ticket !== elapsedRoute) return;
    readResults(result.songs);
    const empty = result.songs.length ? '' : '没有找到匹配的歌曲。';
    message(get('search-message'), [empty, result.onlineNotice].filter(Boolean).join(' '));
  } catch (error) {
    if (ticket === elapsedRoute) message(get('search-message'), errorMessage(error, '搜索失败，请重试。'), true);
  }
}

function createPlaylistRow(playlist: Playlist): HTMLButtonElement {
  const row = actionButton(playlist.name, 'playlist-select', () => navigate({ view: 'remote', playlist }));
  const info = document.createElement('span');
  info.className = 'track-text';
  const title = document.createElement('span');
  title.className = 'track-title';
  title.textContent = playlist.name;
  const count = document.createElement('span');
  count.className = 'track-subtitle';
  count.textContent = playlist.trackCount + ' 首';
  const arrow = document.createElement('span');
  arrow.className = 'playlist-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '›';
  info.append(title, count);
  row.append(artwork('playlist-art', '♫', playlist.cover), info, arrow);
  return row;
}

async function listPlaylists(ticket: number): Promise<void> {
  get('playlist-catalog').hidden = false;
  get('playlist-detail').hidden = true;
  get('playlist-login').hidden = login.connected;
  refreshButton.hidden = !login.connected;
  refreshButton.disabled = true;
  get('playlist-results').replaceChildren(...playlistList.map(createPlaylistRow));
  message(get('playlist-message'), playlistList.length ? undefined : '正在读取歌单…');
  try {
    const { items, onlineNotice } = await api.playlists();
    if (ticket !== elapsedRoute) return;
    playlistList = items;
    get('playlist-results').replaceChildren(...items.map(createPlaylistRow));
    message(get('playlist-message'), onlineNotice ?? (login.connected ? undefined : '登录后可查看网易云歌单。'), Boolean(onlineNotice));
  } catch (error) {
    if (ticket === elapsedRoute) message(get('playlist-message'), errorMessage(error, '无法加载歌单。'), true);
  } finally {
    if (ticket === elapsedRoute) refreshButton.disabled = false;
  }
}

function setPlaylistHeader(name: string, cover?: string, creator?: string): void {
  get('playlist-catalog').hidden = true;
  get('playlist-detail').hidden = false;
  refreshButton.hidden = true;
  get('playlist-title').textContent = name;
  get('playlist-title').dataset.creator = creator ?? '';
  setImage(get<HTMLImageElement>('playlist-art'), cover);
  playlistFilter.value = '';
  detailEntries = [];
  playlistTracks.replaceChildren();
  renderDetail();
}

async function showRemote(playlist: Playlist, ticket: number): Promise<void> {
  setPlaylistHeader(playlist.name, playlist.cover, playlist.creator ?? (playlist.source === 'demo' ? 'MusiCop' : undefined));
  playlistPin.hidden = playlist.source !== 'netease';
  updatePin();
  const key = playlist.source + ':' + playlist.id;
  const cached = trackCache.get(key);
  if (cached) { detailEntries = asEntries(cached); renderDetail(); }
  else message(get('playlist-detail-message'), '正在读取歌曲…');
  try {
    const tracks = await api.playlistTracks(playlist.source, playlist.id);
    if (trackCache.size >= 40) trackCache.delete(trackCache.keys().next().value!);
    trackCache.set(key, tracks);
    if (elapsedRoute !== ticket) return;
    detailEntries = asEntries(tracks);
    renderDetail();
  } catch (error) {
    if (elapsedRoute === ticket) message(get('playlist-detail-message'), errorMessage(error, '无法读取这张歌单。'), true);
  }
}

function showLocal(id: string): void {
  const list = library.playlist(id);
  if (!list) { navigate({ view: 'playlists' }); return; }
  setPlaylistHeader(list.name, list.entries[0]?.song.cover, '我的歌单');
  playlistPin.hidden = false;
  playlistPin.title = '管理歌单';
  playlistPin.setAttribute('aria-label', playlistPin.title);
  playlistPin.textContent = '⋯';
  playlistPin.removeAttribute('aria-pressed');
  detailEntries = list.entries;
  renderDetail();
}

function renderPersonal(view: 'collection' | 'recent'): void {
  const entries = view === 'collection' ? library.value.liked : library.value.recent;
  message(get(view + '-message'), entries.length ? undefined :
    view === 'collection' ? '点歌曲旁的爱心，收藏会出现在这里。' : '你播放过的歌曲会出现在这里。');
  renderTracks(get(view + '-results'), entries, { dates: true });
}

function filtered(): LibraryEntry[] {
  const term = playlistFilter.value.trim().toLowerCase();
  if (!term) return detailEntries;
  return detailEntries.filter(({ song }) => [song.title, song.artist, song.album].some(value => value.toLowerCase().includes(term)));
}

function renderDetail(limit?: number): void {
  const visible = filtered();
  const duration = detailEntries.reduce((sum, entry) => sum + entry.song.durationMs, 0);
  const creator = get('playlist-title').dataset.creator;
  get('playlist-meta').textContent = [creator, detailEntries.length + ' 首', duration ? formatTime(duration / 1000) : ''].filter(Boolean).join('，');
  playPlaylist.disabled = !visible.length;
  shufflePlaylist.disabled = !visible.length;
  playPlaylist.hidden = detailEntries.length === 0;
  shufflePlaylist.hidden = detailEntries.length === 0;
  get('playlist-headers').hidden = !visible.length;
  get('playlist-headers').dataset.dates = String(route.view === 'local');
  message(get('playlist-detail-message'), visible.length ? undefined :
    playlistFilter.value.trim() ? '歌单里没有匹配的歌曲。' : '这张歌单还没有歌曲。');
  renderTracks(playlistTracks, visible, { dates: route.view === 'local', limit });
}

function updatePin(): void {
  if (route.view !== 'remote') return;
  const id = route.playlist.id;
  const saved = library.value.pinned.some(entry => entry.id === id);
  playlistPin.setAttribute('aria-pressed', String(saved));
  playlistPin.title = saved ? '从侧栏移除' : '固定到侧栏';
  playlistPin.setAttribute('aria-label', playlistPin.title);
  playlistPin.textContent = saved ? '★' : '☆';
}

function libraryChanged(): void {
  renderSidebar();
  updateNavigation();
  updateActiveTracks();
  updateFavorite();
  if (route.view === 'collection' || route.view === 'recent') renderPersonal(route.view);
  if (route.view === 'remote') updatePin();
}

function updateHistoryMenu(): void {
  searchHistory.replaceChildren();
  if (!library.value.searchHistory.length) return;
  const heading = document.createElement('p');
  heading.textContent = '最近搜索';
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

function dialogOpen(title: string, contents: HTMLElement[], trigger?: HTMLElement): void {
  menuTarget = trigger;
  get('action-heading').textContent = title;
  actionBody.replaceChildren(...contents);
  if (!actionDialog.open) actionDialog.showModal();
}

function playlistName(song?: Song, existing?: string): void {
  const list = existing ? library.playlist(existing) : undefined;
  const form = document.createElement('form');
  form.className = 'action-form';
  const label = document.createElement('label');
  label.textContent = '歌单名称';
  const input = document.createElement('input');
  input.id = 'new-list-name';
  input.required = true;
  input.maxLength = 48;
  input.value = list?.name ?? '';
  label.htmlFor = input.id;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'primary-button';
  submit.textContent = list ? '保存' : '创建';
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
      else notify('已添加到「' + name + '」。');
    }
  });
  dialogOpen(list ? '重命名歌单' : '新建歌单', [form], document.activeElement as HTMLElement | undefined);
  input.focus();
}

function addToPlaylist(): void {
  const song = player.current;
  if (!song) return;
  const buttons = library.value.lists.map(list => {
    const item = actionButton(list.name, 'action-choice', () => {
      actionDialog.close();
      notify(library.add(list.id, song) ? '已添加到「' + list.name + '」。' : '歌单里已有这首歌。');
    });
    item.textContent = list.name;
    return item;
  });
  const create = actionButton('新建歌单', 'action-choice', () => playlistName(song));
  create.textContent = '＋ 新建歌单';
  dialogOpen('添加到歌单', [...buttons, create], get('main-add-playlist'));
}

function managePlaylist(id: string): void {
  const rename = actionButton('重命名歌单', 'action-choice', () => playlistName(undefined, id));
  rename.textContent = '重命名歌单';
  const remove = actionButton('删除歌单', 'action-choice action-danger', () => {
    const list = library.playlist(id);
    if (!list || !window.confirm('删除「' + list.name + '」？')) return;
    library.remove(id);
    actionDialog.close();
    navigate({ view: 'playlists' });
  });
  remove.textContent = '删除歌单';
  dialogOpen('管理歌单', [rename, remove], playlistPin);
}

async function updateAccount(): Promise<void> {
  try { account = await api.account(); } catch { account = null; }
  get('account-button').setAttribute('aria-label', account?.name ? '账号 ' + account.name : '登录网易云');
}

function createPluginRow(plugin: PluginInfo): HTMLElement {
  const row = document.createElement('div');
  row.className = 'plugin-row';
  const info = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = plugin.name;
  const details = document.createElement('p');
  details.className = 'plugin-details';
  details.textContent = [plugin.version, plugin.type === 'resolver' ? '动态音源' : '曲库',
    plugin.trackCount ? plugin.trackCount + ' 首歌曲' : ''].filter(Boolean).join(' · ');
  const remove = actionButton('卸载 ' + plugin.name, 'secondary-button', async () => {
    if (pluginBusy || !window.confirm('卸载「' + plugin.name + '」？')) return;
    pluginBusy = true;
    installButton.disabled = true;
    try { await api.uninstallPlugin(plugin.id); await listPlugins(); }
    catch (error) { message(get('plugins-message'), errorMessage(error, '插件卸载失败。'), true); }
    finally { pluginBusy = false; installButton.disabled = false; }
  });
  remove.textContent = '卸载';
  info.append(title, details);
  row.append(info, remove);
  return row;
}

async function listPlugins(): Promise<void> {
  try {
    const items = await api.plugins();
    get('plugins-results').replaceChildren(...items.map(createPluginRow));
    message(get('plugins-message'), items.length ? undefined : '尚未安装插件。');
  } catch (error) {
    message(get('plugins-message'), errorMessage(error, '无法读取已安装插件。'), true);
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
    notify(active ? '已固定到侧栏。' : '已从侧栏移除。');
  }
});
get('playlist-detail').addEventListener('pointermove', () => {
  const current = player.current;
  locateButton.hidden = !current || !filtered().some(item => songKey(item.song) === songKey(current));
  window.clearTimeout(locateTimer);
  locateTimer = window.setTimeout(() => { locateButton.hidden = true; }, 3000);
});
locateButton.addEventListener('click', () => {
  const song = player.current;
  if (!song) return;
  const index = filtered().findIndex(item => songKey(item.song) === songKey(song));
  if (index < 0) return;
  if (index >= 100) renderDetail(index + 12);
  playlistTracks.querySelector('.playing')?.scrollIntoView({ block: 'center' });
});
get('main-favorite').addEventListener('click', () => { if (player.current) library.toggleLiked(player.current); });
get('main-add-playlist').addEventListener('click', addToPlaylist);
get('toggle-lyrics').addEventListener('click', () => {
  const toggle = get('toggle-lyrics');
  const hidden = appearances.value.playerDisplay !== 'cover';
  appearances.update({ playerDisplay: hidden ? 'cover' : 'both' });
  toggle.setAttribute('aria-expanded', String(!hidden));
  toggle.textContent = hidden ? '显示歌词' : '收起歌词';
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
window.onDesktopLyricsOffset(change => {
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
    if (installed) { await listPlugins(); notify('已安装 · ' + installed.name); }
  } catch (error) {
    message(get('plugins-message'), errorMessage(error, '插件安装失败。'), true);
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
await Promise.allSettled([showHome(elapsedRoute), login.initialize(), updateAccount()]);
root.dataset.ready = 'true';
