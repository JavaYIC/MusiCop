const test = require('node:test');
const assert = require('node:assert/strict');
const {
  attachPlaylistDates, catalogueLabels, playlistEntries, playlistArtwork, visibleEntries, playlistLength,
} = require('../.test-build/shared/playlist-detail.js');

const song = (id, changes = {}) => ({
  id: String(id), title: 'Title ' + id, artist: 'Band', album: 'Album', source: 'netease',
  durationMs: 120500, cover: 'art' + id, ...changes,
});
const idOf = item => String(item.id);

test('only confirmed catalogue information produces a quality badge or a single-artist link', () => {
  assert.deepEqual(catalogueLabels({ ar: [{ id: 17 }], hr: { size: 2400 }, h: { size: 100 } }),
    { artistId: '17', catalogueQuality: 'Hi-Res' });
  assert.deepEqual(catalogueLabels({ artists: [{ id: '29' }], hr: { size: 0 }, sq: { size: 7 } }),
    { artistId: '29', catalogueQuality: 'SQ' });
  assert.deepEqual(catalogueLabels({ ar: [{ id: 1 }, { id: 2 }], sq: null, h: { size: 1 } }), { catalogueQuality: 'HQ' });
  for (const id of [0, -1, null, 1.1, '2?x', Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(catalogueLabels({ ar: [{ id }], hr: { size: -1 }, h: { size: '1' } }), {});
  }
});

test('playlist addition dates follow the recording ID without contaminating another list or the player', () => {
  const originals = [song(3), song(1), song(2)];
  const time = 1765432100123;
  const dated = attachPlaylistDates(originals, [
    { id: 1, at: time }, { id: 44, at: time + 90 }, { id: 3, at: time + 20 }, { id: 1, at: time + 30 },
  ], idOf);
  const rows = playlistEntries(dated, true);
  assert.deepEqual(rows.map(e => e.addedAt), [time + 20, time, 0]);
  assert.deepEqual(rows.map(e => e.chartRank), [1, 2, 3]);
  assert.deepEqual(rows.map(e => e.song), originals);
  assert.ok(originals.every(item => !('playlistAddedAt' in item)));
  assert.equal(playlistEntries(attachPlaylistDates(originals, [], idOf), false)[1].addedAt, 0);
  for (const at of [0, -1, 1770030000, '1789800000000', NaN, Infinity, 9e15, null]) {
    assert.equal(attachPlaylistDates(originals, [null, { id: 1, at }], idOf), originals);
  }
});

test('playlist covers prefer four distinct albums, preserve chart artwork and handle missing covers', () => {
  const rows = playlistEntries([1, 1, 2, 3, 4, 5].map(id => song(id)), false);
  const load = song => song.cover;
  assert.deepEqual(playlistArtwork(rows, load, 'square'), ['art1', 'art2', 'art3', 'art4']);
  assert.deepEqual(playlistArtwork(rows, load, 'chart', true), ['chart']);
  assert.deepEqual(playlistArtwork(rows.slice(0, 4), load, 'square'), ['square']);
  assert.deepEqual(playlistArtwork(rows.slice(0, 4), load), ['art1']);
  assert.deepEqual(playlistArtwork([], load), []);
  assert.deepEqual(playlistArtwork(rows, () => undefined), []);
});

test('search and date ordering preserve chart ranks, equal dates, unknown dates and the unfiltered queue', () => {
  const list = playlistEntries([song(1), song(2, { alias: '晴 天' }), song(3), song(4)], true);
  [5, 0, 3, 5].forEach((n, i) => { list[i].addedAt = n; });
  const ranks = (query, sort) => visibleEntries(list, query, sort).map(row => row.chartRank);
  assert.deepEqual(ranks('   ', 'newest'), [1, 4, 3, 2]);
  assert.deepEqual(ranks('album', 'oldest'), [3, 1, 4, 2]);
  assert.deepEqual(ranks(' ＢＡＮＤ  晴', 'newest'), [2]);
  assert.deepEqual(ranks('3 Title', 'original'), [3]);
  assert.deepEqual(ranks('no tracks here', 'original'), []);
  assert.equal(visibleEntries(list, '', 'original'), list);
  assert.deepEqual(ranks('', 'original'), [1, 2, 3, 4]);
});

test('duration sums milliseconds before rounding and never presents an incomplete total', () => {
  const all = playlistEntries([song(1), song(2)], false);
  assert.deepEqual(playlistLength(all), { hours: 0, minutes: 4, seconds: 1 });
  assert.deepEqual(playlistLength(Array(60).fill(all[0])), { hours: 2, minutes: 0, seconds: 30 });
  assert.equal(playlistLength([]), undefined);
  assert.equal(playlistLength([...all, { song: song(3, { durationMs: 0 }) }]), undefined);
});
