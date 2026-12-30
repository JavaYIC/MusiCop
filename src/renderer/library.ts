import type { LibraryEntry, PlaybackMode, PlaybackSelection, Playlist, Song, UserLibrary } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';
import { cloudSongId, isFavoriteId } from '../shared/favorites.js';

export function songKey(song: Song): string {
  return song.source + ':' + song.id;
}

export class Library {
  constructor(
    public value: UserLibrary,
    private readonly persist: (snapshot: UserLibrary) => void,
    private readonly changed: () => void,
    private readonly atLimit: () => void,
  ) {}

  liked(song: Song): boolean {
    return this.value.liked.some(entry => songKey(entry.song) === songKey(song));
  }

  toggleDislike(song: Song): boolean | undefined {
    const id = cloudSongId(song);
    if (!id) return;
    const hidden = new Set(this.value.hiddenRecommendations);
    const hide = !hidden.delete(id);
    if (hide && hidden.size >= libraryLimits.tracks) { this.atLimit(); return; }
    if (hide) hidden.add(id);
    this.save({ hiddenRecommendations: [...hidden] });
    return hide;
  }

  toggleLiked(song: Song, sharedOwner?: string): boolean {
    const key = songKey(song);
    const liked = !this.liked(song);
    if (liked && this.value.liked.length >= libraryLimits.tracks) { this.atLimit(); return false; }
    const entries = liked ? [this.entry(song), ...this.value.liked]
      : this.value.liked.filter(entry => songKey(entry.song) !== key);
    const id = cloudSongId(song);
    const guard = sharedOwner && id ? this.guardShared(sharedOwner, id) : undefined;
    this.save({ liked: entries, ...guard });
    return liked;
  }

  private guardShared(owner: string, id: string): Partial<UserLibrary> | undefined {
    if (!isFavoriteId(owner) || !isFavoriteId(id)) return;
    const previous = this.value.favoriteSync?.[owner] ?? [];
    if (previous.includes(id)) return;
    return { favoriteSync: { ...this.value.favoriteSync, [owner]: [...previous, id] } };
  }

  rememberShared(owner: string, id: string): boolean {
    const patch = this.guardShared(owner, id);
    if (!patch) return false;
    this.value = { ...this.value, ...patch };
    this.persist(this.value);
    return true;
  }

  // One snapshot for the complete import. Reject the whole batch before changing
  // anything if the caller supplied a stale selection or ran out of space.
  applyFavoriteSync(owner: string, additions: readonly Song[], guarded: ReadonlySet<string>): void {
    if (!isFavoriteId(owner) || this.value.liked.length + additions.length > libraryLimits.tracks ||
        ![...guarded].every(isFavoriteId)) throw new Error('Invalid favorite batch');
    const existing = new Set(this.value.liked.map(row => songKey(row.song)));
    const addedAt = Date.now();
    const entries = additions.map(song => {
      const key = songKey(song);
      if (!cloudSongId(song) || !song.title.trim() || existing.has(key)) throw new Error('Invalid favorite addition');
      existing.add(key);
      return { song, addedAt };
    });
    const previous = this.value.favoriteSync?.[owner] ?? [];
    if (!entries.length && previous.length === guarded.size && previous.every(id => guarded.has(id))) return;
    const favoriteSync = { ...this.value.favoriteSync };
    if (guarded.size) favoriteSync[owner] = [...guarded];
    else delete favoriteSync[owner];
    this.save({
      ...(entries.length && { liked: [...entries, ...this.value.liked] }),
      favoriteSync: Object.keys(favoriteSync).length ? favoriteSync : undefined,
    });
  }

  play(song: Song): void {
    const key = songKey(song);
    const entries = this.value.recent.filter(entry => songKey(entry.song) !== key);
    this.save({ recent: [this.entry(song), ...entries].slice(0, libraryLimits.recent) });
  }

  rememberMode(playbackMode: PlaybackMode): void {
    if (this.value.playbackMode === playbackMode) return;
    // Mode changes must not overwrite a queue awaiting account restoration.
    this.value = { ...this.value, playbackMode };
    this.persist(this.value);
  }

