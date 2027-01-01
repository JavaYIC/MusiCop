import type * as NeteaseApi from '@neteasecloudmusicapienhanced/api';
import { safeStorage } from 'electron';
import { normalizeIsrc } from '../shared/kuwo-catalog.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Account, Lyrics, PlaybackFailureCode, PlaybackSelection, Playlist, QrSession, QrStatus, Song } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';
import { playbackMessages } from '../shared/playback.js';
import { neteaseRestriction, officialStream } from '../shared/netease-stream.js';
import { orderedTracks } from '../shared/playlist-tracks.js';
import { chartCatalogUrl, musicCharts } from '../shared/charts.js';
import { discoveryResult, discoveryUrl, episodePageSize, type DiscoveryQuery } from '../shared/discovery.js';
import { readPublicJson } from './public-https.js';
import { playlistPreviewRows } from '../shared/playlist-preview.js';
import { attachPlaylistDates, catalogueLabels } from '../shared/playlist-detail.js';
import { artistAliases } from './recording-index.js';
import { alternateTitle, lyricCredits, publicComments } from '../shared/now-playing.js';
import { catalogHighBytes, matchPublicRelease, matchesReleaseMedia, releaseKeywords, searchableRelease, type PublicRelease } from '../shared/other-release.js';
import { SourceCircuit } from '../shared/source-circuit.js';
import { isFavoriteId, orderedFavoriteSongs, parseFavoriteIds } from '../shared/favorites.js';
import type { CloudPlaylistResult } from '../shared/contracts.js';
import { episodeKey, type EpisodeKey } from '../shared/podcast-downloads.js';
import { permittedDownload, PodcastError, publicEpisode } from './podcast-grant.js';
import { officialAlignmentGrant } from './lyric-generation/audio.js';

const API_TIMEOUT_MS = 12_000;
const QR_LIFETIME_MS = 5 * 60_000;
const PAGE_SIZE = 100;
const METADATA_LIMIT = 1_000;
const METADATA_TTL_MS = 5 * 60_000;
const requestOptions = { randomCNIP: false };
const homeLimits = { daily: 40, playlists: 24, newSongs: 20, fm: 10 };
type HomeSection = keyof typeof homeLimits;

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
  constructor(message: string, readonly statusCode?: number, readonly temporary = false) {
    super(message);
  }
}

