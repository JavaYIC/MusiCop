import type { LibraryEntry, MusicApi, Playlist, Song, UserLibrary } from '../shared/contracts.js';

export function songKey(song: Song): string {
  return song.source + ':' + song.id;
}

export class Library {
  private pending = Promise.resolve();
  value: UserLibrary = { liked: [], recent: [], lists: [], pinned: [], searchHistory: [] };

  constructor(
    private readonly api: MusicApi,
    private readonly changed: () => void,
    private readonly saveFailed: () => void,
  ) {}

  liked(song: Song): boolean {
    return this.value.liked.some(entry => songKey(entry.song) === songKey(song));
  }

  toggleLiked(song: Song): boolean {
    const key = songKey(song);
    const liked = !this.liked(song);
    const entries = liked ? [this.entry(song), ...this.value.liked]
      : this.value.liked.filter(entry => songKey(entry.song) !== key);
    this.save({ liked: entries });
    return liked;
  }

  play(song: Song): void {
    const key = songKey(song);
    const entries = this.value.recent.filter(entry => songKey(entry.song) !== key);
    this.save({ recent: [this.entry(song), ...entries].slice(0, 100) });
  }

  rememberSearch(query: string): void {
    const history = this.value.searchHistory.filter(entry => entry !== query);
    this.save({ searchHistory: [query, ...history].slice(0, 12) });
  }

  create(name: string, song?: Song): string {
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

  add(id: string, song: Song): boolean {
    const list = this.playlist(id);
    if (!list || list.entries.some(entry => songKey(entry.song) === songKey(song))) return false;
    this.save({ lists: this.value.lists.map(item =>
      item.id === id ? { ...item, entries: [...item.entries, this.entry(song)] } : item) });
    return true;
  }

  move(kind: 'lists' | 'pinned', id: string, before: string): void {
    const entries = [...this.value[kind]];
    const item = entries.find(entry => entry.id === id);
    if (!item || id === before) return;
    const items = entries.filter(entry => entry.id !== id);
    const index = items.findIndex(entry => entry.id === before);
    if (index < 0) return;
    items.splice(index, 0, item);
    if (kind === 'lists') this.save({ lists: items as UserLibrary['lists'] });
    else this.save({ pinned: items as UserLibrary['pinned'] });
  }

  togglePin(playlist: Playlist): boolean {
    const existing = this.value.pinned.some(item => item.id === playlist.id);
    this.save({ pinned: existing ? this.value.pinned.filter(item => item.id !== playlist.id)
      : [...this.value.pinned, playlist] });
    return !existing;
  }

  private entry(song: Song): LibraryEntry { return { song, addedAt: Date.now() }; }

  private save(patch: Partial<UserLibrary>): void {
    this.value = { ...this.value, ...patch };
    const snapshot = this.value;
    this.changed();
    this.pending = this.pending.then(() => this.api.saveLibrary(snapshot)).catch(this.saveFailed);
  }
}
