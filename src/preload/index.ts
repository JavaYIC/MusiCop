import { contextBridge, ipcRenderer } from 'electron';
import type { ApiReply, DesktopOffsetChange, DesktopWindowState, DesktopApi as MusicApi, RendererMusicApi, UpdateState } from '../shared/contracts.js';

async function call<Key extends keyof MusicApi>(
  method: Key,
  ...args: Parameters<MusicApi[Key]>
): Promise<Awaited<ReturnType<MusicApi[Key]>>> {
  const reply = await ipcRenderer.invoke('music:' + method, ...args) as ApiReply<Awaited<ReturnType<MusicApi[Key]>>>;
  if (!reply.ok) throw new Error(reply.message);
  return reply.value;
}

let flush: (() => Promise<boolean>) | undefined;
ipcRenderer.on('music:prepare-close', async (_event, id: string) => {
  let saved = true;
  try { if (flush) saved = await flush(); }
  catch { saved = false; }
  ipcRenderer.send('music:close-ready', id, saved);
});

let windowState: DesktopWindowState | undefined;
const windowListeners = new Set<(state: DesktopWindowState) => void>();
ipcRenderer.on('music:window-state', (_event, state: DesktopWindowState) => {
  windowState = state;
  for (const listener of windowListeners) listener(state);
});

const music: RendererMusicApi = {
  onBeforeClose: listener => { flush = listener; },
  search: (query) => call('search', query),
  searchHint: () => call('searchHint'),
  charts: () => call('charts'),
  discover: query => call('discover', query),
  localMusic: action => call('localMusic', action),
  podcastDownloads: action => call('podcastDownloads', action),
  onPodcastDownload: listener => {
    const receive = (_event: Electron.IpcRendererEvent, update: import('../shared/podcast-downloads.js').DownloadUpdate) => listener(update);
    ipcRenderer.on('music:podcast-download', receive);
    return () => ipcRenderer.removeListener('music:podcast-download', receive);
  },
  homeDaily: () => call('homeDaily'),
  homePlaylists: () => call('homePlaylists'),
  homeNewSongs: () => call('homeNewSongs'),
  homeFM: () => call('homeFM'),
  lyrics: (source, id) => call('lyrics', source, id),
  songComments: id => call('songComments', id),
  openStageLink: (kind, cover) => call('openStageLink', kind, cover),
  lyricGeneration: action => call('lyricGeneration', action),
  stream: (source, id, failedSources, needDuration) => call('stream', source, id, failedSources, needDuration),
  prepareNext: (id) => call('prepareNext', id),
  downloadPlaylist: ids => call('downloadPlaylist', ids),
  saveLyrics: (source, id, title) => call('saveLyrics', source, id, title),
  cancelPlaylistDownload: () => call('cancelPlaylistDownload'),
  onPlaylistDownload: listener => {
    const receive = (_event: Electron.IpcRendererEvent, progress: import('../shared/contracts.js').PlaylistDownloadProgress) => listener(progress);
    ipcRenderer.on('music:playlist-download', receive);
    return () => ipcRenderer.removeListener('music:playlist-download', receive);
  },
  download: (token) => call('download', token),
  qrStart: () => call('qrStart'),
  qrCheck: (sessionId) => call('qrCheck', sessionId),
  qrCancel: (sessionId) => call('qrCancel', sessionId),
  account: () => call('account'),
  logout: () => call('logout'),
  saveFavoriteMode: (owner, mode, merge) => call('saveFavoriteMode', owner, mode, merge),
  favoriteIds: owner => call('favoriteIds', owner),
  favoriteSongs: (owner, ids) => call('favoriteSongs', owner, ids),
  setFavorite: (owner, id, liked) => call('setFavorite', owner, id, liked),
  ownedPlaylists: (owner, songId) => call('ownedPlaylists', owner, songId),
  addPlaylistSong: (owner, listId, songId) => call('addPlaylistSong', owner, listId, songId),
  playlists: () => call('playlists'),
  playlistTracks: (source, id, mode) => call('playlistTracks', source, id, mode),
  plugins: () => call('plugins'),
  setPluginEnabled: (id, enabled) => call('setPluginEnabled', id, enabled),
  paletteBridge: command => call('paletteBridge', command),
  paletteHud: command => call('paletteHud', command),
  wallpaper: process.platform === 'win32' ? command => call('wallpaper', command) : undefined,
  wallpaperFrame: process.platform === 'win32' ? frame => call('wallpaperFrame', frame) : undefined,
  onWallpaperStatus: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: import('../shared/wallpaper.js').WallpaperView) => listener(state);
    ipcRenderer.on('music:wallpaper-status', receive);
    return () => ipcRenderer.removeListener('music:wallpaper-status', receive);
  },
  onPaletteHudStatus: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: import('../shared/palette.js').PaletteHudStatus) => listener(state);
    ipcRenderer.on('music:palette-hud-status', receive);
    return () => ipcRenderer.removeListener('music:palette-hud-status', receive);
  },
  publishPalette: (colors, changed) => call('publishPalette', colors, changed),
  onPaletteStatus: listener => {
    const receive = (_event: Electron.IpcRendererEvent, state: import('../shared/palette.js').PaletteStatus) => listener(state);
    ipcRenderer.on('music:palette-status', receive);
    return () => ipcRenderer.removeListener('music:palette-status', receive);
  },
  installPlugin: () => call('installPlugin'),
  uninstallPlugin: (id) => call('uninstallPlugin', id),
  uiState: () => call('uiState'),
  saveAppearance: (appearance) => call('saveAppearance', appearance),
  saveLibrary: (library) => call('saveLibrary', library),
  desktopCommand: (command) => call('desktopCommand', command),
  publishDesktopLyrics: (state) => call('publishDesktopLyrics', state),
  updateStatus: () => call('updateStatus'),
  installUpdate: () => call('installUpdate'),
  onTrayControl: listener => {
    const receive = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (action === 'previous' || action === 'toggle' || action === 'next') listener(action);
    };
    ipcRenderer.on('music:tray-control', receive);
    return () => ipcRenderer.removeListener('music:tray-control', receive);
  },
  onWindowState: listener => {
    windowListeners.add(listener);
    if (windowState) listener(windowState);
    return () => { windowListeners.delete(listener); };
  },
  onUpdateStatus: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on('music:update-status', receive);
    return () => ipcRenderer.removeListener('music:update-status', receive);
  },
};

contextBridge.exposeInMainWorld('music', Object.freeze(music));
contextBridge.exposeInMainWorld('onDesktopLyricsOffset', (listener: (change: DesktopOffsetChange) => void) => {
  ipcRenderer.on('music:desktop-offset', (_event, change: unknown) => {
    if (change === -100 || change === 100 || change === 'reset') listener(change);
  });
});