export class NeteasePlaybackError extends NeteaseError {
  constructor(readonly code: PlaybackFailureCode, message: string, readonly preview = false) {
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

// A reference from the provider only. Object spread preserves the symbol in
// our metadata cache, while JSON and renderer IPC cannot supply or persist it.
const mp3Bytes = Symbol('catalogue MP3 bytes');
const artistIds = Symbol('catalogue artist IDs');
type CatalogSong = Song & { [mp3Bytes]?: number; [artistIds]?: string[] };

export function catalogMp3Bytes(track: CatalogSong): number | undefined {
  return track[mp3Bytes];
}

function song(value: unknown): CatalogSong | undefined {
  const entry = record(value);
  const id = neteaseId(entry.id);
  const title = string(entry.name);
  if (!id || !title) return undefined;
  const album = record(entry.al ?? entry.album);
  const isrc = normalizeIsrc(entry.isrc ?? entry.ISRC);
  const reference = catalogHighBytes(entry);
  const artists = array(entry.ar ?? entry.artists).map(record);
  const ids = artists.map(a => neteaseId(a.id));
  const aliases = artists.map(a => [a.trans, ...array(a.alias)].map(value => string(value))
    .filter(name => !!name && name.length <= 80).slice(0, 8));
  return {
    id,
    title,
    ...alternateTitle(entry),
    ...(ids.every(Boolean) && artists.every(a => string(a.name)) && aliases.some(list => list.length)
      ? { [artistAliases]: aliases } : {}),
    ...catalogueLabels(entry),
    artist: artists.map(a => string(a.name)).filter(Boolean).join(' / '),
    ...(ids.length && ids.length <= 2 && ids.every(Boolean) && artists.every(a => string(a.name)) ? { [artistIds]: ids } : {}),
    album: string(album.name),
    ...(isrc ? { isrc } : {}),
    ...(reference ? { [mp3Bytes]: reference } : {}),
    cover: cdnUrl(album.picUrl),
    durationMs: number(entry.dt ?? entry.duration),
    source: 'netease',
  };
}

// Only normalized SDK rows enter this cache. A lookup never establishes playback rights.
class TrackMetadata {
  private readonly entries = new Map<string, { track: Song; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<Song | undefined>>();
  // Keep trusted rows until a displayed list can become the queue. The two
  // maps share snapshots. Neither contains media grants or renderer metadata.
  private readonly recent = new Map<string, Song>();
  private queue = new Map<string, Song | undefined>();

  retain(selection?: PlaybackSelection): void {
    const next = new Map<string, Song | undefined>();
    const keep = ({ source, id }: Song) => {
      if (source === 'netease' && next.size < libraryLimits.tracks) {
        next.set(id, this.queue.get(id) ?? this.recent.get(id));
      }
    };
    if (selection) {
      keep(selection.song);
      for (const item of selection.queue ?? []) keep(item.song);
    }
    this.queue = next;
  }

  private forget(id: string): void {
    this.entries.delete(id);
    this.recent.delete(id);
    if (this.queue.has(id)) this.queue.set(id, undefined);
  }

  remember(tracks: Song[]): void {
    const expiresAt = Date.now() + METADATA_TTL_MS;
    // The short-lived cache and a playable queue have different capacities.
    for (let i = Math.min(tracks.length, libraryLimits.tracks) - 1; i >= 0; i--) {
      const track = tracks[i];
      if (track.source !== 'netease') continue;
      this.forget(track.id);
      if (!track.title.trim() || !track.artist.trim() || !track.album.trim() ||
          !Number.isFinite(track.durationMs) || track.durationMs <= 0) continue;
      const copy = { ...track };
      if (this.queue.has(track.id)) this.queue.set(track.id, copy);
      this.recent.set(track.id, copy);
      if (this.recent.size > libraryLimits.tracks) this.recent.delete(this.recent.keys().next().value!);
      if (i >= METADATA_LIMIT) continue;
      this.entries.set(track.id, { track: copy, expiresAt });
      if (this.entries.size > METADATA_LIMIT) this.entries.delete(this.entries.keys().next().value!);
    }
  }

  async get(id: string, load: () => Promise<Song | undefined>): Promise<Song | undefined> {
    const queued = this.queue.get(id);
    if (queued) return { ...queued };
    const cached = this.entries.get(id);
    if (cached && cached.expiresAt > Date.now()) return { ...cached.track };
    this.entries.delete(id);
    let task = this.pending.get(id);
    if (!task) {
      const previous = this.recent.get(id);
      task = load().then(track => {
        if (track) this.remember([track]);
        else if (this.recent.get(id) === previous) this.forget(id);
        return track;
      }, error => {
        // A selection may arrive before its queue snapshot has finished saving.
        // Never substitute old rows for a refusal or a successful empty result.
        const reference = this.recent.get(id);
        if (error instanceof NeteaseError) {
          if (reference && error.temporary) return reference;
          if (reference === previous && error.statusCode && !error.temporary) this.forget(id);
        }
        throw error;
      }).finally(() => this.pending.delete(id));
      this.pending.set(id, task);
    }
    const track = await task;
    return track && { ...track };
  }
}

function ownPlaylist(value: unknown, owner: string): Playlist | undefined {
  const row = record(value);
  const creator = record(row.creator).userId;
  // Only ordinary playlists explicitly owned by this account. Special lists
  // (including Liked Music), subscriptions and uncertain ownership are excluded.
  if (row.specialType !== 0 || neteaseId(row.userId) !== owner || row.subscribed === true ||
      (creator != null && neteaseId(creator) !== owner)) return;
  return playlist(row);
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
  const bodyCode = record(reply.body).code;
  const denied = neteaseRestriction(reply.status, bodyCode, reply.code);
  if (denied) return new NeteaseError(denied.message, denied.code);
  const status = number(reply.status);
  const code = status >= 400 ? status : number(bodyCode) || status;
  const temporary = reply.name !== 'AbortError' && (!code || code === 408 || (code >= 500 && code < 600));
  return new NeteaseError('网易云服务暂时无法连接，请稍后重试。', code || undefined, temporary);
}

async function request(operation: () => Promise<ApiResponse>, acceptedCodes = [200]): Promise<ApiResponse> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new NeteaseError('网易云响应超时，请检查网络后重试。', 408, true)), API_TIMEOUT_MS);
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
  private readonly releases = new Map<string, { match?: PublicRelease; expires: number }>();
  private readonly releaseCircuit = new SourceCircuit<'catalogue'>();
  private readonly creditCircuit = new SourceCircuit<'artist'>();
  onSessionChange?: () => void;
  // Replace the whole cache on session changes so late responses cannot refill it.
  private metadata = new TrackMetadata();
  private destinations?: {
    metadata: TrackMetadata; owner: string; songId: string; expires: number; lists: Map<string, Playlist>;
  };
  private addingTrack = false;
  private readonly homeRequests = new Map<HomeSection, Promise<ApiResponse>>();
  private readonly homeCircuit = new SourceCircuit<HomeSection>();
  private cookie?: string;
  private profile?: Account;
  private accountRequest?: Promise<Account | null>;
  private readonly restored: Promise<void>;
  private pendingQr?: PendingQr;
  private qrGeneration = 0;

