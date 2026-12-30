import type { LibraryEntry, PlaylistTrack, Song } from './contracts.js';

export function catalogueLabels(row: Record<string, unknown>): Pick<Song, 'artistId' | 'catalogueQuality'> {
  const artists = row.ar ?? row.artists;
  const first = Array.isArray(artists) && artists.length === 1 ? artists[0] : undefined;
  const id = typeof first?.id === 'number' && Number.isSafeInteger(first.id) ? String(first.id) : first?.id;
  const result: Pick<Song, 'artistId' | 'catalogueQuality'> = {};
  if (typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id)) result.artistId = id;
  for (const [level, label] of [['hr', 'Hi-Res'], ['sq', 'SQ'], ['h', 'HQ']] as const) {
    const file = row[level];
    if (file && typeof file === 'object' && 'size' in file && typeof file.size === 'number' &&
        Number.isSafeInteger(file.size) && file.size > 0) {
      result.catalogueQuality = label;
      break;
    }
  }
  return result;
}

/** An omitted or unavailable song shifts indexes. Join dates by ID after
 * resolving the song order, leaving the provider's cached Song untouched. */
export function attachPlaylistDates(
  tracks: Song[], ids: readonly unknown[], idOf: (item: unknown) => string | undefined,
): PlaylistTrack[] {
  const dates = new Map<string, number>();
  for (const item of ids) {
    if (!item || typeof item !== 'object' || !('at' in item)) continue;
    const time = item.at;
    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 1e12 || time > 8.64e15) continue;
    const id = idOf(item);
    if (id && !dates.has(id)) dates.set(id, time);
  }
  if (!dates.size) return tracks;
  return tracks.map(song => {
    const date = dates.get(song.id);
    return date ? { ...song, playlistAddedAt: date } : song;
  });
}

export function playlistEntries(songs: readonly PlaylistTrack[], ranked: boolean): LibraryEntry[] {
  return songs.map((entry, index) => {
    const { playlistAddedAt, ...song } = entry;
    return { song, addedAt: playlistAddedAt ?? 0, ...(ranked && { chartRank: index + 1 }) };
  });
}

export type DateOrder = 'original' | 'newest' | 'oldest';

export function visibleEntries<T extends LibraryEntry>(entries: readonly T[], query: string, order: DateOrder): readonly T[] {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const matches = terms.length ? entries.filter(({ song }) => {
    const text = normalize([song.title, song.artist, song.album, song.alias].join(' '));
    return terms.every(word => text.includes(word));
  }) : entries;
  if (order === 'original') return matches;
  const direction = order === 'newest' ? -1 : 1;
  return [...matches].sort((a, b) => {
    if (!a.addedAt || !b.addedAt) return Number(!!b.addedAt) - Number(!!a.addedAt);
    return direction * (a.addedAt - b.addedAt);
  });
}

/** Artwork and totals describe the whole list, independently of search or sorting. */
export function playlistArtwork(
  entries: readonly LibraryEntry[], coverOf: (song: Song) => string | undefined,
  cover?: string, chart = false,
): string[] {
  if (chart && cover) return [cover];
  const distinct = new Set<string>();
  for (const { song } of entries) {
    const url = coverOf(song);
    if (url) distinct.add(url);
    if (distinct.size === 4) return [...distinct];
  }
  const first = cover || distinct.values().next().value;
  return first ? [first] : [];
}

export function playlistLength(entries: readonly LibraryEntry[]): { hours: number; minutes: number; seconds: number } | undefined {
  let ms = 0;
  for (const { song } of entries) {
    if (!Number.isFinite(song.durationMs) || song.durationMs <= 0) return;
    ms += song.durationMs;
  }
  if (!ms) return;
  const total = Math.floor(ms / 1000);
  return { hours: Math.floor(total / 3600), minutes: Math.floor(total / 60) % 60, seconds: total % 60 };
}
