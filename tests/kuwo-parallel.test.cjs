const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { KuwoProvider } = require('../.test-build/shared/kuwo.js');

const song = { source: 'netease', id: '123', title: '星月', artist: '歌手甲', album: '夜色', durationMs: 184500 };
const row = { song: song.title, singer: song.artist, album: song.album, time: '185', rid: 'MUSIC_456' };
const detail = { ...row, id: '456', url: 'https://kw-er.kuwo.cn/a.mp3' };
const ok = data => ({ status: 200, data: { code: 1, data } });
const rank = url => Number(url.searchParams.get('n'));
const parallel = (request, cache, artist = false) => new KuwoProvider(request, cache, artist, true);

// Scheduler coverage for desktop resolution after higher-priority providers fail.
const { BackupSources: DesktopBackups } = require('../.test-build/shared/backup-sources.js');

test('short names bind a speculative detail to the artist query and its verified page', async () => {
  const track = { ...song, title: 'Hero', artist: 'Band' };
  const hit = { ...row, song: track.title, singer: track.artist };
  for (const mode of ['exact', 'missing', 'unrelated', 'blocked', 'late']) {
    const calls = [];
    const catalog = new KuwoProvider(async url => {
      const key = url.searchParams.get('msg'), n = rank(url);
      calls.push([key, n]);
      if (key === 'Hero Band') {
        if (!n && mode === 'blocked') return { status: 403 };
        if (!n && mode === 'missing') return { status: 200, data: { code: -2 } };
        if (!n && mode === 'unrelated') return ok([{ ...hit, singer: 'Different' }]);
        if (!n && mode === 'late') return ok([null, hit]);
        return ok(n ? { ...hit, id: '456', url: 'https://kw-er.kuwo.cn/artist' + n + '.mp3' } : [hit]);
      }
      return ok(n ? { ...hit, id: '456', url: detail.url } : [hit]);
    }, undefined, true, true, { preferArtist: true });
    const result = catalog.resolve(track);
    if (mode === 'blocked') await assert.rejects(result, { status: 403 });
    else assert.equal((await result).pathname, mode === 'exact' ? '/artist1.mp3' : mode === 'late' ? '/artist2.mp3' : '/a.mp3');
    assert.deepEqual(calls.slice(0, 2), [['Hero Band', 0], ['Hero Band', 1]]);
    const remaining = mode === 'missing' || mode === 'unrelated' ? [['Hero', 0], ['Hero', 1]] :
      mode === 'late' ? [['Hero Band', 2]] : [];
    assert.deepEqual(calls.slice(2), remaining);
  }
});

test('short non-Latin titles and punctuation use a lead hint while matching the complete credit', async () => {
  for (const title of ['声', '情绪病', '夏実', '장마', 'M.O.', 'Paris, Paris', 'Keep Your Head Up']) {
    const calls = [];
    const track = { ...song, title, artist: 'A / B' };
    const wrong = { ...row, song: title, singer: 'A' };
    const right = { ...wrong, rid: 'MUSIC_789', singer: 'A&B' };
    const catalog = new KuwoProvider(async url => {
      const n = rank(url);
      calls.push([url.searchParams.get('msg'), n]);
      return ok(n ? { ...(n === 1 ? wrong : right), id: n === 1 ? 456 : 789,
        url: 'https://kw-er.kuwo.cn/' + n + '.mp3' } : [wrong, right]);
    }, undefined, true, true, { preferArtist: true });
    assert.equal((await catalog.resolve(track)).pathname, '/2.mp3');
    assert.deepEqual(calls, [0, 1, 2].map(n => [title + ' A', n]));
  }
});

test('a missing artist detail may be found only by the same revalidated ID on the title page', async () => {
  for (const mode of ['same', 'other', 'renamed', 'wrong-detail', 'preview', 'limit', 'outage']) {
    const calls = [];
    const provider = new KuwoProvider(async url => {
      const n = rank(url), filtered = url.searchParams.get('msg') !== song.title;
      calls.push([filtered, n]);
      if (filtered) {
        if (!n) return ok([row]);
        if (mode === 'preview') return ok({ ...detail, preview: true });
        return { status: mode === 'outage' ? 503 : mode === 'limit' ? 429 : 200, data: { code: -2 } };
      }
      const other = { ...row, rid: 'MUSIC_222' };
      if (!n) return ok([other, null, mode === 'other' ? other : mode === 'renamed' ? { ...row, singer: 'B' } : row]);
      return ok(mode === 'wrong-detail' ? { ...detail, id: 222 } : detail);
    }, undefined, true, true, { preferArtist: true });
    const response = provider.resolve(song);
    if (mode === 'limit' || mode === 'outage') await assert.rejects(response, { status: mode === 'limit' ? 429 : 503 });
    else assert.equal((await response)?.href, mode === 'same' ? detail.url : undefined);
    const expected = [[true, 0], [true, 1]];
    if (!['preview', 'limit', 'outage'].includes(mode)) expected.push([false, 0]);
    if (mode === 'same' || mode === 'wrong-detail') expected.push([false, 3]);
    assert.deepEqual(calls, expected, mode);
  }
});

