const { test } = require('node:test');
const { setImmediate: flush } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { BackupSources, validAttempts } = require('../.test-build/shared/backup-sources.js');
const { gdQuery, resolveGdTrack } = require('../.test-build/shared/gd.js');
const { resolveFishTrack } = require('../.test-build/shared/fish.js');
const { kuwoQuery } = require('../.test-build/shared/kuwo.js');
const { isBuiltInProxyAddress } = require('../.test-build/main/public-https.js');
const { mappingStore } = require('../.test-build/main/mapping-store.js');

const song = { source: 'netease', id: '12', artist: 'Artist', title: 'A & B', album: 'Album', durationMs: 180000 };
const row = { song: song.title, singer: song.artist, album: song.album, time: '180', rid: 'MUSIC_42' };
const audio = { url: 'https://m701.music.126.net/example.mp3', br: 128, size: 2880000 };
const gd = { status: 200, data: audio };
const fishUrl = new URL('https://iot1.music.126.net/example.mp3');
const empty = { status: 200, data: { code: 404 } };
const denied = { ok: false, code: 'LOGIN_REQUIRED_FOR_FULL_STREAM', message: 'sign in' };

function kuwo(url) {
  const data = url.searchParams.has('n')
    ? { ...row, id: 42, url: 'http://kw-er.kuwo.cn/example.ogg' } : { items: [row] };
  return { status: 200, data: { code: 1, data } };
}

test('slow Fish gives Kuwo a head start without consuming Fish on a media retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = Promise.withResolvers();
  const calls = [];
  let signal;
  const chain = new BackupSources({
    async fish(_, cancel) {
      calls.push('fish');
      if (signal) return fishUrl;
      signal = cancel;
      return first.promise;
    },
    async request(url) { calls.push(url.hostname); return url.hostname === 'oiapi.net' ? kuwo(url) : empty; },
  });
  const pending = chain.start(song, denied);
  await flush();
  t.mock.timers.tick(599);
  await flush();
  assert.deepEqual(calls, ['music-api.gdstudio.xyz', 'fish']);
  t.mock.timers.tick(1);
  const winner = await pending;
  assert.deepEqual(winner.media.backupAttempts, ['gd', 'kuwo']);
  assert.equal(signal.aborted, true);
  const retry = await chain.retry(song.id, winner.media.backupAttempts);
  assert.deepEqual(retry.media.backupAttempts, ['gd', 'kuwo', 'fish']);
  first.reject(new Error('late timeout'));
  t.mock.timers.tick(10000);
  await flush();
  assert.deepEqual(calls, ['music-api.gdstudio.xyz', 'fish', 'oiapi.net', 'oiapi.net', 'fish']);
});

test('GD can win while Fish and OIAPI stall, without late Kuwo details or writes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const search = Promise.withResolvers();
  const calls = [];
  let warmup = true;
  const chain = new BackupSources({
    async fish() { return warmup ? fishUrl : new Promise(() => {}); },
    async request(url) {
      if (warmup) return empty;
      calls.push(url.hostname);
      return url.hostname === 'oiapi.net' ? search.promise : gd;
    },
    cache: { async read() {}, async write() { calls.push('write'); } },
  });
  // Two misses temporarily put GD behind both contenders.
  for (const id of ['1', '2']) await chain.resolve({ ...song, id });
  warmup = false;
  const result = chain.resolve(song);
  t.mock.timers.tick(600);
  await flush();
  t.mock.timers.tick(899);
  assert.deepEqual(calls, ['oiapi.net']);
  t.mock.timers.tick(1);
  assert.deepEqual((await result).media.backupAttempts, ['kuwoDirect', 'gd']);
  search.resolve(kuwo(kuwoQuery(song.title)));
  await flush();
  assert.deepEqual(calls, ['oiapi.net', 'search.kuwo.cn', 'music-api.gdstudio.xyz']);
});