  constructor(private readonly sessionPath: string, private readonly client = api) {
    this.restored = this.restoreSession();
  }

  private async restoreSession(): Promise<void> {
    const generation = this.qrGeneration;
    try {
      const encrypted = await readFile(this.sessionPath);
      if (!await safeStorage.isAsyncEncryptionAvailable()) return;
      const { result } = await safeStorage.decryptStringAsync(encrypted);
      if (generation === this.qrGeneration) this.cookie = credential(result);
    } catch {
      // Missing or unreadable credentials leave the player signed out.
    }
  }

  async searchHint(): Promise<import('../shared/contracts.js').SearchHint | undefined> {
    const { body } = await request(() => this.client().search_default({ ...requestOptions }));
    const data = record(record(body).data);
    const clean = (value: unknown) => string(value).replace(/\s+/gu, ' ').trim();
    const query = clean(data.realkeyword);
    if (!query || query.length > 100) return;
    const display = clean(data.showKeyword);
    return { query, display: display && display.length <= 100 ? display : query };
  }

  // A slow or rate-limited recommendation must not block other sections or playback.
  private async homeData(section: HomeSection): Promise<JsonObject> {
    const session = this.metadata;
    await this.restored;
    const cookie = this.cookie;
    if ((section === 'daily' || section === 'fm') && (!cookie || !await this.account())) return {};
    if (session !== this.metadata) return {};
    let job = this.homeRequests.get(section);
    if (!job) {
      const done = this.homeCircuit.begin(section, new AbortController().signal);
      if (!done) return {};
      job = request(() => {
        const options = cookie ? { ...requestOptions, cookie } : { ...requestOptions };
        switch (section) {
          case 'daily': return this.client().recommend_songs(options);
          case 'fm': return this.client().personal_fm(options);
          case 'playlists': return this.client().personalized({ ...options, limit: homeLimits.playlists });
          case 'newSongs': return this.client().personalized_newsong({ ...requestOptions, limit: homeLimits.newSongs });
        }
      });
      this.homeRequests.set(section, job);
      job.then(() => done(), error => done(error instanceof NeteaseError ? error.statusCode ?? 0 : 0))
        .finally(() => { if (this.homeRequests.get(section) === job) this.homeRequests.delete(section); });
    }
    const { body } = await job;
    return session === this.metadata ? record(body) : {};
  }

  async discover(query: DiscoveryQuery) {
    const metadata = this.metadata;
    const url = discoveryUrl(query);
    if (query.kind === 'episodes') {
      // A first visit can be the first SDK use. Count only the provider call
      // against the network timeout, not synchronous module initialization.
      const client = this.client();
      const { body } = await request(() => client.dj_program({ ...requestOptions,
        rid: query.id, offset: query.cursor, limit: episodePageSize, asc: query.ascending ? 'true' : 'false',
      }));
      return discoveryResult(query, body);
    }
    const { status, data } = await readPublicJson(url, {
      discovery: query, maxBytes: 3 * 1024 * 1024, timeoutMs: 7000,
    });
    if (status !== 200) throw requestError({ status });
    const page = discoveryResult(query, data, song);
    if (page.kind === 'artist' || page.kind === 'album') metadata.remember(page.items);
    return page;
  }

