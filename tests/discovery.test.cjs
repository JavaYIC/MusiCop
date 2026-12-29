const assert = require('node:assert/strict');
const { test } = require('node:test');
const { discoveryUrl, discoveryResult } = require('../.test-build/shared/discovery.js');
const { isBuiltInProxyAddress } = require('../.test-build/main/public-https.js');
const { MobileNetease } = require('../.test-build/mobile/netease.js');

const square = { kind: 'square', order: 'hot', topic: '华语', cursor: 0 };
const row = { id: 42, name: '  歌单  ', coverImgUrl: 'http://p1.music.126.net/a.jpg', playCount: 92345,
  trackCount: 40, creator: { nickname: '作者' }, updateTime: 1796000000000 };

test('playlist catalog uses only explicit categories and stable offset or timestamp pagination', () => {
  const url = discoveryUrl(square);
  assert.equal(url.pathname, '/api/playlist/list');
  assert.equal(url.searchParams.get('cat'), '华语');
  assert.equal(url.searchParams.get('order'), 'hot');
  const result = discoveryResult(square, { code: 200, more: true, playlists: [row, {}, row] });
  assert.deepEqual(result.items, [{ id: '42', name: '歌单', cover: 'https://p1.music.126.net/a.jpg',
    creator: '作者', playCount: 92345, trackCount: 40, source: 'netease' }]);
  assert.equal(result.next, 3);
  const quality = { ...square, order: 'quality' };
  const premium = { code: 200, more: true, playlists: [row] };
  assert.equal(discoveryResult(quality, premium).next, row.updateTime);
  assert.equal(discoveryResult({ ...quality, cursor: row.updateTime }, premium).next, undefined);
  assert.equal(discoveryUrl({ ...quality, cursor: row.updateTime }).searchParams.get('lasttime'), String(row.updateTime));
  assert.throws(() => discoveryResult(square, { code: 429 }));
  assert.throws(() => discoveryResult(square, { code: 200 }));
  assert.equal(discoveryResult(square, { code: 200, playlists: Array(50).fill(row).map((item, i) =>
    ({ ...item, id: i + 1, coverImgUrl: 'https://example.org/none' })) }).items.length, 24);
  assert.equal(discoveryResult(square, { code: 200, playlists: [{ ...row, coverImgUrl: 'file:///cover' }] }).items[0].cover, undefined);
});

test('discovery transport does not expand plugin scope or forward custom parameters', () => {
  for (const query of [null, {}, { ...square, order: 'other' }, { ...square, cursor: -9 },
    { ...square, topic: '华语&key=abc' }, { ...square, cursor: 2.8 }, { ...square, cursor: '10' },
    { ...square, order: 'quality', topic: '午休' }]) assert.throws(() => discoveryUrl(query));
  const url = discoveryUrl({ ...square, extra: 'ignored', url: 'https://example.org/' });
  assert.equal(url.href, discoveryUrl(square).href);
  assert.equal(isBuiltInProxyAddress('198.18.1.2', url, false, square), true);
  assert.equal(isBuiltInProxyAddress('198.18.1.2', url), false);
  assert.equal(isBuiltInProxyAddress('127.0.0.1', url, false, square), false);
  url.searchParams.set('other', '1');
  assert.equal(isBuiltInProxyAddress('198.18.1.2', url, false, square), false);
});

test('mobile playlist discovery uses the same public filters and never requests an account', async () => {
  const api = new MobileNetease({ async request(options) {
    assert.equal(options.authenticated, false);
    assert.equal(options.url, discoveryUrl(square).href);
    return { status: 200, data: { code: 200, playlists: [row] } };
  } }, false);
  assert.equal((await api.discover(square)).items[0].id, '42');
});

const allArtists = { kind: 'artists', query: '', area: -1, type: -1, initial: '', cursor: 0 };
test('artist directory switches between the hot list, indexed filters and artist-only search', () => {
  assert.equal(discoveryUrl(allArtists).pathname, '/api/artist/top');
  const filtered = discoveryUrl({ ...allArtists, area: 8, type: 2, initial: 'A', cursor: 36 });
  assert.equal(filtered.pathname, '/api/v1/artist/list');
  assert.equal(filtered.searchParams.get('initial'), '65');
  assert.equal(filtered.searchParams.get('offset'), '36');
  assert.equal(discoveryUrl({ ...allArtists, initial: '#' }).searchParams.get('initial'), '0');
  const search = { ...allArtists, query: 'AC/DC & friends' };
  const url = discoveryUrl(search);
  assert.equal(url.searchParams.get('type'), '100');
  assert.equal(url.searchParams.get('s'), search.query);
  assert.throws(() => discoveryUrl({ ...allArtists, area: -25 }));
  assert.throws(() => discoveryUrl({ ...allArtists, initial: 'AX' }));
  assert.throws(() => discoveryUrl({ ...allArtists, query: 'q'.repeat(81) }));
  assert.deepEqual(discoveryResult(search, { code: 200, result: { artistCount: 0 } }).items, []);
  const page = discoveryResult(search, { code: 200, result: { artistCount: 2,
    artists: [{ id: 23, name: ' Artist ', musicSize: 76, albumSize: 4, img1v1Url: 'https://example.net/pic' }] } });
  assert.deepEqual(page.items, [{ id: '23', name: 'Artist', songs: 76, albums: 4, cover: undefined }]);
  assert.equal(page.next, 1);
});

test('artist and album tracks are bound to the requested entity and parsed with normal song metadata', () => {
  for (const kind of ['artist', 'album', 'albums']) {
    assert.throws(() => discoveryUrl({ kind, id: '1/../2', cursor: 0 }));
    assert.throws(() => discoveryUrl({ kind, id: '0', cursor: 0 }));
  }
  const record = { id: 5, name: 'First', size: 12, picUrl: 'http://p1.music.126.net/cover', publishTime: 1597000000000 };
  const albums = discoveryResult({ kind: 'albums', id: '12', cursor: 24 }, { code: 200, more: true, hotAlbums: [record] });
  assert.equal(albums.items[0].year, 2020);
  assert.equal(albums.next, 25);
  const track = { id: '3', title: 'First', source: 'netease' };
  const detail = { kind: 'album', id: '5' };
  const raw = { code: 200, album: record, songs: [track, track] };
  assert.throws(() => discoveryResult({ ...detail, id: '7' }, raw, item => item));
  const { items } = discoveryResult(detail, raw, item => ({ ...item }));
  assert.equal(items.length, 1);
  assert.equal(items[0].cover, 'https://p1.music.126.net/cover');
  assert.equal(discoveryResult({ kind: 'artist', id: '5' }, { code: 200, artist: record,
    hotSongs: [track, { id: 'bad' }] }, item => item).items.length, 1);
});
