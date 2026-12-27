const { test } = require('node:test');
const assert = require('node:assert/strict');
const { releaseForTiming, releaseOffsetMs } = require('../.test-build/shared/release-timing.js');

test('只为确认过的网易云其他发行请求第二份逐字歌词', () => {
  const verified = { publicRelease: true, releaseSongId: '123' };
  assert.equal(releaseForTiming('netease', verified), '123');
  for (const source of ['plugin', 'demo', undefined]) assert.equal(releaseForTiming(source, verified), undefined);
  assert.equal(releaseForTiming('netease', { releaseSongId: '123' }), undefined);
  for (const releaseSongId of ['0', '012', '123x', ' ', '9'.repeat(21), 123, undefined]) {
    assert.equal(releaseForTiming('netease', { ...verified, releaseSongId }), undefined);
  }
});

function sheet(shifts, word = i => 'line' + i, timing = () => 0, step = 6000) {
  return shifts.map((shift, i) => {
    const base = 5000 + step * i - shift;
    return '[' + base + ',3000](' + base + ',400,0)' + word(i) + ' (' +
      (base + 450 + timing(i)) + ',600,0)two';
  }).join('\n');
}
const same = shift => Array(10).fill(shift);
const source = sheet(same(0));

test('同录音只取多行共同偏移，跳过异常末句并保留方向', () => {
  const target = sheet([720, 690, 720, 690, 720, 690, 720, 690, 720, 3810]);
  assert.equal(releaseOffsetMs(source, target), 690);
  assert.equal(releaseOffsetMs(target, source), -690);
  assert.equal(releaseOffsetMs(source, sheet(same(-450))), -450);
  assert.equal(releaseOffsetMs(source, sheet(same(500), i => 'LINE' + i + '!')), 500);
});

test('没有两套可靠的原生逐字标记时保持原时钟', () => {
  for (const other of [undefined, '', source, '[00:04.20]ordinary',
    sheet(same(50)), sheet(same(2800)), sheet(same(500).slice(2)),
    sheet(same(500), i => 'other' + i), sheet(same(500), i => 'line' + (9 - i))]) {
    assert.equal(releaseOffsetMs(source, other), 0);
  }
  assert.equal(releaseOffsetMs(undefined, source), 0);
});

test('拒绝重复短句、片段、节奏漂移和句内矛盾', () => {
  assert.equal(releaseOffsetMs(sheet(same(0), () => 'same'), sheet(same(500), () => 'same')), 0);
  assert.equal(releaseOffsetMs(sheet([0, 0, 0, 0]), sheet([600, 600, 600, 600])), 0);
  const short = t => sheet(same(t), undefined, undefined, 1500);
  assert.equal(releaseOffsetMs(short(0), short(600)), 0);
  assert.equal(releaseOffsetMs(source, sheet([500, 500, 500, 500, 500, 500, 500, 0, 0, 0])), 0);
  assert.equal(releaseOffsetMs(source, sheet(same(500), undefined, () => 450)), 0);
});