test('three quick misses do not discard a pending provider, and the winner is always last', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = Promise.withResolvers();
  const calls = [];
  const chain = new BackupSources({
    async fish() { calls.push('fish'); return undefined; },
    async request(url) { calls.push(url.hostname); return url.hostname === 'music-api.gdstudio.xyz' ? slow.promise : empty; },
  });
  const result = chain.resolve(song);
  t.mock.timers.tick(600);
  await flush();
  assert.deepEqual(calls, ['music-api.gdstudio.xyz', 'fish', 'oiapi.net', 'search.kuwo.cn']);
  slow.resolve(gd);
  const winner = await result;
  assert.deepEqual(winner.media.backupAttempts, ['fish', 'kuwo', 'kuwoDirect', 'gd']);
  assert.equal(await chain.resolve(song, winner.media.backupAttempts), undefined);
});

test('a cancelled Fish lookup cannot start a mirror and a late 429 still prevents new probes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let count = 0;
  const late = Promise.withResolvers();
  const chain = new BackupSources({
    fish: (track, signal) => resolveFishTrack(track, async () => { count++; return late.promise; }, signal),
    async request(url) { return url.hostname === 'oiapi.net' ? kuwo(url) : empty; },
  });
  const first = chain.resolve(song);
  await flush();
  t.mock.timers.tick(600);
  assert.equal((await first).media.backupSource, 'kuwo');
  late.resolve({ status: 429 });
  await flush();
  assert.equal((await chain.resolve({ ...song, id: '34' })).media.backupSource, 'kuwo');
  assert.equal(count, 1);
  const controller = new AbortController();
  await resolveFishTrack(song, async () => { count++; controller.abort(); return empty; }, controller.signal);
  assert.equal(count, 2);
});

test('the playback chain coalesces pending queries and never retries a failed provider', async () => {
  const calls = [];
  const sources = new BackupSources({
    async fish() { calls.push('fish'); return fishUrl; },
    async request(url) {
      if (url.hostname === 'oiapi.net') { calls.push('kuwo'); return kuwo(url); }
      calls.push(url.hostname === 'search.kuwo.cn' ? 'kuwoDirect' : 'gd');
      return gd;
    },
  });
  const first = sources.resolve(song);
  assert.equal(first, sources.resolve({ ...song }));
  assert.equal((await first).media.backupSource, 'gd');
  const second = await sources.resolve(song, ['gd']);
  assert.equal(second.media.backupSource, 'fish');
  const third = await sources.resolve(song, second.media.backupAttempts);
  assert.equal(third.media.backupSource, 'kuwo');
  assert.equal(third.media.downloadToken, undefined);
  assert.deepEqual(third.media.backupAttempts, ['gd', 'fish', 'kuwo']);
  assert.equal(await sources.resolve(song, third.media.backupAttempts), undefined);
  assert.deepEqual(calls, ['gd', 'fish', 'kuwo', 'kuwo', 'kuwoDirect']);
  assert.deepEqual(second.media.backupAttempts, ['gd', 'fish']);
});

test('only a matching continuation can advance, and exhaustion restores the original sign-in prompt', async () => {
  let requests = 0;
  const chain = new BackupSources({
    async fish() { requests++; return fishUrl; },
    async request(url) { requests++; return url.hostname === 'oiapi.net' ? kuwo(url) : gd; },
  });
  assert.throws(() => chain.retry(song.id, ['fish']));
  let result = await chain.start(song, denied);
  assert.throws(() => chain.retry(song.id, ['fish']));
  for (const name of ['gd', 'fish', 'kuwo']) {
    assert.equal(result.media.backupSource, name);
    result = await chain.retry(song.id, result.media.backupAttempts);
  }
  assert.deepEqual(result, denied);
  assert.equal(requests, 5);
  assert.throws(() => chain.retry(song.id, ['gd', 'fish', 'kuwo']));
});

