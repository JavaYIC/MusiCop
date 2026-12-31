import type { TimedLine } from './lyrics.js';

// Musical cues are in seconds. Native YRC and SOFA both use absolute milliseconds.
export interface TimedWord {
  text: string;
  startTime: number;
  duration: number;
}

export interface WordLine extends TimedLine {
  words: TimedWord[];
}

const maxMs = 86_400_000;
const maxLines = 2_048;
const maxLineText = 2_048;
export const maxLineWords = 512;
export const maxWords = 25_000;

function yrcLine(row: string): WordLine | undefined {
  const header = /^\[(\d{1,8}),(\d{1,8})\]/.exec(row);
  if (!header || row.length > 16_384) return;
  const start = Number(header[1]), end = start + Number(header[2]);
  if (end > maxMs || end <= start) return;

  // Split only on full timing tags. Parentheses and spaces in the sung text are literal.
  const tags = [...row.matchAll(/\((\d{1,8}),(\d{1,8}),\d{1,8}\)/g)];
  if (!tags.length || tags.length > maxLineWords || tags[0].index !== header[0].length) return;
  const words: TimedWord[] = [];
  let cursor = start;
  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i];
    const startTime = Number(tag[1]), duration = Number(tag[2]);
    const text = row.slice(tag.index! + tag[0].length, tags[i + 1]?.index);
    if (startTime < cursor || startTime + duration > end + 50 || startTime + duration > maxMs) return;
    cursor = startTime;
    if (text) words.push({ text, startTime, duration });
  }
  if (!words.some(word => word.duration && word.text.trim())) return;
  words[0].text = words[0].text.trimStart();
  words[words.length - 1].text = words[words.length - 1].text.trimEnd();
  const text = words.map(word => word.text).join('');
  if (text.length > maxLineText) return;
  return { time: start / 1000, text, words: words.filter(word => word.text) };
}

/** Invalid or non-YRC rows have no effect on ordinary LRC playback. */
export function readYrc(raw: string): WordLine[] {
  if (typeof raw !== 'string' || raw.length > 1_000_000) return [];
  const result: WordLine[] = [];
  let total = 0;
  for (const [row] of raw.matchAll(/[^\r\n]+/g)) {
    const line = yrcLine(row.trim());
    if (!line) continue;
    total += line.words.length;
    if (total > maxWords || result.length >= maxLines) return [];
    result.push(line);
  }
  return result.sort((a, b) => a.time - b.time);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// Some aligners omit quotation marks or normalize punctuation. Preserve each
// measured word and its phoneme index. attachTiming restores the exact LRC
// punctuation for display. Never allow a changed letter, kana, digit or symbol.
export function alignedLine(text: string, words: TimedWord[]): WordLine {
  const body = words.map(word => word.text).join('');
  const spoken = (value: string) => value.replace(/[\p{P}\s]/gu, '');
  if (!words.length || !body.trim() || body.length > maxLineText || /[\r\n]/.test(text) ||
      (body !== text && (!spoken(body) || spoken(body) !== spoken(text)))) throw new Error('Alignment text changed');
  return { time: words[0].startTime / 1000, text: body, words };
}

/** A generated file is atomic: never cache part of a failed or inconsistent alignment. */
export function readSofa(raw: unknown): WordLine[] {
  const data = record(raw);
  const check = record(data.timelineValidation);
  const quality = record(data.qualityValidation).passed;
  if (!Array.isArray(data.lines) || !data.lines.length || data.lines.length > maxLines ||
      check.overlapsAfter !== 0 || check.allWordsRetained !== true || check.allLinesRetained !== true ||
      quality === false || (data.language === 'ja' && quality !== true)) {
    throw new Error('Unverified alignment');
  }
  let cursor = 0;
  let total = 0;
  return data.lines.map(item => {
    const line = record(item);
    if (typeof line.text !== 'string' || line.text.length > maxLineText || !line.text.trim() ||
        !Array.isArray(line.words) || !line.words.length || line.words.length > maxLineWords ||
        (total += line.words.length) > maxWords) throw new Error('Invalid alignment line');
    const words: TimedWord[] = line.words.map(value => {
      const { text, start, end } = record(value);
      if (typeof text !== 'string' || !text.length || text.length > maxLineText || /[\r\n]/.test(text) ||
          typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) ||
          start < cursor || end <= start || end > maxMs) throw new Error('Invalid alignment interval');
      cursor = end;
      return { text, startTime: start, duration: end - start };
    });
    return alignedLine(line.text, words);
  });
}

function key(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
}

// Assign original LRC punctuation and spacing to timed segments. The result must join
// back to the exact visible string so annotation offsets stay valid in study mode.
function projectWords(text: string, source: WordLine): TimedWord[] {
  if (source.text === text) return source.words;
  const boundaries: number[] = [];
  let position = 0;
  for (const glyph of text) {
    for (const _ of key(glyph)) boundaries.push(position);
    position += glyph.length;
  }
  boundaries.push(text.length);
  const result: TimedWord[] = [];
  let start = 0, count = 0;
  for (const word of source.words) {
    const length = Array.from(key(word.text)).length;
    if (!length) continue;
    count += length;
    const end = boundaries[count];
    if (end === undefined || end <= start) return [];
    result.push({ ...word, text: text.slice(start, end) });
    start = end;
  }
  return start === text.length ? result : [];
}

/** Preserve line times for translation and romaji. Match each occurrence at most once. */
export function attachTiming(lines: readonly TimedLine[], timing: WordLine[]): WordLine[] {
  if (!lines.some(line => line.text.trim())) return timing;
  const result: WordLine[] = lines.map(line => ({ ...line, words: [] }));
  if (!timing.length) return result;
  // Some providers retime the first and last LRC cue by several seconds.
  // Allow that drift only when the complete, ordered transcript agrees.
  const sung = result.filter(line => line.text.trim());
  if (sung.length >= 3 && sung.length === timing.length && sung.every((cue, index) =>
    cue.text.length <= maxLineText && Math.abs(cue.time - timing[index].time) <= 6 &&
    key(cue.text) === key(timing[index].text))) {
    sung.forEach((cue, index) => { cue.words = projectWords(cue.text, timing[index]); });
    return result;
  }
  const candidates = new Map<string, { rows: WordLine[]; cues: WordLine[] }>();
  for (const line of timing) {
    const name = key(line.text);
    if (!name) continue;
    let group = candidates.get(name);
    if (!group) candidates.set(name, group = { rows: [], cues: [] });
    group.rows.push(line);
  }
  for (const line of result) {
    if (line.text.length <= maxLineText) candidates.get(key(line.text))?.cues.push(line);
  }
  // Compare both directions: an omitted chorus line must not take a better
  // match away from the following line with identical lyrics.
  for (const { rows, cues } of candidates.values()) {
    let next = 0;
    for (let i = 0; i < cues.length && next < rows.length; i++) {
      const cue = cues[i];
      const distance = (row: WordLine) => Math.abs(row.time - cue.time);
      while (rows[next + 1] && distance(rows[next + 1]) < distance(rows[next])) next++;
      const row = rows[next];
      if (distance(row) > 2 || (cues[i + 1] && Math.abs(cues[i + 1].time - row.time) < distance(row))) continue;
      cue.words = projectWords(cue.text, row);
      next++;
    }
  }
  return result;
}

export function wordProgress(word: Pick<TimedWord, 'startTime' | 'duration'>, timeMs: number): number {
  if (!Number.isFinite(timeMs) || timeMs < word.startTime) return 0;
  if (word.duration <= 0) return 1;
  return Math.min(1, (timeMs - word.startTime) / word.duration);
}
