import { readYrc } from './timed-lyrics.js';

// Only an explicitly verified catalogue release can trigger a second lyric request.
export function releaseForTiming(
  source?: string, media?: { publicRelease?: boolean; releaseSongId?: string },
): string | undefined {
  const id = media?.releaseSongId;
  if (source === 'netease' && media?.publicRelease === true && typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)) return id;
}

function label(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

// Only compare two native lyric sheets for an already verified same-recording
// stream. Never manufacture timings from LRC or copy a different release's text.
export function releaseOffsetMs(selected?: string, playing?: string): number {
  if (!selected || !playing || selected === playing) return 0;
  const source = readYrc(selected), target = readYrc(playing);
  if (source.length < 5 || source.length !== target.length) return 0;

  const lines: { text: string; time: number; delta: number }[] = [];
  for (const [i, line] of source.entries()) {
    const other = target[i];
    const text = label(line.text);
    if (!text || text !== label(other.text) || line.words.length !== other.words.length) continue;
    const shifts: number[] = [];
    for (const [j, word] of line.words.entries()) {
      const matched = other.words[j];
      const text = label(word.text);
      if (word.duration && matched.duration && text && text === label(matched.text)) {
        shifts.push(word.startTime - matched.startTime);
      }
    }
    if (!shifts.length || shifts.length < line.words.length * 0.8) continue;
    const delta = median(shifts);
    if (shifts.filter(n => Math.abs(n - delta) <= 100).length >= line.words.length * 0.8) {
      lines.push({ text, time: line.words[0].startTime, delta });
    }
  }
  if (lines.length < 5) return 0;

  // Vote once per line so a long refrain or an incorrect ending cannot dominate.
  // A real timebase change should persist through most of the recording.
  const center = median(lines.map(line => line.delta));
  const stable = lines.filter(line => Math.abs(line.delta - center) <= 100);
  if (stable.length < 5 || stable.length < source.length * 0.8 ||
      new Set(stable.map(line => line.text)).size < 3 ||
      stable.at(-1)!.time - stable[0].time < 20_000) return 0;

  // Prefer the quartile nearest zero when editions disagree by a few frames.
  const ordered = stable.map(line => line.delta).sort((a, b) => Math.abs(a) - Math.abs(b));
  const offset = Math.round(ordered[Math.floor((ordered.length - 1) / 4)]);
  return Math.abs(offset) >= 150 && Math.abs(offset) <= 2_000 ? offset : 0;
}
