import type { TimedWord, WordLine } from './timed-lyrics.js';

// Keep the source strings and word boundaries intact for matching and study annotations.
const ascii: Record<string, string> = {
  '‘': "'", '’': "'", '“': '"', '”': '"', '！': '!', '？': '?', '，': ',',
  '。': '.', '：': ':', '；': ';', '（': '(', '）': ')', '　': ' ',
};

export function latinLine(text: string): boolean {
  return /[a-z]/i.test(text) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}

// A timestamp may describe an entire phrase. Give the whole token an onset
// only for single characters and single Latin words, never an entire line.
export function singleVocal(text: string): boolean {
  const value = text.trim();
  return /^.\p{M}*$/u.test(value) ||
    (/\p{Script=Latin}/u.test(value) && /^[\p{Script=Latin}\p{M}\p{N}\p{P}]+$/u.test(value));
}

export function displayPunctuation(text: string): string {
  return text.replace(/[‘’“”！？，。：；（）　]/g, c => ascii[c]);
}

export function longNote(word: TimedWord, next?: TimedWord): boolean {
  if (word.duration < 800 || !word.text.trim()) return false;
  return !next || /\s$/.test(word.text) || /^\s/.test(next.text) ||
    next.startTime - (word.startTime + word.duration) >= 250;
}

// A line stamp can introduce a verse early or arrive after its first word.
// Keep the source stamps for translation. Only the display clock moves.
export function displayCueTimes(lines: readonly WordLine[], timed: boolean): number[] {
  if (!timed) return lines.map(line => line.time);
  const times: number[] = [];
  for (const line of lines) {
    const first = line.words[0]?.startTime / 1000;
    const previous = times.at(-1) ?? -1;
    times.push(first < line.time && first > previous ? first : line.time);
  }
  for (let i = 1; i < lines.length; i++) {
    const first = lines[i].words[0]?.startTime / 1000;
    if (!(first > times[i]) || !lines[i - 1].words.length) continue;
    // Don't erase a sung ending just because the next line's LRC cue
    // anticipates its YRC. An overlapping new vocal still takes priority.
    const end = lines[i - 1].words.reduce((max, w) => Math.max(max, w.startTime + w.duration), 0) / 1000;
    const change = Math.min(first, end);
    if (change > times[i] && change < (times[i + 1] ?? Infinity)) times[i] = change;
  }
  return times;
}

export function activeCue(times: readonly number[], time: number): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    // Re-applying a decimal offset after seek can put the clock a few ulps before a cue.
    if (times[middle] <= time + 1e-8) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

// Positive offsets display the lyrics early. Seeking must apply the inverse transform.
export function cueRange(times: readonly number[], index: number, offset: number) {
  const start = Math.max(0, times[index] - offset);
  const end = (times[index + 1] ?? Infinity) - offset;
  return { start, end };
}
