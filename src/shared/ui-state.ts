import type { LibraryEntry, PlaybackItem, PlaybackSelection, Playlist, UiAppearance, UiState, UserLibrary } from './contracts.js';
import { normalizeStage } from './refined.js';
import { normalizeMaterial } from './material.js';
import { barSnapshot, normalizeBar } from './lyric-bar.js';
import { normalizeIsrc } from './recording.js';
import { favoriteSyncHistory, isFavoriteId, normalizeFavoriteMerge, normalizeFavoriteModes } from './favorites.js';

export const libraryLimits = { lists: 200, tracks: 12_000, recent: 100, history: 12 } as const;

// Keep the exact occurrence, including when the same recording appears twice.
// Use the same window for a large playlist and for recovery of an old queue.
export function queueWindowStart(length: number, selected: number): number {
  const limit = libraryLimits.tracks;
  return Math.max(0, Math.min(length - limit, selected - Math.floor(limit / 2)));
}

const initialAppearance: UiAppearance = {
  theme: 'system',
  playerTheme: 'app',
  accent: '#dc5932',
  coverTone: 'soft',
  playerDisplay: 'both',
  lyricShadow: false,
  inlineLyrics: true,
  desktopOffsetMs: 0,
  miniStyle: 'adaptive',
  miniVariant: 'cover',
  hiddenNav: [],
};