test('a missing lower rank can move from a title page to its artist page without changing ID or ISRC', async () => {
  const track = { ...song, title: '三葉のテーマ' };
  const hit = { ...row, song: track.title, isrc: 'JPABC2600001' };
  for (const mode of ['same', 'isrc', 'absent', 'limited', 'missing-again', 'cancelled']) {
    const stop = new AbortController();
    const calls = [];
    const provider = new KuwoProvider(async url => {
      const n = rank(url), filtered = url.searchParams.get('msg') !== track.title;
      calls.push([filtered, n]);
      if (!filtered) {
        if (!n) return ok([null, hit]);
        if (n === 2 && mode === 'cancelled') stop.abort();
        return { status: n === 2 && mode === 'limited' ? 429 : 200, data: { code: -2 } };
      }
      if (!n) return ok(mode === 'absent' ? [{ ...hit, rid: 'MUSIC_111' }] :
        [{ ...hit, isrc: mode === 'isrc' ? 'JPABC2600002' : hit.isrc }]);
      return mode === 'missing-again' ? { status: 200, data: { code: -2 } } : ok({ ...hit, id: 456, url: detail.url });
    }, undefined, true, true, { preferArtist: true });
    const response = provider.resolve(track, stop.signal);
    if (mode === 'limited') await assert.rejects(response, { status: 429 });
    else if (mode === 'missing-again') await assert.rejects(response, { status: 503 });
    else assert.equal((await response)?.href, mode === 'same' ? detail.url : undefined);
    const expected = [[false, 0], [false, 1], [false, 2]];
    if (!['limited', 'cancelled'].includes(mode)) expected.push([true, 0]);
    if (mode === 'same' || mode === 'missing-again') expected.push([true, 1]);
    assert.deepEqual(calls, expected, mode);
  }
});

test('a conditional rank retry still requires a unique identical credit and independent audio proof', async () => {
  const track = { ...song, title: 'Song' };
  const album = track.album + ' (Explicit)';
  const hit = { ...row, album, song: track.title };
  for (const mode of ['same', 'different', 'duplicate', 'changed-credit', 'preview']) {
    const calls = [];
    const catalog = new KuwoProvider(async url => {
      const n = rank(url), filtered = url.searchParams.get('msg') !== track.title;
      calls.push([filtered, n]);
      if (filtered) return n ? { status: 200, data: { code: -2 } } : ok([hit]);
      if (n) return ok({ ...hit, id: 456, url: detail.url, preview: mode === 'preview' });
      if (mode === 'different') return ok([{ ...hit, rid: 'MUSIC_99' }]);
      if (mode === 'duplicate') return ok([hit, { ...hit, rid: 'MUSIC_99' }]);
      if (mode === 'changed-credit') return ok([{ ...hit, album: track.album }]);
      return ok([null, hit]);
    }, undefined, true, true, { preferArtist: true, canVerifyAudio: true });
    const selection = await catalog.resolve(track);
    if (mode === 'same') assert.equal(selection.pendingAudio.href, detail.url);
    else assert.equal(selection, undefined);
    assert.equal(calls.length, mode === 'same' || mode === 'preview' ? 4 : 3);
  }
});