  rememberSelection(selection: PlaybackSelection): void {
    const previous = this.value.lastSelection;
    if (previous?.song === selection.song && previous.fromAccount === selection.fromAccount &&
        previous.personalFM === selection.personalFM && previous.playNext === selection.playNext &&
        previous.positionMs === selection.positionMs && previous.index === selection.index &&
        previous.queue?.length === selection.queue?.length &&
        previous.queue?.every((item, index) => item === selection.queue?.[index])) return;
    // No history entry or list redraw until the audio actually starts.
    this.value = { ...this.value, lastSelection: selection };
    this.persist(this.value);
  }

  rememberSearch(query: string): void {
    if (this.value.searchHistory[0] === query) return;
    const normalized = query.toLowerCase();
    const history = this.value.searchHistory.filter(entry => entry.toLowerCase() !== normalized);
    this.save({ searchHistory: [query, ...history].slice(0, libraryLimits.history) });
  }

  clearSearches(): void { this.save({ searchHistory: [] }); }

  private additions(songs: readonly Song[], entries: readonly LibraryEntry[] = []): LibraryEntry[] | undefined {
    const seen = new Set(entries.map(entry => songKey(entry.song)));
    const next: LibraryEntry[] = [];
    for (const song of songs) {
      const key = songKey(song);
      if (seen.has(key)) continue;
      if (entries.length + next.length >= libraryLimits.tracks) { this.atLimit(); return; }
      next.push(this.entry(song));
      seen.add(key);
    }
    return next;
  }

  create(name: string, song?: Song | Song[]): string | undefined {
    if (this.value.lists.length >= libraryLimits.lists) { this.atLimit(); return; }
    const entries = this.additions(Array.isArray(song) ? song : song ? [song] : []);
    if (!entries) return;
    const id = crypto.randomUUID();
    this.save({ lists: [...this.value.lists, { id, name, entries }] });
    return id;
  }

  playlist(id: string) { return this.value.lists.find(list => list.id === id); }

  rename(id: string, name: string): void {
    this.save({ lists: this.value.lists.map(list => list.id === id ? { ...list, name } : list) });
  }

  remove(id: string): void {
    this.save({ lists: this.value.lists.filter(list => list.id !== id) });
  }

  add(id: string, song: Song): boolean | undefined {
    const count = this.addMany(id, [song]);
    return count === undefined ? undefined : count > 0;
  }

  addMany(id: string, songs: readonly Song[]): number | undefined {
    const list = this.playlist(id);
    if (!list) return 0;
    const extra = this.additions(songs, list.entries);
    if (!extra?.length) return extra?.length;
    this.save({ lists: this.value.lists.map(item =>
      item.id === id ? { ...item, entries: [...item.entries, ...extra] } : item) });
    return extra.length;
  }

  removeTrack(id: string, song: Song): void {
    const list = this.playlist(id);
    if (!list) return;
    const key = songKey(song);
    const entries = list.entries.filter(entry => songKey(entry.song) !== key);
    if (entries.length !== list.entries.length) {
      this.save({ lists: this.value.lists.map(item => item === list ? { ...list, entries } : item) });
    }
  }

  move(kind: 'lists' | 'pinned', id: string, before: string): void {
    const entries = [...this.value[kind]];
    const item = entries.find(entry => entry.id === id);
    if (!item || id === before) return;
    const items = entries.filter(entry => entry.id !== id);
    const index = before ? items.findIndex(entry => entry.id === before) : items.length;
    if (index < 0) return;
    items.splice(index, 0, item);
    if (kind === 'lists') this.save({ lists: items as UserLibrary['lists'] });
    else this.save({ pinned: items as UserLibrary['pinned'] });
  }

  togglePin(playlist: Playlist): boolean | undefined {
    const existing = this.value.pinned.some(item => item.id === playlist.id);
    if (!existing && this.value.pinned.length >= libraryLimits.lists) { this.atLimit(); return; }
    this.save({ pinned: existing ? this.value.pinned.filter(item => item.id !== playlist.id)
      : [...this.value.pinned, playlist] });
    return !existing;
  }

  private entry(song: Song): LibraryEntry { return { song, addedAt: Date.now() }; }

  private save(patch: Partial<UserLibrary>): void {
    this.value = { ...this.value, ...patch };
    this.persist(this.value);
    this.changed();
  }
}
