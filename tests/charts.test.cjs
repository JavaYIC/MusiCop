const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { musicCharts, chartSongIndex } = require('../.test-build/shared/charts.js');
const { NeteaseProvider } = require('../.test-build/main/netease.js');
const { MobileNetease } = require('../.test-build/mobile/netease.js');
const network = require('../.test-build/main/public-https.js');

const top = {
  id: 19723756, name: ' 飙升榜 ', trackCount: 100, playCount: 25300000000,
  coverImgUrl: 'http://p1.music.126.net/cover.jpg', updateFrequency: '刚刚更新',
  tracks: [{ first: 'A   (Live)', second: 'One/Two' }, null, { first: 'B', second: 'Three' },
    { first: 'Extra', second: 'Four' }],
};

test('public charts retain provider order, valid counts and exact preview positions', () => {
  const [chart, next] = musicCharts([top, { ...top, id: '19723756' }, { id: '2', name: 'Second' }]);
  assert.deepEqual(chart, {
    playlist: { id: '19723756', name: '飙升榜', source: 'netease', trackCount: 100, playCount: 25300000000,
      cover: 'https://p1.music.126.net/cover.jpg' },
    update: '刚刚更新',
    preview: [{ rank: 1, title: 'A (Live)', artist: 'One/Two' }, { rank: 3, title: 'B', artist: 'Three' }],
  });
  assert.equal(next.playlist.id, '2');
  assert.deepEqual(next.preview, []);
});

test('malformed and duplicate charts, external artwork and unbounded responses are rejected', () => {
  const bad = [null, {}, { id: 2, name: '  ' }, ...[0, -1, 1.5, 2 ** 53, '1/2', '02', '1e6'].map(id => ({ id, name: 'Chart' }))];
  assert.deepEqual(musicCharts(bad), []);
  assert.deepEqual(musicCharts({ list: [] }), []);
  const charts = musicCharts(Array.from({ length: 200 }, (_, index) => ({
    id: index + 1, name: 'A'.repeat(200), coverImgUrl: 'https://music.126.net.example.org/test.jpg',
    trackCount: -1, playCount: Infinity, tracks: [{ first: 'No artist' }],
  })));
  assert.equal(charts.length, 150);
  assert.ok(charts.every(({ playlist, preview }) => !preview.length && !playlist.cover && playlist.name.length === 160 &&
    playlist.trackCount === 0 && playlist.playCount === undefined));
});

test('play a moved chart song only if the title, edition and artists still match', () => {
  const [entry] = musicCharts([top])[0].preview;
  const exact = { title: 'A  (Live)', artist: 'One / Two' };
  const other = { title: 'A', artist: 'One / Two' };
  assert.equal(chartSongIndex([exact], entry), 0);
  assert.equal(chartSongIndex([other, { ...exact, artist: 'One、Two' }], entry), 1);
  assert.equal(chartSongIndex([other, exact, { ...exact }], entry), -1);
  assert.equal(chartSongIndex([other, { ...exact, artist: 'Another artist' }], entry), -1);
  assert.equal(chartSongIndex([], entry), -1);
});

test('desktop and mobile request public chart summaries without sending account state', async t => {
  const body = { code: 200, list: [top] };
  const provider = new NeteaseProvider(join(tmpdir(), randomUUID(), 'unused'));
  t.mock.method(network, 'readPublicJson', async (url, options) => {
    assert.equal(url.href, 'https://music.163.com/api/toplist/detail');
    assert.deepEqual(options, { chartCatalog: true, maxBytes: 3 * 1024 * 1024, timeoutMs: 6000 });
    return { status: 200, data: body };
  });
  const mobile = new MobileNetease({
    async request({ url, authenticated }) {
      assert.equal(url, 'https://music.163.com/api/toplist/detail');
      assert.equal(authenticated, false);
      return { status: 200, data: body };
    },
  }, true);
  assert.deepEqual(await provider.charts(), musicCharts(body.list));
  assert.deepEqual(await mobile.charts(), musicCharts(body.list));
});

test('charts do not treat rejected responses as successful updates', async t => {
  const provider = new NeteaseProvider(join(tmpdir(), randomUUID(), 'unused'));
  t.mock.method(network, 'readPublicJson', async () => ({ status: 200, data: { code: 429, list: [top] } }));
  await assert.rejects(provider.charts());
});

test('synthetic DNS is limited to the exact built-in catalog request, never plugin requests', () => {
  const address = '198.18.0.12';
  const endpoint = new URL('https://music.163.com/api/toplist/detail');
  assert.equal(network.isBuiltInProxyAddress(address, endpoint, true), true);
  assert.equal(network.isBuiltInProxyAddress(address, endpoint), false);
  for (const ip of ['127.0.0.1', '10.2.3.4', '192.168.0.1']) {
    assert.equal(network.isBuiltInProxyAddress(ip, endpoint, true), false);
  }
  for (const url of [endpoint.href + '?test=1', endpoint.href + '/', 'https://music.163.com/api/playlist/detail',
    'http://music.163.com/api/toplist/detail', 'https://another.example/api/toplist/detail']) {
    assert.equal(network.isBuiltInProxyAddress(address, new URL(url), true), false);
  }
});
