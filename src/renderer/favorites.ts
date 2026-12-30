import type { FavoriteMode, LibraryEntry, Song, UiState } from '../shared/contracts.js';
import { changeFavoriteMode, cloudSongId, favoriteMode, favoritePageSize, parseFavoriteIds,
  type FavoriteApi } from '../shared/favorites.js';
import { songKey, type Library } from './library.js';

export type HeartState = 'empty' | 'saved' | 'partial' | 'unknown' | 'busy' | 'unsupported';
export type HeartLookup = (song: Song) => HeartState;
export type FavoriteAction = 'addBoth' | 'addCloud' | 'addLocal' | 'removeBoth' | 'removeCloud' | 'removeLocal';
type Notice = 'saved' | 'saveFailed' | 'localFailed' | 'cloudFailed' | 'localKept' | 'unsupported' |
  'addedBoth' | 'addedCloud' | 'removedCloud' | 'removedBoth' | 'localAdded' | 'localRemoved' | 'refreshed' | 'unconfirmed';
type ReadState = 'off' | 'loading' | 'ready' | 'failed';
export interface FavoriteView {
  mode: FavoriteMode;
  ready: boolean;
  saving: boolean;
  busy: boolean;
  first: boolean;
  accountUnknown: boolean;
  owner: string | null;
  read: ReadState;
  page: ReadState;
  missing: number;
  localCount: number;
  cloudCount?: number;
  manager?: { song: Song; actions: FavoriteAction[] };
}

// Only membership is needed to draw hearts. Track details stay in memory, scoped to
// this login, and are requested a page at a time when the collection is opened.
export class Favorites {
  private modes: UiState['favoriteModes'];
  private owner: string | null = null;
  private ready = false;
  private accountUnknown = false;
  private first: boolean;
  private saving = false;
  private generation = 0;
  private read: ReadState = 'off';
  private page: ReadState = 'off';
  private updatedAt = 0;
  private ids = new Set<string>();
  private tracks = new Map<string, Song>();
  private missing = new Set<string>();
  private pending = new Set<string>();
  private manager?: FavoriteView['manager'];

  constructor(
    private readonly api: FavoriteApi,
    initial: Pick<UiState, 'favoriteModes' | 'newProfile'>,
    private readonly library: Library,
    private readonly flush: () => Promise<boolean>,
    private readonly changed: () => void,
    private readonly notice: (key: Notice) => void,
  ) {
    this.modes = initial.favoriteModes;
    this.first = !!initial.newProfile;
  }

  get mode(): FavoriteMode { return favoriteMode(this.modes, this.owner); }

  get view(): FavoriteView {
    return {
      mode: this.mode, ready: this.ready, saving: this.saving, busy: this.saving || this.pending.size > 0,
      first: this.first, owner: this.owner, accountUnknown: this.accountUnknown,
      read: this.read, page: this.page, missing: this.missing.size,
      localCount: this.library.value.liked.length, manager: this.manager,
      cloudCount: this.read === 'ready' || this.updatedAt ? this.ids.size : undefined,
    };
  }

  connect(owner: string | null, interactive = false, unavailable = false): void {
    // A network failure while restoring a previous cloud account is not an explicit logout.
    const unknown = !owner && unavailable && Object.values(this.modes ?? {}).some(mode => mode !== 'local');
    if (this.ready && owner === this.owner && unknown === this.accountUnknown) return;
    this.accountUnknown = unknown;
    this.ready = true;
    this.owner = owner;
    if (owner) this.first = !this.modes?.[owner] && (this.first || interactive);
    else if (interactive) this.first = false;
    this.resetCloud();
  }

  private resetCloud(): void {
    this.generation++;
    this.saving = false;
    this.pending = new Set();
    this.manager = undefined;
    this.ids = new Set();
    this.tracks.clear();
    this.missing.clear();
    this.updatedAt = 0;
    this.page = this.read = 'off';
    if (this.mode === 'local') this.changed();
    else void this.refresh();
  }

