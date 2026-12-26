import { kanaUnits, splitRomaji } from '../studyKana.js';
import type { OfflineLexicon, StudyWord } from './studyOfflineGloss.js';
import { studyKanjiReadings, studyReadings } from './studyReadings.js';

export type ReadingUnit = { text: string; romaji: string };
type Token = {
  block: number;
  text: string;
  kind: 'kana' | 'han' | 'literal';
  readings: string[][];
};

const han = /[\p{Script=Han}々〆]/u;
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;
const sounds = (reading: string) =>
  kanaUnits(reading)
    .map((unit) => unit.romaji)
    .filter(Boolean);
const hiragana = (s: string) =>
  s.normalize('NFKC').replace(/[ァ-ヶ]/gu, (c) => String.fromCodePoint(c.charCodeAt(0) - 0x60));

// Extract only the readings of the kanji runs, keeping written kana as anchors.
// E.g. 取り戻す + とりもどす gives 取→と, 戻→もど.
function wordStems(runs: string[], reading: string) {
  const stems = new Map<number, string>();
  let start = 0;
  for (let i = 0; i < runs.length; i++) {
    const part = hiragana(runs[i]);
    if (!han.test(part)) {
      if (!reading.startsWith(part, start)) return;
      start += part.length;
      continue;
    }
    const next = runs[i + 1];
    const end = !next
      ? reading.length
      : i + 2 === runs.length
        ? reading.length - hiragana(next).length
        : reading.indexOf(hiragana(next), start + 1);
    if (end <= start) return;
    stems.set(i, reading.slice(start, end));
    start = end;
  }
  return start === reading.length ? stems : undefined;
}

function tokenize(word: StudyWord, block: number, dict?: OfflineLexicon): Token[] {
  const runs =
    word.text.match(
      /[\p{Script=Han}々〆]+|(?:[\p{Script=Hiragana}\p{Script=Katakana}ーﾞﾟ]|\u3099|\u309a)+|[a-zA-ZＡ-Ｚａ-ｚ]+|./gsu
    ) ?? [];
  const readings = han.test(word.text) ? studyReadings(word.text, dict) : [];
  const stems = readings.map((reading) => wordStems(runs, hiragana(reading)));
  return runs.flatMap((text, i): Token[] => {
    if (han.test(text)) {
      const options = new Set(stems.map((parts) => parts?.get(i)).filter((s): s is string => !!s));
      if (!options.size) for (const reading of studyReadings(text, dict)) options.add(reading);
      return [
        { block, text, kind: 'han', readings: Array.from(options, sounds).filter((r) => r.length) }
      ];
    }
    if (!kana.test(text)) {
      return [{ block, text, kind: 'literal', readings: [splitRomaji(text)] }];
    }
    return kanaUnits(text).map((unit) => {
      const choices = [unit.romaji];
      if (unit.text === 'は' || unit.text === 'へ') {
        const spoken = unit.text === 'は' ? 'wa' : 'e';
        if (word.text === unit.text) choices.unshift(spoken);
        else choices.push(spoken);
      }
      return { block, text: unit.text, kind: 'kana', readings: choices.map((c) => (c ? [c] : [])) };
    });
  });
}

// A dictionary boundary can fall immediately after a small tsu or just
// before a length mark. Neither has a sound in isolation.
function linkKana(tokens: Token[]) {
  for (const [i, token] of tokens.entries()) {
    if (token.kind !== 'kana' || token.readings[0]?.length) continue;
    const sign = hiragana(token.text);
    if (sign !== 'っ' && sign !== 'ー') continue;
    const neighbor = tokens[sign === 'っ' ? i + 1 : i - 1];
    if (!neighbor || neighbor.kind === 'literal') continue;
    const options = new Set<string>();
    for (const sound of neighbor.readings) {
      const first = sound[0] ?? '';
      const phoneme =
        sign === 'ー'
          ? sound.at(-1)?.match(/[aeiou]$/)?.[0]
          : first.startsWith('ch')
            ? 't'
            : first.match(/^[bcdfghjkmpqrstvwxyz]/)?.[0];
      if (phoneme) options.add(phoneme);
    }
    if (options.size) token.readings = Array.from(options, (sound) => [sound]);
  }
}

