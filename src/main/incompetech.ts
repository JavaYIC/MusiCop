import type { ResolvedAudio, Song } from '../shared/contracts.js';
import { readPublicJson } from './public-https.js';

const CATALOG_URL = 'https://incompetech.com/music/royalty-free/pieces.json';
const MUSIC_DIRECTORY = 'https://incompetech.com/music/royalty-free/mp3-royaltyfree/';
const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
const ARTIST = 'Kevin MacLeod';
const CATALOG_TTL_MS = 6 * 60 * 60_000;
const MAX_LENGTH_DIFFERENCE_MS = 1_500;

interface CatalogTrack {
  title: string;
  url: string;
  durationMs: number;
}

type CatalogIndex = Map<string, CatalogTrack | undefined>;

function normalize(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function trackLength(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parts = /^(\d{2}):([0-5]\d):([0-5]\d)$/.exec(value);
  if (!parts) return 0;
  return (Number(parts[1]) * 3_600 + Number(parts[2]) * 60 + Number(parts[3])) * 1_000;
}

function catalogTrack(entry: Record<string, unknown>, title: string): CatalogTrack | undefined {
  const { filename, isrc } = entry;
  const durationMs = trackLength(entry.length);
  if (!durationMs || typeof isrc !== 'string' || !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ||
      typeof filename !== 'string' || !/\.mp3$/i.test(filename) || /[/\\\x00-\x1f\x7f]/.test(filename)) {
    return undefined;
  }
  try {
    return { title, url: new URL(encodeURIComponent(filename), MUSIC_DIRECTORY).href, durationMs };
  } catch {
    return undefined;
  }
}

export class IncompetechProvider {
  private index?: { titles: CatalogIndex; expiresAt: number };
  private pending?: Promise<CatalogIndex>;

  async resolve(song: Song): Promise<ResolvedAudio | undefined> {
    if (song.source !== 'netease' || normalize(song.artist) !== normalize(ARTIST) ||
        !Number.isFinite(song.durationMs) || song.durationMs <= 0) {
      return undefined;
    }
    const title = normalize(song.title);
    if (!title) return undefined;
    const track = (await this.loadIndex()).get(title);
    if (!track || Math.abs(song.durationMs - track.durationMs) > MAX_LENGTH_DIFFERENCE_MS) return undefined;

    return {
      url: track.url,
      durationMs: track.durationMs,
      downloadAllowed: true,
      providerId: 'incompetech',
      providerKind: 'builtin',
      providerName: 'Incompetech',
      attribution: `“${track.title}” · ${ARTIST} (incompetech.com) · CC BY 4.0`,
      licenseUrl: LICENSE_URL,
    };
  }

  private async loadIndex(): Promise<CatalogIndex> {
    if (this.index && Date.now() < this.index.expiresAt) return this.index.titles;
    if (this.pending) return this.pending;

    this.pending = this.fetchIndex();
    try {
      const titles = await this.pending;
      this.index = { titles, expiresAt: Date.now() + CATALOG_TTL_MS };
      return titles;
    } finally {
      this.pending = undefined;
    }
  }

  private async fetchIndex(): Promise<CatalogIndex> {
    const { status, data } = await readPublicJson(new URL(CATALOG_URL), {
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 12_000,
    });
    if (status !== 200 || !Array.isArray(data)) throw new Error('Incompetech 曲库暂不可用。');

    const titles: CatalogIndex = new Map();
    for (const value of data) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (typeof entry.title !== 'string') continue;
      const title = normalize(entry.title);
      if (!title) continue;
      titles.set(title, titles.has(title) ? undefined : catalogTrack(entry, entry.title));
    }
    if (!titles.size) throw new Error('Incompetech 未返回有效曲库。');
    return titles;
  }
}
