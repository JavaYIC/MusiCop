const { test } = require('node:test');
const assert = require('node:assert/strict');
const { oiQuery, oiData, kuwoMediaUrl, recordingId } = require('../.test-build/shared/kuwo-catalog.js');

test('OIAPI keeps rank and page width consistent and separates rejected searches from empty results', () => {
  const q = oiQuery('星 & 月', 12);
  assert.deepEqual(Object.fromEntries(q.searchParams), { msg: '星 & 月', n: '12', br: '3', page: '1', limit: '20' });
  assert.equal(oiQuery('星 & 月', 12, true).searchParams.get('num'), '20');
  for (const [code, status] of [[-2,503], [-10014,503], [-10009,429], [-12007,429]]) {
    assert.throws(() => oiData(200, { code, data: null }), { status });
  }
  assert.throws(() => oiData(503, { code: 1, data: [] }), { status: 503 });
  assert.deepEqual(oiData(200, { code: 1, data: { items: [] } }), { items: [] });
  assert.deepEqual(oiData(200, { code: 200, data: [] }), []);
});

test('Kuwo compares the actual recording and only accepts observed CDN host patterns', () => {
  const song = { title: '光年之外', artist: 'G.E.M.邓紫棋', album: '光年之外', durationMs: 235566 };
  const row = { song: '光年之外-《太空旅客》电影中国区主题曲', singer: song.artist,
    rid: 'MUSIC_15195332', album: song.album, time: 235 };
  assert.equal(recordingId(song, row), row.rid);
  for (const patch of [{ album: 'Live' }, { song: '光年之外 (Cover)' }, { time: 11 }, { singer: '其他' }]) {
    assert.equal(recordingId(song, { ...row, ...patch }), undefined);
  }
  assert.equal(kuwoMediaUrl('http://car-lw.kuwo.cn/song.flac').protocol, 'https:');
  assert.equal(kuwoMediaUrl('http://other-lw.kuwo.cn/a.mp3').protocol, 'https:');
  for (const url of ['http://other-zz.kuwo.cn/a.mp3', 'https://car-lw.kuwo.cn.example/a.mp3', 'https://car-lw.kuwo.cn:443/a.mp3',
    'https://car-lw.kuwo.cn@other.test/a.mp3', 'https://car-xy.kuwo.cn/x.mp3']) {
    assert.equal(kuwoMediaUrl(url), undefined);
  }
});

test('a missing accent is safe only for an otherwise exact Latin artist, album and recording', () => {
  const song = { title: 'Iđitguovssu - Dawn Light', artist: 'Máddji', album: 'Dobbelis - Beyond', durationMs: 171480 };
  const row = { song: song.title, singer: 'Maddji', album: song.album, time: '171', rid: 'MUSIC_11' };
  assert.equal(recordingId(song, row), row.rid);
  for (const patch of [{ album: 'Other' }, { song: song.title + ' (Live)' }, { time: '170' }, { singer: 'Mäddji' }]) {
    assert.equal(recordingId(song, { ...row, ...patch }), undefined);
  }
  assert.equal(kuwoMediaUrl('http://other-lv.kuwo.cn/song.mp3').protocol, 'https:');
});
