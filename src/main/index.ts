import { probeMedia } from './media-probe.js';
import { kuwoMediaUrl } from '../shared/kuwo-catalog.js';
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron';
import { stageLink } from '../shared/now-playing.js';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { ApiReply, DesktopCommand, DesktopLyricsState, DesktopApi as MusicApi, Lyrics, PluginInfo, Song } from '../shared/contracts.js';
import { favoriteApi } from '../shared/favorites.js';
import { playlistPreviewSize } from '../shared/contracts.js';
import { LyricGeneration } from './lyric-generation.js';
import { playbackLibrary } from './playback-library.js';
import { lyricTaskHandler } from './lyric-tasks.js';
import { PlaybackFailures } from './playback-failures.js';
import { PlaybackPlanner } from '../shared/playback-planner.js';
import { playbackMessages } from '../shared/playback.js';
import { demoAudioPath, demoLyrics, demoPlaylist, demoSongs } from '../shared/demo.js';
import { guardWindowClose } from './close-guard.js';
import { DesktopWindows } from './desktop-windows.js';
import { resolveFishAudio } from './fish.js';
import { BackupSources, validStreamRetry } from '../shared/backup-sources.js';
import { readPublicJson } from './public-https.js';
import { mappingStore } from './mapping-store.js';
import { IncompetechProvider } from './incompetech.js';
import { catalogMp3Bytes, NeteaseError, NeteasePlaybackError, NeteaseProvider } from './netease.js';
import { PlayerSession, playerUrl } from './player-window.js';
import { PodcastQueue } from './podcast-queue.js';
import { LxPlugins } from './lx-plugins.js';
import { LxSandbox } from './lx-runtime.js';
import { PluginCatalog, PluginError } from './plugins.js';
import { migrateLegacyProfile } from './profile-migration.js';
import { launchFromDesktop, redirectedProfile } from './profile-launch.js';
import { AudioSourceError, RemoteAudio } from './remote-audio.js';
import { UiStore } from './ui-store.js';
import { PaletteService } from './palette-service.js';
import { WallpaperService } from './wallpaper-service.js';
import { nativeWallpapers } from './wallpaper-native.js';
import { paletteColors } from '../shared/palette.js';
import { createUpdates } from './updates.js';

class UserError extends Error {}

function desktopTiming({ timing, line }: DesktopLyricsState): DesktopLyricsState['timing'] {
  if (!timing || !Number.isFinite(timing.seconds) || typeof timing.playing !== 'boolean' ||
      !Array.isArray(timing.words) || !timing.words.length || timing.words.length > 512 ||
      line.length > 2048 || !timing.words.every(w => w && typeof w.text === 'string' && w.text.length <= 2048 &&
        Number.isFinite(w.startTime) && w.startTime >= 0 && Number.isFinite(w.duration) && w.duration >= 0) ||
      timing.words.map(w => w.text).join('') !== line) return;
  return {
    words: timing.words.map(({ text, startTime, duration }) => ({ text, startTime, duration })),
    seconds: timing.seconds, playing: timing.playing,
  };
}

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

async function confirmPlugin(
  owner: BrowserWindow, plugin: PluginInfo, previous: PluginInfo | undefined, english: boolean,
): Promise<boolean> {
  if (owner.isDestroyed()) return false;
  const details = [plugin.id + ' · ' + plugin.version];
  if (previous) {
    details.push(english
      ? `This replaces ${previous.name} ${previous.version} on this device. Playback and downloads from the old plugin will stop.`
      : `将替换本机的「${previous.name}」${previous.version}，旧插件提供的播放和下载将停止。`);
  }
  if (plugin.type === 'lx') {
    details.push(english
      ? 'Only install scripts you trust. When a track is unavailable the isolated script can send public track details to HTTPS services. They can see your IP address. MusiCop does not share your login or library.'
      : '请仅安装可信脚本。曲目不可用时，隔离脚本可向 HTTPS 服务发送曲目编号、歌名、歌手、专辑和时长。对方可见你的 IP 地址。MusiCop 不提供账号凭据或本机歌单。');
  }
  if (plugin.resolverOrigin) {
    details.push(english
      ? `If a track is unavailable, this plugin can send the public track ID to ${plugin.resolverOrigin}. The service can see your IP address. No account credentials are sent.`
      : `歌曲不可用时，插件会向 ${plugin.resolverOrigin} 查询公开歌曲编号。该服务可见你的 IP 地址。MusiCop 不会向它发送登录凭据。`);
  }
  const choice = await dialog.showMessageBox(owner, {
    type: 'question',
    message: english ? `Install ${plugin.name}?` : `安装「${plugin.name}」？`,
    detail: details.join('\n\n'),
    buttons: english ? ['Cancel', 'Install'] : ['取消', '安装'],
    defaultId: 0,
    cancelId: 0,
  });
  return !owner.isDestroyed() && choice.response === 1;
}