  async choose(mode: FavoriteMode): Promise<boolean> {
    if (!this.ready || this.view.busy || (mode !== 'local' && !this.owner)) return false;
    const owner = this.owner;
    const revision = this.generation;
    this.saving = true;
    this.changed();
    try {
      await this.api.saveFavoriteMode(owner, mode);
      this.modes = changeFavoriteMode(this.modes, owner, mode);
    } catch {
      if (revision === this.generation) {
        this.saving = false;
        this.changed();
        this.notice('saveFailed');
      }
      return false;
    }
    if (revision !== this.generation) return false;
    this.first = false;
    this.accountUnknown = false;
    this.resetCloud();
    this.notice('saved');
    return true;
  }

  async refresh(onlyIfStale = false): Promise<boolean> {
    const owner = this.owner;
    if (!owner || this.mode === 'local' || this.view.busy || this.manager || this.read === 'loading' ||
        (onlyIfStale && (this.read !== 'ready' || Date.now() - this.updatedAt < 60_000))) return false;
    const revision = ++this.generation;
    this.read = 'loading';
    this.page = 'off';
    this.changed();
    try {
      const ids = new Set(parseFavoriteIds(await this.api.favoriteIds(owner)));
      if (revision !== this.generation) return false;
      this.ids = ids;
      for (const id of this.tracks.keys()) if (!ids.has(id)) this.tracks.delete(id);
      this.missing.clear();
      this.updatedAt = Date.now();
      this.read = 'ready';
    } catch {
      if (revision !== this.generation) return false;
      this.read = 'failed';
    }
    this.changed();
    return this.read === 'ready';
  }

  private outstanding(): string[] {
    const batch: string[] = [];
    for (const id of this.ids) {
      if (!this.tracks.has(id) && !this.missing.has(id)) batch.push(id);
      if (batch.length === favoritePageSize) break;
    }
    return batch;
  }

  get more(): boolean { return this.read === 'ready' && this.tracks.size + this.missing.size < this.ids.size; }

  async loadPage(first = false): Promise<void> {
    if (!this.owner || !this.more || this.page === 'loading' || (first && this.page !== 'off')) return;
    const ids = this.outstanding();
    const revision = this.generation;
    this.page = 'loading';
    this.changed();
    try {
      const tracks = await this.api.favoriteSongs(this.owner, ids);
      if (revision !== this.generation) return;
      const returned = new Map(tracks.filter(cloudSongId).map(song => [song.id, song]));
      for (const id of ids) {
        if (!this.ids.has(id) || this.tracks.has(id)) continue;
        const track = returned.get(id);
        if (track) this.tracks.set(id, track);
        else this.missing.add(id);
      }
      this.page = 'ready';
    } catch {
      if (revision !== this.generation) return;
      this.page = 'failed';
    }
    this.changed();
  }

  entries(): LibraryEntry[] {
    if (this.mode === 'local') return this.library.value.liked;
    const rows = this.mode === 'both' ? [...this.library.value.liked] : [];
    const existing = new Set(rows.map(row => cloudSongId(row.song)));
    for (const id of this.ids) {
      const song = this.tracks.get(id);
      if (song && !existing.has(id)) rows.push({ song, addedAt: 0 });
    }
    return rows;
  }

  hearts(local: ReadonlySet<string> = new Set(this.library.value.liked.map(row => songKey(row.song)))): HeartLookup {
    const mode = this.mode;
    return song => {
      const key = songKey(song);
      if (!this.ready || this.pending.has(key) || this.saving) return 'busy';
      if (this.accountUnknown) return 'unknown';
      const id = cloudSongId(song);
      const here = local.has(key);
      if (mode === 'local' || (!id && mode === 'both')) return here ? 'saved' : 'empty';
      if (!id) return 'unsupported';
      if (this.read !== 'ready') return this.read === 'loading' ? 'busy' : 'unknown';
      const there = this.ids.has(id);
      if (mode === 'both' && here !== there) return 'partial';
      return there ? 'saved' : 'empty';
    };
  }

