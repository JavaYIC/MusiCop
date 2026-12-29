import type { LibraryEntry, PlaybackMode, PlaybackSelection, Playlist, Song, UserLibrary } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';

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

  toggleLiked(song: Song): boolean {
    const key = songKey(song);
    const liked = !this.liked(song);
    if (liked && this.value.liked.length >= libraryLimits.tracks) { this.atLimit(); return false; }
    const entries = liked ? [this.entry(song), ...this.value.liked]
      : this.value.liked.filter(entry => songKey(entry.song) !== key);
    this.save({ liked: entries });
    return liked;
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
        previous.personalFM === selection.personalFM &&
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

  create(name: string, song?: Song): string | undefined {
    if (this.value.lists.length >= libraryLimits.lists) { this.atLimit(); return; }
    const id = crypto.randomUUID();
    this.save({ lists: [...this.value.lists, { id, name, entries: song ? [this.entry(song)] : [] }] });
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
    const list = this.playlist(id);
    if (!list || list.entries.some(entry => songKey(entry.song) === songKey(song))) return false;
    if (list.entries.length >= libraryLimits.tracks) { this.atLimit(); return; }
    this.save({ lists: this.value.lists.map(item =>
      item.id === id ? { ...item, entries: [...item.entries, this.entry(song)] } : item) });
    return true;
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