  async alignmentGrant(song: Song, signal: AbortSignal) {
    if (song.source !== 'netease') return;
    const id = requireId(song.id);
    signal.throwIfAborted();
    const reply = await request(() => this.client().song_download_url_v1({
      ...requestOptions, id, level: 'standard' as NeteaseApi.SoundQualityType,
    }));
    signal.throwIfAborted();
    if (reply.status === 200) return officialAlignmentGrant(id, record(reply.body).data);
  }

  async podcastGrant(selection: EpisodeKey, signal: AbortSignal) {
    const key = episodeKey(selection);
    if (!key) throw new PodcastError('changed');
    signal.throwIfAborted();
    const client = this.client();
    try {
      // Public programs only. Neither a user session nor a playback URL is
      // forwarded to the download endpoint, including on retry or resume.
      const detail = await request(() => client.dj_program_detail({ ...requestOptions, id: key.programId }));
      signal.throwIfAborted();
      if (detail.status !== 200) throw new PodcastError('network');
      const episode = publicEpisode(key, record(detail.body).program);
      const reply = await request(() => client.song_download_url_v1({
        ...requestOptions, id: episode.id, level: 'standard' as NeteaseApi.SoundQualityType,
      }));
      signal.throwIfAborted();
      if (reply.status !== 200) throw new PodcastError('network');
      return permittedDownload(episode, record(reply.body).data);
    } catch (error) {
      if (error instanceof NeteaseError) {
        if ([406, 429].includes(error.statusCode ?? 0)) throw new PodcastError('busy');
        throw new PodcastError(error.temporary ? 'network' : 'restricted');
      }
      throw error;
    }
  }

  async charts() {
    // Use the public catalog directly. It needs neither the SDK session nor an account.
    const { status, data } = await readPublicJson(new URL(chartCatalogUrl), {
      chartCatalog: true, maxBytes: 3 * 1024 * 1024, timeoutMs: 6000,
    });
    const body = record(data);
    if (status !== 200 || body.code !== 200) throw requestError({ status, body });
    return musicCharts(body.list);
  }

  async homePlaylists(): Promise<Playlist[]> {
    const session = this.metadata;
    const { result } = await this.homeData('playlists');
    if (session !== this.metadata) return [];
    const lists = new Map<string, Playlist>();
    for (const value of array(result)) {
      const row = record(value);
      const item = playlist({ ...row, coverImgUrl: row.picUrl ?? row.coverImgUrl });
      if (!item?.name.trim() || lists.has(item.id)) continue;
      const plays = number(row.playCount);
      if (Number.isSafeInteger(plays) && plays > 0) item.playCount = plays;
      lists.set(item.id, item);
      if (lists.size === homeLimits.playlists) break;
    }
    return [...lists.values()];
  }

  private async homeSongs(section: Exclude<HomeSection, 'playlists'>): Promise<Song[]> {
    const metadata = this.metadata;
    const data = await this.homeData(section);
    if (metadata !== this.metadata) return [];
    const rows = section === 'daily' ? record(data.data).dailySongs
      : section === 'newSongs' ? data.result : data.data;
    const tracks = new Map<string, Song>();
    for (const row of array(rows)) {
      const entry = record(row);
      const track = song(section === 'newSongs' ? entry.song : entry);
      if (!track?.title.trim() || !track.artist.trim() || tracks.has(track.id)) continue;
      track.cover ??= cdnUrl(entry.picUrl);
      tracks.set(track.id, track);
      if (tracks.size === homeLimits[section]) break;
    }
    const items = [...tracks.values()];
    metadata.remember(items);
    return items;
  }

  homeDaily(): Promise<Song[]> { return this.homeSongs('daily'); }
  homeNewSongs(): Promise<Song[]> { return this.homeSongs('newSongs'); }
  homeFM(): Promise<Song[]> { return this.homeSongs('fm'); }

