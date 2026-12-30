import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import type { RendererMusicApi, StreamResult } from '../shared/contracts.js';
import { playlistPreviewSize } from '../shared/contracts.js';
import { stageLink } from '../shared/now-playing.js';
import { playbackMessages } from '../shared/playback.js';
import { PlaybackPlanner } from '../shared/playback-planner.js';
import { demoAudioPath, demoLyrics, demoPlaylist, demoSongs } from '../shared/demo.js';
import { MobileNetease } from './netease.js';
import type { NeteaseRequest, NeteaseSession } from './netease.js';
import { jsonBody, publicMediaRequest, resolveMobileFish } from './media.js';
import { BackupSources, validStreamRetry } from '../shared/backup-sources.js';
import type { PublicMediaRequest } from './media.js';
import { MobileUiState } from './ui-state.js';
import { favoriteApi } from '../shared/favorites.js';

interface MobileServices {
  session?: NeteaseSession;
  publicMedia?: PublicMediaRequest;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

const nativeSession = registerPlugin<NeteaseSession>('MusiCopCredentials');

function storage(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

// The browser build can try public data. Account requests run through the iOS Keychain bridge.
const browserSession: NeteaseSession = {
  async request(options: NeteaseRequest) {
    if (options.authenticated) throw new Error('扫码登录仅在 iOS 应用中可用。');
    const reply = await CapacitorHttp.get({
      url: options.url, responseType: 'text', connectTimeout: 8_000, readTimeout: 8_000,
      disableRedirects: true, webFetchExtra: { credentials: 'omit', redirect: 'error' },
    });
    return { status: reply.status, data: jsonBody(reply.data) };
  },
  async set() { throw new Error('扫码登录仅在 iOS 应用中可用。'); },
  async clear() {},
};

export function createMobileMusicApi(services: MobileServices = {}): RendererMusicApi {
  const ios = Capacitor.getPlatform() === 'ios';
  const netease = new MobileNetease(services.session ?? (ios ? nativeSession : browserSession), ios || Boolean(services.session));
  const local = services.storage ?? storage();
  const ui = new MobileUiState(local);
  const mappingKey = 'musicop.ios.kuwo.v1';
  const request = services.publicMedia ?? publicMediaRequest;
  const backups = new BackupSources({
    fish: (song, signal) => resolveMobileFish(song, request, signal),
    request,
    cache: local && {
      async read() { return JSON.parse(local.getItem(mappingKey) ?? 'null'); },
      async write(value) { local.setItem(mappingKey, JSON.stringify(value)); },
    },
  });

  const planner = new PlaybackPlanner({
    backups,
    song: id => netease.song(id),
    async official(id) {
      const signedIn = Boolean(await netease.account().catch(() => null));
      const direct = await netease.stream(id, signedIn);
      if (direct?.url) return { ok: true, url: direct.url.href, media: { providerName: '网易云音乐' } };
      if (direct?.preview && !signedIn) {
        return { ok: false, code: 'LOGIN_REQUIRED_FOR_FULL_STREAM', message: playbackMessages.guestPreview, preview: true };
      }
      return {
        ok: false, code: 'FULL_STREAM_UNAVAILABLE', preview: direct?.preview, temporary: !direct,
        message: !direct ? playbackMessages.network : direct.preview ? playbackMessages.accountPreview : playbackMessages.unavailable,
      };
    },
  });
  netease.onSessionChange = () => planner.resetSession();
  return {
    async search(query) {
      const value = query.trim().slice(0, 100);
      if (!value) return { songs: [] };
      const local = demoSongs.filter(item => [item.title, item.artist, item.album]
        .some(entry => entry.toLowerCase().includes(value.toLowerCase())));
      try { return { songs: [...local, ...await netease.search(value)] }; }
      catch { return { songs: local, onlineNotice: '暂时无法搜索网易云。' }; }
    },
    songComments: id => netease.songComments(id),
    async openStageLink(kind, cover) {
      const link = stageLink(kind, cover);
      if (!link) throw new Error('不支持该链接。');
      window.open(link, '_blank', 'noopener,noreferrer');
    },
    async lyrics(source, id) {
      if (source === 'demo') return demoLyrics(id);
      if (source === 'podcast') return { primary: '', translated: '' };
      if (source === 'netease') return netease.lyrics(id);
      throw new Error('iOS 版暂不支持桌面音源插件。');
    },
    async prepareNext(id) { planner.prepareNext(id); },
    async stream(source, id, failedSources = [], needDuration = false): Promise<StreamResult> {
      if (typeof needDuration !== 'boolean' || !validStreamRetry(failedSources) ||
          ((needDuration || failedSources.length) && source !== 'netease')) throw new Error('输入内容无效。');
      if (source !== 'netease') planner.cancel();
      if (source === 'demo') return { ok: true, url: './' + demoAudioPath(id) };
      if (source === 'podcast') {
        const stream = await netease.stream(id, false);
        if (!stream?.url || stream.preview) {
          return { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: '该节目暂时无法播放。' };
        }
        return { ok: true, url: stream.url.href };
      }
      if (source !== 'netease' || !/^\d{1,20}$/.test(id)) {
        return { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: '这首歌在 iOS 版暂无可用音源。' };
      }
      return planner.play(id, failedSources, needDuration);
    },
    async download() { return 'cancelled'; },
    qrStart: () => netease.qrStart(),
    qrCheck: id => netease.qrCheck(id),
    async qrCancel(id) { netease.qrCancel(id); },
    account: () => netease.account(),
    logout: () => netease.logout(),
    ...favoriteApi(netease, ui),
    charts: () => netease.charts(),
    discover: query => netease.discover(query),
    async playlists() {
      try { return { items: [demoPlaylist, ...await netease.playlists()] }; }
      catch { return { items: [demoPlaylist], onlineNotice: '暂时无法读取网易云歌单。' }; }
    },
    async playlistTracks(source, id, mode) {
      if (source === 'netease') return netease.playlistTracks(id, mode);
      return id === demoPlaylist.id ? demoSongs.slice(0, mode ? playlistPreviewSize : undefined) : [];
    },
    async plugins() { return []; },
    async installPlugin() { throw new Error('iOS 版暂不支持桌面音源插件。'); },
    async uninstallPlugin() { return false; },
    async uiState() { return { ...ui.read(), ...(ui.newProfile && { newProfile: true as const }) }; },
    async saveAppearance(value) { ui.saveAppearance(value); },
    async saveLibrary(value) { ui.saveLibrary(value); },
    async desktopCommand() {},
    async publishDesktopLyrics() {},
    async updateStatus() { return { kind: 'unavailable' }; },
    async installUpdate() { return { kind: 'unavailable' }; },
    onUpdateStatus: () => () => {},
  };
}