test('repeated misses on different songs demote GD temporarily, without losing the last option', async () => {
  let clock = 0, recovered = false, othersAvailable = true;
  const calls = [];
  const sources = new BackupSources({
    async fish() { calls.push('fish'); return othersAvailable ? fishUrl : undefined; },
    async request(url) {
      calls.push(url.hostname);
      if (url.hostname === 'oiapi.net') return othersAvailable ? kuwo(url) : empty;
      return recovered ? gd : empty;
    },
  }, () => clock);
  for (const id of ['1', '1', '2']) {
    const { media } = await sources.resolve({ ...song, id });
    assert.deepEqual(media.backupAttempts, ['gd', 'fish']);
  }
  calls.length = 0;
  assert.equal((await sources.resolve(song)).media.backupSource, 'fish');
  assert.deepEqual(calls, ['fish']);
  recovered = true;
  othersAvailable = false;
  assert.deepEqual((await sources.resolve({ ...song, id: '3' })).media.backupAttempts, ['fish', 'kuwo', 'kuwoDirect', 'gd']);
  assert.equal((await sources.resolve(song)).media.backupSource, 'gd');
  othersAvailable = true;
  recovered = false;
  for (const id of ['4', '5']) await sources.resolve({ ...song, id });
  clock += 11 * 60_000;
  recovered = true;
  assert.deepEqual((await sources.resolve(song)).media.backupAttempts, ['gd']);
});

test('GD gets 600 ms alone, repeated slow races change the order and stale timing expires', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0, slowFish = false, slowGd = true;
  const calls = [];
  const chain = new BackupSources({
    async fish() { calls.push('fish'); return slowFish ? new Promise(() => {}) : fishUrl; },
    async request(url) {
      if (url.hostname === 'oiapi.net') { calls.push('kuwo'); return kuwo(url); }
      calls.push('gd');
      return slowGd ? new Promise(() => {}) : gd;
    },
  }, () => now);
  const race = async (id, first, winner) => {
    calls.length = 0;
    const pending = chain.resolve({ ...song, id });
    t.mock.timers.tick(599);
    await flush();
    assert.deepEqual(calls, [first]);
    now += 600;
    t.mock.timers.tick(1);
    assert.deepEqual((await pending).media.backupAttempts, [winner]);
  };
  for (const id of ['1', '1', '2']) await race(id, 'gd', 'fish');
  slowFish = true;
  for (const id of ['3', '4']) await race(id, 'fish', 'kuwo');
  calls.length = 0;
  assert.equal((await chain.resolve(song)).media.backupSource, 'kuwo');
  assert.deepEqual(calls, ['kuwo', 'kuwo']);
  now += 11 * 60_000;
  slowGd = false;
  calls.length = 0;
  assert.equal((await chain.resolve(song)).media.backupSource, 'gd');
  assert.deepEqual(calls, ['gd']);
});

test('a bad audio URL and a resolver miss both count against recent success', async () => {
  let ok = true;
  const chain = new BackupSources({
    async fish() { return fishUrl; },
    async request() { return ok ? gd : empty; },
  });
  const first = await chain.start(song, denied);
  await chain.retry(song.id, first.media.backupAttempts);
  ok = false;
  assert.deepEqual((await chain.resolve({ ...song, id: '2' })).media.backupAttempts, ['gd', 'fish']);
  ok = true;
  assert.deepEqual((await chain.resolve({ ...song, id: '3' })).media.backupAttempts, ['fish']);
});

test('aborted speculation clears timers and cannot cancel a shared lookup or erase a continuation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const signals = [];
  let fishCalls = 0;
  const chain = new BackupSources({
    async request(_, signal) { signals.push(signal); return pending.promise; },
    async fish() { fishCalls++; return fishUrl; },
  });
  const shared = chain.resolve(song);
  const cancel = new AbortController();
  const speculative = chain.start(song, denied, cancel.signal);
  assert.equal(chain.resolve(song), shared);
  cancel.abort();
  assert.deepEqual(await speculative, denied);
  assert.equal(signals[0].aborted, false);
  assert.equal(signals[1].aborted, true);
  pending.resolve(gd);
  const active = await chain.start(song, denied, undefined, shared);
  assert.equal(active.media.backupSource, 'gd');
  assert.deepEqual(await chain.start(song, denied, cancel.signal, shared), denied);
  assert.equal(await chain.resolve(song, [], cancel.signal), undefined);
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(signals.length, 2);
  assert.equal(fishCalls, 0);
  assert.equal((await chain.retry(song.id, ['gd'])).media.backupSource, 'fish');
});

