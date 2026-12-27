import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { maxLineWords, maxWords, readSofa, type TimedWord, type WordLine } from '../../shared/timed-lyrics.js';
import type { ReadingRequest } from './reading-worker.js';

interface AlignedWord {
  language?: unknown;
  phonemeLanguage?: unknown;
  phonemes?: unknown;
  phones?: unknown;
  moraCount?: unknown;
}

// A Japanese written character can cover several morae, or share one with a
// following small kana. Keep only measured boundaries between complete morae.
function readingFor(word: TimedWord, raw: AlignedWord) {
  const { phones, phonemes } = raw;
  if (raw.language !== 'ja' || (raw.phonemeLanguage && raw.phonemeLanguage !== 'ja') ||
      word.text.length < 2 || word.text.length > 32 ||
      !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]+$/u.test(word.text) ||
      !Array.isArray(phones) || !Array.isArray(phonemes) || phones.length !== phonemes.length ||
      phones.length < 2 || phones.length > 128) return;
  const glyphs = Array.from(word.text);
  if (glyphs.length < 2) return;
  const starts = new Map<number, number>();
  let pronunciation = '', cursor = word.startTime, boundary = true;
  for (const [i, part] of phones.entries()) {
    if (!part || typeof part !== 'object') return;
    const { phone, start, end } = part;
    if (typeof phone !== 'string' || !/^[a-zA-Z]{1,4}$/.test(phone) || phone !== phonemes[i] ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < cursor || end <= start || (!i && start !== cursor)) return;
    if (boundary) starts.set(pronunciation.length, start);
    pronunciation += phone.toLowerCase();
    boundary = /^(?:[aiueo]|N|cl)$/.test(phone);
    cursor = end;
  }
  if (!boundary || starts.size !== raw.moraCount || starts.size < glyphs.length ||
      cursor !== word.startTime + word.duration) return;
  starts.set(pronunciation.length, cursor);
  return { word, glyphs, starts, pronunciation };
}

async function readings(requests: ReadingRequest[], signal: AbortSignal): Promise<number[][]> {
  signal.throwIfAborted();
  const worker = new Worker(path.join(__dirname, 'reading-worker.js'), { workerData: requests, env: {} });
  const stop = () => { void worker.terminate(); };
  const timeout = setTimeout(stop, 15_000);
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await new Promise<number[][]>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => resolve([]));
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
    await worker.terminate();
  }
}

/** Validate the original timeline first. Optional phone detail can refine a
 * word but can never move its endpoints or invalidate an otherwise usable file. */
export async function generationLines(raw: unknown, signal: AbortSignal): Promise<WordLine[]> {
  const lines = readSofa(raw);
  const source = raw as { language?: unknown; lines: { words: AlignedWord[] }[] };
  if (source.language !== 'ja') return lines;
  const groups = lines.flatMap((line, i) => line.words.map((word, j) =>
    readingFor(word, source.lines[i].words[j]))).filter(group => group !== undefined);
  if (!groups.length) return lines;
  const requests = groups.map(({ word, pronunciation }) => ({ text: word.text, pronunciation }));
  const sizes = await readings(requests, signal).catch(() => []);
  signal.throwIfAborted();
  const replacement = new Map<TimedWord, TimedWord[]>();
  for (const [index, { word, glyphs, starts, pronunciation }] of groups.entries()) {
    const lengths = sizes[index];
    if (lengths?.length !== glyphs.length) continue;
    const units: TimedWord[] = [];
    let offset = 0;
    for (const [i, text] of glyphs.entries()) {
      const startTime = starts.get(offset);
      offset += lengths[i];
      const end = starts.get(offset);
      if (startTime === undefined || end === undefined || end <= startTime) break;
      units.push({ text, startTime, duration: end - startTime });
    }
    if (offset === pronunciation.length && units.length === glyphs.length) replacement.set(word, units);
  }
  let remaining = maxWords - lines.reduce((n, line) => n + line.words.length, 0);
  for (const line of lines) {
    const words = line.words.flatMap(word => replacement.get(word) ?? word);
    const extra = words.length - line.words.length;
    if (words.length <= maxLineWords && extra <= remaining) {
      line.words = words;
      remaining -= extra;
    }
  }
  return lines;
}
