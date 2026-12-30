import { toDataURL } from 'qrcode';
import { normalizeIsrc } from '../shared/kuwo-catalog.js';
import { playlistPreviewSize, type Account, type Lyrics, type Playlist, type QrSession, type QrStatus, type Song } from '../shared/contracts.js';
import { orderedTracks } from '../shared/playlist-tracks.js';
import { orderedFavoriteSongs, parseFavoriteIds } from '../shared/favorites.js';
import { chartCatalogUrl, musicCharts } from '../shared/charts.js';
import { discoveryResult, discoveryUrl, type DiscoveryQuery } from '../shared/discovery.js';
import { playlistPreviewRows } from '../shared/playlist-preview.js';
import { attachPlaylistDates, catalogueLabels } from '../shared/playlist-detail.js';
import { alternateTitle, lyricCredits, publicComments } from '../shared/now-playing.js';
import { neteaseCdnUrl, neteaseRestriction, officialStream } from '../shared/netease-stream.js';

class NetworkError extends Error {}

type JsonObject = Record<string, unknown>;
type Params = Record<string, string>;

export interface NeteaseRequest {
  url: string;
  authenticated: boolean;
  candidateId?: string;
}

export interface NeteaseReply {
  status: number;
  data: unknown;
  candidateId?: string;
}

export interface NeteaseSession {
  request(options: NeteaseRequest): Promise<NeteaseReply>;
  set(options: { candidateId: string }): Promise<void>;
  clear(): Promise<void>;
}

interface PendingQr {
  id: string;
  key: string;
  expiresAt: number;
  checking?: Promise<QrStatus>;
}

const origin = 'https://music.163.com';
const qrLifetimeMs = 180_000;
const trackBatchSize = 80;

