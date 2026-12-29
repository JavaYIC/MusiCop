import type { Playlist, Song } from './contracts.js';
import { neteaseCdnUrl } from './netease-stream.js';

export const chartCatalogUrl = 'https://music.163.com/api/toplist/detail';

export interface ChartEntry {
  rank: number;
  title: string;
  artist: string;
}

export interface MusicChart {
  playlist: Playlist;
  update: string;
  preview: ChartEntry[];
}

const row = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const label = (value: unknown, limit: number) => typeof value === 'string'
  ? value.replace(/\s+/gu, ' ').trim().slice(0, limit) : '';
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;

/** A public chart summary is not a list of playable song IDs. Keep the two separate. */
export function musicCharts(input: unknown): MusicChart[] {
  if (!Array.isArray(input)) return [];
  const charts = new Map<string, MusicChart>();
  for (const raw of input) {
    const item = row(raw);
    const id = typeof item.id === 'string' ? item.id : String(count(item.id));
    const name = label(item.name, 160);
    if (!/^[1-9]\d{0,19}$/.test(id) || !name || charts.has(id)) continue;
    const playlist: Playlist = {
      id, name, source: 'netease', trackCount: count(item.trackCount),
      cover: neteaseCdnUrl(item.coverImgUrl)?.href,
      playCount: count(item.playCount) || undefined,
    };
    const preview: ChartEntry[] = [];
    if (Array.isArray(item.tracks)) {
      for (const [index, track] of item.tracks.slice(0, 3).entries()) {
        const entry = row(track);
        const title = label(entry.first, 240);
        const artist = label(entry.second, 240);
        if (title && artist) preview.push({ rank: index + 1, title, artist });
      }
    }
    charts.set(id, { playlist, update: label(item.updateFrequency, 40), preview });
    if (charts.size === 150) break;
  }
  return [...charts.values()];
}

// Rankings can change between reading the overview and loading the full playlist.
// A stale position alone must never select a different recording.
export function chartSongIndex(songs: readonly Song[], entry: ChartEntry): number {
  const key = (text: string) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  const artists = (text: string) => key(text).replace(/\s*[/、]\s*/gu, '/');
  const matches = (song: Song) => key(song.title) === key(entry.title) && artists(song.artist) === artists(entry.artist);
  const index = entry.rank - 1;
  if (songs[index] && matches(songs[index])) return index;
  const moved = songs.findIndex(matches);
  return moved >= 0 && songs.findLastIndex(matches) === moved ? moved : -1;
}
