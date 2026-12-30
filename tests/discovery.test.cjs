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
    creator: '作者', playCount: 92345, trackCount: 40, source: 'netease', updatedAt: row.updateTime }]);
  assert.throws(() => discoveryUrl({ ...square, order: 'new' }));
  assert.equal(discoveryResult(square, { code: 200, playlists: [{ ...row, trackUpdateTime: 1710000000000 }] })
    .items[0].updatedAt, 1710000000000);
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

const radio = { kind: 'podcasts', category: 2, query: '', cursor: 0 };
const episodes = { kind: 'episodes', id: '42', ascending: false, cursor: 0 };
const program = { id: 899, mainTrackId: 11, name: ' Episode 01 ', radio: { id: 42, name: 'Radio' },
  mainSong: { id: 11, duration: 142000 }, dj: { nickname: 'Host' }, createTime: 1738800000000, programFeeType: 0 };

test('podcast categories, keyword search, navigation and order validate each public request', () => {
  assert.equal(discoveryUrl(radio).searchParams.get('cateId'), '2');
  assert.equal(discoveryUrl({ ...radio, category: -1 }).pathname, '/api/djradio/hot/v1');
  const query = { ...radio, query: 'New & old' };
  assert.equal(discoveryUrl(query).searchParams.get('type'), '1009');
  assert.equal(discoveryUrl(query).searchParams.get('s'), 'New & old');
  const list = { djRadios: [{ id: 42, name: 'Radio', programCount: 19, dj: { nickname: 'Host' },
    picUrl: 'http://p1.music.126.net/cover.jpg' }], djRadiosCount: 23 };
  const result = discoveryResult(query, { code: 200, result: list });
  assert.equal(result.items[0].host, 'Host');
  assert.equal(result.items[0].episodes, 19);
  assert.equal(result.next, 1);
  assert.deepEqual(discoveryResult(query, { code: 200, result: { djRadiosCount: 0 } }).items, []);
  const url = discoveryUrl({ ...episodes, ascending: true, cursor: 30 });
  assert.equal(url.searchParams.get('asc'), 'true');
  assert.equal(url.searchParams.get('offset'), '30');
  for (const q of [{ ...radio, category: 90909 }, { ...radio, query: 'a\nb' }, { ...episodes, ascending: 'true' },
    { ...episodes, id: '../1' }, { ...episodes, id: '0' }, { ...episodes, cursor: -1 }]) assert.throws(() => discoveryUrl(q));
});

test('podcast directory offsets follow the requested slots even if featured shows change the number of results', () => {
  for (const length of [23, 27]) {
    const djRadios = Array.from({ length }, (_, i) => ({ id: 1 + i, name: 'Radio ' + i }));
    const raw = { code: 200, djRadios, hasMore: true };
    const page = discoveryResult(radio, raw);
    assert.equal(page.items.length, length);
    assert.equal(page.next, 24);
    assert.equal(discoveryResult({ ...radio, cursor: page.next }, raw).next, 48);
    assert.equal(discoveryResult(radio, { ...raw, hasMore: false }).next, undefined);
    assert.equal(discoveryResult(radio, { ...raw, djRadios: [] }).next, undefined);
  }
});

test('only the matching podcast recording is eligible, even on a page of previews or paid episodes', () => {
  const skipped = [{ ...program, mainSong: null }, { ...program, mainTrackId: 12 }, { ...program, radio: { id: 40 } },
    { ...program, preview: true }, { ...program, programFeeType: 1 }, { ...program, freeTrialInfo: {} },
    { ...program, mainSong: { ...program.mainSong, freeTrialInfo: {} } }];
  const filtered = discoveryResult(episodes, { code: 200, more: true, programs: skipped });
  assert.equal(filtered.items.length, 0);
  assert.equal(filtered.next, skipped.length);
  const result = discoveryResult(episodes, { code: 200, more: true, programs: [program, program, ...skipped] });
  assert.equal(result.next, skipped.length + 2);
  assert.deepEqual(result.items, [{ id: '11', source: 'podcast', title: 'Episode 01', album: 'Radio', artist: 'Host',
    durationMs: 142000, publishedAt: program.createTime, cover: undefined, radioId: '42', programId: '899' }]);
  const { normalizeLibrary } = require('../.test-build/shared/ui-state.js');
  const saved = normalizeLibrary({ liked: [result.items[0], { ...result.items[0], id: 'invalid' },
    { ...result.items[0], source: 'netease' }].map(song => ({ addedAt: 1, song })) });
  assert.deepEqual(saved.liked.map(entry => entry.song.source), ['podcast', 'netease']);
  assert.equal(saved.liked[0].song.programId, '899');
  assert.equal(saved.liked[1].song.programId, undefined);
});

test('desktop program lookup requests a specific public radio without reading a session or searching music', async () => {
  const { NeteaseProvider } = require('../.test-build/main/netease.js');
  const calls = [];
  const provider = new NeteaseProvider('', () => ({
    dj_program: async options => { calls.push(options); return { status: 200, body: { code: 200, programs: [program] } }; },
  }));
  assert.equal((await provider.discover(episodes)).items[0].id, '11');
  assert.deepEqual(calls, [{ randomCNIP: false, rid: '42', offset: 0, limit: 30, asc: 'false' }]);
  await assert.rejects(provider.discover({ ...episodes, id: '1&invalid' }));
  assert.equal(calls.length, 1);
});
