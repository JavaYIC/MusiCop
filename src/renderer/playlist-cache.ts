import type { Song } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';

/** Bound memory by track count as well as by playlist count. Only the route
 * that is still on screen can commit a response. Clearing also drops pending
 * lookups, so another account never joins an earlier account's request. */
export class PlaylistCache {
  private readonly entries = new Map<string, Song[]>();
  private readonly pending = new Map<string, Promise<Song[]>>();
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

  set(key: string, songs: Song[]): void {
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
    this.count = 0;
  }
}