  async search(query: string): Promise<Song[]> {
    if (typeof query !== 'string') throw new NeteaseError('请输入歌曲或歌手。');
    const keywords = query.trim();
    if (!keywords) return [];
    if (keywords.length > 120) throw new NeteaseError('搜索内容最多支持 120 个字符。');
    const metadata = this.metadata;
    const { body } = await request(() => this.client().cloudsearch({ ...requestOptions, keywords, type: 1, limit: 40 }));
    const tracks = array(record(record(body).result).songs).map(song).filter(entry => entry !== undefined);
    metadata.remember(tracks);
    return tracks;
  }

  async songComments(id: string) {
    const track = requireId(id);
    const { body } = await request(() => this.client().comment_music({
      ...requestOptions, id: track, limit: 20, offset: 0,
    }));
    return publicComments(record(body));
  }

  async lyrics(id: string): Promise<Lyrics> {
    const track = requireId(id);
    const options = { ...requestOptions, id: track };
    const legacy = () => request(() => this.client().lyric(options));
    const { body } = await request(() => this.client().lyric_new(options)).catch(error => {
      if (error instanceof NeteaseError && error.statusCode === 429) throw error;
      return legacy();
    });
    const data = record(body);
    const yrc = string(record(data.yrc).lyric);
    return {
      primary: string(record(data.lrc).lyric),
      ...lyricCredits(data),
      translated: string(record(data.tlyric).lyric) || string(record(data.ytlrc).lyric),
      pronunciation: string(record(data.romalrc).lyric) || string(record(data.rlyric).lyric) ||
        string(record(data.yromalrc).lyric) || undefined,
      yrc: yrc.length <= 1_000_000 ? yrc || undefined : undefined,
    };
  }

  retainPlayback(selection?: PlaybackSelection): void {
    this.metadata.retain(selection);
  }

  async song(id: string): Promise<Song | undefined> {
    const track = requireId(id);
    return this.metadata.get(track, async () => {
      const { body } = await request(() => this.client().song_detail({ ...requestOptions, ids: track }));
      return array(record(body).songs).map(song).find((item) => item?.id === track);
    });
  }

