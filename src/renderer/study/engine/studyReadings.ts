import { type OfflineLexicon, studyLemma } from './studyOfflineGloss.js';

const kana = /^[ぁ-ゖァ-ヺー]+$/u;
const han = /\p{Script=Han}/u;
const kanji = /^\p{Script=Han}$/u;
const kanaSuffix = /[ぁ-ゖァ-ヺー]+$/u;

function hiragana(text: string) {
  return text.replace(/[ァ-ヶ]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

// Lookup only: never alter the surface string or the offsets used by karaoke.
function fallbackSpelling(word: string) {
  return word
    .replace(/聲/gu, '声')
    .replace(/淚/gu, '涙')
    .replace(/觸/gu, '触')
    .replace(/觀/gu, '観')
    .replace(/[聽聴訊](?=[かきくけこい])/gu, '聞')
    .replace(/[観視看診](?=[るられろてたなまよず])/gu, '見');
}

// The compiled lexicon ranks entries, but aliases *within* an entry are in
// spelling order. Prefer the usual standalone readings to rarer alternatives.
const preferred = new Map(
  Object.entries({
    私: 'わたし',
    僕: 'ぼく',
    君: 'きみ',
    人: 'ひと',
    空: 'そら',
    夜: 'よる',
    前: 'まえ',
    声: 'こえ',
    涙: 'なみだ',
    誰: 'だれ',
    辛い: 'つらい',
    二人: 'ふたり',
    一人: 'ひとり',
    今日: 'きょう',
    明日: 'あした',
    昨日: 'きのう',
    夕日: 'ゆうひ',
    七夕: 'たなばた',
    本当: 'ほんとう',
    大切: 'たいせつ',
    日本: 'にほん',
    金色: 'きんいろ',
    立つ: 'たつ'
  })
);

// Compound matching only. Never use an isolated on-reading to pronounce an
// unknown word. Common bound morphemes often have no standalone dictionary entry.
const bound = new Map(
  Object.entries({
    世: 'せ せい',
    界: 'かい',
    東: 'とう',
    京: 'きょう けい',
    最: 'さい',
    高: 'こう',
    大: 'だい たい おお',
    好: 'す こう',
    自: 'じ',
    分: 'ぶん ふん ぷん',
    日: 'に にち じつ',
    生: 'せい しょう',
    先: 'せん',
    一: 'いち いっ',
    常: 'じょう',
    道: 'どう',
    定: 'てい',
    次: 'じ し',
    頭: 'とう と ず',
    気: 'き',
    持: 'も じ',
    笑: 'え しょう',
    顔: 'がお がん',
    名: 'な めい',
    真: 'しん',
    当: 'とう',
    間: 'かん',
    時: 'じ',
    心: 'しん',
    中: 'ちゅう じゅう',
    永: 'えい',
    遠: 'えん',
    葉: 'ば は よう',
    写: 'しゃ',
    季: 'き',
    記: 'き',
    憶: 'おく',
    予: 'よ',
    由: 'ゆう',
    未: 'み',
    来: 'らい き こ く',
    思: 'おも',
    言: 'い ゆ',
    聴: 'き ちょう',
    聞: 'き ぶん',
    観: 'み かん',
    見: 'み けん',
    行: 'い ゆ こう'
  })
);

interface ReadingIndex {
  // Keep one reference for most entries instead of allocating 200k small arrays.
  aliases: (string | undefined)[];
  related: Map<string, string[]>;
  derived: Map<string, string[]>;
}

const indexes = new WeakMap<OfflineLexicon, ReadingIndex>();

function indexFor(dictionary: OfflineLexicon): ReadingIndex {
  const existing = indexes.get(dictionary);
  if (existing) return existing;
  const aliases = new Array<string | undefined>(dictionary.entries.length);
  const related = new Map<string, string[]>();
  for (const form in dictionary.forms) {
    if (kana.test(form)) {
      for (const id of dictionary.forms[form] ?? []) {
        aliases[id] = aliases[id] ? aliases[id] + ' ' + form : form;
      }
    } else if (form.length >= 2 && kanji.test(form[0])) {
      // A kanji's on-reading is often attested only as the second part of
      // a word (e.g. 値 in 数値, 同値). Index both directions in one pass.
      const pair = form.length === 2 && kanji.test(form[1]) && form[0] !== form[1];
      if (!pair && !kana.test(form.slice(1))) continue;
      for (const key of pair ? form : form[0]) {
        const terms = related.get(key);
        if (terms) terms.push(form);
        else related.set(key, [form]);
      }
    }
  }
  const index = { aliases, related, derived: new Map<string, string[]>() };
  indexes.set(dictionary, index);
  return index;
}

function direct(form: string, dictionary: OfflineLexicon, index: ReadingIndex): string[] {
  const primary = preferred.get(form);
  const result: string[] = primary ? [primary] : [];
  for (const id of dictionary.forms[form] ?? []) {
    const forms = index.aliases[id];
    if (forms) result.push(...hiragana(forms).split(' '));
  }
  return result;
}

function wordReadings(word: string, dictionary: OfflineLexicon, index: ReadingIndex) {
  const readings = new Set(direct(word, dictionary, index));
  if (word.length === 1 || !kanaSuffix.test(word)) return [...readings];

  // Reuse the gloss engine's verb/adjective analysis, replacing only the
  // okurigana. E.g. 食べる → たべる, 食べたくない → たべたくない.
  const lemma = studyLemma(word, dictionary);
  if (!lemma || word === lemma) return [...readings];
  if (lemma === '来る') {
    const stem = /^来(?:た|て|ま)/u.test(word) ? 'き' : /^来れ/u.test(word) ? 'く' : 'こ';
    readings.add(stem + word.slice(1));
    return [...readings];
  }
  const suffix = lemma.match(kanaSuffix)?.[0];
  if (!suffix) return [...readings];
  const stem = lemma.slice(0, -suffix.length);
  // A written auxiliary such as 過ぎる needs its own reading.
  if (!word.startsWith(stem) || !kana.test(word.slice(stem.length))) return [...readings];
  for (const reading of direct(lemma, dictionary, index)) {
    if (lemma === '行く' && word.startsWith('行っ') && reading === 'ゆく') continue;
    if (reading.endsWith(hiragana(suffix))) {
      readings.add(reading.slice(0, -suffix.length) + hiragana(word.slice(stem.length)));
    }
  }
  return [...readings];
}

// Only attach productive suffixes to a complete dictionary word. An unknown
// compound is not evidence for reading its characters in isolation.
const nounSuffixes = new Map(
  Object.entries({
    柄: 'がら',
    的: 'てき',
    性: 'せい',
    化: 'か',
    感: 'かん',
    観: 'かん',
    論: 'ろん'
  })
);

function extendedReadings(word: string, dictionary: OfflineLexicon, index: ReadingIndex) {
  const suffix = nounSuffixes.get(word.slice(-1));
  if (suffix && /^\p{Script=Han}{3,}$/u.test(word)) {
    return direct(word.slice(0, -1), dictionary, index).map((reading) => reading + suffix);
  }

  // Recover the omitted い in a lyrical stem (嬉し) or before すぎる.
  // Require an attested adjective, so a lone unclassified kanji stays silent.
  const excess = word.match(/(?:す|過)ぎ[ぁ-ゖ]*$/u)?.[0];
  if (excess || word.endsWith('し')) {
    const lemma = (excess ? word.slice(0, -excess.length) : word) + 'い';
    if (
      dictionary.forms[lemma]?.some((id) =>
        dictionary.entries[id][0].split(/[ ,]+/).includes('adj-i')
      )
    ) {
      return direct(lemma, dictionary, index)
        .filter((reading) => reading.endsWith('い'))
        .map((reading) => reading.slice(0, -1) + (excess?.replace('過', 'す') ?? ''));
    }
  }

  // A verb stem can be a homographic noun (離れ). Check the ます form to
  // obtain the verb's reading before adding the auxiliary.
  const ending = word.match(/難(?:い|く|かった|ければ)$/u)?.[0] ?? excess;
  if (ending) {
    const polite = word.slice(0, -ending.length) + 'ます';
    const readings = wordReadings(polite, dictionary, index).filter((r) => r.endsWith('ます'));
    const forms = excess
      ? [excess.replace('過', 'す')]
      : ['がた', 'にく'].map((r) => r + ending.slice(1));
    return readings.flatMap((reading) => forms.map((form) => reading.slice(0, -2) + form));
  }
  return [];
}

/** Kana candidates in reading order. The sung reading can override dictionary order. */
export function studyReadings(text: string, dictionary?: OfflineLexicon): string[] {
  const word = text.normalize('NFKC');
  if (kana.test(word)) return [hiragana(word)];
  if (!han.test(word)) return [];
  if (!dictionary) {
    const fallback = preferred.get(word);
    return fallback ? [fallback] : [];
  }
  const index = indexFor(dictionary);
  const exact = wordReadings(word, dictionary, index);
  if (exact.length) return exact;
  const alternative = fallbackSpelling(word);
  if (alternative !== word) {
    const variant = wordReadings(alternative, dictionary, index);
    if (variant.length) return variant;
  }
  const extended = extendedReadings(alternative, dictionary, index);
  if (extended.length) return [...new Set(extended)];

  // Reviewed blocks may include extra particles or auxiliaries (好きだ,
  // 笑いながら). Keep the longest attested prefix, never split unknown kanji.
  const tail = word.match(kanaSuffix)?.[0] ?? '';
  for (let n = 1; n <= Math.min(tail.length, 12); n++) {
    const prefix = alternative.slice(0, -n);
    const base = wordReadings(prefix, dictionary, index);
    const known = base.length ? base : extendedReadings(prefix, dictionary, index);
    if (known.length)
      return [...new Set(known)].map((reading) => reading + hiragana(tail.slice(-n)));
  }
  return [];
}

/** Split an already-known reading only. Require two independent compounds
 * before accepting a sound derived by removing another kanji's reading. */
export function studyKanjiReadings(char: string, dictionary?: OfflineLexicon): string[] {
  if (!kanji.test(char)) return [];
  const cached = dictionary && indexes.get(dictionary)?.derived.get(char);
  if (cached) return cached;
  const values = new Set(studyReadings(char, dictionary));
  for (const reading of bound.get(char)?.split(' ') ?? []) values.add(reading);
  if (!dictionary) return [...values];
  const index = indexFor(dictionary);
  const evidence = new Map<string, string>();
  for (const word of index.related.get(char) ?? []) {
    const first = word.startsWith(char);
    const other = first ? word.slice(1) : word[0];
    const literal = kana.test(other);
    const known = literal ? [hiragana(other)] : direct(other, dictionary, index);
    const boundReadings = bound.get(other);
    if (boundReadings) known.push(...boundReadings.split(' '));
    for (const reading of direct(word, dictionary, index)) {
      for (const part of known) {
        if (reading.length <= part.length) continue;
        if (first ? !reading.endsWith(part) : !reading.startsWith(part)) continue;
        const stem = first ? reading.slice(0, -part.length) : reading.slice(part.length);
        if (/^[ぁぃぅぇぉゃゅょゎっーん]/u.test(stem)) continue;
        const seen = evidence.get(stem);
        if (literal || (seen && seen !== other)) values.add(stem);
        else evidence.set(stem, other);
      }
    }
  }
  const result = [...values];
  index.derived.set(char, result);
  return result;
}
