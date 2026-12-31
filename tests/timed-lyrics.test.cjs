const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readLrc, alignLyrics } = require('../.test-build/shared/lyrics.js');
const { readYrc, readSofa, attachTiming, wordProgress } = require('../.test-build/shared/timed-lyrics.js');

test('YRC reads only word cues, preserves spaces and parentheses, and sorts by time', () => {
  const timed = readYrc([
    '{"t":0,"c":[{"tx":"credits"}]}',
    '[00:00.00]plain LRC',
    '[7000,1500](7000,700,0)hello (7700,800,1)you (live)',
    '[1000,900](1000,500,0)今(1500,400,0)日',
  ].join('\r\n'));
  assert.deepEqual(timed.map(line => [line.time, line.text]), [[1, '今日'], [7, 'hello you (live)']]);
  assert.deepEqual(timed[1].words[0], { startTime: 7000, duration: 700, text: 'hello ' });
  assert.equal(timed[0].words[1].startTime, 1500);
  assert.deepEqual(attachTiming([], timed), timed);
  assert.deepEqual(attachTiming([{time:0,text:''}], timed), timed);
});

test('malformed and oversized YRC does not suppress ordinary lyrics or assign synthetic timing', () => {
  const native = readYrc([
    '[10,20](10,0,0)hi',
    '[1000,300]unmarked text',
    '[1000,900](1100,500,0)A(900,400,0)B',
    '[1000,900](1000,5000,0)A',
    '[1000,900](1000,900,0)' + 'x'.repeat(2100),
    '[1000,900]' + '(1000,900,0)A'.repeat(513),
    '[1000,900](1000,900,0)A',
  ].join('\n'));
  assert.equal(native.length, 1);
  assert.deepEqual(readYrc('a'.repeat(1_000_001)), []);
  assert.deepEqual(readYrc(null), []);
  const [line] = attachTiming(readLrc('[00:01]B').timed, native);
  assert.deepEqual(line, { time: 1, text: 'B', words: [] });
});

test('timing maps by occurrence, preserves original offsets and punctuation, and keeps translation aligned', () => {
  const lrc = readLrc('[00:01.15]“A B！”\n[00:03.60]A B\n[00:10]A B\n[00:11]A B').timed;
  const translate = alignLyrics(readLrc('[00:01.15]你好\n[00:03.60]再见').timed);
  const native = readYrc('[1000,1000](1000,600,0)a(1600,400,0)b\n[5500,600](5500,600,0)AB\n[11000,900](11000,900,0)AB');
  const timed = attachTiming(lrc, native);
  assert.equal(timed[0].time, 1.15);
  assert.equal(translate(timed[0].time), '你好');
  assert.equal(translate(timed[1].time), '再见');
  assert.deepEqual(timed[0].words.map(word => word.text), ['“A ', 'B！”']);
  assert.equal(timed[1].words[0].startTime, 5500);
  assert.deepEqual(timed[2].words, []);
  assert.equal(timed[3].words[0].startTime, 11000);
  assert.equal(native[0].words[0].text, 'a');
  assert.deepEqual(attachTiming([{ time:90, text:'ab' }], native)[0].words, []);
});

test('a complete identical transcript can retime first and last lines without dropping pauses', () => {
  const lines = readLrc('[00:05.117]A\n[00:06]\n[00:10]B\n[00:21.451]C').timed;
  const native = readYrc('[0,2000](0,2000,0)A\n[9500,2000](9500,2000,0)B\n[18000,2000](18000,2000,0)C');
  const timed = attachTiming(lines, native);
  assert.deepEqual(timed.map(row => row.words[0]?.startTime), [0, undefined, 9500, 18000]);
  assert.deepEqual(timed.map(row => row.time), lines.map(row => row.time));
  assert.deepEqual(attachTiming(lines, native.slice(0, 2))[0].words, []);
});

test('word progress supports pause, rewind, gaps, and instantaneous punctuation', () => {
  const word = { startTime: 300, duration: 600 };
  assert.deepEqual([100,300,600,600,950,450,NaN].map(time => wordProgress(word,time)), [0,0,.5,.5,1,.25,0]);
  assert.equal(wordProgress({ startTime: 300, duration: 0 }, 300), 1);
});

const sofa = () => ({
  language: 'ja',
  timelineValidation: { overlapsAfter: 0, allLinesRetained: true, allWordsRetained: true },
  qualityValidation: { passed: true },
  lines: [
    { text:'旅へ', words:[{ text:'旅', start:1500, end:1700 },{ text:'へ', start:1700, end:2000 }] },
    { text:'出る', words:[{ text:'出る', start:2000, end:2600 }] },
  ],
});

test('SOFA punctuation-only differences preserve original display text and measured cues', () => {
  const raw = sofa();
  raw.lines[0].text = '「旅へ？」';
  raw.lines[0].words[1].text = 'へ?';
  const measured = readSofa(raw);
  const line = attachTiming([{ text: '「旅へ？」', time: 1.5 }], measured)[0];
  assert.equal(line.words.map(word => word.text).join(''), '「旅へ？」');
  assert.deepEqual(line.words.map(word => [word.startTime, word.duration]), [[1500, 200], [1700, 300]]);
  for (const text of ['旅Aへ', '旅へ2', '旅へ♪', '旅へ\n', '旅に']) {
    raw.lines[0].text = text;
    assert.throws(() => readSofa(raw));
  }
});

test('SOFA output requires a complete monotonic timeline, and quality verification for Japanese', () => {
  assert.deepEqual(readSofa(sofa())[1], {
    time: 2, text: '出る', words: [{ text:'出る', startTime:2000, duration:600 }],
  });
  for (const change of [
    data => delete data.qualityValidation,
    data => data.qualityValidation.passed = false,
    data => data.timelineValidation.allWordsRetained = false,
    data => data.timelineValidation.allLinesRetained = false,
    data => data.timelineValidation.overlapsAfter = 1,
    data => data.lines[0].words[0].start = -1,
    data => data.lines[0].words[0].end = Infinity,
    data => data.lines[0].words[0].end = 1500,
    data => data.lines[1].words[0].start = 1999,
    data => data.lines[1].words[0].text = '違う',
    data => data.lines[1].words = [],
  ]) {
    const result = sofa();
    change(result);
    assert.throws(() => readSofa(result));
  }
});
