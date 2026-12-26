import { sourceError, type ReportIssue } from '../shared/source-diagnostics.js';
import type { Song } from '../shared/contracts.js';
import type { FishReply } from '../shared/fish.js';
import { KUWO_PAGE_SIZE, normalizeIsrc, objectRow, rankedRecordings, searchable } from '../shared/kuwo-catalog.js';
import { hasEdition } from '../shared/recording.js';
import { isKuwoRequest, searchCatalog } from '../shared/kuwo-direct.js';
import { SourceCircuit } from '../shared/source-circuit.js';

export type LxPlatform = 'tx' | 'kw';

export interface LxMatch {
  source: LxPlatform;
  songmid: string;
  name: string;
  singer: string;
  albumName: string;
  durationMs: number;
  albumId?: string;
  songId?: string;
}

type Search = (url: URL, signal: AbortSignal) => Promise<FishReply>;
const ttlMs = 30 * 60_000;
const maxMappings = 300;
const qqEndpoint = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

function qqSearch(query: string): URL {
  const url = new URL(qqEndpoint);
  url.searchParams.set('data', JSON.stringify({
    search: {
      module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
      param: { query, page_num: 1, num_per_page: 20, search_type: 0 },
    },
  }));
  return url;
}

// This endpoint is shared by many services. Only the exact public search
// request may use the system proxy's synthetic DNS range.
export function isLxCatalogQuery(url: URL): boolean {
  if (url.origin + url.pathname !== qqEndpoint || url.href.length > 4096) return false;
  try {
    const query = JSON.parse(url.searchParams.get('data') ?? '').search.param.query;
    return typeof query === 'string' && !!query.trim() && query.length <= 300 &&
      !/[\x00-\x1f\x7f]/.test(query) && url.href === qqSearch(query).href;
  } catch { return false; }
}

async function search(url: URL, signal: AbortSignal) {
  const { readPublicJson } = await import('./public-https.js');
  const options = { timeoutMs: 1800, maxBytes: 256 * 1024, signal };
  return readPublicJson(url, options);
}

function text(value: unknown): string {
  return typeof value === 'string' && value.length <= 500 && !/[\x00-\x1f\x7f]/.test(value)
    ? value.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').trim() : '';
}

function numericId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)) return value;
}

function candidate(platform: LxPlatform, item: unknown) {
  const row = objectRow(item);
  if (!row) return;
  const kw = platform === 'kw';
  const album = objectRow(row.album);
  const id = kw ? /^MUSIC_([1-9]\d{0,19})$/.exec(text(row.MUSICRID))?.[1] : numericId(row.id);
  if (!id) return;
  const songmid = kw ? id : text(row.mid);
  if (!kw && !/^[a-zA-Z0-9]{14}$/.test(songmid)) return;
  const name = text(kw ? row.SONGNAME || row.NAME : row.title || row.name);
  const albumName = text(kw ? row.ALBUM : album?.name || album?.title);
  const time = kw ? row.DURATION : row.interval;
  const artists = kw ? [text(row.ARTIST)] : Array.isArray(row.singer)
    ? row.singer.map(part => text(objectRow(part)?.name)) : [];
  if (!artists.length || artists.some(v => !v)) return;
  const singer = artists.join(' / ');
  // Do not discard a version qualifier when the provider splits title and subtitle.
  if (!kw && [row.name, row.subtitle].some(part => {
    const label = text(part);
    return label !== name && hasEdition(label);
  })) return;
  const albumId = numericId(kw ? row.ALBUMID : album?.id);
  // Keep the real platform ID separate from the local comparison key.
  return {
    recording: { rid: 'MUSIC_' + id, song: name, singer, album: albumName, time,
      isrc: row.isrc ?? row.ISRC, explicit: row.explicit ?? row.EXPLICIT },
    track: { source: platform, songmid, name, singer, albumName, songId: id, ...(albumId ? { albumId } : {}) },
  };
}

function key(platform: LxPlatform, song: Song) {
  return JSON.stringify([platform, song.id, song.title, song.artist, song.album, song.durationMs, normalizeIsrc(song.isrc)]);
}

export class LxCatalog {
  private readonly cache = new Map<string, { value: LxMatch; expires: number }>();
  private readonly pending = new Map<string, symbol>();
  private readonly circuit: SourceCircuit<LxPlatform>;

  constructor(private readonly request: Search = search, private readonly now = Date.now) {
    this.circuit = new SourceCircuit(now);
  }

  invalidate(platform: LxPlatform, song: Song): void {
    const id = key(platform, song);
    this.cache.delete(id);
    this.pending.delete(id);
  }

  async find(platform: LxPlatform, song: Song, signal: AbortSignal, report?: ReportIssue): Promise<LxMatch | undefined> {
    if (signal.aborted || !searchable(song) || (platform !== 'tx' && platform !== 'kw')) return;
    const id = key(platform, song);
    const cached = this.cache.get(id);
    if (cached) {
      this.cache.delete(id);
      if (cached.expires > this.now()) {
        this.cache.set(id, cached);
        return { ...cached.value };
      }
    }
    const words = [song.title, song.artist].join(' ').trim();
    const url = platform === 'kw' ? searchCatalog(words) : qqSearch(words);
    if (platform === 'kw' ? !isKuwoRequest(url) : !isLxCatalogQuery(url)) return;
    const complete = this.circuit.begin(platform, signal);
    if (!complete) { report?.('cooldown'); return; }
    const ticket = Symbol();
    this.pending.set(id, ticket);
    try {
      const reply = await this.request(url, signal);
      const root = objectRow(reply.data);
      const data = platform === 'kw' ? root : objectRow(root?.search);
      const rows = platform === 'kw' ? data?.abslist : objectRow(objectRow(objectRow(data?.data)?.body)?.song)?.list;
      // An HTTP 200 can still contain a rejected search. Apply the same long
      // cooldown as an explicit denial without retrying the next song.
      if (platform === 'tx' && [root?.code, data?.code].some(code => code === 2001 || code === '2001')) {
        complete(403);
        report?.('blocked');
        return;
      }
      if (reply.status !== 200 || !Array.isArray(rows) ||
          (platform === 'tx' && (root?.code !== 0 || data?.code !== 0))) {
        complete(reply.status === 200 ? 503 : reply.status);
        report?.(sourceError(Object.assign(new Error(), { status: reply.status })));
        return;
      }
      complete();
      if (signal.aborted || this.pending.get(id) !== ticket) return;
      const candidates = rows.slice(0, KUWO_PAGE_SIZE).map(row => candidate(platform, row));
      const [best] = rankedRecordings(song, candidates.map(entry => entry?.recording));
      if (!best) return;
      const found = candidates[best.index]!;
      const value = { ...found.track, durationMs: Number(found.recording.time) * 1000 };
      this.cache.set(id, { value, expires: this.now() + ttlMs });
      if (this.cache.size > maxMappings) this.cache.delete(this.cache.keys().next().value!);
      return { ...value };
    } catch (error) {
      if (!signal.aborted) report?.(sourceError(error));
      complete(0);
    } finally {
      if (this.pending.get(id) === ticket) this.pending.delete(id);
    }
  }
}
