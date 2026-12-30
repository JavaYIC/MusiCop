import type { LibraryEntry, Song } from '../shared/contracts.js';
import { cloudSongId, favoritePageSize, parseFavoriteIds, type FavoriteApi } from '../shared/favorites.js';
import type { Library } from './library.js';
import { planFavoriteSync, selectedChanges, type SyncPlan } from './favorite-sync-plan.js';

export type SyncResult = 'done' | 'stopped' | 'changed' | 'readFailed' | 'localFailed' | 'writeFailed' | 'unconfirmed';
type SyncStep = 'checking' | 'saving' | 'uploading' | 'verifying';
export type SyncState =
  | { phase: 'reading'; count: number; total: number }
  | { phase: 'preview'; plan: SyncPlan }
  | { phase: 'applying'; step: SyncStep; count: number; total: number; stopping: boolean }
  | { phase: 'result'; reason: SyncResult; local: number; cloud: number; submitted: number; selected: number };

interface Snapshot {
  owner: string;
  local: LibraryEntry[];
  remote: Set<string>;
  tracks: Map<string, Song>;
  unavailable: Set<string>;
}
interface SyncHost {
  api: FavoriteApi;
  library: Library;
  flush(): Promise<boolean>;
  changed(): void;
  // Never advertise unverified remote writes as successful.
  publish(snapshot?: Snapshot): void;
}
const verifyEvery = 20;
const pacingMs = 400;

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

/** One user-initiated sync. No writes on preview, no background queue, and no unlikes. */
export class FavoriteSync {
  state?: SyncState;
  private snapshot?: Snapshot;
  private revision = 0;
  private stopping = false;

  constructor(private readonly host: SyncHost) {}

  private show(state?: SyncState): void {
    this.state = state;
    this.host.changed();
  }

  // A session change must invalidate callbacks as well as hide the old account's songs.
  invalidate(): void {
    this.revision++;
    this.snapshot = undefined;
    this.state = undefined;
    this.stopping = false;
  }

  cancel(): void {
    if (!this.state) return;
    if (this.state.phase === 'applying') {
      this.stopping = true;
      this.show({ ...this.state, stopping: true });
    } else {
      this.invalidate();
      this.host.changed();
    }
  }

  private async membership(owner: string): Promise<Set<string>> {
    return new Set(parseFavoriteIds(await this.host.api.favoriteIds(owner)));
  }

  async preview(owner: string, cached: ReadonlyMap<string, Song>): Promise<void> {
    if (this.state && this.state.phase !== 'result') return;
    this.invalidate();
    const revision = this.revision;
    const { library, api } = this.host;
    const local = library.value.liked;
    this.show({ phase: 'reading', count: 0, total: 0 });
    try {
      const remote = await this.membership(owner);
      if (revision !== this.revision) return;
      const known = new Set(local.map(row => cloudSongId(row.song)));
      const tracks = new Map<string, Song>();
      const missing: string[] = [];
      for (const id of remote) {
        if (known.has(id)) continue;
        const song = cached.get(id);
        if (song && cloudSongId(song) === id) tracks.set(id, song);
        else missing.push(id);
      }
      for (let offset = 0; offset < missing.length; offset += favoritePageSize) {
        this.show({ phase: 'reading', count: offset, total: missing.length });
        const batch = missing.slice(offset, offset + favoritePageSize);
        const requested = new Set(batch);
        const page = await api.favoriteSongs(owner, batch);
        if (revision !== this.revision) return;
        for (const song of page) {
          const id = cloudSongId(song);
          if (id && requested.has(id) && song.title.trim()) tracks.set(id, song);
        }
      }
      if (local !== library.value.liked) {
        this.show({ phase: 'result', reason: 'changed', local: 0, cloud: 0, submitted: 0, selected: 0 });
        return;
      }
      const plan = planFavoriteSync(local, remote, tracks, library.value.favoriteSync?.[owner]);
      const unavailable = new Set(plan.skipped.filter(row => row.reason === 'missing').map(row => row.id));
      this.snapshot = { owner, local, remote, tracks, unavailable };
      this.host.publish(this.snapshot);
      this.show({ phase: 'preview', plan });
    } catch {
      if (revision !== this.revision) return;
      this.host.publish();
      this.show({ phase: 'result', reason: 'readFailed', local: 0, cloud: 0, submitted: 0, selected: 0 });
    }
  }

