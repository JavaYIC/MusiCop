const { test } = require('node:test');
const assert = require('node:assert/strict');
const { latinLine, displayPunctuation, longNote, activeCue, cueRange } = require('../.test-build/shared/lyric-display.js');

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
