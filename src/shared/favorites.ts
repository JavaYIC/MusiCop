import type { Account, FavoriteMode, MusicApi, Song, UiState } from './contracts.js';

export const favoritePageSize = 100;
export type FavoriteModes = NonNullable<UiState['favoriteModes']>;
export type FavoriteApi = Pick<MusicApi, 'favoriteIds' | 'favoriteSongs' | 'setFavorite' | 'saveFavoriteMode'>;

export function isFavoriteId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
}

export function cloudSongId(song: Song): string | undefined {
  return song.source === 'netease' && isFavoriteId(song.id) ? song.id : undefined;
}

function validChoice(owner: unknown, mode: unknown): mode is FavoriteMode {
  if (owner === null) return mode === 'local';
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
interface Preferences {
  readonly favoriteModes: UiState['favoriteModes'];
  saveFavoriteMode(owner: string | null, mode: FavoriteMode): Promise<void> | void;
}

// No arbitrary user/library snapshots or network parameters cross this boundary.
export function favoriteApi(provider: Provider, preferences: Preferences): FavoriteApi {
  let saving = false;
  const pending = new Set<string>();
  const checkOwner = async (owner: string) => {
    if (!isFavoriteId(owner) || (await provider.account())?.id !== owner) throw new Error('Account changed');
  };
  const checkEnabled = (owner: string) => {
    if (saving || favoriteMode(preferences.favoriteModes, owner) === 'local') throw new Error('Cloud favorites disabled');
  };
  return {
    async saveFavoriteMode(owner, mode) {
      if (saving || pending.size || !validChoice(owner, mode)) throw new Error('Cannot save favorite mode');
      saving = true;
      try {
        if (owner !== null) await checkOwner(owner);
        await preferences.saveFavoriteMode(owner, mode);
      } finally { saving = false; }
    },
    async favoriteIds(owner) {
      await checkOwner(owner);
      checkEnabled(owner);
      return provider.favoriteIds(owner);
    },
    async favoriteSongs(owner, ids) {
      if (!Array.isArray(ids) || !ids.length || ids.length > favoritePageSize ||
          ![...ids].every(isFavoriteId) || new Set(ids).size !== ids.length) throw new Error('Invalid favorite page');
      const batch = [...ids];
      await checkOwner(owner);
      checkEnabled(owner);
      return provider.favoriteSongs(owner, batch);
    },
    async setFavorite(owner, id, liked) {
      if (!isFavoriteId(owner) || !isFavoriteId(id) || typeof liked !== 'boolean') throw new Error('Invalid favorite change');
      const key = owner + ':' + id;
      if (saving || pending.has(key)) throw new Error('Favorite change busy');
      pending.add(key);
      try {
        await checkOwner(owner);
        checkEnabled(owner);
        await provider.setFavorite(owner, id, liked);
      } finally { pending.delete(key); }
    },
  };
}
