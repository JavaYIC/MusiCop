import type { LibraryEntry, Song } from '../shared/contracts.js';
import { cloudSongId } from '../shared/favorites.js';
import { songKey } from './library.js';

export const favoriteFilters = ['all', 'local', 'cloud', 'common'] as const;
export type FavoriteFilter = typeof favoriteFilters[number];
export type FavoriteSource = Exclude<FavoriteFilter, 'all'> | 'unconfirmed';
export interface FavoriteRow extends LibraryEntry { favoriteSource?: FavoriteSource }
export type FavoriteCounts = Record<FavoriteFilter, number | undefined>;

// Membership is independent of paged song details. Only the original NetEase
// identifier can bridge libraries, even when a track plays from another source.
export class FavoriteIndex {
  private readonly local = new Map<string, LibraryEntry>();
  private readonly byId = new Map<string, LibraryEntry>();
  private readonly common: LibraryEntry[] = [];

  constructor(readonly entries: LibraryEntry[], readonly ids: ReadonlySet<string>) {
    for (const entry of entries) {
      const key = songKey(entry.song);
      if (this.local.has(key)) continue;
      this.local.set(key, entry);
      const id = cloudSongId(entry.song);
      if (!id) continue;
      this.byId.set(id, entry);
      if (ids.has(id)) this.common.push(entry);
    }
  }

  counts(known: boolean): FavoriteCounts {
    return {
      local: this.local.size,
      cloud: known ? this.ids.size : undefined,
      common: known ? this.common.length : undefined,
      all: known ? this.local.size + this.ids.size - this.common.length : undefined,
    };
  }

  hasLocal(id: string): boolean { return this.byId.has(id); }

  rows(filter: FavoriteFilter, tracks: ReadonlyMap<string, Song>, known: boolean): FavoriteRow[] {
    const result: FavoriteRow[] = [];
    if (filter === 'common') {
      return this.common.map(entry => ({ ...entry, favoriteSource: 'common' }));
    }
    if (filter !== 'cloud') {
      for (const entry of this.local.values()) {
        const id = cloudSongId(entry.song);
        const source = !id ? 'local' : !known ? 'unconfirmed' : this.ids.has(id) ? 'common' : 'local';
        result.push({ ...entry, favoriteSource: source });
      }
      if (filter === 'local') return result;
    }
    // Keep the local order in All and the server's order on the NetEase tab.
    for (const id of this.ids) {
      const existing = this.byId.get(id);
      if (existing) {
        if (filter === 'cloud') result.push({ ...existing, favoriteSource: 'common' });
        continue;
      }
      const song = tracks.get(id);
      if (song) result.push({ song, addedAt: 0, favoriteSource: 'cloud' });
    }
    return result;
  }
}