export function record(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function text(value: unknown, limit = 240): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

export function neteaseId(value: unknown): string | undefined {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return undefined;
  const candidate = typeof value === 'number' ? String(value) : value;
  return typeof candidate === 'string' && /^\d{1,20}$/.test(candidate) ? candidate : undefined;
}

function requiredId(value: string): string {
  const id = neteaseId(value);
  if (!id) throw new Error('网易云项目编号无效。');
  return id;
}

function nonnegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function song(value: unknown): Song | undefined {
  const row = record(value);
  const id = neteaseId(row.id);
  const title = text(row.name);
  if (!id || !title) return undefined;
  const album = record(row.al ?? row.album);
  const isrc = normalizeIsrc(row.isrc ?? row.ISRC);
  return {
    id, title, source: 'netease',
    ...alternateTitle(row),
    ...catalogueLabels(row),
    artist: text(list(row.ar ?? row.artists).map(value => text(record(value).name)).filter(Boolean).join('、')),
    album: text(album.name),
    ...(isrc ? { isrc } : {}),
    cover: neteaseCdnUrl(album.picUrl)?.href,
    durationMs: nonnegative(row.dt ?? row.duration),
  };
}

function playlist(value: unknown): Playlist | undefined {
  const row = record(value);
  const id = neteaseId(row.id);
  const name = text(row.name, 160);
  if (!id || !name) return undefined;
  return {
    id, name, source: 'netease', trackCount: Math.floor(nonnegative(row.trackCount)),
    cover: neteaseCdnUrl(row.coverImgUrl)?.href,
    creator: text(record(row.creator).nickname) || undefined,
  };
}

function account(value: unknown): Account | null {
  const row = record(value);
  const id = neteaseId(row.userId);
  const name = text(row.nickname);
  return id && name ? { id, name, avatar: neteaseCdnUrl(row.avatarUrl)?.href } : null;
}

function songRows(values: unknown): Song[] {
  const songs = new Map<string, Song>();
  for (const value of list(values)) {
    const item = song(value);
    if (item && !songs.has(item.id)) songs.set(item.id, item);
  }
  return [...songs.values()];
}

export class MobileNetease {
  onSessionChange?: () => void;
  private qr?: PendingQr;
  private qrGeneration = 0;
  private cachedAccount: Account | null | undefined;
  private accountRequest?: Promise<Account | null>;
  private sessionMutation = Promise.resolve();
  private sessionVersion = 0;
  private readonly songsById = new Map<string, Song>();

  constructor(private readonly session: NeteaseSession, private readonly allowsLogin: boolean) {}

  private async get(path: string, params: Params = {}, authenticated = false, candidateId?: string): Promise<NeteaseReply & { data: JsonObject }> {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(params).toString();
    const version = this.sessionVersion;
    let reply: NeteaseReply;
    try {
      reply = await this.session.request({ url: url.href, authenticated, candidateId });
    } catch (error) {
      const denied = neteaseRestriction(record(error).status, record(error).code);
      if (denied) throw new Error(denied.message);
      if (record(error).name === 'AbortError') throw new Error('已切换歌曲。');
      throw new NetworkError('网易云服务暂时无法连接，请稍后重试。');
    }
    if (authenticated && version !== this.sessionVersion) throw new Error('登录状态已变更，请重新打开歌单。');
    return { status: reply.status, data: record(reply.data), candidateId: reply.candidateId };
  }

  private async json(path: string, params: Params, authenticated = false): Promise<JsonObject> {
    const reply = await this.get(path, params, authenticated);
    if (reply.status !== 200 || reply.data.code !== 200) throw new Error('网易云音乐未返回可用数据。');
    return reply.data;
  }

  private remember(songs: Song[]): Song[] {
    for (const item of songs) {
      this.songsById.delete(item.id);
      this.songsById.set(item.id, item);
    }
    while (this.songsById.size > 500) {
      const oldest = this.songsById.keys().next().value;
      if (oldest) this.songsById.delete(oldest);
    }
    return songs;
  }

  async search(query: string): Promise<Song[]> {
    const data = await this.json('/api/cloudsearch/pc', { s: query, type: '1', limit: '40', offset: '0' });
    return this.remember(songRows(record(data.result).songs));
  }

  async song(id: string): Promise<Song | undefined> {
    const key = requiredId(id);
    const known = this.songsById.get(key);
    if (known) return known;
    const data = await this.json('/api/song/detail/', { ids: `[${key}]` });
    return this.remember(songRows(data.songs)).find(item => item.id === key);
  }

  async songComments(id: string) {
    const key = requiredId(id);
    return publicComments(await this.json('/api/v1/resource/comments/R_SO_4_' + key, { limit: '20', offset: '0' }));
  }

  async lyrics(id: string): Promise<Lyrics> {
    const key = requiredId(id);
    const data = await this.json('/api/song/lyric/v1', { id: key, lv: '0', tv: '0', rv: '0', yv: '0', ytv: '0', yrv: '0' })
      .catch(() => this.json('/api/song/lyric', { id: key, lv: '-1', tv: '-1', rv: '-1' }));
    return {
      primary: text(record(data.lrc).lyric, 200_000),
      ...lyricCredits(data),
      translated: text(record(data.tlyric).lyric, 200_000) || text(record(data.ytlrc).lyric, 200_000),
      yrc: text(record(data.yrc).lyric, 1_000_000) || undefined,
      pronunciation: text(record(data.romalrc ?? data.rlyric).lyric, 200_000) || undefined,
    };
  }

  async stream(id: string, signedIn: boolean): Promise<{ url?: URL; preview: boolean } | undefined> {
    const reply = await this.get('/api/song/enhance/player/url', {
      ids: `[${requiredId(id)}]`, br: '128000',
    }, signedIn).catch(error => {
      if (!(error instanceof NetworkError)) throw error;
      return undefined;
    });
    if (!reply) return;
    const stream = officialStream(id, list(reply.data.data));
    const denied = neteaseRestriction(reply.status, reply.data.code) ?? stream.denied;
    if (denied) throw new Error(denied.message);
    const code = reply.status === 200 ? reply.data.code : reply.status;
    if (code === 0 || code === 408 || (typeof code === 'number' && code >= 500 && code < 600)) return;
    if (code !== 200) throw new Error('网易云音乐未返回可用数据。');
    return stream;
  }

  async qrStart(): Promise<QrSession> {
    if (!this.allowsLogin) throw new Error('请在 MusiCop iOS 应用中扫码登录。');
    const generation = ++this.qrGeneration;
    this.qr = undefined;
    const data = await this.json('/api/login/qrcode/unikey', { type: '1' });
    const key = text(data.unikey, 256);
    if (!/^[A-Za-z\d+/=_-]{8,256}$/.test(key)) throw new Error('网易云未提供有效的扫码凭据，请刷新二维码。');
    const url = new URL('/login', origin);
    url.searchParams.set('codekey', key);
    const image = await toDataURL(url.href, { width: 240, margin: 2, errorCorrectionLevel: 'M' });
    if (generation !== this.qrGeneration) throw new Error('二维码已取消，请重新生成。');
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    this.qr = { id, key, expiresAt: Date.now() + qrLifetimeMs };
    return { sessionId: id, image };
  }

  async qrCheck(id: string): Promise<QrStatus> {
    const pending = this.qr;
    if (!pending || pending.id !== id || Date.now() >= pending.expiresAt) return { status: 'expired' };
    pending.checking ??= this.checkQr(pending).finally(() => { pending.checking = undefined; });
    return await pending.checking;
  }

  private async checkQr(pending: PendingQr): Promise<QrStatus> {
    const { status, data, candidateId } = await this.get('/api/login/qrcode/client/login', { type: '1', key: pending.key });
    if (this.qr !== pending || Date.now() >= pending.expiresAt) return { status: 'expired' };
    if (status !== 200) throw new Error('暂时无法确认扫码状态。');
    if (data.code === 801) return { status: 'waiting' };
    if (data.code === 802) return { status: 'scanned' };
    if (data.code === 800) { this.qr = undefined; return { status: 'expired' }; }
    if (data.code !== 803 || !candidateId) throw new Error('网易云没有返回有效登录信息，请重新扫码。');

    return this.mutateSession(async () => {
      if (this.qr !== pending || Date.now() >= pending.expiresAt) return { status: 'expired' };
      try {
        await this.accountRequest?.catch(() => null);
        if (this.qr !== pending) return { status: 'expired' };
        const signedIn = await this.fetchAccount(candidateId);
        if (this.qr !== pending || Date.now() >= pending.expiresAt) return { status: 'expired' };
        if (!signedIn) throw new Error();
        await this.session.set({ candidateId });
        this.sessionVersion++;
        this.onSessionChange?.();
        this.songsById.clear();
        this.cachedAccount = signedIn;
        if (this.qr === pending) this.qr = undefined;
        return { status: 'confirmed', account: signedIn };
      } catch {
        throw new Error('未能保存网易云登录状态，请重新扫码。');
      }
    });
  }

  qrCancel(id: string): void {
    if (this.qr?.id === id) {
      this.qr = undefined;
      this.qrGeneration++;
    }
  }

  async account(): Promise<Account | null> {
    if (!this.allowsLogin) return null;
    await this.sessionMutation;
    if (this.cachedAccount !== undefined) return this.cachedAccount;
    this.accountRequest ??= this.fetchAccount().then(value => { this.cachedAccount = value; return value; })
      .finally(() => { this.accountRequest = undefined; });
    return this.accountRequest;
  }

  private async fetchAccount(candidateId?: string): Promise<Account | null> {
    const reply = await this.get('/api/nuser/account/get', {}, true, candidateId);
    if ([301, 401].includes(reply.status) || [301, 401].includes(Number(reply.data.code))) return null;
    if (reply.status !== 200 || reply.data.code !== 200) throw new Error('暂时无法读取网易云账号。');
    return account(reply.data.profile);
  }

  async logout(): Promise<void> {
    this.qr = undefined;
    this.qrGeneration++;
    if (!this.allowsLogin) return;
    await this.mutateSession(async () => {
      await this.accountRequest?.catch(() => null);
      try { await this.session.clear(); } catch { throw new Error('暂时无法退出网易云账号，请重试。'); }
      this.sessionVersion++;
      this.onSessionChange?.();
      this.songsById.clear();
      this.cachedAccount = null;
    });
  }

  private mutateSession<T>(change: () => Promise<T>): Promise<T> {
    const mutation = this.sessionMutation.then(change);
    this.sessionMutation = mutation.then(() => {}, () => {});
    return mutation;
  }

  private checkFavoriteOwner(owner: string): void {
    if (!this.allowsLogin || this.cachedAccount?.id !== owner) throw new Error('登录状态已变更，请刷新收藏。');
  }

  async favoriteIds(owner: string): Promise<string[]> {
    this.checkFavoriteOwner(owner);
    const result = await this.json('/api/song/like/get', { uid: owner }, true);
    this.checkFavoriteOwner(owner);
    return parseFavoriteIds(result.ids);
  }

  async favoriteSongs(owner: string, ids: string[]): Promise<Song[]> {
    this.checkFavoriteOwner(owner);
    const result = await this.json('/api/song/detail/', { ids: '[' + ids.join(',') + ']' }, true);
    this.checkFavoriteOwner(owner);
    if (!Array.isArray(result.songs)) throw new Error('暂时无法读取收藏曲目。');
    return this.remember(orderedFavoriteSongs(ids, songRows(result.songs)));
  }

  async setFavorite(owner: string, id: string, liked: boolean): Promise<void> {
    // Serialize with Keychain changes so an account switch cannot redirect an in-flight write.
    await this.mutateSession(async () => {
      this.checkFavoriteOwner(owner);
      await this.json('/api/radio/like', { trackId: id, like: String(liked) }, true);
    });
  }

  async playlists(): Promise<Playlist[]> {
    const user = await this.account();
    if (!user) return [];
    const result = new Map<string, Playlist>();
    let offset = 0;
    const version = this.sessionVersion;
    while (true) {
      if (version !== this.sessionVersion) throw new Error('登录状态已变更，请重新打开歌单。');
      const data = await this.json('/api/user/playlist', { uid: user.id, limit: '100', offset: String(offset) }, true);
      const rows = list(data.playlist);
      const before = result.size;
      for (const row of rows) {
        const item = playlist(row);
        if (item) result.set(item.id, item);
      }
      if (data.more === false || result.size === before || (!data.more && rows.length < 100)) break;
      offset += rows.length;
    }
    return [...result.values()];
  }

  async discover(query: DiscoveryQuery) {
    const url = discoveryUrl(query);
    const data = await this.json(url.pathname, Object.fromEntries(url.searchParams));
    const page = discoveryResult(query, data, song);
    if (page.kind === 'artist' || page.kind === 'album') this.remember(page.items);
    return page;
  }

  async charts() {
    return musicCharts((await this.json(new URL(chartCatalogUrl).pathname, {})).list);
  }

  async playlistTracks(id: string, mode?: 'preview'): Promise<Song[]> {
    const key = requiredId(id);
    const signedIn = Boolean(await this.account().catch(() => null));
    const version = this.sessionVersion;
    const n = mode === 'preview' ? String(playlistPreviewSize) : '0';
    const data = await this.json('/api/v6/playlist/detail', { id: key, n }, signedIn);
    const playlist = record(data.playlist);
    const idOf = (row: unknown) => neteaseId(record(row).id);
    const { ids, included } = mode === 'preview'
      ? playlistPreviewRows(list(playlist.trackIds), list(playlist.tracks), idOf, song)
      : { ids: list(playlist.trackIds).map(idOf).filter(id => id !== undefined), included: songRows(playlist.tracks) };
    const tracks = await orderedTracks(ids, included, trackBatchSize, async batch => {
      if (version !== this.sessionVersion) throw new Error('登录状态已变更，请重新打开歌单。');
      const detail = await this.json('/api/song/detail/', { ids: `[${batch.join(',')}]` }, signedIn);
      return songRows(detail.songs);
    });
    if (version !== this.sessionVersion) throw new Error('登录状态已变更，请重新打开歌单。');
    if (mode === 'preview') return tracks;
    return attachPlaylistDates(this.remember(tracks), list(playlist.trackIds), idOf);
  }
}
