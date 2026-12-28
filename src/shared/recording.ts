import type { Song } from './contracts.js';
import { hasEdition, neutralCredit } from './credit-label.js';
export { hasEdition };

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

function title(value: unknown): string {
  const name = text(value);
  const suffix = /[-–—]([^-–—]{1,100}(?:主题曲|主题歌|片尾曲|片头曲|插曲|推广曲))$/u.exec(name);
  if (!suffix || hasEdition(suffix[1])) return name;
  return name.slice(0, suffix.index);
}

// Cross-release singles need a narrower exception than the same-album title
// matcher: only a named film or series followed by its soundtrack credit.
function singleTitle(target: string, value: unknown): boolean {
  const name = text(value);
  if (name === target) return true;
  return name.startsWith(target) && !hasEdition(value) &&
    /^[-–—]《[^《》|–—-]{1,80}》(?:网剧|电视剧|电影)(?:主题曲|主题歌|片头曲|片尾曲|插曲)$/u.test(name.slice(target.length));
}

// A catalog may prepend the artist and wrap the album title and edition
// separately. Keep every character of the edition, including its digits.
function prefixedAlbum(album: string, singer: string, target: string): boolean {
  if (!album.startsWith(singer + '(')) return false;
  const unwrap = (s: string) => s.replace(/\(([^()]+)\)/gu, '$1');
  const plain = unwrap(target);
  return !/[()]/u.test(plain) && plain === unwrap(album.slice(singer.length));
}

