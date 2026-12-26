import type { Song } from './contracts.js';

export interface RecordingMatch {
  index: number;
  rid: string;
  basis: 'isrc' | 'album' | 'single';
  album: string;
  isrc?: string;
}

// An ISRC identifies a recording, not a product or an album. Accept both
// compact and display forms. A malformed value supplies no matching evidence.
export function normalizeIsrc(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32) return;
  const label = value.trim().replace(/^ISRC\s+/i, '');
  if (!/^(?:[A-Z]{2}[A-Z0-9]{3}\d{7}|[A-Z]{2}-[A-Z0-9]{3}-\d{2}-\d{5})$/i.test(label)) return;
  return label.replace(/-/g, '').toUpperCase();
}

export function objectRow(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '') : '';
}

function artist(value: unknown): string {
  return text(value).replace(/[&、]/g, '/');
}

// Only tolerate a one-sided loss of Latin accents on an exact album match.
function sameArtist(a: string, b: string, deltaMs: number): boolean {
  if (a === b) return true;
  if (deltaMs > 1000 || !/^[\p{Script=Latin}]+$/u.test(a + b)) return false;
  const latin = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '');
  return (a.length >= 5 && /^[a-z]+$/.test(a) && a === latin(b)) ||
    (b.length >= 5 && /^[a-z]+$/.test(b) && b === latin(a));
}

export function hasEdition(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /\b(?:live|remix|cover|acoustic|mix|demo|instrumental|explicit|clean|remaster(?:ed)?|version|edit|karaoke|deluxe|edition)\b|翻唱|现场|伴奏|重制|混音|改编|版|演唱会|串烧|纯音乐|合唱|清唱/iu.test(value.normalize('NFKC'));
}

function title(value: unknown): string {
  const name = text(value);
  const suffix = /[-–—]([^-–—]{1,100}(?:主题曲|主题歌|片尾曲|片头曲|插曲|推广曲))$/u.exec(name);
  if (!suffix || hasEdition(suffix[1])) return name;
  return name.slice(0, suffix.index);
}

export function searchable(song: Song): boolean {
  return song.source === 'netease' && /^\d{1,20}$/.test(song.id) && Number.isFinite(song.durationMs) &&
    song.durationMs > 0 && song.title.length <= 200 && !!title(song.title) && !!artist(song.artist) && !!text(song.album);
}

// A track on an unrelated release can make a possible single ambiguous
// without itself being safe to return.
type Candidate = Omit<RecordingMatch, 'basis'> & { basis: RecordingMatch['basis'] | 'other' };

function candidate(song: Song, input: unknown, index: number): Candidate | undefined {
  const row = objectRow(input);
  if (!row || typeof row.rid !== 'string' || !/^MUSIC_[1-9]\d{0,19}$/.test(row.rid)) return;
  const { time } = row;
  if ((typeof time !== 'number' && typeof time !== 'string') || !/^[1-9]\d{0,5}$/.test(String(time)) ||
      !Number.isFinite(song.durationMs) || song.durationMs <= 0) return;
  const deltaMs = Math.abs(Number(time) * 1000 - song.durationMs);
  if (deltaMs > 2000 || !title(song.title) || title(row.song) !== title(song.title)) return;
  const wanted = normalizeIsrc(song.isrc);
  const isrc = normalizeIsrc(row.isrc ?? row.ISRC);
  if (wanted && isrc && wanted !== isrc) return;
  const album = text(row.album);
  const singer = artist(row.singer);
  const sameAlbum = album === text(song.album);
  if (!album || !text(song.album) || !singer || (sameAlbum
    ? !sameArtist(singer, artist(song.artist), deltaMs)
    : singer !== artist(song.artist))) return;
  const explicit = row.explicit ?? row.EXPLICIT;
  if ((explicit === true || explicit === 1 || explicit === '1' || explicit === 'true') &&
      !/\bexplicit\b/i.test(song.title + ' ' + song.album)) return;
  const base = { index, rid: row.rid, album, ...(isrc ? { isrc } : {}) };
  if (!sameAlbum && (hasEdition(song.album) || hasEdition(row.album))) return;
  if (wanted && isrc) return { ...base, basis: 'isrc' };
  if (sameAlbum) return { ...base, basis: 'album' };
  if (deltaMs > 1000 || text(song.title) !== text(row.song) || hasEdition(song.title)) return;
  const single = text(song.title) === album || text(song.title) === text(song.album);
  return { ...base, basis: single ? 'single' : 'other' };
}

// A lone detail response cannot establish uniqueness across search results.
export function recordingId(song: Song, input: unknown): string | undefined {
  const found = candidate(song, input, 0);
  if (found?.basis === 'isrc' || found?.basis === 'album') return found.rid;
}

export function rankedRecordings(song: Song, rows: readonly unknown[]): RecordingMatch[] {
  const identified: RecordingMatch[] = [];
  const albums: RecordingMatch[] = [];
  const alternatives = new Set<string>();
  let single: RecordingMatch | undefined;
  for (const [index, row] of rows.entries()) {
    const value = candidate(song, row, index);
    if (!value) continue;
    const { basis } = value;
    if (basis === 'isrc') identified.push({ ...value, basis });
    else if (basis === 'album') albums.push({ ...value, basis });
    else {
      alternatives.add(value.rid);
      if (basis === 'single') single ??= { ...value, basis };
    }
  }
  if (identified.length || albums.length) return [...identified, ...albums];
  return single && alternatives.size === 1 ? [single] : [];
}

export function verifyRecording(song: Song, detail: unknown, expected: RecordingMatch): boolean {
  const row = objectRow(detail);
  if (!row || (row.id !== undefined && ((typeof row.id !== 'string' && typeof row.id !== 'number') ||
      'MUSIC_' + row.id !== expected.rid))) return false;
  const found = candidate(song, row, expected.index);
  if (!found || found.rid !== expected.rid || found.album !== expected.album ||
      (expected.isrc && found.isrc && expected.isrc !== found.isrc)) return false;
  return found.basis === expected.basis || found.basis === 'isrc';
}
