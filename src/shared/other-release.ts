import type { Song } from './contracts.js';
import { hasEdition, normalizeIsrc, objectRow } from './recording.js';

type Row = Record<string, unknown>;
const formats = ['h', 'm', 'l', 'sq'] as const;
const text = (s: unknown) => typeof s === 'string' ? s.normalize('NFKC').trim().toLowerCase() : '';
const validId = (id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

function artists(row: Row): string {
  if (!Array.isArray(row.ar) || !row.ar.length) return '';
  const ids = row.ar.map(artist => objectRow(artist)?.id);
  return ids.every(validId) ? ids.join(',') : '';
}

// Accept a small lossless gain discrepancy only after matching all three MP3
// encodings. Byte counts and bitrates have to match at every shared level.
function compatibleGain(a: Row, b: Row, matched: Set<number>): boolean {
  if (![128000, 192000, 320000].every(br => matched.has(br)) ||
      !Number.isSafeInteger(a.size) || Number(a.size) <= 0 || !Number.isSafeInteger(a.br) || Number(a.br) <= 320000 ||
      typeof a.vd !== 'number' || typeof b.vd !== 'number' || !Number.isSafeInteger(a.vd) || !Number.isSafeInteger(b.vd)) return false;
  return Math.abs(a.vd - b.vd) <= Math.min(Math.abs(a.vd), Math.abs(b.vd)) * 0.01;
}

function sameEncodings(source: Row, other: Row): boolean {
  const matched = new Set<number>();
  for (const level of formats) {
    const a = objectRow(source[level]), b = objectRow(other[level]);
    if (!a || !b) continue;
    if (a.br !== b.br || a.size !== b.size) return false;
    if (a.vd !== b.vd) {
      if (level !== 'sq' || !compatibleGain(a, b, matched)) return false;
      continue;
    }
    if (typeof a.br === 'number' && a.br >= 64000 && Number.isSafeInteger(a.br) &&
        typeof a.size === 'number' && a.size > 0 && Number.isSafeInteger(a.size) &&
        Number.isSafeInteger(a.vd) && a.vd !== 0) matched.add(a.br);
  }
  return matched.size >= 2;
}

const nominal = { h: 320000, m: 192000, l: 128000 } as const;

// Some complete catalogues report 320002/192002/128002 (or +1/+3).
// Never round one field on its own or accept a missing bitrate.
function mp3Offset(track: Row): number | undefined {
  const high = objectRow(track.h)?.br;
  if (typeof high !== 'number' || !Number.isSafeInteger(high)) return;
  const offset = high - nominal.h;
  if (offset < 0 || offset > 3 || objectRow(track.m)?.br !== nominal.m + offset ||
      objectRow(track.l)?.br !== nominal.l + offset) return;
  return offset;
}

export function catalogHighBytes(track: Row): number | undefined {
  const high = objectRow(track.h);
  if (!high || (high.br !== nominal.h && mp3Offset(track) === undefined) ||
      typeof high.size !== 'number' || !Number.isSafeInteger(high.size) || high.size <= 0) return;
  return high.size;
}

// A shift is admissible only against a nominal reference, with all four
// sizes and gains equal. Never combine this with the gain exception.
function shiftedBitrates(source: Row, other: Row): boolean {
  const left = mp3Offset(source), right = mp3Offset(other);
  if (left === undefined || right === undefined || left === right || (left !== 0 && right !== 0)) return false;
  for (const level of formats) {
    const a = objectRow(source[level]), b = objectRow(other[level]);
    if (!a || !b || a.size !== b.size || a.vd !== b.vd ||
        !Number.isSafeInteger(a.size) || Number(a.size) <= 0 ||
        !Number.isSafeInteger(a.vd) || a.vd === 0) return false;
    if (level === 'sq' && (a.br !== b.br || !Number.isSafeInteger(a.br) || Number(a.br) <= nominal.h)) return false;
  }
  return true;
}

export interface PublicRelease {
  id: string;
  standardBytes?: number;
  verifiedBitrate?: number;
}

// Preserve the version itself. Only punctuation and the abbreviation of
// "version" are interchangeable. A live take or a second qualifier is unsafe.
function acousticTitle(name: unknown): string | undefined {
  if (typeof name !== 'string' || name.length > 160) return;
  const title = text(name).replace(/\s+/gu, ' ');
  const suffix = /(?:\(acoustic(?: ver\.?| version)?\)|[-–—] *acoustic(?: ver\.?| version)?)$/u.exec(title);
  if (!suffix) return;
  const base = title.slice(0, suffix.index).trim();
  return base && !hasEdition(base) ? base : undefined;
}

export function releaseKeywords(track: Song): string {
  const base = acousticTitle(track.title);
  return base ? [track.artist, base, 'Acoustic Ver'].join(' ').trim() : (track.title + ' ' + track.artist).trim();
}

// A deluxe package may contain an unchanged original track. Never strip a
// track edition, or a second qualifier such as "Live" from the album.
export function searchableRelease(track: Song): boolean {
  if (acousticTitle(track.title)) return !hasEdition(track.album);
  if (hasEdition(track.title)) return false;
  if (!hasEdition(track.album)) return true;
  const base = text(track.album).replace(/\s+\(deluxe(?: version| edition)?\)$/u, '');
  return !!base && !hasEdition(base);
}

function completeReference(row: Row): boolean {
  return formats.every(level => {
    const file = objectRow(row[level]);
    return !!file && Number.isSafeInteger(file.vd) && file.vd !== 0 &&
      Number.isSafeInteger(file.size) && Number(file.size) > 0 && Number.isSafeInteger(file.br) &&
      (level === 'sq' ? Number(file.br) > nominal.h : file.br === nominal[level]);
  });
}

// Some public reissues omit the album and use artist ID 0. A missing ID
// is never a wildcard for another credited artist or for a different version.
function acousticCredits(original: Row, row: Row): boolean {
  const source = original.ar, candidate = row.ar;
  const album = objectRow(row.al)?.name;
  if (!Array.isArray(source) || !Array.isArray(candidate) || source.length !== candidate.length ||
      typeof album !== 'string' || hasEdition(album)) return false;
  if (!text(album) && (row.fee !== 0 || Number(objectRow(row.privilege)?.pl) < nominal.h)) return false;
  return source.every((artist, index) => {
    const a = objectRow(artist), b = objectRow(candidate[index]);
    if (!a || !b || !text(a.name) || text(a.name) !== text(b.name)) return false;
    return b.id === a.id || (b.id === 0 && source.length === 1 && album === '');
  });
}

// All MP3 encodings must have identical byte counts. Repackaging lossless
// metadata can shift the file size slightly, never the high/lossless gain.
function sameAcousticAudio(original: Row, row: Row): boolean {
  if (!completeReference(original) || !completeReference(row)) return false;
  for (const level of formats) {
    const a = objectRow(original[level])!, b = objectRow(row[level])!;
    const size = Number(a.size), otherSize = Number(b.size);
    if (level === 'sq') {
      if (a.vd !== b.vd || Math.abs(size - otherSize) > Math.min(size, otherSize) / 1000) return false;
      continue;
    }
    if (size !== otherSize || Math.abs(size * 8000 / nominal[level] - Number(original.dt)) > 100) return false;
    const gain = Number(a.vd), other = Number(b.vd);
    const tolerance = level === 'h' ? 0 : Math.min(20, Math.min(Math.abs(gain), Math.abs(other)) / 2000);
    if (Math.abs(gain - other) > tolerance) return false;
  }
  return true;
}

// Trust only the provider's own catalogue, including an exact source row in the
// same response. Only independently public listings are eligible for a fresh check.
export function matchPublicRelease(track: Song, rows: unknown, highBytes?: number): PublicRelease | undefined {
  if (track.source !== 'netease' || !Array.isArray(rows) || !track.durationMs || !text(track.title) ||
      !text(track.album) || !searchableRelease(track)) return;
  const list = rows.slice(0, 40).map(objectRow).filter((r): r is Row => !!r);
  const original = list.find(r => validId(r.id) && String(r.id) === track.id);
  if (!original || original.dt !== track.durationMs || text(original.name) !== text(track.title) ||
      text(objectRow(original.al)?.name) !== text(track.album)) return;
  const ids = artists(original);
  if (!ids) return;
  const deluxe = hasEdition(track.album);
  if (deluxe && !completeReference(original)) return;
  const names = (original.ar as unknown[]).map(a => text(objectRow(a)?.name)).join(' / ');
  if (!names || names !== text(track.artist)) return;
  const isrc = normalizeIsrc(original.isrc ?? original.ISRC);
  if (isrc && track.isrc && isrc !== normalizeIsrc(track.isrc)) return;
  const acoustic = acousticTitle(track.title);
  if (acoustic && highBytes !== undefined && highBytes !== catalogHighBytes(original)) return;
  let acousticMatch: PublicRelease | undefined;
  for (const row of list) {
    if (!validId(row.id) || row.id === original.id || row.dt !== original.dt ||
        (row.fee !== 0 && row.fee !== 8)) continue;
    const pl = objectRow(row.privilege)?.pl;
    if (typeof pl !== 'number' || !Number.isFinite(pl) || pl < 128000 || row.noCopyrightRcmd) continue;
    const other = normalizeIsrc(row.isrc ?? row.ISRC);
    const target = isrc ?? normalizeIsrc(track.isrc);
    if (other && target && other !== target) continue;
    const low = objectRow(row.l);
    if (acoustic) {
      if (acousticTitle(row.name) !== acoustic || !acousticCredits(original, row) ||
          !sameAcousticAudio(original, row)) continue;
      if (acousticMatch && acousticMatch.id !== String(row.id)) return;
      acousticMatch = { id: String(row.id), standardBytes: Number(low!.size), verifiedBitrate: nominal.l };
      continue;
    }
    const album = text(objectRow(row.al)?.name);
    if (!album || hasEdition(album) || text(row.name) !== text(original.name) || artists(row) !== ids) continue;
    // Require all three MP3 fingerprints and the lossless file to agree.
    // The returned stream must also match the standard file byte for byte in size.
    if (deluxe) {
      if (!low || !completeReference(row) || !sameEncodings(original, row)) continue;
      return { id: String(row.id), standardBytes: Number(low.size), verifiedBitrate: nominal.l };
    }
    if (!sameEncodings(original, row)) {
      if (!shiftedBitrates(original, row) || !low) continue;
      return { id: String(row.id), standardBytes: Number(low.size), verifiedBitrate: Number(low.br) };
    }
    const standardBytes = low?.br === 128000 && typeof low.size === 'number' &&
      Number.isSafeInteger(low.size) && low.size > 0 ? low.size : undefined;
    return { id: String(row.id), standardBytes };
  }
  return acousticMatch;
}

export function findPublicRelease(track: Song, rows: unknown): string | undefined {
  return matchPublicRelease(track, rows)?.id;
}

// Catalogue time is the recording length. A 44.1 kHz MP3 may include up to
// two additional frames of encoder delay and padding. Accept that difference
// only for the very same standard-quality file declared by the public listing.
export function matchesReleaseMedia(release: PublicRelease, item: Row, durationMs: number): boolean {
  const { time, size, br } = item;
  if (typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0 ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 ||
      typeof br !== 'number' || !Number.isSafeInteger(br) || br <= 0 ||
      Math.abs(size * 8000 / br - durationMs) > 3000) return false;
  if (release.verifiedBitrate !== undefined) {
    return item.type === 'mp3' && time === durationMs && size === release.standardBytes && br === release.verifiedBitrate;
  }
  if (time === durationMs) return true;
  return time > durationMs && time - durationMs <= Math.ceil(2 * 1152 * 1000 / 44100) &&
    br === 128000 && size === release.standardBytes && item.type === 'mp3';
}