test('aborting after a partial miss does not penalize a speculative source', async () => {
  let restored = false;
  const chain = new BackupSources({
    async request() { return restored ? gd : empty; },
    async fish() { return restored ? fishUrl : new Promise(() => {}); },
  });
  for (const id of ['1', '2']) {
    const controller = new AbortController();
    const pending = chain.resolve({ ...song, id }, [], controller.signal);
    await flush();
    controller.abort();
    assert.equal(await pending, undefined);
  }
  restored = true;
  assert.deepEqual((await chain.resolve(song)).media.backupAttempts, ['gd']);
});

test('session reset isolates new requests and rejects late starts and retries', async () => {
  const late = Promise.withResolvers(), media = Promise.withResolvers();
  let calls = 0;
  const chain = new BackupSources({
    async request() { return ++calls === 1 ? late.promise : gd; },
    async fish() { return media.promise; },
  });
  const first = chain.start(song, denied);
  chain.resetSession();
  const live = await chain.start(song, denied);
  assert.equal(live.media.backupSource, 'gd');
  const retry = chain.retry(song.id, ['gd']);
  late.resolve(gd);
  assert.deepEqual(await first, denied);
  assert.throws(() => chain.retry(song.id, ['gd']));
  chain.resetSession();
  media.resolve(fishUrl);
  assert.deepEqual(await retry, denied);
  assert.throws(() => chain.retry(song.id, ['gd', 'fish']));
  await chain.start(song, denied);
  chain.resetSession();
  assert.throws(() => chain.retry(song.id, ['gd']));
});

test('GD requires an exact NetEase identifier, an approved HTTPS host and plausible full length', async () => {
  const url = await resolveGdTrack(song, async u => {
    assert.equal(u.origin + u.pathname, 'https://music-api.gdstudio.xyz/api.php');
    assert.deepEqual(Object.fromEntries(u.searchParams), { types: 'url', source: 'netease', id: '12', br: '128' });
    return gd;
  });
  assert.equal(url.href, audio.url);
  for (const change of [
    { size: 480000 }, { size: 0 }, { br: -1 }, { id: 13 }, { source: 'other' }, { freeTrialInfo: {} },
    { code: 404 }, { url: 'https://m7.music.126.net.example.com/a.mp3' },
    { url: 'http://m7.music.126.net/a.mp3' }, { url: 'https://m7.music.126.net/audio.mp3?redirect=1' },
    { url: 'https://user@m7.music.126.net/a.mp3' }, { url: 'https://m7.music.126.net/a.html' },
  ]) assert.equal(await resolveGdTrack(song, async () => ({ status: 200, data: { ...audio, ...change } })), undefined);
});

test('a rate limit stops mirror requests, skips that service and recovers after the pause', async () => {
  let clock = 0;
  let fishRequests = 0;
  const sources = new BackupSources({
    fish: track => resolveFishTrack(track, async () => { fishRequests++; return { status: 429 }; }),
    async request(url) {
      return url.hostname === 'oiapi.net' ? kuwo(url) : { status: 200, data: { code: 429 } };
    },
  }, () => clock);
  assert.deepEqual((await sources.resolve(song)).media.backupAttempts, ['gd', 'fish', 'kuwo']);
  assert.equal(fishRequests, 1);
  sources.resetSession();
  assert.deepEqual((await sources.resolve(song)).media.backupAttempts, ['kuwo']);
  clock += 301_000;
  assert.deepEqual((await sources.resolve(song)).media.backupAttempts, ['gd', 'fish', 'kuwo']);
  assert.equal(fishRequests, 2);
  await assert.rejects(resolveGdTrack(song, async () => ({ status: 429 })), { status: 429 });
});

