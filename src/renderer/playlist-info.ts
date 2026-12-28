import type { LocalPlaylist, Playlist } from '../shared/contracts.js';
import { coverFor } from './dom.js';
import { t, type Language } from './i18n.js';

export function playlistName(item: LocalPlaylist | Playlist): string {
  return 'source' in item && item.source === 'demo' && item.id === 'offline' ? t('app.demoTracks') : item.name;
}

export function playlistCover(item: LocalPlaylist | Playlist): string | undefined {
  if ('entries' in item) return coverFor(item.entries[0]?.song);
  return item.source === 'demo' ? './demo-morning.webp' : item.cover;
}

export function playCountLabel(plays: number | undefined, language: Language) {
  if (!plays || !Number.isSafeInteger(plays) || plays < 1) return;
  // Truncate at one decimal so a count just below a threshold never rounds up to it.
  const compact = (unit: number, suffix: string) => Math.floor(plays / (unit / 10)) / 10 + suffix;
  const full = t(plays === 1 ? 'home.onePlay' : 'home.plays', { count: plays.toLocaleString(language) });
  let short = String(plays);
  if (language === 'zh-CN') {
    if (plays >= 100_000_000) short = compact(100_000_000, '亿');
    else if (plays >= 10_000) short = compact(10_000, '万');
  } else {
    if (plays >= 1_000_000_000) short = compact(1_000_000_000, 'B');
    else if (plays >= 1_000_000) short = compact(1_000_000, 'M');
    else if (plays >= 1_000) short = compact(1_000, 'K');
  }
  return { full, short };
}