test('a missing high tier spends one standard detail on the same verified rank only', async () => {
  for (const mode of ['same', 'wrong-id', 'preview', 'limit', 'down', 'absent', 'abort']) {
    const calls = [], stop = new AbortController();
    const catalog = new KuwoProvider(async url => {
      const br = url.searchParams.get('br');
      calls.push([url.searchParams.get('msg'), rank(url), br]);
      if (!br) return ok([row]);
      if (br === '2') {
        if (mode === 'abort') stop.abort();
        return { status: mode === 'limit' ? 429 : mode === 'down' ? 503 : 200, data: { code: -2 } };
      }
      if (mode === 'absent') return { status: 200, data: { code: -2 } };
      return ok({ ...detail, id: mode === 'wrong-id' ? 789 : 456, preview: mode === 'preview' });
    }, undefined, true, true, { preferArtist: true, quality: 2 });
    const result = catalog.resolve(song, stop.signal);
    const blocked = mode === 'limit' || mode === 'down';
    if (blocked || mode === 'absent') await assert.rejects(result, { status: mode === 'limit' ? 429 : 503 });
    else assert.equal((await result)?.href, mode === 'same' ? detail.url : undefined);
    const key = song.title + ' ' + song.artist;
    const expected = [[key, 0, null], [key, 1, '2']];
    if (!blocked && mode !== 'abort') expected.push([key, 1, '3']);
    assert.deepEqual(calls, expected);
  }
});

test('one gone link permits only a different URL for the identical revalidated recording', async () => {
  for (const mode of ['fresh', 'rank', 'same-url', 'changed-id', 'preview', 'blocked', 'short-media',
    'invalid-media', 'rate-limit', 'gone-again', 'conditional', 'cancel']) {
    const checks = [], calls = [], stop = new AbortController();
    const hit = mode === 'conditional' ? { ...row, album: song.album + ' (Explicit)' } : row;
    const inspect = async url => {
      checks.push(url.pathname);
      if (mode === 'cancel') stop.abort();
      if (['blocked', 'short-media', 'invalid-media', 'rate-limit'].includes(mode)) return mode;
      return checks.length === 1 || mode === 'gone-again' ? 'gone' : new URL('app://player/ok');
    };
    const chain = new DesktopBackups({
      parallelCatalog: true, parallelFirst: true, fish: async () => undefined,
      inspect: async url => { assert.notEqual(mode, 'conditional'); return inspect(url); },
      verifyAudio: async url => { assert.equal(mode, 'conditional'); return inspect(url); },
      async request(url) {
        if (url.hostname !== 'oiapi.net') return { status: 200, data: {} };
        const other = url.searchParams.get('msg') === song.title;
        if (rank(url)) assert.equal(url.searchParams.get('br'), other || (mode === 'conditional' && calls.length === 2) ? '3' : '2');
        calls.push([other, rank(url)]);
        if (!other) return ok(rank(url) ? { ...detail, ...hit } : [hit]);
        if (!rank(url)) return ok(mode === 'changed-id' ? [{ ...hit, rid: 'MUSIC_1234' }] :
          mode === 'rank' ? [null, hit] : [hit]);
        return ok({ ...detail, ...hit, preview: mode === 'preview',
          url: mode === 'same-url' ? detail.url : 'https://kw-er.kuwo.cn/fresh.mp3' });
      },
    });
    const result = await chain.resolve(song, [], stop.signal);
    const success = ['fresh', 'rank', 'conditional'].includes(mode);
    assert.equal(result?.url, success ? 'app://player/ok' : undefined, mode);
    assert.deepEqual(checks, success || mode === 'gone-again' ? ['/a.mp3', '/fresh.mp3'] : ['/a.mp3']);
    const retry = !['blocked', 'short-media', 'invalid-media', 'rate-limit', 'cancel'].includes(mode);
    assert.equal(calls.length, mode === 'rank' || mode === 'conditional' ? 5 : retry ? 4 : 2);
  }
});

test('a missing keyword or detail affects one song but an outage still pauses the service', async () => {
  for (const mode of ['rank', 'secondary', 'first', 'http', 'upstream', 'limit']) {
    let pages = 0;
    const chain = new DesktopBackups({
      parallelCatalog: true, parallelFirst: true, fish: async () => undefined,
      inspect: async () => 'ok',
      async request(url) {
        if (url.hostname !== 'oiapi.net') return { status: 200, data: {} };
        const primary = url.searchParams.get('msg') === song.title + ' ' + song.artist;
        if (!rank(url) && primary) pages++;
        if (pages > 2) return ok(rank(url) ? detail : [row]);
        if (mode === 'http') return { status: 503, data: { code: -2 } };
        if (mode === 'upstream') return { status: 200, data: { code: -10014 } };
        if (mode === 'limit') return { status: 429 };
        if (mode === 'rank' && !rank(url)) return ok([row]);
        if (mode === 'secondary' && primary) return ok([null]);
        return { status: 200, data: { code: -2 } };
      },
    });
    const results = [];
    for (const id of ['1', '2', '3']) results.push(await chain.resolve({ ...song, id }));
    const usable = mode === 'rank' || mode === 'secondary' || mode === 'first';
    assert.equal(results[2]?.media.backupSource, usable ? 'kuwo' : undefined, mode);
    assert.equal(pages, usable ? 3 : mode === 'limit' ? 1 : 2);
  }
});