test('a working resolver with repeated broken media is demoted even when it still returns URLs', async () => {
  const sources = new BackupSources({ async fish() { return fishUrl; }, async request() { return gd; } });
  for (const id of ['31', '32']) {
    const track = { ...song, id };
    const first = await sources.resolve(track);
    assert.equal(first.media.backupSource, 'gd');
    assert.equal((await sources.resolve(track, first.media.backupAttempts)).media.backupSource, 'fish');
  }
  assert.deepEqual((await sources.resolve(song)).media.backupAttempts, ['fish']);
});

test('Kuwo or Fish transport errors do not prevent GD and the final miss stays bounded', async () => {
  let warmup = true, gdOk = false;
  const sources = new BackupSources({
    async fish() { if (warmup) return fishUrl; throw new Error('unreachable'); },
    async request(url) {
      if (url.hostname === 'oiapi.net') throw new Error('timeout');
      return gdOk ? gd : empty;
    },
  });
  for (const id of ['1', '2']) await sources.resolve({ ...song, id });
  warmup = false;
  gdOk = true;
  assert.deepEqual((await sources.resolve(song)).media.backupAttempts, ['fish', 'kuwo', 'kuwoDirect', 'gd']);
  gdOk = false;
  assert.equal(await sources.resolve(song), undefined);
  for (const v of [null, 1, 'fish', ['fish', 'fish'], ['unknown'], ['fish', 1]]) assert.equal(validAttempts(v), false);
  assert.equal(await sources.resolve({ ...song, source: 'plugin' }), undefined);
});

test('proxy compatibility is limited to exact built-in requests', () => {
  for (const u of [gdQuery('1'), kuwoQuery('A & B'), kuwoQuery('C', 20), kuwoQuery('C', 1, false, 2),
    kuwoQuery('C', 1, true, 2)]) {
    assert.equal(isBuiltInProxyAddress('198.18.0.2', u), true);
    assert.equal(isBuiltInProxyAddress('127.0.0.1', u), false);
    u.searchParams.append('id', '1');
    assert.equal(isBuiltInProxyAddress('198.18.0.2', u), false);
  }
  for (const u of [gdQuery('other'), kuwoQuery(''), kuwoQuery('c', -1), kuwoQuery('a', 21),
    new URL(kuwoQuery('a', 1).href.replace('br=3', 'br=1')), new URL(kuwoQuery('a').href + '&br=2'),
    new URL(kuwoQuery('a', 1).href + '&br=2'),
    new URL('https://oiapi.net/api/Other?msg=A&page=1&num=20'), new URL('https://kw-er.kuwo.cn/example.ogg')]) {
    assert.equal(isBuiltInProxyAddress('198.19.0.2', u), false);
  }
});

test('desktop mapping file survives restart and failed media evicts the stored record', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'musicop-mapping-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'kuwo-mappings.json');
  await writeFile(filename, '{bad');
  const queries = [];
  const create = () => new BackupSources({
    cache: mappingStore(dir),
    async fish() { return undefined; },
    async request(url) {
      if (url.hostname !== 'oiapi.net') return empty;
      queries.push(url.searchParams.has('n') ? 'lookup' : 'search');
      return kuwo(url);
    },
  });
  const first = await create().resolve(song);
  assert.equal(first.media.backupSource, 'kuwo');
  const saved = JSON.parse(await readFile(filename, 'utf8'));
  assert.deepEqual(Object.keys(saved.entries[0]).sort(), ['id', 'rank', 'rid', 'savedAt']);
  assert.equal(saved.entries[0].rid, row.rid);
  const restarted = create();
  await restarted.resolve(song);
  assert.deepEqual(queries, ['search', 'lookup', 'lookup']);
  assert.equal(await restarted.resolve(song, ['gd', 'fish', 'kuwo']), undefined);
  await restarted.resolve(song);
  assert.deepEqual(queries.slice(3), ['search', 'lookup']);
  assert.deepEqual(await readdir(dir), ['kuwo-mappings.json']);
});

