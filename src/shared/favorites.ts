import type { Account, FavoriteMode, MusicApi, Song, UiState } from './contracts.js';

export const favoritePageSize = 100;
export type FavoriteModes = NonNullable<UiState['favoriteModes']>;
export type FavoritePreferences = Pick<UiState, 'favoriteModes' | 'favoriteMerge'>;
export interface FavoriteChoice { owner: string | null; mode: FavoriteMode; merge: boolean }
export type FavoriteApi = Pick<MusicApi, 'favoriteIds' | 'favoriteSongs' | 'setFavorite' | 'saveFavoriteMode'>;

export function isFavoriteId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
}

export function cloudSongId(song: Song): string | undefined {
  return song.source === 'netease' && isFavoriteId(song.id) ? song.id : undefined;
}

// Old profiles need no migration. Discard invalid optional history in isolation:
// it must never turn a valid library into an unreadable profile.
export function favoriteSyncHistory(input: unknown): Record<string, string[]> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const history: Record<string, string[]> = {};
  for (const [owner, ids] of Object.entries(input)) {
    if (!isFavoriteId(owner) || !Array.isArray(ids)) continue;
    const valid = new Set(ids.filter(isFavoriteId));
    if (valid.size) history[owner] = [...valid];
  }
  return Object.keys(history).length ? history : undefined;
}

function validChoice(owner: unknown, mode: unknown, merge: unknown = false): mode is FavoriteMode {
  if (typeof merge !== 'boolean') return false;
  if (owner === null) return mode === 'local' && !merge;
  return isFavoriteId(owner) && (mode === 'local' || mode === 'cloud' || mode === 'both');
}

export function normalizeFavoriteModes(input: unknown): FavoriteModes | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const modes: FavoriteModes = {};
  for (const [key, mode] of Object.entries(input)) {
    if (validChoice(key === 'guest' ? null : key, mode)) modes[key] = mode;
  }
  if (Object.keys(modes).length) return modes;
}

export function changeFavoriteMode(modes: FavoriteModes | undefined, owner: string | null, mode: FavoriteMode): FavoriteModes {
  if (!validChoice(owner, mode)) throw new Error('Invalid favorite mode');
  return { ...modes, [owner ?? 'guest']: mode };
}

export function favoriteMode(modes: FavoriteModes | undefined, owner: string | null): FavoriteMode {
  return isFavoriteId(owner) ? modes?.[owner] ?? 'local' : 'local';
}

export function normalizeFavoriteMerge(input: unknown, modes?: FavoriteModes): string[] | undefined {
  if (!Array.isArray(input) || !modes) return;
  const accounts = new Set<string>();
  for (const id of input) {
    if (isFavoriteId(id) && (modes[id] === 'local' || modes[id] === 'cloud')) accounts.add(id);
  }
  if (accounts.size) return [...accounts];
}

export function mergedFavorites(prefs: FavoritePreferences, owner: string | null): boolean {
  return isFavoriteId(owner) && (prefs.favoriteModes?.[owner] === 'both' ||
    (!!prefs.favoriteModes?.[owner] && prefs.favoriteMerge?.includes(owner) === true));
}

// Compose both preferences against the last committed snapshot in a single operation.
export function favoritePreferences(current: FavoritePreferences, choice?: FavoriteChoice): FavoritePreferences {
  let { favoriteModes, favoriteMerge } = current;
  if (choice) {
    const { owner, mode, merge } = choice;
    if (!validChoice(owner, mode, merge)) throw new Error('Invalid favorite preference');
    favoriteModes = changeFavoriteMode(favoriteModes, owner, mode);
    favoriteMerge = favoriteMerge?.filter(id => id !== owner) ?? [];
    if (owner && merge && mode !== 'both') favoriteMerge.push(owner);
  }
  return { ...(favoriteModes && { favoriteModes }), ...(favoriteMerge?.length && { favoriteMerge }) };
}

// An incomplete or malformed response is an unknown state, never an empty library.
export function parseFavoriteIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('Missing favorite IDs');
  const result = new Set<string>();
  for (const entry of raw) {
    const id = Number.isSafeInteger(entry) ? String(entry) : entry;
    if (!isFavoriteId(id)) throw new Error('Invalid favorite ID');
    result.add(id);
  }
  return [...result];
}

export function orderedFavoriteSongs(ids: string[], songs: Song[]): Song[] {
  const byId = new Map(songs.filter(cloudSongId).map(song => [song.id, song]));
  return ids.flatMap(id => byId.get(id) ?? []);
}

type Provider = Pick<FavoriteApi, 'favoriteIds' | 'favoriteSongs' | 'setFavorite'> & {
  account(): Promise<Account | null>;
};
interface Preferences extends FavoritePreferences {
  saveFavoriteMode(owner: string | null, mode: FavoriteMode, merge: boolean): Promise<void> | void;
}

// No arbitrary user/library snapshots or network parameters cross this boundary.
export function favoriteApi(provider: Provider, preferences: Preferences): FavoriteApi {
  let saving = false;
  const pending = new Set<string>();
  const checkOwner = async (owner: string) => {
    if (!isFavoriteId(owner) || (await provider.account())?.id !== owner) throw new Error('Account changed');
  };
  const checkAccess = (owner: string, operation: 'read' | 'write') => {
    const local = favoriteMode(preferences.favoriteModes, owner) === 'local';
    if (saving || (local && (operation === 'write' || !mergedFavorites(preferences, owner)))) {
      throw new Error('Cloud favorites disabled');
    }
  };
  return {
    async saveFavoriteMode(owner, mode, merge = false) {
      if (saving || pending.size || !validChoice(owner, mode, merge)) throw new Error('Cannot save favorite mode');
      saving = true;
      try {
        if (owner !== null) await checkOwner(owner);
        await preferences.saveFavoriteMode(owner, mode, merge);
      } finally { saving = false; }
    },
    async favoriteIds(owner) {
      await checkOwner(owner);
      checkAccess(owner, 'read');
      return provider.favoriteIds(owner);
    },
    async favoriteSongs(owner, ids) {
      if (!Array.isArray(ids) || !ids.length || ids.length > favoritePageSize ||
          ![...ids].every(isFavoriteId) || new Set(ids).size !== ids.length) throw new Error('Invalid favorite page');
      const batch = [...ids];
      await checkOwner(owner);
      checkAccess(owner, 'read');
      return provider.favoriteSongs(owner, batch);
    },
    async setFavorite(owner, id, liked) {
      if (!isFavoriteId(owner) || !isFavoriteId(id) || typeof liked !== 'boolean') throw new Error('Invalid favorite change');
      const key = owner + ':' + id;
      if (saving || pending.has(key)) throw new Error('Favorite change busy');
      pending.add(key);
      try {
        await checkOwner(owner);
        checkAccess(owner, 'write');
        await provider.setFavorite(owner, id, liked);
      } finally { pending.delete(key); }
    },
  };
}