test('an empty title lookup can use one distinct artist search, only with its own detail', async () => {
  const calls = [];
  const catalog = parallel(async url => {
    const key = url.searchParams.get('msg'), n = rank(url);
    calls.push([key, n]);
    if (key === song.title) return n ? ok({ ...detail, url: 'https://kw-er.kuwo.cn/unverified.mp3' }) :
      { status: 200, data: { code: -2 } };
    return ok(n ? detail : [row]);
  }, undefined, true);
  assert.equal((await catalog.resolve(song)).href, detail.url);
  const other = song.title + ' ' + song.artist;
  assert.deepEqual(calls, [[song.title, 0], [song.title, 1], [other, 0], [other, 1]]);
});

test('a missing cached rank permits a remap, but a transport failure never does', async () => {
  for (const status of [200, 403, 429, 503]) {
    const calls = [];
    const cache = { read: async () => ({ version: 1, entries: [
      { id: song.id, rid: row.rid, rank: 1, savedAt: Date.now() },
    ] }), write: async () => {} };
    const catalog = parallel(async url => {
      const n = rank(url);
      calls.push(n);
      if (n === 1) return { status, data: { code: -2 } };
      return ok(n ? detail : [null, row]);
    }, cache, true);
    if (status === 200) assert.equal((await catalog.resolve(song)).href, detail.url);
    else await assert.rejects(catalog.resolve(song), { status });
    assert.deepEqual(calls, status === 200 ? [1, 0, 2] : [1]);
  }
});

test('cold catalogues start together, a fast winner saves a request, a miss immediately frees its slot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [], signals = [];
  let miss = false;
  const chain = new DesktopBackups({
    parallelCatalog: true, parallelFirst: true,
    lx: { available: () => true, resolve: (_, signal) => {
      calls.push('lx');
      signals.push(signal);
      return new Promise(() => {});
    } },
    async fish() { calls.push('fish'); },
    async request(url) {
      if (url.hostname === 'search.kuwo.cn') {
        calls.push('direct');
        return new Promise(() => {});
      }
      if (url.hostname !== 'oiapi.net') {
        calls.push('gd');
        return new Promise(() => {});
      }
      calls.push(rank(url) ? 'detail' : 'page');
      if (miss && rank(url)) return ok({ ...detail, preview: true });
      return ok(rank(url) ? detail : [row]);
    },
  });
  assert.equal((await chain.resolve(song)).media.backupSource, 'kuwo');
  assert.deepEqual(calls.splice(0), ['lx', 'direct', 'page', 'detail']);
  assert.ok(signals[0].aborted);
  assert.equal((await chain.resolve({ ...song, id: '2' })).media.backupSource, 'kuwo');
  assert.deepEqual(calls.splice(0), ['lx', 'page', 'detail']);
  miss = true;
  const controller = new AbortController();
  const task = chain.resolve({ ...song, id: '3' }, [], controller.signal);
  await tick();
  assert.deepEqual(calls, ['lx', 'page', 'detail', 'direct']);
  t.mock.timers.tick(599);
  assert.equal(calls.length, 4);
  t.mock.timers.tick(1);
  assert.equal(calls.at(-1), 'gd');
  controller.abort();
  assert.equal(await task, undefined);
  assert.ok(signals[2].aborted);
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 5);
});

test('when OIAPI is first, direct lookup can race without changing the 900 ms timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const pending = Promise.withResolvers();
  const chain = new DesktopBackups({
    parallelCatalog: true, parallelFirst: true,
    async fish() { throw Error('unavailable'); },
    async request(url, signal) {
      calls.push(url.hostname);
      if (url.hostname === 'oiapi.net') return rank(url) ? ok(detail) : pending.promise;
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 200 })));
    },
  });
  const play = chain.resolve(song, ['gd', 'fish']);
  await tick();
  assert.deepEqual(calls.sort(), ['oiapi.net', 'oiapi.net', 'search.kuwo.cn']);
  pending.resolve(ok([row]));
  const winner = await play;
  assert.equal(winner.media.backupSource, 'kuwo');
  assert.deepEqual(winner.media.backupAttempts, ['gd', 'fish', 'kuwo']);
  t.mock.timers.tick(2000);
  await tick();
  assert.equal(calls.length, 3);
});

