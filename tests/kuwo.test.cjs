const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KuwoProvider, kuwoMediaUrl } = require('../.test-build/shared/kuwo.js');

const song = { source: 'netease', id: '123', title: '星 & 月', artist: '歌手甲 / 歌手乙', album: '夜色', durationMs: 184500 };
const row = {
  song: '星 & 月-《太空旅客（Passengers）》电影中国区主题曲', singer: '歌手甲&歌手乙',
  album: '夜色', time: '185', rid: 'MUSIC_456',
};
const detail = { ...row, id: '456', url: 'http://kw-er.kuwo.cn/media/example.ogg?format$ogg' };
const ok = data => ({ status: 200, data: { code: 1, data } });

function memory(initial) {
  return {
    state: initial,
    async read() { return this.state; },
    async write(value) { this.state = structuredClone(value); },
  };
}

test('Kuwo searches anonymously and resolves the original one-based rank after strict matching', async () => {
  const queries = [];
  const provider = new KuwoProvider(async url => {
    assert.equal(url.origin + url.pathname, 'https://oiapi.net/api/Kuwo');
    queries.push(Object.fromEntries(url.searchParams));
    return url.searchParams.has('n') ? ok(detail) : ok({ items: [
      { ...row, song: '星 & 月 (Live)' }, { ...row, singer: '歌手甲' }, row,
    ] });
  });
  assert.equal((await provider.resolve(song)).href, 'https://kw-er.kuwo.cn/media/example.ogg?format$ogg');
  const search = { msg: song.title, page: '1', limit: '20' };
  assert.deepEqual(queries, [search, { ...search, n: '3', br: '3' }]);
});

test('Kuwo rejects alternate recordings and missing metadata before requesting audio', async () => {
  let requests = 0;
  const provider = new KuwoProvider(async () => {
    requests++;
    return ok([
      ...[' (Live)', ' (Remix)', ' 翻唱', '-Live 电影主题曲', '-现场版电影插曲', '-Cover 片尾曲']
        .map(suffix => ({ ...row, song: song.title + suffix })),
      { ...row, time: '187' }, { ...row, time: '185s' }, { ...row, album: '不同专辑' },
      { ...row, singer: '歌手乙' }, { ...row, rid: '456' }, null,
    ]);
  });
  for (const change of [{ source: 'demo' }, { id: 'a' }, { durationMs: NaN }, { album: '' }, { artist: '' }]) {
    assert.equal(await provider.resolve({ ...song, ...change }), undefined);
  }
  assert.equal(requests, 0);
  assert.equal(await provider.resolve(song), undefined);
  assert.equal(requests, 1);
});

test('Kuwo verifies the second reply including ID, recording, duration and CDN', async () => {
  for (const change of [
    { rid: 'MUSIC_789', id: '789' }, { id: '789' }, { song: '星 & 月 (Remix)' }, { singer: '' },
    { album: 'live' }, { time: '30' }, { url: 'https://untrusted.example/test.mp3' },
  ]) {
    const provider = new KuwoProvider(async url => ok(url.searchParams.has('n') ? { ...detail, ...change } : [row]));
    assert.equal(await provider.resolve(song), undefined);
  }
  for (const invalid of [
    'https://kw-er.kuwo.cn.example.org/a.mp3', 'https://a@kw-er.kuwo.cn/a.mp3',
    'https://kw-er.kuwo.cn:8443/a.mp3', 'ftp://kw-er.kuwo.cn/a.mp3', 'https://kw-er.kuwo.cn/a.mp3#b',
    'https://kw-er.kuwo.cn/a.html', 'http://kw-er.kuwo.cn\\@example.org/a.mp3',
  ]) assert.equal(kuwoMediaUrl(invalid), undefined);
});

test('Kuwo persists only mappings, refreshes URLs and recovers from rank changes', async () => {
  const cache = memory();
  const ranks = [];
  let rank = 1;
  const request = async url => {
    const n = Number(url.searchParams.get('n'));
    ranks.push(n);
    if (!n) return ok(rank === 1 ? [row] : [null, row]);
    if (n !== rank) return ok({ ...detail, rid: 'MUSIC_789', id: '789' });
    return ok({ ...detail, url: 'https://kw-ab.kuwo.cn/' + ranks.length + '.mp3' });
  };
  assert.equal((await new KuwoProvider(request, cache).resolve(song)).pathname, '/2.mp3');
  const [entry] = cache.state.entries;
  assert.deepEqual(entry, { id: song.id, rid: row.rid, rank: 1, savedAt: entry.savedAt });
  const next = new KuwoProvider(request, cache);
  assert.equal((await next.resolve(song)).pathname, '/3.mp3');
  rank = 2;
  assert.equal((await next.resolve(song)).pathname, '/6.mp3');
  assert.equal(cache.state.entries[0].rank, 2);
  next.invalidate(song);
  assert.equal((await next.resolve(song)).pathname, '/8.mp3');
  assert.deepEqual(ranks, [0, 1, 1, 1, 0, 2, 0, 2]);
});

test('Kuwo ignores corrupt or expired mappings and survives local storage errors', async () => {
  const entry = { id: song.id, rid: row.rid, rank: 1, savedAt: Date.now() };
  const invalid = memory({ version: 1, entries: [null, { ...entry, rank: 21 }, { ...entry, savedAt: 1 }] });
  const broken = { async read() { throw Error('unavailable'); }, async write() { throw Error('full'); } };
  for (const cache of [invalid, broken]) {
    const requests = [];
    const provider = new KuwoProvider(async url => {
      requests.push(url.searchParams.get('n'));
      return ok(requests.length === 1 ? [row] : detail);
    }, cache);
    assert.ok(await provider.resolve(song));
    assert.deepEqual(requests, [null, '1']);
  }
});

test('Kuwo propagates transport and service failures for provider health tracking', async () => {
  const failure = new Error('offline');
  await assert.rejects(new KuwoProvider(async () => { throw failure; }).resolve(song), failure);
  for (const status of [429, 503]) {
    for (const reply of [{ status }, { status: 200, data: { code: status } }]) {
      await assert.rejects(new KuwoProvider(async () => reply).resolve(song), { status });
    }
  }
});

test('Kuwo bounds duplicate candidates and never queries the same stale rank twice', async () => {
  const queries = [];
  const cache = memory({ version: 1, entries: [{ id: song.id, rid: row.rid, rank: 1, savedAt: Date.now() }] });
  const resolver = new KuwoProvider(async url => {
    const rank = Number(url.searchParams.get('n'));
    queries.push(rank);
    return rank ? ok({ ...detail, url: null }) : ok(Array(20).fill(row));
  }, cache);
  assert.equal(await resolver.resolve(song), undefined);
  assert.deepEqual(queries, [1, 0, 2, 3]);
  assert.deepEqual(cache.state.entries, []);
});

test('OIAPI falls back to num on a parameter error only and remembers the dialect for details', async () => {
  const calls = [];
  const resolver = new KuwoProvider(async url => {
    calls.push([url.searchParams.has('limit'), url.searchParams.has('num')]);
    if (url.searchParams.has('limit')) return { status: 422 };
    return ok(url.searchParams.has('n') ? detail : [row]);
  });
  assert.ok(await resolver.resolve(song));
  assert.deepEqual(calls, [[true,false], [false,true], [false,true]]);
  for (const reply of [{ status: 503 }, { status: 200, data: { code: -2 } }]) {
    let sent = 0;
    const down = new KuwoProvider(async () => { sent++; return reply; });
    await assert.rejects(down.resolve(song), { status: 503 });
    assert.equal(sent, 1);
  }
});