  // A competing catalogue cannot supply the ID or authorize an alias itself.
  // Verify each translated name against the public record of the original ID.
  async confirmCredit(track: CatalogSong, proposed: string[], parent: AbortSignal): Promise<boolean> {
    const ids = track[artistIds], names = track.artist.split(' / ');
    if (!ids || !ids.length || ids.length > 2 || ids.length !== names.length || names.length !== proposed.length ||
        !proposed.every(n => n.trim() && n.length <= 80) || parent.aborted) return false;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(650)]);
    for (const [index, id] of ids.entries()) {
      if (names[index] === proposed[index]) continue;
      const done = this.creditCircuit.begin('artist', signal);
      if (!done) return false;
      try {
        const cancelled = new Promise<undefined>(resolve => {
          signal.addEventListener('abort', () => resolve(undefined), { once: true });
        });
        const response = await Promise.race([request(() => this.client().artists({ ...requestOptions, id })), cancelled]);
        done();
        if (!response || signal.aborted) return false;
        const a = record(record(response.body).artist);
        if (neteaseId(a.id) !== id || a.name !== names[index] || a.trans !== proposed[index]) return false;
      } catch (error) {
        done(error instanceof NeteaseError ? error.statusCode ?? 0 : 0);
        return false;
      }
    }
    return !signal.aborted;
  }

  // No session credentials or media links are saved for other catalogue releases.
  async publicRelease(track: Song, signal: AbortSignal): Promise<string | undefined> {
    return (await this.publicReleaseInfo(track, signal))?.url;
  }

  async publicReleaseInfo(track: Song, signal: AbortSignal): Promise<{ id: string; url: string } | undefined> {
    const keywords = releaseKeywords(track);
    if (signal.aborted || !keywords || keywords.length > 120 || !searchableRelease(track)) return;
    const complete = this.releaseCircuit.begin('catalogue', signal);
    if (!complete) return;
    try {
      const release = await this.lookupRelease(track, keywords, signal);
      complete();
      return release;
    } catch (error) {
      complete(error instanceof NeteaseError ? error.statusCode ?? 0 : 0);
      return;
    }
  }

  private async lookupRelease(track: Song, keywords: string, signal: AbortSignal): Promise<{ id: string; url: string } | undefined> {
    const session = this.metadata;
    const highBytes = catalogMp3Bytes(track);
    const key = JSON.stringify([track.id, track.title, track.artist, track.album, track.durationMs, track.isrc, highBytes]);
    const cached = this.releases.get(key);
    let match = cached?.match;
    if (!cached || cached.expires <= Date.now()) {
      const { body } = await request(() => this.client().cloudsearch({ ...requestOptions, keywords, type: 1, limit: 40 }));
      if (signal.aborted || session !== this.metadata) return;
      match = matchPublicRelease(track, record(record(body).result).songs, highBytes);
      if (this.releases.size >= 100) this.releases.delete(this.releases.keys().next().value!);
      this.releases.set(key, { match, expires: Date.now() + 300_000 });
    }
    if (!match || signal.aborted) return;
    const { id } = match;
    const { body } = await request(() => this.client().song_url({ ...requestOptions, id, br: 128000 }));
    if (signal.aborted || session !== this.metadata) return;
    const data = array(record(body).data);
    const { denied, url: media } = officialStream(id, data);
    if (denied) throw requestError({ status: denied.code });
    if (signal.aborted || !media || !matchesReleaseMedia(match, record(data[0]), track.durationMs)) return;
    if (!/^(?:m|iot)\d{1,3}\.music\.126\.net$/.test(media.hostname) ||
        !/\.mp3$/i.test(media.pathname) || media.hash || /%(?:2f|5c|00|0a|0d)/i.test(media.pathname)) return;
    return { id, url: media.href };
  }

  async stream(id: string): Promise<string> {
    const track = requireId(id);
    await this.restored;
    const cookie = this.cookie;
    // The public song_url endpoint works without an extra transport key.
    const { status, body } = await request(() => this.client().song_url({ ...requestOptions, id: track, br: 128000, cookie }));
    if (cookie !== this.cookie) throw new NeteaseError('登录状态已变更，请重新打开歌曲。');
    if (status !== 200) throw requestError({ status });
    const stream = officialStream(track, array(record(body).data));
    if (stream.denied) throw new NeteaseError(stream.denied.message, stream.denied.code);
    if (stream.preview) {
      if (!cookie) {
        throw new NeteasePlaybackError('LOGIN_REQUIRED_FOR_FULL_STREAM', playbackMessages.guestPreview, true);
      }
      throw new NeteasePlaybackError('FULL_STREAM_UNAVAILABLE', playbackMessages.accountPreview, true);
    }
    if (!stream.url) {
      throw new NeteasePlaybackError('FULL_STREAM_UNAVAILABLE', playbackMessages.unavailable);
    }
    return stream.url.href;
  }

  async qrStart(): Promise<QrSession> {
    await this.restored;
    const generation = ++this.qrGeneration;
    this.pendingQr = undefined;
    const { body } = await request(() => this.client().login_qr_key(requestOptions));
    const key = string(record(record(body).data).unikey);
    if (!key) throw new NeteaseError('网易云未提供有效的扫码凭据，请刷新二维码。');
    if (generation !== this.qrGeneration) throw new NeteaseError('二维码已取消，请重新生成。');
    const qr = await request(() => this.client().login_qr_create({ ...requestOptions, key, qrimg: true }));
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
      const reply = await request(() => this.client().login_qr_check({ ...requestOptions, key: pending.key }), [800, 801, 802, 803]);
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
    if (!await this.persistSession(pending.confirmedCookie, pending)) return { status: 'expired' };
    this.homeRequests.clear();
    this.metadata = new TrackMetadata();
    this.destinations = undefined;
    this.releases.clear();
    this.cookie = pending.confirmedCookie;
    this.onSessionChange?.();
    this.accountRequest = undefined;
    this.profile = profile;
    this.pendingQr = undefined;
    return { status: 'confirmed', account: profile };
  }

  private async persistSession(cookie: string, pending: PendingQr): Promise<boolean> {
    const temporary = `${this.sessionPath}.${randomUUID()}.tmp`;
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) {
        throw new NeteaseError('系统凭据加密暂不可用，本次登录没有保存。');
      }
      const encrypted = await safeStorage.encryptStringAsync(cookie);
      if (this.pendingQr !== pending || Date.now() >= pending.expiresAt) return false;
      mkdirSync(dirname(this.sessionPath), { recursive: true });
      writeFileSync(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, this.sessionPath);
      return true;
    } catch (error) {
      if (error instanceof NeteaseError) throw error;
      throw new NeteaseError('无法保存加密登录信息，请检查应用数据目录后重试。');
    } finally {
      try { rmSync(temporary, { force: true }); } catch { /* The temporary file is encrypted. */ }
    }
  }

  private async lookupAccount(cookie: string): Promise<Account | null> {
    try {
      const { body } = await request(() => this.client().user_account({ ...requestOptions, cookie }));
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
    await this.restored;
    const cookie = this.cookie;
    if (!cookie) return null;
    if (this.profile) return this.profile;
    if (this.accountRequest) return this.accountRequest;
    const request = this.refreshAccount(cookie);
    this.accountRequest = request;
    try { return await request; }
    finally { if (request === this.accountRequest) this.accountRequest = undefined; }
  }

  private async refreshAccount(cookie: string): Promise<Account | null> {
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
    this.homeRequests.clear();
    this.metadata = new TrackMetadata();
    this.destinations = undefined;
    this.releases.clear();
    this.cookie = undefined;
    this.onSessionChange?.();
    this.profile = undefined;
    this.accountRequest = undefined;
  }

  private async favoriteRequest(owner: string, send: (session: string) => Promise<ApiResponse>): Promise<JsonObject> {
    const session = this.cookie;
    const metadata = this.metadata;
    const changed = () => !session || this.profile?.id !== owner || this.cookie !== session || metadata !== this.metadata;
    if (!session || changed()) throw new NeteaseError('登录状态已变更，请刷新收藏。');
    const reply = await request(() => send(session));
    if (changed()) throw new NeteaseError('登录状态已变更，请刷新收藏。');
    if (reply.status !== 200) throw new NeteaseError('无法确认网易云收藏状态。');
    return record(reply.body);
  }

  async favoriteIds(owner: string): Promise<string[]> {
    const result = await this.favoriteRequest(owner, cookie => this.client().likelist({
      ...requestOptions, uid: owner, cookie,
    }));
    return parseFavoriteIds(result.ids);
  }

  async favoriteSongs(owner: string, ids: string[]): Promise<Song[]> {
    const metadata = this.metadata;
    const result = await this.favoriteRequest(owner, cookie => this.client().song_detail({
      ...requestOptions, ids: ids.join(','), cookie,
    }));
    if (!Array.isArray(result.songs)) throw new NeteaseError('暂时无法读取收藏曲目。');
    const tracks = orderedFavoriteSongs(ids, result.songs.map(song).filter(item => item !== undefined));
    metadata.remember(tracks);
    return tracks;
  }

  async setFavorite(owner: string, id: string, liked: boolean): Promise<void> {
    // The SDK tests against the literal string "false". Boolean false would add the song.
    await this.favoriteRequest(owner, cookie => this.client().like({
      ...requestOptions, id, like: liked ? 'true' : 'false', cookie,
    }));
  }

  async ownedPlaylists(owner: string, songId: string): Promise<Playlist[]> {
    if (!isFavoriteId(owner) || !isFavoriteId(songId)) throw new NeteaseError('网易云项目编号无效。');
    const metadata = this.metadata;
    const lists = new Map<string, Playlist>();
    const ticket = this.destinations = { metadata, owner, songId, expires: 0, lists };
    const seen = new Set<string>();
    for (let offset = 0; ; ) {
      const data = await this.favoriteRequest(owner, cookie => this.client().user_playlist({
        ...requestOptions, uid: owner, cookie, limit: PAGE_SIZE, offset,
      }));
      if (this.destinations !== ticket || metadata !== this.metadata || !Array.isArray(data.playlist)) {
        throw new NeteaseError('请重新选择网易云歌单。');
      }
      const before = seen.size;
      for (const row of data.playlist) {
        const id = neteaseId(record(row).id);
        if (id) seen.add(id);
        const list = ownPlaylist(row, owner);
        if (list) lists.set(list.id, list);
      }
      if (data.more === false || seen.size === before || (!data.more && data.playlist.length < PAGE_SIZE)) break;
      offset += data.playlist.length;
    }
    ticket.expires = Date.now() + 5 * 60_000;
    return [...lists.values()];
  }

  async addPlaylistSong(owner: string, listId: string, songId: string): Promise<CloudPlaylistResult> {
    const target = this.destinations;
    const valid = () => target && this.destinations === target && target.metadata === this.metadata &&
      owner === target.owner && songId === target.songId && target.expires > Date.now() && target.lists.has(listId);
    if (this.addingTrack || !target || !valid()) throw new NeteaseError('请重新选择网易云歌单。');
    this.addingTrack = true;
    const contains = async () => {
      const data = await this.favoriteRequest(owner, cookie => this.client().playlist_detail({
        ...requestOptions, id: listId, cookie,
      }));
      const row = record(data.playlist);
      const list = ownPlaylist(row, owner);
      if (!list || list.id !== listId || list.name !== target.lists.get(listId)?.name ||
          !Array.isArray(row.trackIds) || row.trackIds.length !== row.trackCount) {
        throw new NeteaseError('无法确认目标歌单，请刷新重试。');
      }
      const ids = row.trackIds.map(item => requireId(record(item).id));
      return { present: ids.includes(songId), count: ids.length };
    };
    try {
      const { present, count } = await contains();
      if (!valid()) throw new NeteaseError('请重新选择网易云歌单。');
      // Consume this choice once. A timeout must never replay a mutation.
      this.destinations = undefined;
      if (present) return { status: 'exists', count };
      try {
        await this.favoriteRequest(owner, cookie => this.client().playlist_track_add({
          ...requestOptions, pid: listId, ids: songId, cookie,
        }));
        if (target.metadata === this.metadata) {
          const current = await contains();
          if (current.present) return { status: 'added', count: current.count };
        }
      } catch { /* A transport failure after sending has an unknown outcome. */ }
      return { status: 'unconfirmed' };
    } finally {
      this.addingTrack = false;
    }
  }

  async playlists(): Promise<Playlist[]> {
    await this.restored;
    const cookie = this.cookie;
    const account = await this.account();
    if (!account || !cookie || cookie !== this.cookie) return [];
    const entries = new Map<string, Playlist>();
    let offset = 0;
    while (true) {
      const { body } = await request(() => this.client().user_playlist({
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

  async playlistTracks(id: string, mode?: 'preview'): Promise<Song[]> {
    const playlistId = requireId(id);
    await this.restored;
    const metadata = this.metadata;
    const cookie = this.cookie;
    const checkSession = () => {
      if (cookie !== this.cookie || metadata !== this.metadata) throw new NeteaseError('登录状态已变更，请重新打开歌单。');
    };
    const { body } = await request(() => this.client().playlist_detail({ ...requestOptions, id: playlistId, cookie }));
    checkSession();
    const detail = record(record(body).playlist);
    const idOf = (row: unknown) => neteaseId(record(row).id);
    const songs = (rows: unknown) => array(rows).map(song).filter(item => item !== undefined);
    const { ids, included } = mode === 'preview'
      ? playlistPreviewRows(array(detail.trackIds), array(detail.tracks), idOf, song)
      : { ids: array(detail.trackIds).map(idOf).filter(Boolean), included: songs(detail.tracks) };
    const result = await orderedTracks(ids, included, 300, async batch => {
      checkSession();
      const reply = await request(() => this.client().song_detail({ ...requestOptions, ids: batch.join(','), cookie }));
      checkSession();
      return songs(record(reply.body).songs);
    });
    checkSession();
    if (mode === 'preview') return result;
    metadata.remember(result);
    return attachPlaylistDates(result, array(detail.trackIds), idOf);
  }
}