function record(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

function options<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return choices.includes(value as T) ? value as T : fallback;
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function artwork(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeAppearance(value: unknown): UiAppearance {
  const data = record(value);
  const bar = data.lyricBar === undefined ? undefined : normalizeBar(data.lyricBar);
  const offset = typeof data.desktopOffsetMs === 'number' && Number.isFinite(data.desktopOffsetMs)
    ? Math.round(data.desktopOffsetMs / 100) * 100 : 0;
  const accent = typeof data.accent === 'string' && /^#[a-f\d]{6}$/i.test(data.accent)
    ? data.accent : initialAppearance.accent;
  const navKeys = ['charts', 'square', 'artists', 'podcasts', 'playlists', 'collection', 'recent', 'files', 'plugins', 'local', 'saved'];
  const hidden = data.hiddenNav;
  const hiddenNav = Array.isArray(hidden) ? navKeys.filter(key => hidden.includes(key)) : [];
  return {
    ...(data.skin === 'material' || data.skin === 'default' ? { skin: data.skin } : {}),
    ...(data.material !== undefined ? { material: normalizeMaterial(data.material) } : {}),
    ...(data.refined !== undefined ? { refined: normalizeStage(data.refined) } : {}),
    language: data.language === 'en' || data.language === 'zh-CN' ? data.language : undefined,
    theme: options(data.theme, ['system', 'light', 'dark'], initialAppearance.theme),
    playerTheme: options(data.playerTheme, ['app', 'system', 'light', 'dark'], initialAppearance.playerTheme),
    accent,
    coverTone: options(data.coverTone, ['off', 'soft', 'vivid', 'tinted'], initialAppearance.coverTone),
    playerDisplay: options(data.playerDisplay, ['both', 'lyrics', 'cover'], initialAppearance.playerDisplay),
    lyricShadow: typeof data.lyricShadow === 'boolean' ? data.lyricShadow : initialAppearance.lyricShadow,
    inlineLyrics: bar?.enabled ?? (typeof data.inlineLyrics === 'boolean' ? data.inlineLyrics : initialAppearance.inlineLyrics),
    ...(bar ? { lyricBar: bar } : {}),
    desktopOffsetMs: Math.min(5000, Math.max(-5000, offset)),
    miniStyle: options(data.miniStyle, ['classic', 'adaptive'], initialAppearance.miniStyle),
    miniVariant: options(data.miniVariant, ['strip', 'cover', 'wide'], initialAppearance.miniVariant),
    ...Object.fromEntries(['timedLyrics', 'wordLyrics', 'studyMode', 'studyReadings', 'studyGlosses', 'automaticLyrics']
      .filter(key => typeof data[key] === 'boolean').map(key => [key, data[key]])),
    hiddenNav,
  };
}

// Older profiles may omit fields. Present rows must be recoverable before we
// let another write rotate the original over the last good backup.
type ReadMode = 'stored' | 'normalize';

function rows(value: unknown, limit: number, mode: ReadMode): unknown[] {
  if (value === undefined) return [];
  if (mode === 'stored' && (!Array.isArray(value) || value.length > limit)) {
    throw new Error('Invalid stored library section');
  }
  if (!Array.isArray(value)) return [];
  return value.length <= limit ? value : value.slice(0, limit);
}

function entries(value: unknown, limit: number, mode: ReadMode): LibraryEntry[] {
  const result = new Map<string, LibraryEntry>();
  for (const item of rows(value, limit, mode)) {
    const source = record(item);
    const song = record(source.song);
    const id = boundedText(song.id, 150);
    const title = boundedText(song.title, 240);
    if (!id || !title || !/^[\w.:-]+$/.test(id) ||
        (song.source !== 'netease' && song.source !== 'demo' && song.source !== 'plugin' &&
          !(song.source === 'local' && /^[a-f0-9]{64}$/.test(id)) &&
          !(song.source === 'podcast' && /^[1-9]\d{0,19}$/.test(id)))) {
      if (mode === 'stored') throw new Error('Invalid stored track');
      continue;
    }
    const key = song.source + ':' + id;
    const isrc = normalizeIsrc(song.isrc);
    if (!result.has(key)) result.set(key, {
      addedAt: number(source.addedAt) <= 8.64e15 ? number(source.addedAt) : 0,
      song: {
        id, title, source: song.source, artist: boundedText(song.artist, 240),
        ...(song.source === 'podcast' && typeof song.radioId === 'string' && /^[1-9]\d{0,19}$/.test(song.radioId) &&
          typeof song.programId === 'string' && /^[1-9]\d{0,19}$/.test(song.programId)
          ? { radioId: song.radioId, programId: song.programId } : {}),
        ...(song.source === 'netease' && typeof song.artistId === 'string' && /^[1-9]\d{0,18}$/.test(song.artistId)
          ? { artistId: song.artistId } : {}),
        ...(song.source === 'netease' && (song.catalogueQuality === 'HQ' || song.catalogueQuality === 'SQ' || song.catalogueQuality === 'Hi-Res')
          ? { catalogueQuality: song.catalogueQuality } : {}),
        ...(isrc ? { isrc } : {}),
        ...(boundedText(song.alias, 240) ? { alias: boundedText(song.alias, 240) } : {}),
        album: boundedText(song.album, 240), cover: artwork(song.cover), durationMs: Math.min(number(song.durationMs), Number.MAX_SAFE_INTEGER),
      },
    });
  }
  return [...result.values()];
}

function pinnedLists(value: unknown, mode: ReadMode): Playlist[] {
  const unique = new Map<string, Playlist>();
  for (const item of rows(value, libraryLimits.lists, mode)) {
    const data = record(item);
    const id = boundedText(data.id, 24);
    const name = boundedText(data.name, 160);
    if (data.source !== 'netease' || !/^\d+$/.test(id) || !name) {
      if (mode === 'stored') throw new Error('Invalid stored pin');
      continue;
    }
    if (unique.has(id)) continue;
    unique.set(id, {
      id, name, source: 'netease', cover: artwork(data.cover), creator: boundedText(data.creator, 120) || undefined,
      trackCount: Math.round(number(data.trackCount)),
    });
  }
  return [...unique.values()];
}

function playbackItem(value: unknown): PlaybackItem | undefined {
  const item = record(value);
  const song = entries([item], 1, 'normalize')[0]?.song;
  return song && { song, fromAccount: item.fromAccount === true };
}

function playbackSelection(value: unknown): PlaybackSelection | undefined {
  const selected = playbackItem(value);
  if (!selected) return;
  const data = record(value);
  const ms = Math.floor(number(data.positionMs));
  const duration = selected.song.durationMs || Number.MAX_SAFE_INTEGER;
  const result: PlaybackSelection = { ...selected, positionMs: ms < duration ? ms : 0 };
  if (!Array.isArray(data.queue)) return result;
  if (!data.queue.length) return { ...result, queue: [], index: -1 };
  const slot = data.index;
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= data.queue.length) return result;
  const start = queueWindowStart(data.queue.length, slot);
  const end = Math.min(start + libraryLimits.tracks, data.queue.length);
  // A queue can contain the same recording more than once. Keep its exact slot
  // even when an invalid row earlier in the queue must be dropped.
  const queue: PlaybackItem[] = [];
  let index = -1;
  for (let i = start; i < end; i++) {
    const item = playbackItem(data.queue[i]);
    if (!item) continue;
    if (i === slot && item.song.id === selected.song.id &&
        item.song.source === selected.song.source && item.fromAccount === selected.fromAccount) {
      index = queue.length;
    }
    queue.push(item);
  }
  if (index < 0) return result;
  if (data.personalFM === true && queue.length === end - start &&
      queue.every(item => item.fromAccount && item.song.source === 'netease')) {
    result.personalFM = true;
  } else if (data.playNext === true && data.personalFM !== true &&
      slot + 1 < end && playbackItem(data.queue[slot + 1])) {
    // Don't accidentally promote a later track if the requested one was invalid.
    result.playNext = true;
  }
  return { ...result, queue, index };
}

export function normalizeLibrary(value: unknown, mode: ReadMode = 'normalize'): UserLibrary {
  const data = record(value);
  const unique = new Map<string, UserLibrary['lists'][number]>();
  for (const item of rows(data.lists, libraryLimits.lists, mode)) {
    const list = record(item);
    const id = boundedText(list.id, 48);
    const name = boundedText(list.name, 48);
    if (!/^[a-z\d-]+$/i.test(id) || !name || unique.has(id)) {
      if (mode === 'stored') throw new Error('Invalid stored playlist');
      continue;
    }
    unique.set(id, { id, name, entries: entries(list.entries, libraryLimits.tracks, mode) });
  }
  const queries = rows(data.searchHistory, libraryLimits.history, mode);
  const favoriteSync = favoriteSyncHistory(data.favoriteSync);
  const hidden = Array.isArray(data.hiddenRecommendations)
    ? [...new Set(data.hiddenRecommendations.filter(isFavoriteId))].slice(0, libraryLimits.tracks) : [];
  // An invalid optional selection must never make the rest of the library unreadable.
  const lastSelection = playbackSelection(data.lastSelection);
  return {
    playbackMode: options(data.playbackMode, ['linear', 'shuffle', 'repeat'], 'linear'),
    ...(lastSelection ? { lastSelection } : {}),
    liked: entries(data.liked, libraryLimits.tracks, mode),
    ...(favoriteSync && { favoriteSync }),
    ...(hidden.length && { hiddenRecommendations: hidden }),
    recent: entries(data.recent, libraryLimits.recent, mode),
    lists: [...unique.values()],
    pinned: pinnedLists(data.pinned, mode),
    searchHistory: [...new Set(queries.map(item => boundedText(item, 100)).filter(Boolean))].slice(0, libraryLimits.history),
  };
}

// Profile reads tolerate missing fields from older versions. Writes replace an
// entire section, so never persist a partial snapshot or silently drop rows.
export function appearanceSnapshot(value: UiAppearance): UiAppearance {
  const clean = normalizeAppearance(value);
  const keys = Object.keys(clean) as Array<keyof UiAppearance>;
  const stage = value?.refined;
  const material = value?.material;
  if (value?.lyricBar !== undefined) clean.lyricBar = barSnapshot(value.lyricBar);
  if ((value?.skin !== undefined && value.skin !== clean.skin) ||
      (clean.material && (!material || Object.keys(material).length !== Object.keys(clean.material).length ||
        Object.entries(clean.material).some(([key, entry]) => material[key as keyof typeof material] !== entry)))) {
    throw new Error('Invalid skin settings');
  }
  if (clean.refined && (!stage || typeof stage !== 'object' || Array.isArray(stage) ||
    Object.keys(stage).length !== Object.keys(clean.refined).length ||
    Object.entries(clean.refined).some(([key, v]) => stage[key as keyof typeof stage] !== v))) {
    throw new Error('Invalid playback appearance');
  }
  if (!Array.isArray(value?.hiddenNav) || value.hiddenNav.length !== clean.hiddenNav.length ||
      keys.some(key => key !== 'hiddenNav' && key !== 'refined' && key !== 'material' && key !== 'lyricBar' && value[key] !== clean[key])) {
    throw new Error('Invalid appearance snapshot');
  }
  return clean;
}

export function librarySnapshot(value: UserLibrary): UserLibrary {
  const keys = ['liked', 'recent', 'lists', 'pinned', 'searchHistory'] as const;
  if (keys.some(key => !Array.isArray(value?.[key])) || value.searchHistory.length > libraryLimits.history) {
    throw new Error('Incomplete library snapshot');
  }
  const clean = normalizeLibrary(value);
  const selection = value.lastSelection;
  if (selection !== undefined && (!clean.lastSelection ||
      (selection.queue !== undefined && (!Array.isArray(selection.queue) ||
        selection.queue.length !== clean.lastSelection.queue?.length || selection.index !== clean.lastSelection.index)))) {
    throw new Error('Invalid playback snapshot');
  }
  if (keys.some(key => clean[key].length !== value[key].length) ||
      clean.lists.some((list, index) => {
        const original = value.lists[index];
        return original.id !== list.id || !Array.isArray(original.entries) || original.entries.length !== list.entries.length;
      })) {
    throw new Error('Invalid library snapshot');
  }
  return clean;
}

function readSections(data: Record<string, unknown>, mode: ReadMode): UiState {
  const favoriteModes = normalizeFavoriteModes(data.favoriteModes);
  const favoriteMerge = normalizeFavoriteMerge(data.favoriteMerge, favoriteModes);
  return {
    appearance: normalizeAppearance(data.appearance),
    library: normalizeLibrary(data.library, mode),
    ...(favoriteModes && { favoriteModes }),
    ...(favoriteMerge && { favoriteMerge }),
    ...(data.paletteBridge === true && { paletteBridge: true }),
    ...(data.paletteHud === true && { paletteHud: true }),
  };
}

export function normalizeUiState(value: unknown): UiState {
  return readSections(record(value), 'normalize');
}

// Missing fields are valid in older profiles. A malformed container must never
// be treated as an empty library and silently replaced by the next UI change.
export function parseUiState(raw: string): UiState {
  const data: unknown = JSON.parse(raw);
  const validRecord = (item: unknown) => item !== null && typeof item === 'object' && !Array.isArray(item);
  if (!validRecord(data)) throw new Error('Invalid profile');
  const profile = record(data);
  for (const key of ['appearance', 'library']) {
    if (key in profile && !validRecord(profile[key])) throw new Error('Invalid profile section');
  }
  return readSections(profile, 'stored');
}
