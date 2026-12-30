import type { FavoriteMode, Song, UiState } from '../shared/contracts.js';
import { cloudSongId, favoriteMode, favoritePageSize, favoritePreferences, mergedFavorites,
  parseFavoriteIds, type FavoriteApi, type FavoritePreferences } from '../shared/favorites.js';
import { FavoriteIndex, favoriteFilters, type FavoriteCounts, type FavoriteFilter, type FavoriteRow } from './favorite-index.js';
import { FavoriteSync, type SyncState } from './favorite-sync.js';
import type { SyncPlan } from './favorite-sync-plan.js';
import { songKey, type Library } from './library.js';

export type HeartState = 'empty' | 'saved' | 'partial' | 'unknown' | 'busy' | 'unsupported';
export type HeartLookup = (song: Song) => HeartState;
export type FavoriteAction = 'addBoth' | 'addCloud' | 'addLocal' | 'removeBoth' | 'removeCloud' | 'removeLocal';
type Notice = 'saved' | 'saveFailed' | 'localFailed' | 'cloudFailed' | 'localKept' | 'unsupported' |
  'addedBoth' | 'addedCloud' | 'removedCloud' | 'removedBoth' | 'localAdded' | 'localRemoved' | 'refreshed' | 'unconfirmed';
type ReadState = 'off' | 'loading' | 'ready' | 'failed';
export interface FavoriteView {
  mode: FavoriteMode;
  merged: boolean;
  filter: FavoriteFilter;
  counts: FavoriteCounts;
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
  sync?: SyncState;
  readOnly: boolean;
  manager?: { song: Song; actions: FavoriteAction[] };
}

// Only membership is needed to draw hearts. Track details stay in memory, scoped to
// this login, and are requested a page at a time when the collection is opened.
export class Favorites {
  private preferences: FavoritePreferences;
  private filter: FavoriteFilter = 'all';
  private cachedIndex?: FavoriteIndex;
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
  private readonly sync: FavoriteSync;
  private readonly readOnly: boolean;

  constructor(
    private readonly api: FavoriteApi,
    initial: FavoritePreferences & Pick<UiState, 'newProfile' | 'storageStatus'>,
    private readonly library: Library,
    private readonly flush: () => Promise<boolean>,
    private readonly changed: () => void,
    private readonly notice: (key: Notice) => void,
  ) {
    this.preferences = favoritePreferences(initial);
    this.first = !!initial.newProfile;
    this.readOnly = initial.storageStatus === 'unavailable';
    this.sync = new FavoriteSync({
      api, library, flush, changed,
      publish: snapshot => {
        this.page = 'off';
        if (!snapshot) {
          this.read = 'failed';
          return;
        }
        this.ids = snapshot.remote;
        this.tracks = new Map();
        this.missing.clear();
        for (const id of this.ids) {
          const song = snapshot.tracks.get(id);
          if (song) this.tracks.set(id, song);
          else if (snapshot.unavailable.has(id)) this.missing.add(id);
        }
        this.updatedAt = Date.now();
        this.read = 'ready';
      },
    });
  }

  async previewSync(): Promise<void> {
    if (!this.owner || this.mode !== 'both' || this.readOnly || this.manager || this.saving ||
        this.pending.size || this.read === 'loading' || (this.sync.state && this.sync.state.phase !== 'result')) return;
    this.generation++;
    this.page = 'off';
    await this.sync.preview(this.owner, this.tracks);
  }

  async applySync(plan: SyncPlan, selected: ReadonlySet<string>): Promise<void> {
    if (!this.owner || this.mode !== 'both' || this.readOnly) return;
    await this.sync.apply(plan, selected);
  }

  cancelSync(): void { this.sync.cancel(); }

  get mode(): FavoriteMode { return favoriteMode(this.preferences.favoriteModes, this.owner); }
  get merged(): boolean { return mergedFavorites(this.preferences, this.owner); }
  private get usesCloud(): boolean { return this.mode !== 'local' || this.merged; }
  private get known(): boolean { return this.read === 'ready' || this.updatedAt > 0; }
  private get needsDetails(): boolean { return this.filter === 'all' || this.filter === 'cloud'; }

  private get index(): FavoriteIndex {
    const rows = this.library.value.liked;
    if (this.cachedIndex?.entries !== rows || this.cachedIndex.ids !== this.ids) {
      this.cachedIndex = new FavoriteIndex(rows, this.ids);
    }
    return this.cachedIndex;
  }

  setFilter(filter: FavoriteFilter): void {
    if (!this.merged || !favoriteFilters.includes(filter) || this.filter === filter) return;
    if (!this.known && (filter === 'cloud' || filter === 'common')) return;
    this.filter = filter;
    this.changed();
  }

  fromAccount(song: Song): boolean {
    if (!this.usesCloud) return false;
    const id = cloudSongId(song);
    return !!id && this.ids.has(id) && (!this.merged || !this.index.hasLocal(id));
  }

  get view(): FavoriteView {
    const counts = this.index.counts(this.known);
    const details = this.needsDetails;
    return {
      merged: this.merged, filter: this.filter, counts,
      mode: this.mode, ready: this.ready, saving: this.saving, busy: this.saving || this.pending.size > 0 || !!this.sync.state,
      sync: this.sync.state, readOnly: this.readOnly,
      first: this.first, owner: this.owner, accountUnknown: this.accountUnknown,
      read: this.read, page: details ? this.page : 'off',
      missing: !details ? 0 : this.merged
        ? [...this.missing].filter(id => !this.index.hasLocal(id)).length : this.missing.size,
      localCount: this.library.value.liked.length, manager: this.manager, cloudCount: counts.cloud,
    };
  }