test('the fourth resolver is independent of OIAPI, grants one continuation and keeps the original failure', async () => {
  const hosts = [];
  const sources = new BackupSources({
    async fish() {},
    async request(url) {
      hosts.push(url.hostname);
      if (url.hostname === 'search.kuwo.cn') return { status: 200, data: { abslist: [
        { SONGNAME: song.title, ARTIST: song.artist, ALBUM: song.album, DURATION: 180, MUSICRID: 'MUSIC_42' },
      ] } };
      if (url.hostname === 'nmobi.kuwo.cn') return { status: 200, data: { code: 200, data: {
        rid: 42, duration: 180, url: 'https://car-lw.kuwo.cn/fixture.flac',
      } } };
      return url.hostname === 'oiapi.net' ? { status: 503 } : empty;
    },
  });
  const result = await sources.start(song, denied);
  assert.deepEqual(result.media.backupAttempts, ['gd', 'fish', 'kuwo', 'kuwoDirect']);
  assert.equal(result.media.backupSource, 'kuwoDirect');
  assert.equal(result.media.durationMs, song.durationMs);
  assert.deepEqual(hosts, ['music-api.gdstudio.xyz', 'oiapi.net', 'search.kuwo.cn', 'nmobi.kuwo.cn']);
  assert.deepEqual(await sources.retry(song.id, result.media.backupAttempts), denied);
  assert.equal(hosts.length, 4);
});

test('a challenged GD skips ahead immediately, but service recovery uses only one lookup', async () => {
  let now = 0, hits = 0;
  const delayed = Promise.withResolvers();
  const sources = new BackupSources({
    async fish() { return fishUrl; },
    async request(url) {
      assert.equal(url.hostname, 'music-api.gdstudio.xyz');
      return ++hits === 1 ? { status: 403 } : delayed.promise;
    },
  }, () => now);
  assert.equal((await sources.resolve(song)).media.backupSource, 'fish');
  assert.equal((await sources.resolve({ ...song, id: '2' })).media.backupSource, 'fish');
  assert.equal(hits, 1);
  now = 300000;
  const probe = sources.resolve(song);
  assert.equal((await sources.resolve({ ...song, id: '3' })).media.backupSource, 'fish');
  assert.equal(hits, 2);
  delayed.resolve(gd);
  assert.equal((await probe).media.backupSource, 'gd');
});

test('Fish distinguishes an unavailable service from a valid search with no candidates', async () => {
  await assert.rejects(resolveFishTrack(song, async () => ({ status: 404 })), { status: 503 });
  assert.equal(await resolveFishTrack(song, async () => empty), undefined);
});

test('two distinct fast inspected winners outrank an unmeasured resolver until timing expires', async () => {
  let now = 1, enabled = false;
  const calls = [];
  const chain = new BackupSources({
    lx: { available: () => enabled, async resolve() { calls.push('lx'); } },
    async fish() { return fishUrl; },
    async request() { calls.push('gd'); now += 85; return gd; },
    async inspect() { return 'ok'; },
  }, () => now);
  await chain.resolve(song);
  await chain.resolve({ ...song, id: '21' });
  enabled = true;
  calls.length = 0;
  await chain.resolve({ ...song, id: '22' });
  assert.deepEqual(calls, ['gd']);
  now += 601_000;
  calls.length = 0;
  await chain.resolve({ ...song, id: '23' });
  assert.deepEqual(calls, ['lx', 'gd']);
});

test('a rate limit during media inspection pauses only that source and the next real request tests recovery', async () => {
  let now = 0, lookups = 0;
  const chain = new BackupSources({
    async request() { lookups++; return gd; },
    async fish() { return fishUrl; },
    async inspect(url) { return url.href === fishUrl.href || now >= 300_000 ? 'ok' : 'rate-limit'; },
  }, () => now);
  for (const id of ['1', '2']) assert.equal((await chain.resolve({ ...song, id })).media.backupSource, 'fish');
  assert.equal(lookups, 1);
  now = 300_001;
  chain.resetSession();
  assert.equal((await chain.resolve(song)).media.backupSource, 'gd');
  assert.equal(lookups, 2);
});
