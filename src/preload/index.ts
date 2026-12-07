import { contextBridge, ipcRenderer } from 'electron';
import type { ApiReply, DesktopOffsetChange, MusicApi, RendererMusicApi, UpdateState } from '../shared/contracts.js';

async function call<Key extends keyof MusicApi>(
  method: Key,
  ...args: Parameters<MusicApi[Key]>
): Promise<Awaited<ReturnType<MusicApi[Key]>>> {
  const reply = await ipcRenderer.invoke('music:' + method, ...args) as ApiReply<Awaited<ReturnType<MusicApi[Key]>>>;
  if (!reply.ok) throw new Error(reply.message);
  return reply.value;
}

const music: RendererMusicApi = {
  search: (query) => call('search', query),
  lyrics: (source, id) => call('lyrics', source, id),
  stream: (source, id) => call('stream', source, id),
  download: (token) => call('download', token),
  qrStart: () => call('qrStart'),
  qrCheck: (sessionId) => call('qrCheck', sessionId),
  qrCancel: (sessionId) => call('qrCancel', sessionId),
  account: () => call('account'),
  logout: () => call('logout'),
  playlists: () => call('playlists'),
  playlistTracks: (source, id) => call('playlistTracks', source, id),
  plugins: () => call('plugins'),
  installPlugin: () => call('installPlugin'),
  uninstallPlugin: (id) => call('uninstallPlugin', id),
  uiState: () => call('uiState'),
  saveAppearance: (appearance) => call('saveAppearance', appearance),
  saveLibrary: (library) => call('saveLibrary', library),
  desktopCommand: (command) => call('desktopCommand', command),
  publishDesktopLyrics: (state) => call('publishDesktopLyrics', state),
  updateStatus: () => call('updateStatus'),
  installUpdate: () => call('installUpdate'),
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