test('a fast OIAPI primary defers direct requests until a miss or the original 900 ms deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let now = 1000, mode = 'hit';
  const chain = new DesktopBackups({
    parallelCatalog: true, parallelFirst: true,
    async fish() { assert.fail('unexpected Fish lookup'); },
    async request(url, signal) {
      if (url.hostname === 'search.kuwo.cn') {
        calls.push('direct');
        return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 200 })));
      }
      calls.push(rank(url) ? 'detail' : 'page');
      if (mode === 'slow') return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 200 })));
      if (mode === 'miss' && rank(url)) return ok({ ...detail, preview: true });
      return ok(rank(url) ? detail : [row]);
    },
  }, () => now);
  const play = (id, signal) => chain.resolve({ ...song, id }, ['gd', 'fish'], signal);
  assert.equal((await play('1')).media.backupSource, 'kuwo');
  assert.deepEqual(calls.splice(0), ['direct', 'page', 'detail']);
  assert.equal((await play('2')).media.backupSource, 'kuwo');
  assert.deepEqual(calls.splice(0), ['page', 'detail']);
  for (const modeName of ['slow', 'miss']) {
    mode = modeName;
    const stop = new AbortController();
    const task = play(mode === 'slow' ? '3' : '4', stop.signal);
    await tick();
    if (mode === 'slow') {
      t.mock.timers.tick(899);
      assert.deepEqual(calls, ['page', 'detail']);
      t.mock.timers.tick(1);
    }
    assert.deepEqual(calls.splice(0), ['page', 'detail', 'direct']);
    stop.abort();
    assert.equal(await task, undefined);
  }
  mode = 'hit';
  assert.equal((await play('5')).media.backupSource, 'kuwo');
  assert.deepEqual(calls.splice(0), ['direct', 'page', 'detail']);
  now += 600_001;
  assert.equal((await play('6')).media.backupSource, 'kuwo');
  assert.deepEqual(calls, ['direct', 'page', 'detail']);
});

test('cold parallel lookup waits for the title page, uses rank one once and awaits storage', async () => {
  const page = Promise.withResolvers(), saved = Promise.withResolvers();
  const calls = [], writes = [];
  const provider = parallel(async url => {
    calls.push([url.hostname, url.searchParams.get('msg'), rank(url)]);
    return rank(url) ? ok(detail) : page.promise;
  }, { async read() {}, async write(value) { writes.push(value); await saved.promise; } });
  let settled = false;
  const result = provider.resolve(song).then(value => { settled = true; return value; });
  await tick();
  assert.deepEqual(calls, [['oiapi.net', song.title, 0], ['oiapi.net', song.title, 1]]);
  assert.equal(settled, false);
  assert.equal(writes.length, 0);
  page.resolve(ok({ items: [row] }));
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(settled, false);
  saved.resolve();
  assert.equal((await result).href, detail.url);
  assert.equal(calls.length, 2);
  assert.equal((await provider.resolve(song)).href, detail.url);
  assert.deepEqual(calls.map(call => call[2]), [0, 1, 1]);
});

test('a valid cache entry disables guessing even when its ranking changed', async () => {
  const entry = { id: song.id, rid: row.rid, rank: 2, savedAt: Date.now() };
  const calls = [];
  const provider = parallel(async url => {
    calls.push(rank(url));
    if (!rank(url)) return ok([null, null, row]);
    return ok(rank(url) === 3 ? detail : { ...detail, id: '321' });
  }, { async read() { return { version: 1, entries: [entry] }; }, async write() {} });
  assert.equal((await provider.resolve(song)).href, detail.url);
  assert.deepEqual(calls, [2, 0, 3]);
});

