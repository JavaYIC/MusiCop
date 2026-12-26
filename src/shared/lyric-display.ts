import type { TimedWord } from './timed-lyrics.js';

// Keep the source strings and word boundaries intact for matching and study annotations.
const ascii: Record<string, string> = {
  '‘': "'", '’': "'", '“': '"', '”': '"', '！': '!', '？': '?', '，': ',',
  '。': '.', '：': ':', '；': ';', '（': '(', '）': ')', '　': ' ',
};

export function latinLine(text: string): boolean {
  return /[a-z]/i.test(text) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}
export function displayPunctuation(text: string): string {
  return text.replace(/[‘’“”！？，。：；（）　]/g, c => ascii[c]);
}

export function longNote(word: TimedWord, next?: TimedWord): boolean {
  if (word.duration < 800 || !word.text.trim()) return false;
  return !next || /\s$/.test(word.text) || /^\s/.test(next.text) ||
    next.startTime - (word.startTime + word.duration) >= 250;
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
