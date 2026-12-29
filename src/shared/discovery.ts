import type { Playlist } from './contracts.js';
import { neteaseCdnUrl } from './netease-stream.js';

export const squareFilters = [
  ['华语', '欧美', '日语', '韩语', '粤语', '小语种'],
  ['流行', '摇滚', '民谣', '电子', '说唱', '轻音乐', '爵士', '古典', '古风', 'R&B/Soul', 'ACG', '影视原声', '器乐'],
  ['清晨', '夜晚', '学习', '工作', '午休', '驾车', '运动', '旅行', '散步'],
  ['怀旧', '浪漫', '伤感', '治愈', '放松', '快乐', '安静'],
] as const;
export const premiumTopics = new Set(['全部', ...squareFilters[0], ...squareFilters[1].filter(x => x !== 'R&B/Soul'), '运动']);
const topics = new Set<string>(['全部', ...squareFilters.flat()]);
export type SquareOrder = 'hot' | 'new' | 'quality';
export type DiscoveryQuery =
  | { kind: 'square'; topic: string; order: SquareOrder; cursor: number };

export interface CatalogPage<T> { items: T[]; next?: number }
export type DiscoveryPage =
  | ({ kind: 'square' } & CatalogPage<Playlist>);

function pageOffset(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000) throw new Error('Invalid page');
  return String(value);
}

const pageSize = 24;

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
    case 'square': {
      if (!topics.has(q.topic)) break;
      if (q.order === 'quality') {
        if (!premiumTopics.has(q.topic) || !Number.isSafeInteger(q.cursor) || q.cursor < 0 || q.cursor > 9_999_999_999_999) break;
        return at('playlist/highquality/list', { cat: q.topic, limit, lasttime: String(q.cursor), total: 'true' });
      }
      if (q.order !== 'new' && q.order !== 'hot') break;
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

function playlist(item: Record<string, unknown>): Playlist | undefined {
  const name = label(item.name);
  if (!name) return;
  return {
    id: identifier(item.id), name, source: 'netease',
    cover: neteaseCdnUrl(item.coverImgUrl)?.href,
    creator: label(record(item.creator).nickname, 80) || undefined,
    trackCount: number(item.trackCount), playCount: number(item.playCount) || undefined,
  };
}

export function discoveryResult(q: DiscoveryQuery, raw: unknown): DiscoveryPage {
  const data = record(raw);
  if (data.code !== 200) throw new Error('Catalog unavailable');
  const list = (value: unknown, max = pageSize): unknown[] => {
    if (!Array.isArray(value)) throw new Error('Missing catalog rows');
    return value.slice(0, max);
  };
  switch (q.kind) {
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