test('a successful guess cannot override recording, identifier, preview or CDN checks', async () => {
  for (const change of [
    { id: '123' }, { rid: 'MUSIC_123', id: '123' }, { album: '夜色 (Live)' }, { song: '星月 (Remix)' },
    { time: '11' }, { singer: '歌手乙' }, { preview: true }, { freeTrialInfo: {} },
    { isrc: 'USAAA2400002' }, { url: 'https://example.org/x.mp3' },
  ]) {
    const provider = parallel(async url => ok(rank(url) ? { ...detail, ...change } : [{ ...row, isrc: 'USAAA2400001' }]));
    assert.equal(await provider.resolve(song), undefined);
  }
  const alternate = { ...row, album: song.title };
  const provider = parallel(async url => ok(rank(url) ? { ...detail, album: song.title } :
    [alternate, { ...alternate, rid: 'MUSIC_789' }]));
  assert.equal(await provider.resolve(song), undefined);
});

test('an ISRC match outranks rank one and a later fallback reuses the initial reply', async () => {
  const isrc = 'USAAA2400001';
  for (const preview of [false, true]) {
    const calls = [];
    const provider = parallel(async url => {
      calls.push(rank(url));
      const identified = { ...row, rid: 'MUSIC_789', isrc };
      if (!rank(url)) return ok([row, identified]);
      if (rank(url) === 1) return ok(detail);
      return ok({ ...identified, id: '789', url: 'https://kw-er.kuwo.cn/b.mp3', preview });
    });
    assert.equal((await provider.resolve({ ...song, isrc })).pathname, preview ? '/a.mp3' : '/b.mp3');
    assert.deepEqual(calls, [0, 1, 2]);
  }
});

test('a wrong guess is cancelled before the next rank or a separate artist query starts', async () => {
  for (const artist of [false, true]) {
    const late = Promise.withResolvers();
    const calls = [];
    let pending;
    const provider = parallel(async (url, signal) => {
      const title = url.searchParams.get('msg') === song.title;
      calls.push([title, rank(url)]);
      if (title && !rank(url)) return ok(artist ? [null] : [null, row]);
      if (title && rank(url) === 1) {
        pending = signal;
        return late.promise;
      }
      assert.equal(pending.aborted, true);
      return ok(rank(url) ? detail : [row]);
    }, undefined, artist);
    assert.equal((await provider.resolve(song)).href, detail.url);
    assert.deepEqual(calls, artist ? [[true, 0], [true, 1], [false, 0], [false, 1]] :
      [[true, 0], [true, 1], [true, 2]]);
    late.reject(new Error('late cancellation'));
    await tick();
  }
});

test('guess failures are ignored for unrelated ranks, but selected service errors still propagate', async () => {
  for (const hit of [false, true]) {
    const page = Promise.withResolvers();
    const provider = parallel(async url => {
      if (!rank(url)) return page.promise;
      return rank(url) === 1 ? { status: 200, data: { code: -2 } } : ok(detail);
    });
    const result = provider.resolve(song);
    await tick();
    page.resolve(ok(hit ? [row] : [null, row]));
    if (hit) await assert.rejects(result, { status: 503 });
    else assert.equal((await result).href, detail.url);
  }
});

test('access denial and throttling from the speculative request abort a pending title page', async () => {
  for (const [reply, status] of [[{ status: 401 }, 401], [{ status: 403 }, 403],
    [{ status: 429 }, 429], [{ status: 200, data: { code: -12007 } }, 429]]) {
    const page = Promise.withResolvers();
    let pending;
    const provider = parallel(async (url, signal) => {
      if (rank(url)) return reply;
      pending = signal;
      return page.promise;
    });
    await assert.rejects(provider.resolve(song), { status });
    assert.equal(pending.aborted, true);
    page.reject(new Error('late title error'));
    await tick();
  }
});

test('cancellation, empty results and search errors dispose of a stalled detail without unhandled rejections', async () => {
  for (const mode of ['cancel', 'empty', 'error']) {
    const page = Promise.withResolvers(), guess = Promise.withResolvers();
    const parent = new AbortController();
    const signals = [];
    const provider = parallel(async (url, signal) => {
      signals.push(signal);
      return rank(url) ? guess.promise : page.promise;
    });
    const result = provider.resolve(song, parent.signal);
    await tick();
    if (mode === 'cancel') parent.abort();
    else if (mode === 'empty') page.resolve(ok([]));
    else page.resolve({ status: 403 });
    if (mode === 'error') await assert.rejects(result, { status: 403 });
    else assert.equal(await result, undefined);
    assert.equal(signals.length, 2);
    assert.ok(signals.every(signal => signal.aborted));
    guess.reject(new Error('late detail error'));
    page.resolve(ok([row]));
    await tick();
  }
});