  async apply(plan: SyncPlan, selection: ReadonlySet<string>): Promise<void> {
    const snapshot = this.snapshot;
    if (!snapshot || this.state?.phase !== 'preview' || this.state.plan !== plan) return;
    const changes = selectedChanges(plan, selection);
    if (!changes.valid) return;
    const revision = this.revision;
    const { api, library, flush } = this.host;
    const { owner, tracks } = snapshot;
    const guarded = new Set(plan.guarded);
    const uploads = changes.cloud;
    const selected = selection.size;
    let expected = snapshot.remote;
    let local = 0;
    let submitted = 0;
    let cloud = 0;
    const progress = (step: SyncStep) => this.show({
      phase: 'applying', step, count: submitted, total: uploads.length, stopping: this.stopping,
    });
    const finish = (reason: SyncResult) => {
      if (revision !== this.revision) return;
      this.snapshot = undefined;
      this.show({ phase: 'result', reason, local, cloud, submitted, selected });
    };
    const persist = async (additions: Song[]) => {
      library.applyFavoriteSync(owner, additions, guarded);
      snapshot.local = library.value.liked;
      return flush();
    };
    progress('checking');
    if (snapshot.local !== library.value.liked) return finish('changed');
    // Acknowledgement is bound to the exact preview. Do not silently recompute
    // the selection if the website or another client changed it meanwhile.
    try {
      if (!await flush()) return finish('localFailed');
    } catch { return finish('localFailed'); }
    if (revision !== this.revision) return;
    if (this.stopping) return finish('stopped');
    let current: Set<string>;
    try {
      current = await this.membership(owner);
    } catch {
      if (revision === this.revision) this.host.publish();
      return finish('readFailed');
    }
    if (revision !== this.revision) return;
    if (this.stopping) return finish('stopped');
    if (!sameIds(current, expected) || snapshot.local !== library.value.liked) {
      this.host.publish({ ...snapshot, remote: current });
      return finish('changed');
    }

    progress('saving');
    for (const song of changes.local) guarded.add(song.id);
    try {
      if (!await persist(changes.local)) return finish('localFailed');
    } catch { return finish('localFailed'); }
    if (revision !== this.revision) return;
    local = changes.local.length;

    // Keep requests sequential. Stop on the first write failure, cancellation
    // or unexpected membership change. Re-read once for the in-flight batch.
    while (submitted < uploads.length && !this.stopping) {
      const start = submitted;
      let rejected = false;
      while (submitted < uploads.length && submitted - start < verifyEvery && !this.stopping) {
        if (submitted) await new Promise(resolve => setTimeout(resolve, pacingMs));
        if (revision !== this.revision) return;
        if (this.stopping || snapshot.local !== library.value.liked) break;
        const song = uploads[submitted++];
        progress('uploading');
        try { await api.setFavorite(owner, song.id, true); }
        catch { rejected = true; }
        if (revision !== this.revision) return;
        if (rejected) break;
      }
      if (submitted === start) return finish(this.stopping ? 'stopped' : 'changed');
      progress('verifying');
      try {
        current = await this.membership(owner);
      } catch {
        if (revision === this.revision) this.host.publish();
        return finish('unconfirmed');
      }
      if (revision !== this.revision) return;
      const target = new Set(expected);
      for (const song of uploads.slice(start, submitted)) {
        target.add(song.id);
        if (current.has(song.id)) {
          cloud++;
          guarded.add(song.id);
          tracks.set(song.id, song);
        }
      }
      this.host.publish({ ...snapshot, remote: current });
      if (snapshot.local !== library.value.liked) return finish('changed');
      try {
        if (!await persist([])) return finish('localFailed');
      } catch { return finish('localFailed'); }
      if (revision !== this.revision) return;
      if (rejected) return finish('writeFailed');
      if (cloud !== submitted) return finish('unconfirmed');
      if (!sameIds(current, target)) return finish('changed');
      expected = current;
    }
    finish(this.stopping ? 'stopped' : 'done');
  }
}
