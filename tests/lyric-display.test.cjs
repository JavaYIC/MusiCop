const { test } = require('node:test');
const assert = require('node:assert/strict');
const { latinLine, displayPunctuation, longNote, activeCue, cueRange, displayCueTimes, singleVocal } = require('../.test-build/shared/lyric-display.js');

test('only individual vocal units light up together, not whole phrases', () => {
  for (const token of [' 歌 ', '海', 'Don’t ', '“Hello!”', 'Été', 'e\u0301', 'co-op']) assert.ok(singleVocal(token));
  for (const phrase of ['', ' ', 'the song', '一段歌词', '朝の光', '你好A']) assert.ok(!singleVocal(phrase));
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
