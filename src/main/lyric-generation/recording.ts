import type { Song } from '../../shared/contracts.js';
import type { GenerationInput } from '../../shared/lyric-generation.js';
import { normalizeIsrc } from '../../shared/recording.js';

export const nameKey = (text?: string) => (text ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const close = (a: number, b: number) => Math.abs(a - b) <= Math.min(1000, a * 0.01);

// Retain version labels such as Live, Unplugged, and instrumental. A catalog
// refresh changing the recording under a stale queue item must fail closed.
export function sameSelection(input: GenerationInput, song: Song): boolean {
  return input.source === song.source && input.id === song.id &&
    nameKey(input.title) === nameKey(song.title) && nameKey(input.artist) === nameKey(song.artist) &&
    close(input.durationMs, song.durationMs);
}

export function sameRecording(target: Song, candidate: Song, codes: readonly string[]): boolean {
  if (!target.artist.trim() || nameKey(target.title) !== nameKey(candidate.title) ||
      nameKey(target.artist) !== nameKey(candidate.artist) || !close(target.durationMs, candidate.durationMs)) return false;
  const expected = normalizeIsrc(target.isrc);
  if (expected && codes.length) return codes.every(code => normalizeIsrc(code) === expected);
  return !!target.album.trim() && nameKey(target.album) === nameKey(candidate.album);
}

// A file supplied by the user, a cached response or an authorized download can
// lack tags. If present, conflicting identity or a short clip disqualifies it.
export async function checkAlignmentTags(
  file: string, target: GenerationInput | Song, requireTags = false,
): Promise<boolean> {
  const { parseFile } = await import('music-metadata');
  const { common, format } = await parseFile(file, { skipCovers: true, duration: true });
  if (!format.container || !format.codec || format.hasVideo || format.hasAudio === false ||
      !format.duration || !close(target.durationMs, format.duration * 1000)) return false;
  const title = nameKey(common.title);
  const artist = nameKey(common.artist);
  if (requireTags && (!title || !artist)) return false;
  if ((title && title !== nameKey(target.title)) || (artist && artist !== nameKey(target.artist))) return false;
  const code = 'isrc' in target && normalizeIsrc(target.isrc);
  if (code && common.isrc?.length) return common.isrc.every(value => normalizeIsrc(value) === code);
  return !('album' in target && target.album && common.album) || nameKey(common.album) === nameKey(target.album);
}