function connectWindow(
  player: PlayerSession,
  remoteAudio: RemoteAudio,
  netease: NeteaseProvider,
  catalog: PluginCatalog,
  lx: LxPlugins,
  sandbox: LxSandbox,
  userData: string,
): () => void {
  const incompetech = new IncompetechProvider();
  const backups = new BackupSources({
    parallelCatalog: true,
    parallelFirst: true,
    confirmCredit: (song, names, signal) => netease.confirmCredit(song, names, signal),
    inspect: (url, ms, signal, song) => kuwoMediaUrl(url.href)?.href === url.href
      ? remoteAudio.prepareKuwo(song, url, signal, true)
      : probeMedia(url, ms, signal),
    async verifyAudio(url, signal, song) {
      if (/\.ogg$/i.test(url.pathname)) return remoteAudio.prepareKuwo(song, url, signal, true, 'vorbis');
      const expected = catalogMp3Bytes(song);
      if (!expected || !/\.mp3$/i.test(url.pathname)) return 'invalid-media';
      return remoteAudio.prepareKuwo(song, url, signal, false, { mp3Bytes: expected });
    },
    lx: {
      available: () => lx.available(),
      async resolve(song, signal, report) {
        const hit = await lx.resolve(song, signal, report);
        if (!hit || signal.aborted) return;
        // Use the existing DNS-pinned, revocable stream. Never grant a script's URL directly.
        const registered = remoteAudio.register(song, {
          url: hit.url.href, providerId: hit.pluginId, providerName: hit.providerName,
          providerKind: 'plugin', durationMs: song.durationMs, downloadAllowed: false,
        });
        if (registered.ok) return { ...hit, url: new URL(registered.url) };
      },
    },
    fish: resolveFishAudio,
    request: (url, signal) => readPublicJson(url, { maxBytes: 128 * 1024, timeoutMs: 4_000, backup: true, signal }),
    cache: mappingStore(userData),
  });
  const failures = new PlaybackFailures(userData);
  const planner = new PlaybackPlanner({
    backups,
    local: player.local?.resolve.bind(player.local),
    warmLocal: player.local?.warm.bind(player.local),
    parallelMetadata: true,
    async official(id) {
      try { return { ok: true, url: await netease.stream(id) }; }
      catch (error) {
        if (error instanceof NeteaseError && error.temporary) {
          return { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: playbackMessages.network, temporary: true };
        }
        if (!(error instanceof NeteasePlaybackError)) throw error;
        return { ok: false, code: error.code, message: error.message, preview: error.preview };
      }
    },
    song: id => netease.song(id),
    async publicRelease(track, signal) {
      const release = await netease.publicReleaseInfo(track, signal);
      // An official song_url response uses the same isolated media grant as
      // the primary stream. Require the player to verify duration before play.
      if (!release || signal.aborted) return;
      return { ok: true, url: release.url, media: {
        providerName: '网易云音乐 · 同录音其他发行', publicRelease: true,
        releaseSongId: release.id, durationMs: track.durationMs,
      } };
    },
    async alternate(track, signal, progress) {
      const open = progress.tried.size === 0 ? await incompetech.resolve(track).catch(() => undefined) : undefined;
      if (signal.aborted) return;
      if (open) progress.tried.add('builtin:incompetech');
      const alternate = open ?? await catalog.resolve(track.id, track.durationMs, signal, progress);
      if (alternate && !signal.aborted) return remoteAudio.register(track, alternate);
    },
    grant: url => /^app:\/\/player\/stream\/[a-f0-9-]{36}$/.test(url) ? url : player.allowMedia(url),
  });
  netease.onSessionChange = () => {
    remoteAudio.cancelPlaylist();
    remoteAudio.alignmentCache.clear();
    generation.cancel();
    player.local?.clear();
    remoteAudio.discardPrepared();
    planner.resetSession();
  };
  const ui = new UiStore(path.join(userData, 'ui-state.json'));
  netease.retainPlayback(ui.read().library.lastSelection);
  const generation = new LyricGeneration(userData, {
    async song({ source, id }) {
      if (source === 'local') return player.library.alignmentSong(id);
      if (source === 'netease') return netease.song(id);
      if (source === 'plugin') return (await catalog.find(id))?.track;
    },
    local: (song, signal) => player.library.alignmentRecording(song, signal),
    cached: song => remoteAudio.alignmentCache.get(song),
    official: (song, signal) => netease.alignmentGrant(song, signal),
    async alternate(song, signal) {
      const open = await incompetech.resolve(song).catch(() => undefined);
      if (signal.aborted) return;
      const progress = { tried: new Set<string>(), spentMs: 0 };
      let media = open ?? await catalog.resolve(song.id, song.durationMs, signal, progress);
      while (media && !media.downloadAllowed && !signal.aborted) {
        media = await catalog.resolve(song.id, song.durationMs, signal, progress);
      }
      if (media && !signal.aborted) return remoteAudio.alignmentGrant(song, media);
    },
  });
  app.on('will-quit', () => generation.dispose());
  let draining = false;
  let wallpaper: WallpaperService | undefined;
  let closingWallpapers: Promise<void> | undefined;
  let closingPodcasts: Promise<void> | undefined;
  // Explicit app.quit() skips window-all-closed. Wait only once the player has
  // actually closed, so a cancelled prompt never tears down the desktop session.
  app.on('will-quit', event => {
    if (!closingWallpapers && !closingPodcasts) return;
    event.preventDefault();
    void Promise.all([closingWallpapers, closingPodcasts]).then(() => app.quit());
  });
  app.on('before-quit', event => {
    if (!failures.saving && !ui.saving && !generation.busy && !closingWallpapers) return;
    event.preventDefault();
    if (!draining) {
      draining = true;
      void Promise.all([ui.flush(), failures.flush(), generation.cancelAndWait(), closingWallpapers]).then(() => { draining = false; app.quit(); });
    }
  });
  const language = () => ui.read().appearance.language ?? (/^zh(?:-|$)/i.test(app.getLocale()) ? 'zh-CN' : 'en');
  const commands: ReadonlySet<DesktopCommand> = new Set([
    'minimize', 'maximize', 'close', 'normal', 'classic', 'strip', 'cover', 'wide', 'lyrics',
    'fullscreen', 'exit-fullscreen', 'cover-move', 'cover-resize', 'cover-drag', 'cover-release',
  ]);
  let window: BrowserWindow | null = null;
  const podcasts = new PodcastQueue(userData, (key, signal) => netease.podcastGrant(key, signal), update => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
        window.webContents.getURL() === playerUrl) window.webContents.send('music:podcast-download', update);
  });
  player.podcasts = podcasts;
  const palette = new PaletteService(status => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
        window.webContents.getURL() === playerUrl) {
      window.webContents.send('music:palette-status', status);
    }
  });
  app.on('will-quit', () => palette.stop());
  let desktop: DesktopWindows | null = null;
  let installDialogOpen = false;
  let prepareRestart: (() => Promise<boolean>) | undefined;
  const updates = createUpdates((state) => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
        window.webContents.getURL() === playerUrl) {
      window.webContents.send('music:update-status', state);
    }
  }, async () => {
    const saved = await prepareRestart?.();
    return remoteAudio.activeDownload ? 'download-active' : Boolean(saved);
  });
  const reveal = () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      if (!window.isVisible()) window.show();
      window.focus();
      return;
    }
    window = player.createWindow();
    const changed = () => wallpaper?.displaysChanged();
    if (process.platform === 'win32') {
      wallpaper = new WallpaperService(userData, nativeWallpapers, state => {
        if (window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
            window.webContents.getURL() === playerUrl) window.webContents.send('music:wallpaper-status', state);
      });
      screen.on('display-added', changed);
      screen.on('display-removed', changed);
      screen.on('display-metrics-changed', changed);
      window.webContents.on('did-start-loading', () => wallpaper?.resetPlayback());
    }
    if (ui.read().paletteBridge) palette.start();
    window.webContents.on('render-process-gone', () => {
      wallpaper?.resetPlayback();
      palette.publish([], false);
      desktop?.paletteHud.publish([]);
    });
    prepareRestart = guardWindowClose(window, language, remoteAudio, quitting => desktop?.paletteHud.setQuitting(quitting));
    desktop = new DesktopWindows(window, window.webContents.session, userData, () => {
      void ui.savePaletteHud(false).catch(() => {});
    });
    if (ui.read().paletteHud) desktop.paletteHud.enable();
    desktop.setLanguage(language());
    window.once('closed', () => {
      if (podcasts.busy) {
        closingPodcasts = podcasts.suspend().catch(() => {}).finally(() => { closingPodcasts = undefined; });
      }
      if (wallpaper) {
        screen.off('display-added', changed);
        screen.off('display-removed', changed);
        screen.off('display-metrics-changed', changed);
        closingWallpapers = wallpaper.close().catch(() => {}).finally(() => { closingWallpapers = undefined; });
        wallpaper = undefined;
      }
      palette.stop();
      planner.resetSession();
      sandbox.dispose();
      prepareRestart = undefined;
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

  handle('searchHint', () => netease.searchHint());
  handle('charts', () => netease.charts());
  handle('discover', query => netease.discover(query));
  handle('podcastDownloads', async action => {
    const owner = window;
    if (!owner) throw new UserError('播放器窗口已关闭。');
    const english = language() === 'en';
    try {
      return await podcasts.act(action, {
        async choose() {
          if (owner.isDestroyed()) return;
          const selected = await dialog.showOpenDialog(owner, {
            title: english ? 'Choose podcast download folder' : '选择播客下载目录',
            properties: ['openDirectory', 'createDirectory'],
          });
          if (!selected.canceled && !owner.isDestroyed() && selected.filePaths.length === 1) {
            return path.resolve(selected.filePaths[0]);
          }
        },
        async open(folder) {
          if (!owner.isDestroyed() && await shell.openPath(folder)) throw new Error('Folder unavailable');
        },
        reveal(file) { if (!owner.isDestroyed()) shell.showItemInFolder(file); },
      });
    } catch {
      throw new UserError(english ? 'Check the podcast download folder and available space.'
        : '请检查播客下载目录、可用空间和读写权限。');
    }
  });
  let choosingMusic = false;
  handle('localMusic', async action => {
    const library = player.library;
    switch (action?.type) {
      case 'list': return library.catalog();
      case 'refresh': return library.catalog(true);
      case 'remove': return library.update({ remove: validateId(action.id) });
      case 'choose': {
        if (!window || choosingMusic) return library.catalog();
        choosingMusic = true;
        const owner = window;
        try {
          const selection = await dialog.showOpenDialog(owner, {
            title: language() === 'en' ? 'Add music folders including subfolders' : '添加音乐目录（含子文件夹）',
            properties: ['openDirectory', 'multiSelections'],
          });
          if (selection.canceled || owner.isDestroyed() || !selection.filePaths.length) return library.catalog();
          return await library.update({ add: selection.filePaths });
        } finally { choosingMusic = false; }
      }
      default: throw new UserError('输入内容无效。');
    }
  });
  handle('homeDaily', () => netease.homeDaily());
  handle('homePlaylists', () => netease.homePlaylists());
  handle('homeNewSongs', () => netease.homeNewSongs());
  handle('homeFM', () => netease.homeFM());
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

  handle('lyricGeneration', lyricTaskHandler(generation, () => window, () => ui.read().appearance, language));
  handle('songComments', id => netease.songComments(validateId(id)));
  handle('openStageLink', async (kind, cover) => {
    const link = stageLink(kind, cover);
    if (!link) throw new UserError('不支持该链接。');
    await shell.openExternal(link);
  });
  const readLyrics: MusicApi['lyrics'] = async (source, id) => {
    const key = validateId(id);
    let lyrics: Lyrics;
    switch (source) {
      case 'netease': lyrics = await netease.lyrics(key); break;
      case 'local': lyrics = await player.library.lyrics(key); break;
      case 'podcast': return { primary: '', translated: '' };
      case 'demo': lyrics = demoLyrics(key); break;
      case 'plugin': {
        const track = await catalog.find(key);
        if (!track) throw new UserError('音源插件已移除。');
        lyrics = { primary: track.lyrics, translated: '' };
        break;
      }
      default: throw new UserError('未知的歌曲来源。');
    }
    const generatedYrc = await generation.lookup(source, key, lyrics.primary);
    return generatedYrc ? { ...lyrics, generatedYrc } : lyrics;
  };
  handle('lyrics', readLyrics);
  let savingLyrics = false;
  handle('saveLyrics', async (source, id, title) => {
    if (!window || savingLyrics) return 'cancelled';
    const parent = window;
    savingLyrics = true;
    try {
      const { primary } = await readLyrics(source, id);
      if (!primary.trim()) return 'empty';
      if (parent.isDestroyed()) return 'cancelled';
      const name = typeof title === 'string'
        ? title.slice(0, 142).replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '_').trim().replace(/[ .]+$/, '') : '';
      const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
      const result = await dialog.showSaveDialog(parent, {
        title: language() === 'zh-CN' ? '保存歌词' : 'Save lyrics',
        defaultPath: (name && !reserved.test(name) ? name : 'MusiCop') + '.lrc',
        filters: [{ name: 'LRC', extensions: ['lrc'] }],
      });
      if (result.canceled || !result.filePath || parent.isDestroyed()) return 'cancelled';
      if (path.extname(result.filePath).toLowerCase() !== '.lrc') throw new UserError('请选择 LRC 文件。');
      await writeFile(result.filePath, primary, { encoding: 'utf8', flag: 'wx' });
      return 'saved';
    } finally {
      savingLyrics = false;
    }
  });

  handle('prepareNext', async id => {
    if (typeof id !== 'string' || (id !== '' && !/^[1-9]\d{0,19}$/.test(id))) throw new UserError('输入内容无效。');
    planner.prepareNext(id);
  });

  handle('stream', async (source, id, failedSources = [], needDuration = false) => {
    const key = validateId(id);
    if (typeof needDuration !== 'boolean' || !validStreamRetry(failedSources) ||
        ((needDuration || failedSources.length) && source !== 'netease')) {
      throw new UserError('输入内容无效。');
    }
    remoteAudio.discardPrepared();
    if (source !== 'netease') planner.cancel();
    switch (source) {
      case 'netease': {
        try {
          const result = await planner.play(key, failedSources, needDuration);
          failures.result(key, failedSources, result);
          return result;
        } catch (error) {
          if (error instanceof NeteaseError) {
            failures.record(key, error.statusCode === 429 ? 'rate-limit'
              : [401, 403, 451].includes(error.statusCode ?? 0) ? 'blocked' : error.temporary ? 'network' : 'resolver');
          }
          throw error;
        }
      }
      case 'podcast': {
        const saved = await podcasts.stream(key).catch(() => undefined);
        if (saved) return { ok: true, url: saved };
        // Only the official stream for this episode is eligible. The music
        // planner can match a similarly named song, which is never correct here.
        const audio = await netease.stream(key);
        return { ok: true, url: player.allowMedia(audio) };
      }
      case 'local': {
        const url = await player.library.stream(key).catch(() => undefined);
        if (!url) throw new UserError(language() === 'en'
          ? 'Recording unavailable. Rescan Local music.' : '本地文件已更改或不可用，请在「本地音乐」中重新扫描。');
        return { ok: true, url };
      }
      case 'demo': return { ok: true, url: 'app://player/' + demoAudioPath(key) };
      case 'plugin': {
        const track = await catalog.find(key);
        if (!track) throw new UserError('音源插件已移除。');
        return remoteAudio.register(track.track, {
          url: track.url,
          providerId: track.track.id.split(':')[0],
          providerKind: 'plugin',
          providerName: track.providerName,
          // Catalog times are optional display hints, not verified stream durations.
          durationMs: 0,
          downloadAllowed: false,
        });
      }
      default: throw new UserError('未知的歌曲来源。');
    }
  });

  handle('download', async (token) => {
    if (!window) throw new UserError('播放器窗口已关闭。');
    return remoteAudio.download(window, validateId(token), language());
  });

  handle('downloadPlaylist', async ids => {
    const owner = window;
    if (!owner) throw new UserError('播放器窗口已关闭。');
    return remoteAudio.downloadPlaylist(owner, ids, language(), async (id, signal) => {
      // A playback URL (including an official stream, LX or a local match)
      // never implies permission to save. Only the two opt-in providers apply.
      const song = await netease.song(id);
      if (!song || signal.aborted) return;
      const open = await incompetech.resolve(song);
      if (signal.aborted) return;
      const media = open ?? await catalog.resolve(id, song.durationMs, signal, { tried: new Set(), spentMs: 0 });
      if (media?.downloadAllowed && !signal.aborted) return { song, media };
    }, progress => {
      if (window === owner && !owner.isDestroyed()) owner.webContents.send('music:playlist-download', progress);
    });
  });
  handle('cancelPlaylistDownload', async () => { remoteAudio.cancelPlaylist(); });
  handle('qrStart', () => netease.qrStart());
  handle('qrCheck', (id) => netease.qrCheck(validateId(id)));
  handle('qrCancel', async (id) => { await netease.qrCancel(validateId(id)); });
  handle('account', () => netease.account());
  handle('logout', async () => { await netease.logout(); });
  const favorites = favoriteApi(netease, ui);
  handle('saveFavoriteMode', favorites.saveFavoriteMode);
  handle('favoriteIds', favorites.favoriteIds);
  handle('favoriteSongs', favorites.favoriteSongs);
  handle('setFavorite', favorites.setFavorite);
  handle('ownedPlaylists', (owner, songId) => netease.ownedPlaylists(owner, songId));
  handle('addPlaylistSong', (owner, listId, songId) => netease.addPlaylistSong(owner, listId, songId));
  handle('playlists', async () => {
    try {
      return { items: [demoPlaylist, ...await netease.playlists()] };
    } catch (error) {
      return { items: [demoPlaylist], onlineNotice: safeMessage(error, '暂时无法读取网易云歌单。') };
    }
  });
  handle('playlistTracks', async (source, id, mode) => {
    const key = validateId(id);
    if (mode !== undefined && mode !== 'preview') throw new UserError('无效的歌单请求。');
    if (source === 'netease') return netease.playlistTracks(key, mode);
    if (source === 'demo' && key === demoPlaylist.id) return mode ? demoSongs.slice(0, playlistPreviewSize) : demoSongs;
    throw new UserError('找不到该歌单。');
  });

  handle('plugins', async () => [...lx.list(), ...await catalog.list()]);
  handle('setPluginEnabled', (id, enabled) => lx.setEnabled(validateId(id), enabled));
  handle('installPlugin', async () => {
    if (!window || installDialogOpen) return null;
    installDialogOpen = true;
    const owner = window;
    try {
      const selection = await dialog.showOpenDialog(owner, {
        title: language() === 'en' ? 'Install audio source' : '安装音源插件',
        properties: ['openFile'],
        filters: [{ name: language() === 'en' ? 'Audio source' : '音源插件', extensions: ['json', 'js'] }],
      });
      if (selection.canceled || !selection.filePaths[0] || owner.isDestroyed()) return null;
      const target = path.extname(selection.filePaths[0]).toLowerCase() === '.js' ? lx : catalog;
      return await target.install(selection.filePaths[0], (next, previous) =>
        confirmPlugin(owner, next, previous, language() === 'en'));
    } finally {
      installDialogOpen = false;
    }
  });
  handle('uninstallPlugin', id => validateId(id).startsWith('lx:') ? lx.uninstall(id) : catalog.uninstall(id));
  handle('uiState', async () => ({ ...ui.read(), ...(ui.newProfile && { newProfile: true as const }) }));
  handle('paletteBridge', async command => {
    if (command === 'status') return palette.status;
    if (command === 'retry') {
      if (ui.read().paletteBridge && palette.status !== 'off') palette.start();
      return palette.status;
    }
    if (command !== 'enable' && command !== 'disable') throw new UserError('无效的配色联动操作。');
    const enabled = command === 'enable';
    // Stop immediately, even if the profile cannot currently be written.
    if (!enabled) palette.stop();
    const owner = window;
    await ui.savePaletteBridge(enabled);
    if (owner === window && owner && !owner.isDestroyed()) {
      if (enabled) palette.start();
      else palette.stop();
    }
    return palette.status;
  });
  handle('paletteHud', async command => {
    const hud = desktop?.paletteHud;
    if (!hud) return 'off';
    if (command === 'status') return hud.status;
    if (command === 'reset') {
      if (hud.status === 'on') hud.reset();
      return hud.status;
    }
    if (command !== 'enable' && command !== 'disable') throw new UserError('无效的悬浮窗操作。');
    const enabled = command === 'enable';
    if (!enabled) hud.disable();
    await ui.savePaletteHud(enabled);
    if (hud === desktop?.paletteHud) {
      if (enabled) hud.enable();
      else hud.disable();
    }
    return hud.status;
  });
  let choosingWallpaper = false;
  handle('wallpaper', async command => {
    if (!window || !wallpaper) throw new Error('Wallpaper unavailable');
    if (command?.action !== 'choose') return wallpaper.command(command);
    const service = wallpaper;
    if (choosingWallpaper) return service.command({ action: 'status' });
    choosingWallpaper = true;
    try {
      const selection = await dialog.showOpenDialog(window, {
        title: language() === 'en' ? 'Choose a wallpaper folder' : '选择壁纸目录',
        defaultPath: app.getPath('pictures'), properties: ['openDirectory', 'noResolveAliases'],
      });
      if (selection.canceled || !selection.filePaths[0] || service !== wallpaper) return service.view();
      return service.command(command, selection.filePaths[0]);
    } finally { choosingWallpaper = false; }
  });
  handle('wallpaperFrame', async frame => { wallpaper?.frame(frame); });
  handle('publishPalette', async (colors, changed) => {
    if (typeof changed !== 'boolean') return;
    const validated = paletteColors(colors);
    if (!validated) return;
    palette.publish(validated, changed);
    desktop?.paletteHud.publish(validated);
  });
  handle('updateStatus', async () => updates.status());
  handle('installUpdate', async () => updates.install());
  handle('saveAppearance', async (appearance) => {
    await ui.saveAppearance(appearance);
    desktop?.setLanguage(language());
  });
  handle('saveLibrary', async library => {
    await ui.saveLibrary(library);
    netease.retainPlayback(ui.read().library.lastSelection);
  });
  handle('desktopCommand', async (command) => {
    if (!commands.has(command)) throw new UserError('不支持该窗口操作。');
    desktop?.command(command);
  });
  handle('publishDesktopLyrics', async (state) => {
    if (!state || typeof state.title !== 'string' || typeof state.line !== 'string' ||
        typeof state.translation !== 'string') return;
    const { appearance } = ui.read();
    desktop?.publish({
      timing: desktopTiming(state),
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

// Resolve the desktop profile before taking the lock or initializing any plugin.
if (process.platform === 'win32' && app.isPackaged && !app.commandLine.hasSwitch('user-data-dir') &&
    process.env.LOCALAPPDATA && redirectedProfile(app.getPath('userData'), process.env.LOCALAPPDATA)) {
  void app.whenReady().then(() => launchFromDesktop(app.getPath('userData'), () => {
    dialog.showErrorBox('MusiCop', /^zh/i.test(app.getLocale())
      ? '无法打开正式配置，请从桌面快捷方式启动 MusiCop。'
      : 'Could not open the desktop profile. Start MusiCop from the desktop shortcut.');
    app.quit();
  }, () => app.quit()));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let revealWindow: (() => void) | undefined;
  app.on('second-instance', () => revealWindow?.());
  app.on('activate', () => revealWindow?.());
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(async () => {
    // Native edit / app roles keep macOS shortcuts such as Cmd+V and Cmd+Q.
    Menu.setApplicationMenu(process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null);
    if (process.platform === 'win32') app.setAppUserModelId('io.github.javayic.musicop');
    const userData = app.getPath('userData');
    if (process.platform === 'win32' && app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
      await migrateLegacyProfile(app.getPath('appData'), userData).catch(() => {});
    }
    const remoteAudio = new RemoteAudio();
    const sandbox = new LxSandbox();
    const lx = new LxPlugins(path.join(userData, 'plugins'), sandbox, id => remoteAudio.revokePlugin(id));
    await lx.load();
    app.once('will-quit', () => sandbox.dispose());
    revealWindow = connectWindow(
      new PlayerSession(remoteAudio, await playbackLibrary(userData)),
      remoteAudio,
      new NeteaseProvider(path.join(userData, 'netease-session.bin')),
      new PluginCatalog(path.join(userData, 'plugins'), id => remoteAudio.revokePlugin(id)),
      lx, sandbox, userData,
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
