import { playlistPreviewSize, type Playlist, type Song } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';

interface Preview {
  until: number;
  songs: Promise<Song[]>;
  ready?: Song[];
}

/** Bound memory by track count as well as by playlist count. Only the route
 * that is still on screen can commit a response. Clearing also drops pending
 * lookups, so another account never joins an earlier account's request. */
export class PlaylistCache {
  private readonly entries = new Map<string, Song[]>();
  private readonly pending = new Map<string, Promise<Song[]>>();
  private readonly previews = new Map<string, Preview>();
  private readonly queued = new Map<string, () => Promise<Song[]>>();
  private readonly warming = new Set<Promise<Song[]>>();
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

  // Replace only the waiting jobs when the shelf changes. In-flight reads
  // remain available to the pointer, even across a resize or a quick return.
  warmShelf(lists: readonly Playlist[], request: (list: Playlist) => Promise<Song[]>): void {
    this.queued.clear();
    for (const list of lists) {
      const key = list.source + ':' + list.id;
      if (this.entries.has(key) || this.pending.has(key) || (this.previews.get(key)?.until ?? 0) > Date.now()) continue;
      this.queued.set(key, () => request(list));
    }
    this.drain();
  }

  stopWarming(): void {
    this.queued.clear();
  }

  private drain(): void {
    while (this.warming.size < 3 && this.queued.size) {
      const [key, request] = this.queued.entries().next().value!;
      const task = this.preview(key, request);
      this.warming.add(task);
      void task.catch(() => {
        // Speculative failures are silent. A real hover may retry.
      }).finally(() => {
        if (this.warming.delete(task)) this.drain();
      });
    }
  }

  // A previous successful result can be displayed while it is refreshed.
  // Nothing is persisted, and clear() invalidates both reads on account change.
  readyPreview(key: string): Song[] | undefined {
    return this.entries.get(key)?.slice(0, playlistPreviewSize) ?? this.previews.get(key)?.ready;
  }

  // Previews can reuse a full lookup. A full lookup must never join a preview.
  preview(key: string, request: () => Promise<Song[]>): Promise<Song[]> {
    this.queued.delete(key);
    const first = (songs: Song[]) => songs.slice(0, playlistPreviewSize);
    const full = this.entries.get(key);
    if (full) return Promise.resolve(first(full));
    const loading = this.pending.get(key);
    if (loading) return loading.then(first);
    const cached = this.previews.get(key);
    if (cached && cached.until > Date.now()) return cached.songs;
    this.previews.delete(key);
    if (this.previews.size >= 40) this.previews.delete(this.previews.keys().next().value!);
    const songs = Promise.resolve().then(request).then(first).then(rows => {
      entry.ready = rows;
      entry.until = Date.now() + 120_000;
      return rows;
    }).catch(error => {
      if (this.previews.get(key) === entry) {
        if (entry.ready) entry.until = 0;
        else this.previews.delete(key);
      }
      throw error;
    });
    const entry: Preview = { until: Infinity, songs, ready: cached?.ready };
    this.previews.set(key, entry);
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

  invalidate(key: string): void {
    this.queued.delete(key);
    this.pending.delete(key);
    this.previews.delete(key);
    this.remove(key);
  }

  clear(): void {
    this.stopWarming();
    this.warming.clear();
    this.entries.clear();
    this.pending.clear();
    this.previews.clear();
    this.count = 0;
  }
}

export const trackCache = new PlaylistCache();