  closeManager(): void {
    if (!this.manager) return;
    this.manager = undefined;
    this.changed();
  }

  async select(action: FavoriteAction): Promise<void> {
    const selection = this.manager;
    if (!selection?.actions.includes(action)) return;
    this.manager = undefined;
    await this.apply(selection.song, action);
  }

  async toggle(song: Song): Promise<void> {
    if (!this.ready || this.saving || this.pending.has(songKey(song)) || this.manager) return;
    if (this.accountUnknown) return this.notice('unconfirmed');
    const here = this.library.liked(song);
    const id = cloudSongId(song);
    if (this.mode === 'local') return this.apply(song, here ? 'removeLocal' : 'addLocal');
    if (!id) {
      if (this.mode === 'cloud') return this.notice('unsupported');
      this.manager = { song, actions: [here ? 'removeLocal' : 'addLocal'] };
    } else if (this.read !== 'ready') {
      if (this.read === 'loading') return;
      if (this.mode === 'both' && !here) this.manager = { song, actions: ['addLocal'] };
      else {
        // A retry refreshes membership only. Never replay an uncertain write.
        this.notice(await this.refresh() ? 'refreshed' : 'unconfirmed');
        return;
      }
    } else {
      const there = this.ids.has(id);
      if (this.mode === 'cloud') return this.apply(song, there ? 'removeCloud' : 'addCloud');
      if (!here && !there) return this.apply(song, 'addBoth');
      this.manager = {
        song, actions: here && there ? ['removeLocal', 'removeCloud', 'removeBoth']
          : here ? ['addCloud', 'removeLocal'] : ['addLocal', 'removeCloud'],
      };
    }
    this.changed();
  }

  private async local(song: Song, liked: boolean): Promise<boolean> {
    if (this.library.liked(song) === liked) return true;
    if (this.library.toggleLiked(song) !== liked) return false;
    return this.flush();
  }

  private async apply(song: Song, action: FavoriteAction): Promise<void> {
    const key = songKey(song);
    const owner = this.owner;
    const id = cloudSongId(song);
    const cloud = action !== 'addLocal' && action !== 'removeLocal';
    const add = action === 'addCloud' || action === 'addLocal' || action === 'addBoth';
    if (this.pending.has(key) || (cloud && (!owner || !id || this.read !== 'ready'))) {
      this.changed();
      return;
    }
    const revision = this.generation;
    this.pending.add(key);
    this.changed();
    try {
      // Persist the safety copy first. On removal, keep it until the server confirms.
      if (action === 'addBoth' || action === 'addLocal' || action === 'removeLocal') {
        const saved = await this.local(song, add);
        if (revision !== this.generation) return;
        if (!saved) return this.notice('localFailed');
        if (!cloud) {
          if (this.mode === 'both') this.notice(add ? 'localAdded' : 'localRemoved');
          return;
        }
      }
      if (!id || !owner) return;
      try {
        await this.api.setFavorite(owner, id, add);
      } catch {
        if (revision !== this.generation) return;
        this.read = 'failed';
        this.notice(this.mode === 'both' && this.library.liked(song) ? 'localKept' : 'cloudFailed');
        return;
      }
      if (revision !== this.generation) return;
      this.missing.delete(id);
      if (add) {
        this.ids = new Set([id, ...this.ids]);
        this.tracks.set(id, song);
      } else {
        this.ids.delete(id);
        this.tracks.delete(id);
        if (action === 'removeBoth') {
          const saved = await this.local(song, false);
          if (revision !== this.generation) return;
          if (!saved) return this.notice('localFailed');
        }
      }
      this.notice(action === 'addBoth' ? 'addedBoth' : action === 'removeBoth' ? 'removedBoth'
        : add ? 'addedCloud' : 'removedCloud');
    } finally {
      if (revision === this.generation) {
        this.pending.delete(key);
        this.changed();
      }
    }
  }
}
