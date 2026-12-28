import { playlistPreviewSize, type Song } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';

/** Bound memory by track count as well as by playlist count. Only the route
 * that is still on screen can commit a response. Clearing also drops pending
 * lookups, so another account never joins an earlier account's request. */
export class PlaylistCache {
  private readonly entries = new Map<string, Song[]>();
  private readonly pending = new Map<string, Promise<Song[]>>();
  private readonly previews = new Map<string, { until: number; songs: Promise<Song[]> }>();
  private count = 0;

  get(key: string): Song[] | undefined {
    return this.entries.get(key);
  }

  read(key: string, request: () => Promise<Song[]>): Promise<Song[]> {
    const pending = this.pending.get(key);
    if (pending) return pending;
    const result = request().finally(() => {
      if (this.pending.get(key) === result) this.pending.delete(key);
    });
    this.pending.set(key, result);
    return result;
  }

  // Previews can reuse a full lookup. A full lookup must never join a preview.
  preview(key: string, request: () => Promise<Song[]>): Promise<Song[]> {
    const first = (songs: Song[]) => songs.slice(0, playlistPreviewSize);
    const full = this.entries.get(key);
    if (full) return Promise.resolve(first(full));
    const loading = this.pending.get(key);
    if (loading) return loading.then(first);
    const cached = this.previews.get(key);
    if (cached && cached.until > Date.now()) return cached.songs;
    this.previews.delete(key);
    if (this.previews.size >= 40) this.previews.delete(this.previews.keys().next().value!);
    const songs = request().then(first).catch(error => {
      if (this.previews.get(key)?.songs === songs) this.previews.delete(key);
      throw error;
    });
    this.previews.set(key, { until: Date.now() + 120_000, songs });
    return songs;
  }

  set(key: string, songs: Song[]): void {
    this.previews.delete(key);
    this.remove(key);
    if (songs.length > libraryLimits.tracks) return;
    while (this.entries.size >= 40 || this.count + songs.length > libraryLimits.tracks) {
      this.remove(this.entries.keys().next().value!);
    }
    this.entries.set(key, songs);
    this.count += songs.length;
  }

  private remove(key: string): void {
    this.count -= this.entries.get(key)?.length ?? 0;
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.pending.clear();
    this.previews.clear();
    this.count = 0;
  }
}

export const trackCache = new PlaylistCache();
