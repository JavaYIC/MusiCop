import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import path from 'node:path';
import type { ApiReply, DesktopCommand, MusicApi, Song } from '../shared/contracts.js';
import { demoAudioPath, demoLyrics, demoPlaylist, demoSongs } from '../shared/demo.js';
import { DesktopWindows } from './desktop-windows.js';
import { resolveFishAudio } from './fish.js';
import { IncompetechProvider } from './incompetech.js';
import { NeteaseError, NeteasePlaybackError, NeteaseProvider } from './netease.js';
import { PlayerSession, playerUrl } from './player-window.js';
import { PluginCatalog, PluginError } from './plugins.js';
import { migrateLegacyProfile } from './profile-migration.js';
import { AudioSourceError, RemoteAudio } from './remote-audio.js';
import { UiStore } from './ui-store.js';
import { createUpdates } from './updates.js';

class UserError extends Error {}

function validateText(value: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length > maxLength || !value.trim()) {
    throw new UserError('输入内容无效。');
  }
  return value.trim();
}

function validateId(value: string): string {
  const id = validateText(value, 200);
  if (!/^[a-z0-9_.:-]+$/i.test(id)) throw new UserError('请求的项目编号无效。');
  return id;
}

function safeMessage(error: unknown, fallback: string): string {
  if (error instanceof NeteaseError || error instanceof PluginError ||
      error instanceof AudioSourceError || error instanceof UserError) {
    return error.message;
  }
  return fallback;
}

