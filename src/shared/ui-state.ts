import type { LibraryEntry, Playlist, UiAppearance, UiState, UserLibrary } from './contracts.js';

const initialAppearance: UiAppearance = {
  theme: 'system',
  playerTheme: 'app',
  accent: '#dc5932',
  coverTone: 'soft',
  playerDisplay: 'both',
  lyricShadow: false,
  inlineLyrics: true,
  desktopOffsetMs: 0,
  miniStyle: 'classic',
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
  const offset = typeof data.desktopOffsetMs === 'number' && Number.isFinite(data.desktopOffsetMs)
    ? Math.round(data.desktopOffsetMs / 100) * 100 : 0;
  const accent = typeof data.accent === 'string' && /^#[a-f\d]{6}$/i.test(data.accent)
    ? data.accent : initialAppearance.accent;
  const navKeys = ['playlists', 'collection', 'recent', 'plugins', 'local', 'saved'];
  const hidden = data.hiddenNav;
  const hiddenNav = Array.isArray(hidden) ? navKeys.filter(key => hidden.includes(key)) : [];
  return {
    language: data.language === 'en' || data.language === 'zh-CN' ? data.language : undefined,
    theme: options(data.theme, ['system', 'light', 'dark'], initialAppearance.theme),
    playerTheme: options(data.playerTheme, ['app', 'light', 'dark'], initialAppearance.playerTheme),
    accent,
    coverTone: options(data.coverTone, ['off', 'soft', 'vivid', 'tinted'], initialAppearance.coverTone),
    playerDisplay: options(data.playerDisplay, ['both', 'lyrics', 'cover'], initialAppearance.playerDisplay),
    lyricShadow: typeof data.lyricShadow === 'boolean' ? data.lyricShadow : initialAppearance.lyricShadow,
    inlineLyrics: typeof data.inlineLyrics === 'boolean' ? data.inlineLyrics : initialAppearance.inlineLyrics,
    desktopOffsetMs: Math.min(5000, Math.max(-5000, offset)),
    miniStyle: options(data.miniStyle, ['classic', 'adaptive'], initialAppearance.miniStyle),
    miniVariant: options(data.miniVariant, ['strip', 'cover', 'wide'], initialAppearance.miniVariant),
    hiddenNav,
  };
}

function entries(value: unknown, limit = 12000): LibraryEntry[] {
  if (!Array.isArray(value)) return [];
  const result = new Map<string, LibraryEntry>();
  for (const item of value.slice(0, limit)) {
    const source = record(item);
    const song = record(source.song);
    const id = boundedText(song.id, 150);
    const title = boundedText(song.title, 240);
    if (!id || !title || !/^[\w.:-]+$/.test(id)) continue;
    if (song.source !== 'netease' && song.source !== 'demo' && song.source !== 'plugin') continue;
    const key = song.source + ':' + id;
    if (!result.has(key)) result.set(key, {
      addedAt: number(source.addedAt),
      song: {
        id, title, source: song.source, artist: boundedText(song.artist, 240),
        album: boundedText(song.album, 240), cover: artwork(song.cover), durationMs: number(song.durationMs),
      },
    });
  }
  return [...result.values()];
}

function pinnedLists(value: unknown): Playlist[] {
  if (!Array.isArray(value)) return [];
  const unique = new Map<string, Playlist>();
  for (const item of value.slice(0, 200)) {
    const data = record(item);
    const id = boundedText(data.id, 24);
    const name = boundedText(data.name, 160);
    if (data.source !== 'netease' || !/^\d+$/.test(id) || !name || unique.has(id)) continue;
    unique.set(id, {
      id, name, source: 'netease', cover: artwork(data.cover), creator: boundedText(data.creator, 120) || undefined,
      trackCount: Math.round(number(data.trackCount)),
    });
  }
  return [...unique.values()];
}

export function normalizeLibrary(value: unknown): UserLibrary {
  const data = record(value);
  const lists = Array.isArray(data.lists) ? data.lists : [];
  const unique = new Map<string, UserLibrary['lists'][number]>();
  for (const item of lists.slice(0, 200)) {
    const list = record(item);
    const id = boundedText(list.id, 48);
    const name = boundedText(list.name, 48);
    if (!/^[a-z\d-]+$/i.test(id) || !name || unique.has(id)) continue;
    unique.set(id, { id, name, entries: entries(list.entries) });
  }
  const queries = Array.isArray(data.searchHistory) ? data.searchHistory : [];
  return {
    liked: entries(data.liked),
    recent: entries(data.recent, 100),
    lists: [...unique.values()],
    pinned: pinnedLists(data.pinned),
    searchHistory: [...new Set(queries.map(item => boundedText(item, 100)).filter(Boolean))].slice(0, 12),
  };
}

export function normalizeUiState(value: unknown): UiState {
  const data = record(value);
  return { appearance: normalizeAppearance(data.appearance), library: normalizeLibrary(data.library) };
}
