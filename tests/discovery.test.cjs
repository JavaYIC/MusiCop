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
