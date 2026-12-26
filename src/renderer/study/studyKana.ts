type KanaUnit = { text: string; romaji: string };

const sounds = new Map<string, string>();
for (const row of [
  'あいうえお a i u e o',
  'かきくけこ ka ki ku ke ko',
  'がぎぐげご ga gi gu ge go',
  'さしすせそ sa shi su se so',
  'ざじずぜぞ za ji zu ze zo',
  'たちつてと ta chi tsu te to',
  'だぢづでど da ji zu de do',
  'なにぬねの na ni nu ne no',
  'はひふへほ ha hi fu he ho',
  'ばびぶべぼ ba bi bu be bo',
  'ぱぴぷぺぽ pa pi pu pe po',
  'まみむめも ma mi mu me mo',
  'やゆよ ya yu yo',
  'らりるれろ ra ri ru re ro',
  'わゐゑをん wa i e o n',
  'ぁぃぅぇぉゃゅょゎゕゖ a i u e o ya yu yo wa ka ke',
  'ゔヷヸヹヺ vu va vi ve vo'
]) {
  const [kana, ...syllables] = row.split(' ');
  Array.from(kana).forEach((letter, i) => sounds.set(letter, syllables[i]));
}

// One mora can span two written characters. Keep both under a single reading.
for (const [kana, stem] of Object.entries({
  き: 'ky',
  ぎ: 'gy',
  し: 'sh',
  じ: 'j',
  ち: 'ch',
  ぢ: 'j',
  に: 'ny',
  ひ: 'hy',
  び: 'by',
  ぴ: 'py',
  み: 'my',
  り: 'ry',
  て: 'ty',
  で: 'dy',
  ふ: 'fy',
  ゔ: 'vy'
})) {
  for (const [suffix, vowel] of [
    ['ゃ', 'a'],
    ['ゅ', 'u'],
    ['ょ', 'o'],
    ['ぇ', 'e']
  ]) {
    sounds.set(kana + suffix, stem + vowel);
  }
}
for (const [kana, sound] of Object.entries({
  いぇ: 'ye',
  うぃ: 'wi',
  うぇ: 'we',
  うぉ: 'wo',
  うゅ: 'wyu',
  くぁ: 'kwa',
  くぃ: 'kwi',
  くぇ: 'kwe',
  くぉ: 'kwo',
  くゎ: 'kwa',
  ぐぁ: 'gwa',
  ぐぃ: 'gwi',
  ぐぇ: 'gwe',
  ぐぉ: 'gwo',
  ぐゎ: 'gwa',
  すぃ: 'si',
  ずぃ: 'zi',
  つぁ: 'tsa',
  つぃ: 'tsi',
  つぇ: 'tse',
  つぉ: 'tso',
  てぃ: 'ti',
  でぃ: 'di',
  とぅ: 'tu',
  どぅ: 'du',
  ふぁ: 'fa',
  ふぃ: 'fi',
  ふぇ: 'fe',
  ふぉ: 'fo',
  ゔぁ: 'va',
  ゔぃ: 'vi',
  ゔぇ: 've',
  ゔぉ: 'vo'
})) {
  sounds.set(kana, sound);
}

const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' });
const hiragana = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[ァ-ヶ]/gu, (ch) => String.fromCodePoint(ch.charCodeAt(0) - 0x60));

/** Preserve the exact lyric text, including decomposed accents and half-width katakana. */
export function kanaUnits(text: string): KanaUnit[] {
  const letters = Array.from(graphemes.segment(text), ({ segment }) => segment);
  const kana = letters.map(hiragana);
  const units: KanaUnit[] = [];
  for (let i = 0; i < letters.length; i++) {
    const current = kana[i];
    const pair = kana[i + 1] && sounds.get(current + kana[i + 1]);
    if (pair) {
      units.push({ text: letters[i] + letters[i + 1], romaji: pair });
      i++;
      continue;
    }
    let romaji = sounds.get(current) ?? '';
    if (current === 'ー') {
      romaji = units.at(-1)?.romaji.match(/[aeiou]$/)?.[0] ?? '';
    } else if (current === 'っ') {
      const next = sounds.get(kana[i + 1]) ?? '';
      romaji = next.startsWith('ch') ? 't' : (next.match(/^[bcdfghjkmpqrstvwxyz]/)?.[0] ?? '');
    }
    units.push({ text: letters[i], romaji });
  }
  return units;
}

const spellings = new Map(Array.from(sounds.values(), (sound) => [sound, sound]));
for (const [variant, standard] of Object.entries({
  si: 'shi',
  zi: 'ji',
  ti: 'chi',
  di: 'ji',
  tu: 'tsu',
  du: 'zu',
  hu: 'fu',
  wo: 'o',
  dzu: 'zu'
})) {
  spellings.set(variant, standard);
}
for (const [variant, standard] of Object.entries({
  sy: 'sh',
  zy: 'j',
  jy: 'j',
  dy: 'j',
  ty: 'ch',
  cy: 'ch'
})) {
  for (const vowel of 'aueo') spellings.set(variant + vowel, standard + vowel);
}

function splitWord(word: string): string[] {
  const latin = word.normalize('NFD').replace(/([aeiou])[\u0302\u0304]/g, '$1$1');
  const units: string[] = [];
  for (let i = 0; i < latin.length;) {
    const ch = latin[i];
    const next = latin[i + 1];
    if (ch === 'm' && next && 'bmp'.includes(next)) {
      units.push('n');
      i++;
      continue;
    }
    if ((ch === next && /[bcdfghjkpqrstvwxyz]/.test(ch)) || latin.startsWith('tch', i)) {
      units.push(ch === 'c' ? 't' : ch);
      i++;
      continue;
    }
    let size = Math.min(3, latin.length - i);
    while (size > 0 && !spellings.has(latin.slice(i, i + size))) size--;
    // Do not leave a half-parsed English word shifting every following reading.
    if (!size) return [word];
    units.push(spellings.get(latin.slice(i, i + size))!);
    i += size;
  }
  return units;
}

/** Accept both spaced lyric syllables and joined words. Preserve unidentified Latin runs. */
export function splitRomaji(input: string): string[] {
  const latin = input
    .normalize('NFKC')
    .replace(/([A-Z]{2,})(?=[a-zāēīōū])/gu, '$1 ')
    .toLowerCase()
    .replace(/n['’](?=[aeiouyāēīōū])/gu, 'n ');
  return (latin.match(/[a-zāēīōūâêîôû]+(?:['’][a-z]+)*/gu) ?? []).flatMap(splitWord);
}
