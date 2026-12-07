import type * as NeteaseApi from '@neteasecloudmusicapienhanced/api';
import { safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Account, Lyrics, PlaybackFailureCode, Playlist, QrSession, QrStatus, Song } from '../shared/contracts.js';

const API_TIMEOUT_MS = 12_000;
const QR_LIFETIME_MS = 5 * 60_000;
const PAGE_SIZE = 100;
const requestOptions = { randomCNIP: false };

type ApiResponse = NeteaseApi.Response<unknown>;
type JsonObject = Record<string, unknown>;

interface PendingQr {
  sessionId: string;
  key: string;
  expiresAt: number;
  confirmedCookie?: string;
  poll?: Promise<QrStatus>;
}

export class NeteaseError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
  }
}

export class NeteasePlaybackError extends NeteaseError {
  constructor(readonly code: PlaybackFailureCode, message: string) {
    super(message);
  }
}

let sdk: typeof NeteaseApi | undefined;

function api(): typeof NeteaseApi {
  if (!sdk) {
    process.env.ENABLE_GENERAL_UNBLOCK = 'false';
    process.env.ENABLE_PROXY = 'false';
    process.env.DOTENV_CONFIG_QUIET = 'true';
    sdk = require('@neteasecloudmusicapienhanced/api') as typeof NeteaseApi;
  }
  return sdk;
}

function record(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function neteaseId(value: unknown): string {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value);
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : '';
}

function requireId(value: unknown): string {
  const id = neteaseId(value);
  if (!id) throw new NeteaseError('网易云项目编号无效。');
  return id;
}

function cdnUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (host !== 'music.126.net' && !host.endsWith('.music.126.net')) return undefined;
    if (url.username || url.password || url.port || !['http:', 'https:'].includes(url.protocol)) return undefined;
    url.protocol = 'https:';
    return url.href;
  } catch {
    return undefined;
  }
}

function song(value: unknown): Song | undefined {
  const entry = record(value);
  const id = neteaseId(entry.id);
  const title = string(entry.name);
  if (!id || !title) return undefined;
  const album = record(entry.al ?? entry.album);
  return {
    id,
    title,
    artist: array(entry.ar ?? entry.artists).map(artist => string(record(artist).name)).filter(Boolean).join(' / '),
    album: string(album.name),
    cover: cdnUrl(album.picUrl),
    durationMs: number(entry.dt ?? entry.duration),
    source: 'netease',
  };
}

function playlist(value: unknown): Playlist | undefined {
  const entry = record(value);
  const id = neteaseId(entry.id);
  const name = string(entry.name);
  if (!id || !name) return undefined;
  return {
    id, name, cover: cdnUrl(entry.coverImgUrl), trackCount: number(entry.trackCount), source: 'netease',
    creator: string(record(entry.creator).nickname) || undefined,
  };
}

function credential(...values: unknown[]): string | undefined {
  const cookies = new Map<string, string>();
  for (const value of values.flat()) {
    for (const part of string(value).split(';')) {
      const pair = /^\s*(MUSIC_U|__csrf)=([\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096})\s*$/.exec(part);
      if (pair) cookies.set(pair[1], pair[2]);
    }
  }
  const token = cookies.get('MUSIC_U');
  if (!token) return undefined;
  const csrf = cookies.get('__csrf');
  return csrf ? `MUSIC_U=${token}; __csrf=${csrf}` : `MUSIC_U=${token}`;
}

function requestError(value: unknown): NeteaseError {
  if (value instanceof NeteaseError) return value;
  const reply = record(value);
  const code = number(record(reply.body).code) || number(reply.status);
  if ([301, 401].includes(code)) return new NeteaseError('网易云登录已失效，请重新扫码。', code);
  if (code === 403) return new NeteaseError('网易云拒绝了本次请求。', code);
  if (code === 429) return new NeteaseError('网易云请求过于频繁，请稍后再试。', code);
  return new NeteaseError('网易云服务暂时无法连接，请稍后重试。', code || undefined);
}

async function request(operation: () => Promise<ApiResponse>, acceptedCodes = [200]): Promise<ApiResponse> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new NeteaseError('网易云响应超时，请检查网络后重试。')), API_TIMEOUT_MS);
    });
    const reply = await Promise.race([deadline, operation()]);
    if (reply.status >= 400 || !acceptedCodes.includes(number(record(reply.body).code))) {
      throw requestError(reply);
    }
    return reply;
  } catch (error) {
    throw requestError(error);
  } finally {
    clearTimeout(timeout);
  }
}

export class NeteaseProvider {
  private cookie?: string;
  private profile?: Account;
  private pendingQr?: PendingQr;
  private qrGeneration = 0;