// A product theme and a cross-reference to a different English title can
// occur together. Never strip a standalone language or rendition label.
function productCredit(target: string, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const name = text(value);
  if (!name.startsWith(target)) return false;
  const note = name.slice(target.length);
  const match = /^[-–—][\p{Script=Han}a-z0-9/]{1,60}(?:笔记本(?:电脑)?|手机|平板电脑)主题曲\|《([a-z]{2,80})》国语版$/u.exec(note);
  return !!match && match[1] !== target && !hasEdition(value.trim().slice(0, -3)) && !hasEdition(note.slice(0, -3)) &&
    !/(?:live|mix|cover|karaoke|instrumental|demo|remaster|acoustic)/u.test(note);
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
  const target = title(song.title);
  if (deltaMs > 2000 || !target) return;
  const wanted = normalizeIsrc(song.isrc);
  const isrc = normalizeIsrc(row.isrc ?? row.ISRC);
  if (wanted && isrc && wanted !== isrc) return;
  const album = text(row.album);
  const singer = artist(row.singer);
  const targetAlbum = text(song.album);
  const targetArtist = artist(song.artist);
  const exactAlbum = album === targetAlbum;
  if (!album || !targetAlbum || !singer || (exactAlbum
    ? !sameArtist(singer, targetArtist, deltaMs)
    : singer !== targetArtist)) return;
  const close = deltaMs <= 1000 && singer === targetArtist;
  const strict = close && !hasEdition(song.title);
  const plain = text(song.title);
  const sameTitle = title(row.song) === target;
  const credit = close && !(exactAlbum && sameTitle) && typeof row.song === 'string' &&
    typeof row.album === 'string' && neutralCredit(song.title, song.album, row.song, row.album);
  if (!sameTitle && !credit && !(strict && exactAlbum && !hasEdition(song.album) &&
      productCredit(plain, row.song))) return;
  const sameAlbum = exactAlbum || credit ||
    (strict && plain === text(row.song) && prefixedAlbum(album, singer, targetAlbum));
  const explicit = row.explicit ?? row.EXPLICIT;
  if ((explicit === true || explicit === 1 || explicit === '1' || explicit === 'true') &&
      !/\bexplicit\b/i.test(song.title + ' ' + song.album)) return;
  const base = { index, rid: row.rid, album, ...(isrc ? { isrc } : {}) };
  if (!sameAlbum && (hasEdition(song.album) || hasEdition(row.album))) return;
  if (wanted && isrc) return { ...base, basis: 'isrc' };
  if (sameAlbum) return { ...base, basis: 'album' };
  if (!strict || !singleTitle(plain, row.song)) return;
  const single = plain === album || plain === targetAlbum;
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

export function verifyRecording(song: Song, detail: unknown, expected: Candidate): boolean {
  const row = objectRow(detail);
  if (!row || (row.id !== undefined && ((typeof row.id !== 'string' && typeof row.id !== 'number') ||
      'MUSIC_' + row.id !== expected.rid))) return false;
  const found = candidate(song, row, expected.index);
  if (!found || found.rid !== expected.rid || found.album !== expected.album ||
      (expected.isrc && found.isrc && expected.isrc !== found.isrc)) return false;
  return found.basis === expected.basis || found.basis === 'isrc';
}

// An album advisory can apply to another track on the release. Neither that
// label nor a single found only on a filtered page proves identity. Such rows
// can be sent to the desktop audio verifier, never to the normal URL path.
export interface AudioCandidate {
  match: Candidate;
  credit: string;
  albumAdvisory: boolean;
  translatedArtist?: string;
}

// Only ask for a translation when the original title and release are exact,
// a different script is present, and the page gives one unambiguous recording.
export function translatedCandidate(song: Song, rows: readonly unknown[]): AudioCandidate | undefined {
  const names = song.artist.split(' / ');
  if (names.length > 2) return;
  let result: AudioCandidate | undefined;
  for (const raw of rows) {
    const row = objectRow(raw);
    if (!row || typeof row.singer !== 'string' || text(row.song) !== text(song.title) ||
        text(row.album) !== text(song.album) || Math.abs(Number(row.time) * 1000 - song.durationMs) > 1000) continue;
    const translated = row.singer.split(/[&、/]/u).map(s => s.trim());
    if (translated.length !== names.length || translated.some(n => !n || n.length > 80) ||
        !translated.some((n, i) => /\p{Script=Hangul}/u.test(n) && !/\p{Script=Hangul}/u.test(names[i]))) continue;
    const translatedArtist = translated.join(' / ');
    const candidate = audioCandidate({ ...song, artist: translatedArtist }, rows);
    if (!candidate || rows[candidate.match.index] !== raw && row.rid !== candidate.match.rid ||
        result && result.credit !== candidate.credit) return;
    result = { ...candidate, translatedArtist };
  }
  return result;
}

function equivalentCredit(a: string, b: string, sameAlbum: boolean): boolean {
  if (sameAlbum) {
    // An alternate spelling in parentheses must leave the full original name.
    const alias = (s: string) =>
      /^([\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]{2,40})\([a-z]{3,40}\)$/u.exec(s)?.[1] ??
      /^([a-z][a-z0-9-]{1,39})\([\p{Script=Hangul}]{2,40}\)$/u.exec(s)?.[1];
    if (alias(a) === b || alias(b) === a) return true;
  }
  const names = a.split('/'), original = b.split('/');
  return names.length > 1 && names.length === original.length && names.every(Boolean) &&
    names.sort().join('/') === original.sort().join('/');
}

function conditionalTitle(name: string, target: string, sameAlbum: boolean): boolean {
  const base = name.replace(/[-–—]《[^《》|]{1,80}》(日剧|韩剧|电视剧|电影|TV动画|游戏)(?:第\d+(?:-\d+)?集(?:[-、]第\d+集){0,8})?(主题曲|片头曲|片尾曲|插曲)[1-9]?$/iu, '');
  if (base.replace(/〜/gu, '~') === target.replace(/〜/gu, '~')) return true;
  if (!sameAlbum) return false;
  // A translated title may be printed on only one catalogue. Keep the
  // complete native name, require the same release and independent audio
  // proof, and never normalize two different parenthetical titles together.
  const bilingual = (value: string, other: string) => {
    const label = /^([\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,50})\(([a-z]{3,48})\)$/u.exec(value);
    return label?.[1] === other &&
      !/(?:live|remix|mix|feat|cover|acoustic|instrumental|clean|karaoke|remaster|version|edit|demo|explicit|piano|solo|spedup|slowed|original|radio|english|chinese|korean|japanese)/u.test(label[2]);
  };
  if (bilingual(base, target) || bilingual(target, base)) return true;
  // Some Korean releases display the original title before its Latin name.
  return /^[\p{Script=Hangul}]{2,50}\([a-z0-9]{3,48}\)$/u.test(name) &&
    name.slice(name.indexOf('(') + 1, -1) === target;
}

// Some catalogues repeat the second performer on the single and song.
// Only remove a literal duplicate of an independently confirmed credit.
function withoutGuest(value: unknown, guest: string): string {
  if (typeof value !== 'string' || !guest || value.length > 256) return text(value);
  const label = value.normalize('NFKC').trim();
  const end = /(?:\s+feat\.\s*([^()]{1,80})|\s*\(feat\.\s*([^()]{1,80})\))$/iu.exec(label);
  return end && artist(end[1] ?? end[2]) === guest ? text(label.slice(0, end.index)) : text(label);
}

function audioRow(song: Song, input: unknown) {
  const row = objectRow(input);
  if (!row || typeof row.album !== 'string' || (typeof row.time !== 'string' && typeof row.time !== 'number') ||
      Math.abs(Number(row.time) * 1000 - song.durationMs) > 1000 || hasEdition(song.title) || hasEdition(song.album) ||
      hasEdition(row.song) || hasEdition(row.singer) || hasEdition(song.artist) ||
      [row.explicit, row.EXPLICIT].some(flag => flag != null && flag !== false && flag !== 0 && flag !== '0' && flag !== 'false') ||
      row.preview || row.freeTrialInfo) return;
  const album = row.album.normalize('NFKC').trim();
  const base = album.replace(/\s+\(explicit\)$/iu, '');
  const singer = artist(row.singer), listed = artist(song.artist);
  const credits = song.artist.split(' / ');
  // Some bilingual duets list the guest in the local script, but explicitly
  // credit the Latin name in the original title. Require that literal credit,
  // the unchanged first artist, two performers and the same album.
  const [lead, second, extra] = singer.split('/');
  const guestAlias = credits.length === 2 && extra === undefined && lead === artist(credits[0]) &&
    /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}ー]{2,40}$/u.test(artist(credits[1])) &&
    !!second && second !== lead && /^[a-z]{4,48}$/u.test(second) && text(base) === text(song.album) &&
    withoutGuest(song.title, second) === text(row.song) && text(song.title) !== text(row.song);
  const guest = guestAlias ? second : credits.length === 2 && singer === listed ? artist(credits[1]) : '';
  const name = withoutGuest(row.song, guest), target = withoutGuest(song.title, guest);
  const sameAlbum = withoutGuest(base, guest) === withoutGuest(song.album, guest);
  const single = credits.length > 1 && (text(base) === name || text(song.album) === target);
  if (singer !== listed && !guestAlias && (!(sameAlbum || single) || !equivalentCredit(singer, listed, sameAlbum))) return;
  if (!name || !target || !singer || !text(base) || hasEdition(base) || (base !== album && !sameAlbum) ||
      !conditionalTitle(name, target, sameAlbum)) return;
  return {
    entry: { ...row, song: song.title, singer: song.artist, album: base },
    credit: JSON.stringify([text(row.song), singer, text(album)]),
    albumAdvisory: base !== album,
  };
}

export function audioCandidate(song: Song, rows: readonly unknown[]): AudioCandidate | undefined {
  // Keep this opt-in path more restrictive than ordinary ranking. No choice
  // between two plausible recordings, even if one appears earlier in search.
  let result: AudioCandidate | undefined;
  for (const [index, raw] of rows.entries()) {
    const row = audioRow(song, raw);
    if (!row) continue;
    const match = candidate(song, row.entry, index);
    if (!match) continue;
    if (result && (result.match.rid !== match.rid || result.credit !== row.credit)) return;
    result ??= { match, credit: row.credit, albumAdvisory: row.albumAdvisory };
  }
  return result;
}

export function confirmAudioRow(song: Song, detail: unknown, candidate: AudioCandidate): boolean {
  if (candidate.translatedArtist) song = { ...song, artist: candidate.translatedArtist };
  const row = audioRow(song, detail);
  return !!row && row.credit === candidate.credit && verifyRecording(song, row.entry, candidate.match);
}
