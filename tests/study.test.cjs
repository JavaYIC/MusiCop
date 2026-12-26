const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { gunzipSync } = require('node:zlib');
const { hasStudyJapanese } = require('../.test-build/renderer/study/language.js');
const { annotateLyrics, parseReview } = require('../.test-build/renderer/study/engine/index.js');
const { studyReadings } = require('../.test-build/renderer/study/engine/studyReadings.js');

const bytes = readFileSync(path.join(__dirname, '../assets/study-lexicon.json.gz'));
const dictionary = JSON.parse(gunzipSync(bytes));
const textOf = blocks => blocks.flatMap(word => word.units.map(unit => unit.text)).join('');
const pronunciation = block => block.units.map(unit => unit.romaji).join('');

test('study mode recognizes Japanese lyrics and compatible readings, not unrelated punctuation', () => {
  assert.ok(hasStudyJapanese('素敵な日々', []));
  assert.ok(hasStudyJapanese('', [{ text: '歌う' }]));
  assert.ok(hasStudyJapanese('東京', [{ text: '東京', pronunciation: 'Tōkyō' }]));
  assert.ok(!hasStudyJapanese('夜空', [{ text: '星光', pronunciation: 'xing guang' }]));
  assert.ok(!hasStudyJapanese('Live・2026', [{ text: '夜景' }]));
  assert.ok(!hasStudyJapanese('Live', [{ text: 'The stars above', pronunciation: 'the stars above' }]));
});

test('offline study separates particles, inflections and syllables without changing the sung text', () => {
  assert.equal(dictionary.version, 1);
  assert.ok(dictionary.entries.length > 200000);
  const [line, conjugated, english] = annotateLyrics([
    { text: '僕は君と歌う' }, { text: 'ここへ行こう、楽しかった！' }, { text: 'Music' },
  ], dictionary);
  assert.equal(textOf(line), '僕は君と歌う');
  assert.deepEqual(line.map(pronunciation), ['boku', 'wa', 'kimi', 'to', 'utau']);
  assert.equal(line[0].gloss, '我');
  assert.ok(line[0].lookup.includes('ぼく'));
  assert.equal(line[4].gloss, '唱歌');
  assert.equal(pronunciation(conjugated.find(block => block.text === '楽しかった')), 'tanoshikatta');
  assert.equal(english, undefined);
});

test('word boundaries stay aligned through punctuation, spaces, irregular readings and mixed scripts', () => {
  const inputs = [
    { text: '今日も空が青い' }, { text: 'いつか 🌸 きっと　夢を' },
    { text: 'なんだかんだ　言ったって　やっぱり　ラブSHY高！',
      pronunciation: 'na n da ka n da i tta tte ya ppa ri ra bu SHYko u!' },
  ];
  const rows = annotateLyrics(inputs, dictionary);
  assert.deepEqual(rows.map(textOf), inputs.map(input => input.text));
  assert.deepEqual(rows[0][0].units, [{ text: '今日', romaji: 'kyou' }]);
  assert.deepEqual(studyReadings('ｵｰﾊﾞｰﾋｰﾄ'), ['おーばーひーと']);
  assert.deepEqual(studyReadings('龍龘龘', dictionary), []);
});

test('reviewed meanings apply only to a matching song and line, preserving original spacing', () => {
  const data = { version: 1, songId: '123', lines: [
    [['僕', '校对释义'], ['は', '语气'], ['君', '你']], [[], ['歌う', '错误释义']],
  ] };
  assert.equal(parseReview(data, '124'), undefined);
  assert.equal(parseReview({ ...data, songId: '../123' }, '../123'), undefined);
  const review = parseReview(data, '123');
  assert.equal(review.size, 1);
  const [edited, ordinary] = annotateLyrics([{ text: '僕　は 君' }, { text: '僕は君と歌う' }], dictionary, review);
  assert.equal(textOf(edited), '僕　は 君');
  assert.equal(edited[0].gloss, '校对释义');
  assert.equal(ordinary[0].gloss, '我');
});

test('mixed-language choruses show reviewed glosses and lookup without inventing readings', () => {
  const review = parseReview({ version: 1, songId: '234', lines: [
    [['Sing', '唱歌'], ['again', '再一次']],
  ] }, '234');
  const [line, unmatched] = annotateLyrics([{ text: 'Sing again' }, { text: 'Sing it' }], dictionary, review);
  assert.equal(textOf(line), 'Sing again');
  assert.equal(line[0].gloss, '唱歌');
  assert.equal(line.at(-1).lookup, 'again\n再一次');
  assert.ok(line.every(block => !pronunciation(block)));
  assert.equal(unmatched, undefined);
});