// Match the whole line, not the number of spaces in romalrc. A skipped word or a
// literal Latin phrase must not move all following readings one glyph to the left.
function alignLine(tokens: Token[], input: string[]) {
  const fallback = tokens.map((t) => t.readings[0] ?? []);
  if (!input.length || input.length > 320 || tokens.length > 256) return fallback;
  type Step = { cost: number; from: number; value: string[] };
  const rows: Step[][] = [];
  const n = input.length;
  let cost = Array.from({ length: n + 1 }, (_, i) => i);
  for (const token of tokens) {
    const row: Step[] = [];
    const kanji = token.kind === 'han';
    const max = kanji ? Math.min(18, Array.from(token.text).length * 4) : 0;
    const preferred = token.readings[0] ?? [];
    for (let j = 0; j <= n; j++) {
      let best: Step = {
        cost: cost[j] + (token.kind === 'literal' ? 0.15 : 1),
        from: j,
        value: preferred
      };
      if (j && row[j - 1].cost + 1 < best.cost) {
        best = { ...row[j - 1], cost: row[j - 1].cost + 1 };
      }
      for (const option of token.readings) {
        const start = j - option.length;
        if (start < 0 || cost[start] >= best.cost) continue;
        if (
          option.every(
            (s, k) =>
              s === input[start + k] ||
              (s === 'u' && input[start + k] === 'o' && input[start + k - 1]?.endsWith('o'))
          )
        ) {
          best = { cost: cost[start], from: start, value: option };
        }
      }
      // A singer's chosen reading can differ from the dictionary (including names).
      for (let start = j - 1; start >= Math.max(0, j - max); start--) {
        if (!/^(?:[a-z]{0,2}[aeiou]|[b-df-hj-np-tv-z])$/.test(input[start])) break;
        const mismatch = Math.abs(j - start - (preferred.length || token.text.length));
        const price = cost[start] + (preferred.length ? 0.75 : 0.35) + mismatch * 0.06;
        if (price < best.cost) best = { cost: price, from: start, value: input.slice(start, j) };
      }
      row.push(best);
    }
    rows.push(row);
    cost = row.map((s) => s.cost);
  }
  // Out-of-sync providers sometimes attach a neighbouring line instead.
  if (cost[n] > Math.max(0.95, n * 0.45)) return fallback;
  let j = n;
  return rows
    .reverse()
    .map((row) => {
      const step = row[j];
      j = step.from;
      return step.value;
    })
    .reverse();
}

// A compound may have more morae than characters. Only split where a complete
// reading can be reconstructed. Irregular readings such as 今日 stay together.
function kanjiUnits(text: string, sound: string[], dict?: OfflineLexicon): ReadingUnit[] {
  const chars = Array.from(text);
  const whole = [{ text, romaji: sound.join('') }];
  if (chars.length < 2 || sound.length < chars.length || chars.length > 12) return whole;
  // The native counter 人 is read ri here. Standalone fu and the historical
  // counter tari would otherwise produce a second, misleading boundary.
  if (
    (text === '一人' && whole[0].romaji === 'hitori') ||
    (text === '二人' && whole[0].romaji === 'futari')
  ) {
    return [
      { text: chars[0], romaji: sound.slice(0, -1).join('') },
      { text: '人', romaji: 'ri' }
    ];
  }
  // null means more than one valid path reaches this boundary. Carry that
  // ambiguity forward rather than accepting whichever path came first.
  let paths = new Map<number, ReadingUnit[] | null>([[0, []]]);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const next = new Map<number, ReadingUnit[] | null>();
    const choices = new Set<string>();
    for (const reading of studyKanjiReadings(c === '々' && i ? chars[i - 1] : c, dict)) {
      const raw = sounds(reading).join('');
      // A final small tsu takes its consonant from the next kanji (学・校).
      if (reading.endsWith('っ')) {
        for (const tail of ['k', 's', 't', 'p']) choices.add(raw + tail);
      } else {
        choices.add(raw);
        // Compound voicing, e.g. 紙 kami → gami in 手紙.
        if (i > 0) {
          const voiced = reading.replace(/^[かきくけこさしすせそたちつてとはひふへほ]/u, (ch) =>
            String.fromCharCode(ch.charCodeAt(0) + 1)
          );
          if (voiced !== reading) choices.add(sounds(voiced).join(''));
        }
      }
    }
    for (const [start, units] of paths) {
      const limit = sound.length - (chars.length - i - 1);
      for (let end = start + 1; end <= limit; end++) {
        const romaji = sound.slice(start, end).join('');
        if (choices.has(romaji)) {
          next.set(end, next.has(end) || !units ? null : [...units, { text: c, romaji }]);
        }
      }
    }
    if (!next.size) return whole;
    paths = next;
  }
  return paths.get(sound.length) ?? whole;
}

/** The outer array follows study words; the inner array follows written units. */
export function studyRomaji(
  words: StudyWord[],
  romanized = '',
  dict?: OfflineLexicon
): ReadingUnit[][] {
  const tokens = words.flatMap((word, i) => tokenize(word, i, dict));
  linkKana(tokens);
  const readings = alignLine(tokens, splitRomaji(romanized));
  const result = words.map((): ReadingUnit[] => []);
  tokens.forEach(({ block, text, kind }, i) => {
    const sound = readings[i];
    if (kind === 'han') result[block].push(...kanjiUnits(text, sound, dict));
    else result[block].push({ text, romaji: kind === 'literal' ? '' : sound.join('') });
  });
  return result;
}
