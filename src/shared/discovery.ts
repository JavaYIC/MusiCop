import type { Playlist, Song } from './contracts.js';
import { neteaseCdnUrl } from './netease-stream.js';

export const squareFilters = [
  ['华语', '欧美', '日语', '韩语', '粤语', '小语种'],
  ['流行', '摇滚', '民谣', '电子', '说唱', '轻音乐', '爵士', '古典', '古风', 'R&B/Soul', 'ACG', '影视原声', '器乐'],
  ['清晨', '夜晚', '学习', '工作', '午休', '驾车', '运动', '旅行', '散步'],
  ['怀旧', '浪漫', '伤感', '治愈', '放松', '快乐', '安静'],
] as const;
export const premiumTopics = new Set(['全部', ...squareFilters[0], ...squareFilters[1].filter(x => x !== 'R&B/Soul'), '运动']);
const topics = new Set<string>(['全部', ...squareFilters.flat()]);
export type SquareOrder = 'hot' | 'quality';
export interface SquarePlaylist extends Playlist { updatedAt?: number }
export const artistAreas = [-1, 7, 96, 8, 16, 0] as const;
export const artistTypes = [-1, 1, 2, 3] as const;
export interface ArtistCard {
  id: string;
  name: string;
  cover?: string;
  albums: number;
  songs: number;
}
export interface AlbumCard {
  id: string;
  name: string;
  cover?: string;
  year?: number;
  size: number;
}
export interface ArtistDetail { artist: ArtistCard; album?: AlbumCard }
export const podcastCategories = [2, -1, 8, 3, 11, 6, 3080097, 3080098, 3088097, 3088098, 3001] as const;
export interface Podcast {
  id: string;
  name: string;
  cover?: string;
  host: string;
  category: string;
  summary: string;
  episodes: number;
}
export interface PodcastEpisode extends Song { source: 'podcast'; radioId: string; publishedAt?: number }
export type DiscoveryQuery =
  | { kind: 'podcasts'; category: number; query: string; cursor: number }
  | { kind: 'episodes'; id: string; ascending: boolean; cursor: number }
  | { kind: 'square'; topic: string; order: SquareOrder; cursor: number }
  | { kind: 'artists'; area: number; type: number; initial: string; query: string; cursor: number }
  | { kind: 'artist' | 'album'; id: string }
  | { kind: 'albums'; id: string; cursor: number };

export interface CatalogPage<T> { items: T[]; next?: number }
export type DiscoveryPage =
  | ({ kind: 'podcasts' } & CatalogPage<Podcast>)
  | ({ kind: 'episodes' } & CatalogPage<PodcastEpisode>)
  | ({ kind: 'square' } & CatalogPage<SquarePlaylist>)
  | ({ kind: 'artists' } & CatalogPage<ArtistCard>)
  | ({ kind: 'artist' | 'album' } & CatalogPage<Song>)
  | ({ kind: 'albums' } & CatalogPage<AlbumCard>);

function pageOffset(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000) throw new Error('Invalid page');
  return String(value);
}

const pageSize = 24;
const artistPageSize = 36;
export const episodePageSize = 30;

function requiredId(id: string) {
  if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id)) throw new Error('Invalid catalog ID');
  return id;
}

