// Adapts the user-supplied word-lyrics engine to MusiCop's original text offsets.
import { offlineStudyLine, type OfflineLexicon, type StudyWord } from '../../../shared/study/studyOfflineGloss.js';
import { studyRomaji, type ReadingUnit } from '../../../shared/study/studyRomaji.js';
import { studyReadings } from '../../../shared/study/studyReadings.js';

export type StudyInput = { text: string; pronunciation?: string };
export interface StudyBlock extends StudyWord {
  units: ReadingUnit[];
  lookup?: string;
}
export type StudyRows = (StudyBlock[] | undefined)[];
export interface StudyRequest {
  id: number;
  songId: string;
  lines: StudyInput[];
}
export interface StudyResponse {
  id: number;
  rows?: StudyRows;
}

type Review = ReadonlyMap<string, StudyWord[]>;
const compact = (value: string) => value.replace(/\s/gu, '').replace(/（/g, '(').replace(/）/g, ')');
const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

// A correction belongs to one song and one exact line. Only the meaning is
// imported; the visible text, punctuation, spaces and timing stay the player's.
export function parseReview(value: unknown, songId: string): Review | undefined {
  if (!value || typeof value !== 'object' || !/^[1-9]\d{0,18}$/.test(songId)) return;
  const data = value as { version?: unknown; songId?: unknown; lines?: unknown };
  if (data.version !== 1 || String(data.songId) !== songId || !Array.isArray(data.lines)) return;
  const output = new Map<string, StudyWord[]>();
  for (const row of data.lines) {
    if (!Array.isArray(row) || !row.length || row.length > 250) continue;
    const words: StudyWord[] = [];
    for (const pair of row) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !compact(pair[0]) || pair[0].length > 120) break;
      const gloss = typeof pair[1] === 'string' ? pair[1].trim() : '';
      words.push({ text: pair[0], gloss: gloss.length <= 60 ? gloss : undefined });
    }
    if (words.length === row.length && words.some(word => word.gloss)) {
      output.set(compact(words.map(word => word.text).join('')), words);
    }
  }
  return output.size ? output : undefined;
}

function reviewedWords(text: string, review: Review | undefined): StudyWord[] | undefined {
  const row = review?.get(compact(text));
  if (!row) return;
  const result: StudyWord[] = [];
  let offset = 0;
  for (const word of row) {
    const space = /^\s+/u.exec(text.slice(offset))?.[0];
    if (space) {
      result.push({ text: space });
      offset += space.length;
    }
    const start = offset;
    let length = compact(word.text).length;
    while (length && offset < text.length) {
      if (!/\s/u.test(text[offset++])) length--;
    }
    result.push({ text: text.slice(start, offset), gloss: word.gloss });
  }
  if (offset < text.length) result.push({ text: text.slice(offset) });
  return result;
}

function annotate(words: StudyWord[], romanized: string | undefined, dictionary: OfflineLexicon): StudyBlock[] {
  const readings = studyRomaji(words, romanized, dictionary);
  return words.map((word, i) => {
    const units = readings[i];
    if (!japanese.test(word.text)) {
      return { ...word, units, lookup: word.gloss ? [word.text, word.gloss].join('\n') : undefined };
    }
    const kana = studyReadings(word.text, dictionary)[0];
    const romaji = units.map(unit => unit.romaji).join('');
    const pronunciation = [kana !== word.text && kana, romaji].filter(Boolean).join(' · ');
    const lookup = [word.text, pronunciation, word.gloss, word.note].filter(Boolean).join('\n');
    return { ...word, units, lookup };
  });
}

export function annotateLyrics(lines: StudyInput[], dictionary: OfflineLexicon, review?: Review): StudyRows {
  const text = lines.map(line => line.text);
  return lines.map((line, index) => {
    // Mixed-language songs may have a reviewed English chorus. Keep those
    // corrections, but never generate a Japanese reading for an English line.
    const reviewed = reviewedWords(line.text, review);
    if (!reviewed && !japanese.test(line.text)) return;
    const words = reviewed ?? offlineStudyLine(line.text, dictionary, {
      previous: text.slice(Math.max(0, index - 2), index).join(' '),
      next: text.slice(index + 1, index + 3).join(' '),
    });
    const blocks = annotate(words, line.pronunciation, dictionary);
    if (blocks.map(block => block.units.map(unit => unit.text).join('')).join('') === line.text) return blocks;
  });
}
