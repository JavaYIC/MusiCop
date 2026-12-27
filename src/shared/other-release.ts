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

// Duration and title alone cannot disambiguate compilations, live takes or remasters.
// Require independent audio descriptors at multiple bitrates and reject any conflict.
function sameEncodings(source: Row, other: Row): boolean {
  const matched = new Set<number>();
  for (const level of formats) {
    const a = objectRow(source[level]), b = objectRow(other[level]);
    if (!a || !b) continue;
    if (a.br !== b.br || a.size !== b.size || a.vd !== b.vd) return false;
    if (typeof a.br === 'number' && a.br >= 64000 && Number.isSafeInteger(a.br) &&
        typeof a.size === 'number' && a.size > 0 && Number.isSafeInteger(a.size) &&
        Number.isSafeInteger(a.vd) && a.vd !== 0) matched.add(a.br);
  }
  return matched.size >= 2;
}

// Trust only the provider's own catalogue, including an exact source row in the
// same response. Only independently public listings are eligible for a fresh check.
export function findPublicRelease(track: Song, rows: unknown): string | undefined {
  if (track.source !== 'netease' || !Array.isArray(rows) || !track.durationMs || !text(track.title) ||
      !text(track.album) || hasEdition(track.title) || hasEdition(track.album)) return;
  const list = rows.slice(0, 40).map(objectRow).filter((r): r is Row => !!r);
  const original = list.find(r => validId(r.id) && String(r.id) === track.id);
  if (!original || original.dt !== track.durationMs || text(original.name) !== text(track.title) ||
      text(objectRow(original.al)?.name) !== text(track.album)) return;
  const ids = artists(original);
  if (!ids) return;
  const names = (original.ar as unknown[]).map(a => text(objectRow(a)?.name)).join(' / ');
  if (!names || names !== text(track.artist)) return;
  const isrc = normalizeIsrc(original.isrc ?? original.ISRC);
  if (isrc && track.isrc && isrc !== normalizeIsrc(track.isrc)) return;
  for (const row of list) {
    if (!validId(row.id) || row.id === original.id || row.dt !== original.dt ||
        text(row.name) !== text(original.name) || artists(row) !== ids) continue;
    const album = text(objectRow(row.al)?.name);
    if (!album || hasEdition(album) || (row.fee !== 0 && row.fee !== 8)) continue;
    const pl = objectRow(row.privilege)?.pl;
    if (typeof pl !== 'number' || !Number.isFinite(pl) || pl < 128000 || row.noCopyrightRcmd) continue;
    const other = normalizeIsrc(row.isrc ?? row.ISRC);
    const target = isrc ?? normalizeIsrc(track.isrc);
    if (other && target && other !== target) continue;
    if (sameEncodings(original, row)) return String(row.id);
  }
}