  connect(owner: string | null, interactive = false, unavailable = false): void {
    // A network failure while restoring a previous cloud account is not an explicit logout.
    const modes = this.preferences.favoriteModes;
    const unknown = !owner && unavailable && Object.values(modes ?? {}).some(mode => mode !== 'local');
    if (this.ready && owner === this.owner && unknown === this.accountUnknown) return;
    this.accountUnknown = unknown;
    this.ready = true;
    this.owner = owner;
    if (owner) this.first = !modes?.[owner] && (this.first || interactive);
    else if (interactive) this.first = false;
    this.resetCloud();
  }

  private resetCloud(): void {
    this.generation++;
    this.sync.invalidate();
    this.filter = 'all';
    this.cachedIndex = undefined;
    this.saving = false;
    this.pending = new Set();
    this.manager = undefined;
    this.ids = new Set();
    this.tracks.clear();
    this.missing.clear();
    this.updatedAt = 0;
    this.page = this.read = 'off';
    if (!this.usesCloud) this.changed();
    else void this.refresh();
  }

  async choose(mode: FavoriteMode, merge = false): Promise<boolean> {
    if (!this.ready || this.view.busy || ((mode !== 'local' || merge) && !this.owner)) return false;
    const owner = this.owner;
    const revision = this.generation;
    this.saving = true;
    this.changed();
    try {
      await this.api.saveFavoriteMode(owner, mode, merge);
      this.preferences = favoritePreferences(this.preferences, { owner, mode, merge });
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
    if (!owner || !this.usesCloud || this.view.busy || this.manager || this.read === 'loading' ||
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

  private outstanding(limit: number): string[] {
    const batch: string[] = [];
    const index = this.merged ? this.index : undefined;
    for (const id of this.ids) {
      if (!index?.hasLocal(id) && !this.tracks.has(id) && !this.missing.has(id)) batch.push(id);
      if (batch.length === limit) break;
    }
    return batch;
  }

  get more(): boolean {
    return this.needsDetails && this.read === 'ready' && this.outstanding(1).length > 0;
  }

  // A collection action must not silently play just the first cloud page.
  async completeList(current: () => boolean): Promise<boolean> {
    const generation = this.generation;
    const filter = this.filter;
    while (this.more && current() && generation === this.generation && this.filter === filter) {
      if (this.page === 'loading' || this.sync.state) return false;
      const first = this.outstanding(1)[0];
      await this.loadPage();
      if (this.page === 'failed' || this.outstanding(1)[0] === first) return false;
    }
    return current() && generation === this.generation && this.filter === filter && !this.more;
  }

  async loadPage(first = false): Promise<void> {
    if (!this.owner || this.sync.state || !this.needsDetails || this.read !== 'ready' || this.page === 'loading' ||
        (first && this.page !== 'off')) return;
    const ids = this.outstanding(favoritePageSize);
    if (!ids.length) return;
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

  entries(): FavoriteRow[] {
    if (this.merged) return this.index.rows(this.filter, this.tracks, this.known);
    if (this.mode === 'local') return this.library.value.liked;
    const rows: FavoriteRow[] = [];
    for (const id of this.ids) {
      const song = this.tracks.get(id);
      if (song) rows.push({ song, addedAt: 0 });
    }
    return rows;
  }

  hearts(local: ReadonlySet<string> = new Set(this.library.value.liked.map(row => songKey(row.song)))): HeartLookup {
    const mode = this.mode;
    return song => {
      const key = songKey(song);
      if (!this.ready || this.pending.has(key) || this.saving || this.sync.state) return 'busy';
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
    if (!this.ready || this.saving || this.sync.state || this.pending.has(songKey(song)) || this.manager) return;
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
    // A shared row may only have local metadata. Keep it visible if the user
    // removes just the local copy, without waiting for another network call.
    const id = cloudSongId(song);
    if (!liked && this.merged && id && this.ids.has(id) && !this.tracks.has(id)) {
      this.tracks.set(id, song);
      this.missing.delete(id);
    }
    const sharedOwner = this.mode === 'both' && this.read === 'ready' && id && this.ids.has(id) ? this.owner ?? undefined : undefined;
    if (this.library.toggleLiked(song, sharedOwner) !== liked) return false;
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
          if (this.merged) this.notice(add ? 'localAdded' : 'localRemoved');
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
        this.ids = new Set(this.ids);
        this.ids.delete(id);
        this.tracks.delete(id);
        if (action === 'removeBoth') {
          const saved = await this.local(song, false);
          if (revision !== this.generation) return;
          if (!saved) return this.notice('localFailed');
        }
      }
      // Remember successful dual saves as well as explicit separations. A later
      // removal in the official client must not be mistaken for a new local song.
      if (this.mode === 'both' && (add || action === 'removeCloud') &&
          this.library.liked(song) && this.library.rememberShared(owner, id)) {
        const saved = await this.flush();
        if (revision !== this.generation) return;
        if (!saved) return this.notice('localFailed');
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