  constructor(private readonly sessionPath: string) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        this.cookie = credential(safeStorage.decryptString(readFileSync(sessionPath)));
      }
    } catch {
      // Missing or unreadable credentials leave the player signed out.
    }
  }

  async search(query: string): Promise<Song[]> {
    if (typeof query !== 'string') throw new NeteaseError('请输入歌曲或歌手。');
    const keywords = query.trim();
    if (!keywords) return [];
    if (keywords.length > 120) throw new NeteaseError('搜索内容最多支持 120 个字符。');
    const { body } = await request(() => api().cloudsearch({ ...requestOptions, keywords, type: 1, limit: 40 }));
    return array(record(record(body).result).songs).map(song).filter(entry => entry !== undefined);
  }

  async lyrics(id: string): Promise<Lyrics> {
    const track = requireId(id);
    const { body } = await request(() => api().lyric({ ...requestOptions, id: track }));
    return {
      primary: string(record(record(body).lrc).lyric),
      translated: string(record(record(body).tlyric).lyric),
      pronunciation: string(record(record(body).rlyric).lyric) || undefined,
    };
  }

  async song(id: string): Promise<Song | undefined> {
    const track = requireId(id);
    const { body } = await request(() => api().song_detail({ ...requestOptions, ids: track }));
    return array(record(body).songs).map(song).find((item) => item?.id === track);
  }

  async stream(id: string): Promise<string> {
    const track = requireId(id);
    const cookie = this.cookie;
    // The public song_url endpoint works without an extra transport key.
    const { body } = await request(() => api().song_url({ ...requestOptions, id: track, br: 128000, cookie }));
    if (cookie !== this.cookie) throw new NeteaseError('登录状态已变更，请重新打开歌曲。');
    const stream = record(array(record(body).data)[0]);
    if (stream.freeTrialInfo) {
      if (!cookie) {
        throw new NeteasePlaybackError(
          'LOGIN_REQUIRED_FOR_FULL_STREAM',
          '网易云给访客提供的是试听片段。扫码登录后会用你的账号重试这首歌。',
        );
      }
      throw new NeteasePlaybackError(
        'FULL_STREAM_UNAVAILABLE',
        '网易云为当前账号只提供了试听片段。请在网易云音乐 App 用同一账号确认这首歌的播放权限。',
      );
    }
    const url = cdnUrl(stream.url);
    if (!url) {
      throw new NeteasePlaybackError('FULL_STREAM_UNAVAILABLE', '网易云暂未提供这首歌的完整音源。');
    }
    return url;
  }

  async qrStart(): Promise<QrSession> {
    const generation = ++this.qrGeneration;
    this.pendingQr = undefined;
    const { body } = await request(() => api().login_qr_key(requestOptions));
    const key = string(record(record(body).data).unikey);
    if (!key) throw new NeteaseError('网易云未提供有效的扫码凭据，请刷新二维码。');
    if (generation !== this.qrGeneration) throw new NeteaseError('二维码已取消，请重新生成。');
    const qr = await request(() => api().login_qr_create({ ...requestOptions, key, qrimg: true }));
    const result = record(record(qr.body).data);
    const image = string(result.qrimg);
    const destination = URL.parse(string(result.qrurl));
    if (destination?.origin !== 'https://music.163.com' || destination.pathname !== '/login' ||
        !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(image)) {
      throw new NeteaseError('网易云二维码生成失败，请重试。');
    }
    if (generation !== this.qrGeneration) throw new NeteaseError('二维码已取消，请重新生成。');
    const sessionId = randomUUID();
    this.pendingQr = { sessionId, key, expiresAt: Date.now() + QR_LIFETIME_MS };
    return { sessionId, image };
  }

  qrCancel(sessionId: string): void {
    if (this.pendingQr?.sessionId === sessionId) this.pendingQr = undefined;
  }

  async qrCheck(sessionId: string): Promise<QrStatus> {
    const pending = this.pendingQr;
    if (!pending || pending.sessionId !== sessionId) return { status: 'expired' };
    if (Date.now() >= pending.expiresAt) {
      this.pendingQr = undefined;
      return { status: 'expired' };
    }
    if (pending.poll) return pending.poll;
    const poll = this.pollQr(pending);
    pending.poll = poll;
    try {
      return await poll;
    } finally {
      pending.poll = undefined;
    }
  }

  private async pollQr(pending: PendingQr): Promise<QrStatus> {
    if (!pending.confirmedCookie) {
      const reply = await request(() => api().login_qr_check({ ...requestOptions, key: pending.key }), [800, 801, 802, 803]);
      if (pending !== this.pendingQr) return { status: 'expired' };
      const body = record(reply.body);
      if (body.code === 801) return { status: 'waiting' };
      if (body.code === 802) return { status: 'scanned' };
      if (body.code === 800) {
        this.pendingQr = undefined;
        return { status: 'expired' };
      }
      pending.confirmedCookie = credential(body.cookie, reply.cookie);
      if (!pending.confirmedCookie) {
        this.pendingQr = undefined;
        throw new NeteaseError('网易云没有返回有效登录信息，请重新扫码。');
      }
    }
    const profile = await this.lookupAccount(pending.confirmedCookie);
    if (pending !== this.pendingQr) return { status: 'expired' };
    if (!profile) {
      this.pendingQr = undefined;
      throw new NeteaseError('网易云没有确认登录，请重新扫码。');
    }
    this.persistSession(pending.confirmedCookie);
    this.cookie = pending.confirmedCookie;
    this.profile = profile;
    this.pendingQr = undefined;
    return { status: 'confirmed', account: profile };
  }

  private persistSession(cookie: string): void {
    const temporary = `${this.sessionPath}.${randomUUID()}.tmp`;
    try {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new NeteaseError('系统凭据加密暂不可用，本次登录没有保存。');
      }
      mkdirSync(dirname(this.sessionPath), { recursive: true });
      writeFileSync(temporary, safeStorage.encryptString(cookie), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, this.sessionPath);
    } catch (error) {
      if (error instanceof NeteaseError) throw error;
      throw new NeteaseError('无法保存加密登录信息，请检查应用数据目录后重试。');
    } finally {
      try { rmSync(temporary, { force: true }); } catch { /* The temporary file is encrypted. */ }
    }
  }

  private async lookupAccount(cookie: string): Promise<Account | null> {
    try {
      const { body } = await request(() => api().user_account({ ...requestOptions, cookie }));
      const profile = record(record(body).profile);
      const id = neteaseId(profile.userId);
      if (!id) return null;
      return { id, name: string(profile.nickname) || '网易云用户', avatar: cdnUrl(profile.avatarUrl) };
    } catch (error) {
      if (error instanceof NeteaseError && [301, 401].includes(error.statusCode ?? 0)) return null;
      throw error;
    }
  }

  async account(): Promise<Account | null> {
    const cookie = this.cookie;
    if (!cookie) return null;
    if (this.profile) return this.profile;
    const profile = await this.lookupAccount(cookie);
    if (cookie !== this.cookie) return this.profile ?? null;
    if (!profile) {
      this.clearSession();
      return null;
    }
    this.profile = profile;
    return profile;
  }

  logout(): void {
    this.clearSession();
    this.qrGeneration++;
    this.pendingQr = undefined;
  }

  private clearSession(): void {
    try {
      rmSync(this.sessionPath, { force: true });
    } catch {
      throw new NeteaseError('无法删除本地登录信息，请检查应用数据目录后重试。');
    }
    this.cookie = undefined;
    this.profile = undefined;
  }

  async playlists(): Promise<Playlist[]> {
    const cookie = this.cookie;
    const account = await this.account();
    if (!account || !cookie || cookie !== this.cookie) return [];
    const entries = new Map<string, Playlist>();
    let offset = 0;
    while (true) {
      const { body } = await request(() => api().user_playlist({
        ...requestOptions, uid: account.id, cookie, limit: PAGE_SIZE, offset,
      }));
      if (cookie !== this.cookie) throw new NeteaseError('登录状态已变更，请重新打开歌单。');
      const result = record(body);
      const rows = array(result.playlist);
      const before = entries.size;
      for (const row of rows) {
        const entry = playlist(row);
        if (entry) entries.set(entry.id, entry);
      }
      if (result.more === false || entries.size === before || (!result.more && rows.length < PAGE_SIZE)) {
        return [...entries.values()];
      }
      offset += rows.length;
    }
  }

  async playlistTracks(id: string): Promise<Song[]> {
    const playlistId = requireId(id);
    const cookie = this.cookie;
    const entries = new Map<string, Song>();
    let offset = 0;
    while (true) {
      const { body } = await request(() => api().playlist_track_all({
        ...requestOptions, id: playlistId, cookie, limit: PAGE_SIZE, offset,
      }));
      if (cookie !== this.cookie) throw new NeteaseError('登录状态已变更，请重新打开歌单。');
      const rows = array(record(body).songs);
      const before = entries.size;
      for (const row of rows) {
        const entry = song(row);
        if (entry) entries.set(entry.id, entry);
      }
      if (rows.length < PAGE_SIZE || entries.size === before) return [...entries.values()];
      offset += PAGE_SIZE;
    }
  }
}
