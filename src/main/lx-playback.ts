import type { Song } from '../shared/contracts.js';
import type { LxCatalog, LxMatch } from './lx-catalog.js';
import { anonymousUrl } from './lx-http.js';

const sources = ['wy', 'kw', 'tx'] as const;
type Source = typeof sources[number];
export type LxOffers = Partial<Record<Source, string[]>>;

export interface LxPlay {
  source: Source;
  action: 'musicUrl';
  info: {
    type: string;
    musicInfo: {
      source: Source;
      songmid: string;
      songId?: string;
      name: string;
      singer: string;
      album: string;
      albumName: string;
      albumId?: string;
      interval: string;
      duration: number;
      durationMs: number;
    };
  };
}

// Match the desktop player's standard quality to an advertised label. Keep
// the spelling the script registered, including older aliases.
const qualityOrder = [
  ['128k', '128', '128kbps', 'standard', 'low'],
  ['320k', '320', '320kbps', 'high', 'hq', 'exhigh'],
  ['flac', 'lossless', 'sq'],
  ['flac24bit', '24bit', 'hires'],
];

export function lxQuality(labels: unknown): string | undefined {
  if (!Array.isArray(labels) || labels.length > 16) return;
  for (const aliases of qualityOrder) {
    for (const alias of aliases) {
      const match = labels.find(key => typeof key === 'string' && key.length <= 24 &&
        key.toLowerCase().replace(/[-_\s]/g, '') === alias);
      if (match) return match;
    }
  }
}

export function lxPlatforms(offers: LxOffers) {
  return sources.flatMap(source => {
    const type = lxQuality(offers?.[source]);
    return type ? [{ source, type }] : [];
  });
}

function playRequest(song: Song, type: string, match?: LxMatch): LxPlay {
  const source = match?.source ?? 'wy';
  const durationMs = match?.durationMs ?? song.durationMs;
  const duration = Math.floor(durationMs / 1000);
  const album = match?.albumName ?? song.album;
  const interval = [Math.floor(duration / 60), duration % 60].map(n => String(n).padStart(2, '0')).join(':');
  const musicInfo: LxPlay['info']['musicInfo'] = {
    source, songmid: match?.songmid ?? song.id,
    name: match?.name ?? song.title, singer: match?.singer ?? song.artist,
    album, albumName: album, interval, duration, durationMs,
    ...(match?.albumId ? { albumId: match.albumId } : {}),
    ...(match?.songId ? { songId: match.songId } : {}),
  };
  return { source, action: 'musicUrl', info: { type, musicInfo } };
}

// The host, not the script, chooses both the song and the platform. Only look
// up a different catalog after the previous attempt failed. A verified match
// can be reused across scripts; a stream URL never goes into that cache.
export async function resolveLx(
  song: Song, offers: LxOffers, signal: AbortSignal,
  catalog: Pick<LxCatalog, 'find'>,
  invoke: (play: LxPlay) => Promise<string | undefined>,
): Promise<string | undefined> {
  for (const { source, type } of lxPlatforms(offers)) {
    if (signal.aborted) return;
    let match: LxMatch | undefined;
    if (source !== 'wy') {
      match = await catalog.find(source, song, signal).catch(() => undefined);
      if (signal.aborted) return;
      if (!match || match.source !== source || !match.songmid) continue;
    }
    const result = await invoke(playRequest(song, type, match)).catch(() => undefined);
    if (signal.aborted) return;
    const url = anonymousUrl(result);
    if (url) return url.href;
  }
}