// IPC accepts a selection, never a URL. Reconstruct every path and parameter
// here so the native and desktop public transports share the same limits.
export function discoveryUrl(q: DiscoveryQuery): URL {
  const at = (path: string, params: Record<string, string>) => {
    const url = new URL('/api/' + path, 'https://music.163.com');
    url.search = new URLSearchParams(params).toString();
    return url;
  };
  const limit = String(pageSize);
  switch (q?.kind) {
    case 'podcasts': {
      const page = { limit, offset: pageOffset(q.cursor) };
      if (typeof q.query !== 'string' || q.query.length > 80 || /[\u0000-\u001f]/u.test(q.query)) break;
      if (q.query.trim()) return at('cloudsearch/pc', { s: q.query.trim(), type: '1009', ...page });
      if (!podcastCategories.some(category => category === q.category)) break;
      return q.category === -1 ? at('djradio/hot/v1', page) : at('djradio/hot', { cateId: String(q.category), ...page });
    }
    case 'episodes':
      if (typeof q.ascending !== 'boolean') break;
      return at('dj/program/byradio', { radioId: requiredId(q.id), limit: String(episodePageSize),
        offset: pageOffset(q.cursor), asc: String(q.ascending) });
    case 'artists': {
      const page = { limit: String(artistPageSize), offset: pageOffset(q.cursor), total: 'true' };
      if (typeof q.query !== 'string' || q.query.length > 80 || /[\u0000-\u001f]/u.test(q.query)) break;
      if (q.query.trim()) return at('cloudsearch/pc', { s: q.query.trim(), type: '100', ...page });
      if (!artistAreas.some(area => area === q.area) || !artistTypes.some(type => type === q.type) ||
          typeof q.initial !== 'string' || !/^[A-Z#]?$/.test(q.initial)) break;
      if (!q.initial && q.type === -1 && q.area === -1) return at('artist/top', page);
      return at('v1/artist/list', { type: String(q.type), area: String(q.area),
        initial: !q.initial ? '-1' : q.initial === '#' ? '0' : String(q.initial.charCodeAt(0)), ...page });
    }
    case 'artist': return at('v1/artist/' + requiredId(q.id), {});
    case 'albums': return at('artist/albums/' + requiredId(q.id), { limit, offset: pageOffset(q.cursor), total: 'true' });
    case 'album': return at('v1/album/' + requiredId(q.id), {});
    case 'square': {
      if (!topics.has(q.topic)) break;
      if (q.order === 'quality') {
        if (!premiumTopics.has(q.topic) || !Number.isSafeInteger(q.cursor) || q.cursor < 0 || q.cursor > 9_999_999_999_999) break;
        return at('playlist/highquality/list', { cat: q.topic, limit, lasttime: String(q.cursor), total: 'true' });
      }
      if (q.order !== 'hot') break;
      return at('playlist/list', { cat: q.topic, order: q.order, limit, offset: pageOffset(q.cursor), total: 'true' });
    }
  }
  throw new Error('Invalid catalog selection');
}

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const label = (value: unknown, max = 160) => typeof value === 'string'
  ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : '';
const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
const identifier = (value: unknown) => {
  const id = typeof value === 'string' ? value : String(number(value));
  return /^[1-9]\d{0,19}$/.test(id) ? id : '';
};

function rows<T extends { id: string }>(values: unknown[], convert: (item: Record<string, unknown>) => T | undefined) {
  const result = new Map<string, T>();
  for (const value of values) {
    const item = convert(record(value));
    if (item?.id && !result.has(item.id)) result.set(item.id, item);
  }
  return [...result.values()];
}

function playlist(item: Record<string, unknown>): SquarePlaylist | undefined {
  const name = label(item.name);
  if (!name) return;
  const updated = number(item.trackUpdateTime) || number(item.updateTime);
  return {
    id: identifier(item.id), name, source: 'netease',
    updatedAt: updated && updated < 8.64e15 ? updated : undefined,
    cover: neteaseCdnUrl(item.coverImgUrl)?.href,
    creator: label(record(item.creator).nickname, 80) || undefined,
    trackCount: number(item.trackCount), playCount: number(item.playCount) || undefined,
  };
}

function podcast(item: Record<string, unknown>): Podcast | undefined {
  const name = label(item.name);
  if (!name) return;
  return { id: identifier(item.id), name, host: label(record(item.dj).nickname, 80),
    category: label(item.category, 40), summary: label(item.desc, 600), episodes: number(item.programCount),
    cover: neteaseCdnUrl(item.picUrl)?.href };
}

function episode(item: Record<string, unknown>, radioId: string): PodcastEpisode | undefined {
  const radio = record(item.radio);
  const recording = record(item.mainSong);
  const title = label(item.name, 240) || label(recording.name, 240);
  const id = identifier(recording.id);
  // The program ID and the playable recording ID are different. Do not
  // substitute an episode title search or a music resolver for a missing ID.
  if (!id || !title || (radio.id !== undefined && identifier(radio.id) !== radioId) ||
      (item.mainTrackId !== undefined && identifier(item.mainTrackId) !== id) ||
      (item.programFeeType !== undefined && item.programFeeType !== 0 && item.buyed !== true) ||
      item.preview || item.freeTrialInfo || recording.freeTrialInfo) return;
  const date = number(item.createTime);
  return { id, title, source: 'podcast', radioId, programId: identifier(item.id) || undefined,
    artist: label(record(item.dj).nickname) || label(radio.name),
    album: label(radio.name), cover: neteaseCdnUrl(item.coverUrl ?? radio.picUrl)?.href,
    publishedAt: date && date < 8.64e15 ? date : undefined,
    durationMs: number(recording.duration) || number(item.duration) };
}

function artist(item: Record<string, unknown>): ArtistCard | undefined {
  const name = label(item.name);
  if (!name) return;
  return { id: identifier(item.id), name, cover: neteaseCdnUrl(item.img1v1Url ?? item.picUrl)?.href,
    albums: number(item.albumSize), songs: number(item.musicSize) };
}

function album(item: Record<string, unknown>): AlbumCard | undefined {
  const name = label(item.name);
  if (!name) return;
  const year = new Date(number(item.publishTime)).getUTCFullYear();
  return { id: identifier(item.id), name, cover: neteaseCdnUrl(item.picUrl)?.href,
    size: number(item.size), year: year > 1970 && year < 3000 ? year : undefined };
}

export function discoveryResult(q: DiscoveryQuery, raw: unknown, parseSong?: (value: unknown) => Song | undefined): DiscoveryPage {
  const data = record(raw);
  if (data.code !== 200) throw new Error('Catalog unavailable');
  const list = (value: unknown, max = pageSize): unknown[] => {
    if (!Array.isArray(value)) throw new Error('Missing catalog rows');
    return value.slice(0, max);
  };
  switch (q.kind) {
    case 'podcasts': {
      const search = q.query.trim();
      const result = search ? record(data.result) : data;
      // The directory can feature extra radios or omit positions. Its offset
      // counts requested slots, while search counts actual results.
      const values = list(search && result.djRadiosCount === 0 ? [] : result.djRadios, 60);
      const items = rows(values, podcast);
      const offset = q.cursor + (search ? values.length : pageSize);
      const more = search ? number(result.djRadiosCount) > offset : (data.hasMore ?? data.more) === true;
      return { kind: q.kind, items, next: items.length && more && offset <= 100_000 ? offset : undefined };
    }
    case 'episodes': {
      const values = list(data.programs, episodePageSize);
      const items = rows(values, value => episode(value, q.id));
      const offset = q.cursor + values.length;
      return { kind: q.kind, items, next: values.length && data.more === true && offset <= 100_000 ? offset : undefined };
    }
    case 'artists': {
      const search = q.query.trim();
      const result = search ? record(data.result) : data;
      const values = list(search && result.artistCount === 0 ? [] : result.artists, artistPageSize);
      const items = rows(values, artist);
      const offset = q.cursor + values.length;
      const more = search ? number(result.artistCount) > offset : data.more === true;
      return { kind: q.kind, items, next: items.length && more && offset <= 100_000 ? offset : undefined };
    }
    case 'albums': {
      const values = list(data.hotAlbums);
      const items = rows(values, album);
      const next = q.cursor + values.length;
      return { kind: q.kind, items, next: items.length && data.more === true && next <= 100_000 ? next : undefined };
    }
    case 'artist':
    case 'album': {
      const entity = record(data[q.kind]);
      if (!parseSong || identifier(entity.id) !== q.id) throw new Error('Unexpected catalog detail');
      const values = list(q.kind === 'artist' ? data.hotSongs : data.songs, 1000);
      const items = rows(values, item => {
        const song = parseSong(item);
        if (!song || !identifier(song.id) || song.source !== 'netease') return;
        if (!song.cover && q.kind === 'album') song.cover = neteaseCdnUrl(entity.picUrl)?.href;
        return song;
      });
      return { kind: q.kind, items };
    }
    case 'square': {
      const values = list(data.playlists);
      const items = rows(values, playlist);
      // Premium playlists use the last update time, not a numeric page.
      const premium = q.order === 'quality';
      const next = premium ? number(record(values.at(-1)).updateTime) : q.cursor + values.length;
      const advances = premium ? next > 0 && (!q.cursor || next < q.cursor) : next <= 100_000;
      return { kind: q.kind, items, next: items.length && data.more === true && advances ? next : undefined };
    }
  }
}