function connectWindow(
  player: PlayerSession,
  remoteAudio: RemoteAudio,
  netease: NeteaseProvider,
  catalog: PluginCatalog,
  userData: string,
): () => void {
  const incompetech = new IncompetechProvider();
  const ui = new UiStore(path.join(userData, 'ui-state.json'));
  const language = () => ui.read().appearance.language ?? (/^zh(?:-|$)/i.test(app.getLocale()) ? 'zh-CN' : 'en');
  const commands: ReadonlySet<DesktopCommand> = new Set([
    'minimize', 'maximize', 'close', 'normal', 'classic', 'strip', 'cover', 'wide', 'lyrics',
  ]);
  let window: BrowserWindow | null = null;
  let desktop: DesktopWindows | null = null;
  let installDialogOpen = false;
  const updates = createUpdates((state) => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
        window.webContents.getURL() === playerUrl) {
      window.webContents.send('music:update-status', state);
    }
  });
  const reveal = () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
      return;
    }
    window = player.createWindow();
    desktop = new DesktopWindows(window, window.webContents.session, userData);
    desktop.setLanguage(language());
    window.once('closed', () => {
      desktop?.dispose();
      desktop = null;
      window = null;
    });
  };

  function handle<Key extends keyof MusicApi>(method: Key, run: MusicApi[Key]): void {
    ipcMain.handle('music:' + method, async (event, ...args: Parameters<MusicApi[Key]>): Promise<ApiReply<unknown>> => {
      if (!window || event.sender !== window.webContents ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== playerUrl) {
        return { ok: false, message: '请求来源无效。' };
      }
      try {
        const invoke = run as (...values: Parameters<MusicApi[Key]>) => Promise<unknown>;
        return { ok: true, value: await invoke(...args) };
      } catch (error) {
        return { ok: false, message: safeMessage(error, '操作失败，请稍后重试。') };
      }
    });
  }

  handle('search', async (input) => {
    const query = validateText(input, 100);
    const key = query.toLowerCase();
    const demoMatches = demoSongs.filter((song) => [song.title, song.artist, song.album]
      .some((value) => value.toLowerCase().includes(key)));
    const [community, online] = await Promise.allSettled([catalog.search(query), netease.search(query)]);
    const songs: Song[] = [...demoMatches];
    if (community.status === 'fulfilled') songs.push(...community.value);
    if (online.status === 'fulfilled') songs.push(...online.value);
    const notices: string[] = [];
    if (community.status === 'rejected') {
      notices.push(safeMessage(community.reason, '无法搜索本地插件。'));
    }
    if (online.status === 'rejected') {
      notices.push(safeMessage(online.reason, '暂时无法搜索网易云。'));
    }
    return { songs, onlineNotice: notices.length ? notices.join(' ') : undefined };
  });

  handle('lyrics', async (source, id) => {
    const key = validateId(id);
    switch (source) {
      case 'netease': return netease.lyrics(key);
      case 'demo': return demoLyrics(key);
      case 'plugin': {
        const track = await catalog.find(key);
        if (!track) throw new UserError('音源插件已移除。');
        return { primary: track.lyrics, translated: '' };
      }
      default: throw new UserError('未知的歌曲来源。');
    }
  });

  handle('stream', async (source, id) => {
    const key = validateId(id);
    switch (source) {
      case 'netease': {
        try {
          const url = player.allowMedia(await netease.stream(key));
          return { ok: true, url };
        } catch (error) {
          if (error instanceof NeteasePlaybackError) {
            const track = await netease.song(key).catch(() => undefined);
            if (track) {
              const alternate = await incompetech.resolve(track).catch(() => undefined)
                ?? await catalog.resolve(track.id, track.durationMs).catch(() => undefined);
              if (alternate) return remoteAudio.register(track, alternate);
              const fish = await resolveFishAudio(track);
              if (fish) {
                return {
                  ok: true,
                  url: player.allowMedia(fish.href),
                  media: { providerName: 'Fish', durationMs: track.durationMs },
                };
              }
            }
            return { ok: false, code: error.code, message: error.message };
          }
          throw error;
        }
      }
      case 'demo': return { ok: true, url: 'app://player/' + demoAudioPath(key) };
      case 'plugin': {
        const track = await catalog.find(key);
        if (!track) throw new UserError('音源插件已移除。');
        return { ok: true, url: player.allowMedia(track.url) };
      }
      default: throw new UserError('未知的歌曲来源。');
    }
  });

  handle('download', async (token) => {
    if (!window) throw new UserError('播放器窗口已关闭。');
    return remoteAudio.download(window, validateId(token), language());
  });

  handle('qrStart', () => netease.qrStart());
  handle('qrCheck', (id) => netease.qrCheck(validateId(id)));
  handle('qrCancel', async (id) => { await netease.qrCancel(validateId(id)); });
  handle('account', () => netease.account());
  handle('logout', async () => { await netease.logout(); });
  handle('playlists', async () => {
    try {
      return { items: [demoPlaylist, ...await netease.playlists()] };
    } catch (error) {
      return { items: [demoPlaylist], onlineNotice: safeMessage(error, '暂时无法读取网易云歌单。') };
    }
  });
  handle('playlistTracks', async (source, id) => {
    const key = validateId(id);
    if (source === 'netease') return netease.playlistTracks(key);
    if (source === 'demo' && key === demoPlaylist.id) return demoSongs;
    throw new UserError('找不到该歌单。');
  });

  handle('plugins', () => catalog.list());
  handle('installPlugin', async () => {
    if (!window || installDialogOpen) return null;
    installDialogOpen = true;
    try {
      const selection = await dialog.showOpenDialog(window, {
        title: language() === 'en' ? 'Install audio source manifest' : '安装音源清单',
        properties: ['openFile'],
        filters: [{ name: language() === 'en' ? 'Audio source manifest' : '音源清单', extensions: ['json'] }],
      });
      return selection.canceled ? null : await catalog.install(selection.filePaths[0]);
    } finally {
      installDialogOpen = false;
    }
  });
  handle('uninstallPlugin', (id) => catalog.uninstall(validateId(id)));
  handle('uiState', async () => ui.read());
  handle('updateStatus', async () => updates.status());
  handle('installUpdate', async () => updates.install());
  handle('saveAppearance', async (appearance) => {
    ui.saveAppearance(appearance);
    desktop?.setLanguage(language());
  });
  handle('saveLibrary', async (library) => { ui.saveLibrary(library); });
  handle('desktopCommand', async (command) => {
    if (!commands.has(command)) throw new UserError('不支持该窗口操作。');
    desktop?.command(command);
  });
  handle('publishDesktopLyrics', async (state) => {
    if (!state || typeof state.title !== 'string' || typeof state.line !== 'string' ||
        typeof state.translation !== 'string') return;
    const { appearance } = ui.read();
    desktop?.publish({
      language: language(),
      title: state.title.slice(0, 250),
      line: state.line.slice(0, 400),
      translation: state.translation.slice(0, 400),
      offsetMs: Number.isFinite(state.offsetMs) ? Math.min(5000, Math.max(-5000, state.offsetMs)) : appearance.desktopOffsetMs,
      theme: state.theme === 'light' ? 'light' : 'dark',
      accent: /^#[a-f\d]{6}$/i.test(state.accent) ? state.accent : appearance.accent,
    });
  });
  return reveal;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let revealWindow: (() => void) | undefined;
  app.on('second-instance', () => revealWindow?.());
  app.on('activate', () => revealWindow?.());
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    if (process.platform === 'win32') app.setAppUserModelId('io.github.javayic.musicop');
    const userData = app.getPath('userData');
    if (process.platform === 'win32' && app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
      await migrateLegacyProfile(app.getPath('appData'), userData).catch(() => {});
    }
    const remoteAudio = new RemoteAudio();
    revealWindow = connectWindow(
      new PlayerSession(remoteAudio),
      remoteAudio,
      new NeteaseProvider(path.join(userData, 'netease-session.bin')),
      new PluginCatalog(path.join(userData, 'plugins')),
      userData,
    );
    revealWindow();
  }).catch(() => {
    const message = /^zh(?:-|$)/i.test(app.getLocale())
      ? '启动失败。请重新安装 MusiCop 后再试。'
      : 'MusiCop could not start. Reinstall MusiCop and try again.';
    dialog.showErrorBox('MusiCop', message);
    app.quit();
  });
}
