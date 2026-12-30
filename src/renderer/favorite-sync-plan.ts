import type { LibraryEntry, Song } from '../shared/contracts.js';
import { cloudSongId } from '../shared/favorites.js';
import { libraryLimits } from '../shared/ui-state.js';
import { songKey } from './library.js';

export const syncGroups = ['local', 'cloud', 'conflict', 'skipped'] as const;
export type SyncGroup = typeof syncGroups[number];
export interface SyncCandidate {
  id: string;
  song: Song;
  to: 'local' | 'cloud';
  reason?: 'separated' | 'edition';
  counterpart?: Song;
}
export interface SyncSkip {
  id: string;
  song?: Song;
  reason: 'unsupported' | 'missing';
  to?: never;
}
export interface SyncPlan {
  local: SyncCandidate[];
  cloud: SyncCandidate[];
  conflict: SyncCandidate[];
  skipped: SyncSkip[];
  shared: number;
  capacity: number;
  guarded: ReadonlySet<string>;
  hasHistory: boolean;
  historyChanged: boolean;
}

function editionKey(song: Song): string | undefined {
  const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
  const title = normalize(song.title);
  const artist = normalize(song.artist);
  return title && artist ? JSON.stringify([title, artist]) : undefined;
}

// A text match is evidence for a question, never evidence for merging recordings.
function byEdition(songs: Iterable<Song>): Map<string, Song> {
  const result = new Map<string, Song>();
  for (const song of songs) {
    const key = editionKey(song);
    if (key && !result.has(key)) result.set(key, song);
  }
  return result;
}

export function planFavoriteSync(
  entries: readonly LibraryEntry[], ids: ReadonlySet<string>, details: ReadonlyMap<string, Song>,
  previous: readonly string[] = [],
): SyncPlan {
  const local = new Map<string, Song>();
  const cloud = new Map<string, Song>();
  const guarded = new Set<string>();
  const plan: SyncPlan = {
    local: [], cloud: [], conflict: [], skipped: [], shared: 0,
    capacity: Math.max(0, libraryLimits.tracks - entries.length), guarded, hasHistory: previous.length > 0,
    historyChanged: false,
  };
  for (const { song } of entries) {
    const id = cloudSongId(song);
    if (!id) plan.skipped.push({ id: songKey(song), song, reason: 'unsupported' });
    else if (!local.has(id)) local.set(id, song);
  }
  for (const id of ids) {
    const common = local.get(id);
    if (common) {
      guarded.add(id);
      plan.shared++;
      cloud.set(id, common);
      continue;
    }
    const song = details.get(id);
    if (!song || cloudSongId(song) !== id || !song.title.trim()) {
      plan.skipped.push({ id, reason: 'missing' });
    } else cloud.set(id, song);
  }
  // Keep a previously shared ID guarded for as long as either copy survives.
  // A skipped conflict must not turn into a default addition next time.
  for (const id of previous) if (ids.has(id) || local.has(id)) guarded.add(id);
  plan.historyChanged = guarded.size !== previous.length || previous.some(id => !guarded.has(id));
  const classify = (song: Song, to: SyncCandidate['to'], other: Map<string, Song>) => {
    const id = song.id;
    const counterpart = other.get(editionKey(song) ?? '');
    if (guarded.has(id)) plan.conflict.push({ id, song, to, reason: 'separated' });
    else if (counterpart) plan.conflict.push({ id, song, to, reason: 'edition', counterpart });
    else plan[to].push({ id, song, to });
  };
  const remoteVersions = byEdition(cloud.values());
  const localVersions = byEdition(entries.map(row => row.song));
  for (const [id, song] of cloud) if (!local.has(id)) classify(song, 'local', localVersions);
  for (const [id, song] of local) if (!ids.has(id)) classify(song, 'cloud', remoteVersions);
  return plan;
}

export function defaultSelection(plan: SyncPlan): Set<string> {
  // An over-capacity import needs an explicit subset, never a silent truncation.
  const selected = new Set(plan.cloud.map(row => row.id));
  if (plan.local.length <= plan.capacity) for (const row of plan.local) selected.add(row.id);
  return selected;
}

export function selectedChanges(plan: SyncPlan, selected: ReadonlySet<string>) {
  const local: Song[] = [];
  const cloud: Song[] = [];
  for (const group of [plan.local, plan.cloud, plan.conflict]) {
    for (const row of group) if (selected.has(row.id)) (row.to === 'local' ? local : cloud).push(row.song);
  }
  return { local, cloud, valid: local.length + cloud.length === selected.size && local.length <= plan.capacity };
}
