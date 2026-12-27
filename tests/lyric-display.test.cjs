const { test } = require('node:test');
const assert = require('node:assert/strict');
const { latinLine, displayPunctuation, displayWords, longNote, activeCue, cueRange, displayCueTimes, singleVocal } = require('../.test-build/shared/lyric-display.js');

test('only individual vocal units light up together, not whole phrases', () => {
  for (const token of [' 歌 ', '海', 'Don’t ', '“Hello!”', 'Été', 'e\u0301', 'co-op']) assert.ok(singleVocal(token));
  for (const phrase of ['', ' ', 'the song', '一段歌词', '朝の光', '你好A']) assert.ok(!singleVocal(phrase));
});

test('a Japanese phrase gets individual kana and kanji onsets without moving measured cues', () => {
  const input = [
    { text: '立ち上がる', startTime: 153340, duration: 1170 },
    { text: '限', startTime: 154510, duration: 680 },
    { text: 'り', startTime: 155190, duration: 890 },
  ];
  const source = structuredClone(input);
  const units = displayWords(input);
  assert.deepEqual(units.map(w => w.text), [...'立ち上がる限り']);
  assert.deepEqual(units.map(w => w.startTime), [153340, 153574, 153808, 154042, 154276, 154510, 155190]);
  assert.deepEqual(units.map(w => w.duration), [234, 234, 234, 234, 234, 680, 890]);
  assert.deepEqual(displayWords(units), units);
  assert.deepEqual(displayWords(input, 3), input);
  assert.deepEqual(displayWords(input, 4), units);
  assert.deepEqual(input, source);
});

test('graphemes stay intact and punctuation never receives its own beat', () => {
  const text = '「𠮷か\u3099」 風\u{E0100}、ゲーム！';
  const units = displayWords([{ text, startTime: 170, duration: 1001 }]);
  assert.deepEqual(units.map(w => w.text), ['「𠮷', 'か\u3099」 ', '風\u{E0100}、', 'ゲ', 'ー', 'ム！']);
  assert.equal(units.map(w => w.text).join(''), text);
  for (const [i, unit] of units.entries()) {
    assert.equal(unit.startTime + unit.duration, units[i + 1]?.startTime ?? 1171);
  }
});

test('mixed lyrics preserve Latin words, separate Han characters and respect the desktop limit', () => {
  const word = { text: 'Baby Blue', startTime: 2, duration: 1010 };
  assert.deepEqual(displayWords([word]), [word]);
  const mixed = displayWords([{ ...word, text: '你好 Don’t stop 2026年' }]);
  assert.deepEqual(mixed.map(w => w.text), ['你', '好 ', 'Don’t ', 'stop ', '2026', '年']);
  const long = [{ ...word, text: '歌'.repeat(512) }, word];
  assert.deepEqual(displayWords(long), long);
  const empty = { ...word, text: '你好', duration: 0 };
  assert.deepEqual(displayWords([empty]), [empty]);
});

function cue(time, startTime, duration) {
  return { text: '声', time, words: [{ text: '声', startTime, duration }] };
}

test('an early LRC change keeps the previous vocal alive until the next word or the end', () => {
  const lines = [cue(.6, 400, 620), cue(.84, 1020, 620), cue(1.5, 1790, 500), cue(2, 2100, 470)];
  const times = displayCueTimes(lines, true);
  assert.deepEqual(times, [.4, 1.02, 1.64, 2.1]);
  assert.equal(activeCue(times, 1.01), 0);
  assert.equal(activeCue(times, 1.02), 1);
  assert.deepEqual(cueRange(times, 1, .1), { start: 1.02 - .1, end: 1.64 - .1 });
  assert.deepEqual(displayCueTimes(lines, false), [.6, .84, 1.5, 2]);
  assert.deepEqual(lines.map(x => x.time), [.6, .84, 1.5, 2]);
});

test('timed lines use the previous display cue when consecutive LRC stamps arrive late', () => {
  assert.deepEqual(displayCueTimes([cue(2.2, 1000, 800), cue(2.6, 1900, 150)], true), [1, 1.9]);
});

test('an empty LRC cue waits for a sounding final character without moving the next line', () => {
  const gap = { text: '', time: 248.82, words: [] };
  const lines = [cue(248.79, 248790, 120), gap, cue(251.14, 251140, 770)];
  const times = displayCueTimes(lines, true);
  assert.deepEqual(times, [248.79, 248.91, 251.14]);
  assert.equal(activeCue(times, 248.85), 0);
  assert.equal(activeCue(times, 248.91), 1);
  assert.equal(displayCueTimes(lines, false)[1], 248.82);
  assert.equal(displayCueTimes([lines[0], gap, cue(248.88, 248880, 100)], true)[1], 248.82);
  assert.equal(displayCueTimes([lines[0], { ...gap, text: 'plain' }], true)[1], 248.82);
});

test('explicit gaps and untimed lines keep their boundaries even with inconsistent word times', () => {
  const lines = [cue(0, 0, 9000), cue(2, 5500, 400), { text: '', time: 3, words: [] },
    { text: 'next', time: 4, words: [] }, cue(5, 4200, 300), cue(6, 4000, 600)];
  assert.deepEqual(displayCueTimes(lines, true), [0, 2, 3, 4, 4.2, 6]);
  assert.deepEqual(displayCueTimes([], true), []);
});

test('global offset and line seeking are inverse for early and late cues', () => {
  const times = [0, 1, 15.25, 19.75, 30];
  for (const offset of [-10, -0.2, 0, 0.4, 10]) {
    const range = cueRange(times, 2, offset);
    assert.equal(activeCue(times, range.start + offset), 2);
    assert.equal(activeCue(times, range.end + offset), 3);
    assert.ok(Math.abs(range.end - range.start - 4.5) < 1e-8);
  }
  assert.equal(cueRange(times, 0, 4).start, 0);
  assert.equal(cueRange(times, 4, 0).end, Infinity);
  assert.equal(activeCue([], 1), -1);
  assert.equal(activeCue(times, -0.01), -1);
  assert.equal(activeCue([0.3], 0.3 - 1e-15), 0);
});

test('only long sustained word endings glow and English punctuation keeps offsets', () => {
  const word = { startTime: 0, duration: 1000, text: '声' };
  assert.equal(longNote(word), true);
  assert.equal(longNote(word, { ...word, startTime: 1000 }), false);
  assert.equal(longNote(word, { ...word, startTime: 1400 }), true);
  assert.equal(longNote({ ...word, duration: 130 }), false);
  const text = '“Don’t，go！”';
  assert.equal(latinLine(text), true);
  assert.equal(displayPunctuation(text), '"Don\'t,go!"');
  assert.equal(text.length, displayPunctuation(text).length);
  assert.equal(latinLine('Hello，世界！'), false);
});
