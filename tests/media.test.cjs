const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { publicHttpsUrl } = require('../.test-build/main/public-https.js');
const { PluginCatalog } = require('../.test-build/main/plugins.js');
const { MobileNetease } = require('../.test-build/mobile/netease.js');
const { resolveFishTrack, FISH_ENDPOINTS } = require('../.test-build/shared/fish.js');
const { orderedTracks } = require('../.test-build/shared/playlist-tracks.js');
const { readLrc, alignLyrics } = require('../.test-build/shared/lyrics.js');

test('only public HTTPS media origins pass manifest validation', () => {
  for (const value of ['http://example.org/song', 'https://localhost/track', 'https://127.0.0.1/test',
    'https://example.org:8443/track', 'https://host.intranet/track', 'https://home.arpa/',
    'https://user@example.org/', 'file:///tmp/song', 'https://example.org/song#frame', 'https://example.org/\n']) {
    assert.equal(publicHttpsUrl(value), undefined);
  }
  const valid = 'https://example.org/music/song.mp3?quality=high';
  assert.equal(publicHttpsUrl(valid).href, valid);
});

test('an invalid replacement cannot destroy the working catalog', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'musicop-plugin-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const catalog = new PluginCatalog(path.join(folder, 'installed'));
  const manifest = structuredClone(require('../examples/catalog-plugin.json'));
  const file = path.join(folder, 'catalog.json');
  await writeFile(file, JSON.stringify(manifest));
  await catalog.install(file, async () => assert.fail('no approval expected'));
  assert.equal((await catalog.search('示例音乐人 第一首歌')).length, 1);
  manifest.tracks[0].streamUrl = 'https://media.local/song.mp3';
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(catalog.install(file, async () => assert.fail('no approval expected')));
  const loaded = new PluginCatalog(path.join(folder, 'installed'));
  assert.equal((await loaded.find('sample.catalog:first-song')).providerName, manifest.name);
  assert.equal(await loaded.uninstall(manifest.id), true);
  assert.equal(await loaded.uninstall(manifest.id), false);
  assert.deepEqual(await loaded.list(), []);
});

test('LRC metadata, offset, multi-stamps and duplicate translation stamps', () => {
  const lines = readLrc('[ar:artist]\n[offset:-500]\n[00:05][00:01.23]A\n[00:06:8]B');
  assert.deepEqual(lines.timed.map(line => line.time), [0.73, 4.5, 6.3]);
  const align = alignLyrics(readLrc('[00:00]a\n[00:00]b\n[00:06]c').timed);
  assert.equal(align(0), 'b');
  assert.equal(align(1), '');
  assert.equal(align(6.1), 'c');
  assert.deepEqual(readLrc('one\ntwo').plain, ['one', 'two']);
  assert.throws(() => readLrc('[00:01]'.repeat(10001) + 'overflow'));
});

test('playlist batches preserve original order, reuse included rows and skip missing tracks', async () => {
  const ids = Array.from({ length: 1001 }, (_, i) => String(i + 1));
  const included = ids.slice(0, 101).map(id => ({ id }));
  const batches = [];
  const songs = await orderedTracks([...ids, '1'], included, 300, async chunk => {
    batches.push(chunk.length);
    return chunk.filter(id => id !== '456').reverse().map(id => ({ id }));
  });
  assert.deepEqual(batches, [300, 300, 300]);
  assert.deepEqual(songs.map(item => item.id), ids.filter(id => id !== '456'));
});

function mobileSession(extra = {}) {
  let commits = 0;
  let clears = 0;
  let lookups = 0;
  const ok = data => ({ status: 200, data: { code: 200, ...data } });
  const session = {
    async request({ url, authenticated, candidateId }) {
      switch (new URL(url).pathname) {
        case '/api/login/qrcode/unikey': return ok({ unikey: 'testfixture123' });
        case '/api/login/qrcode/client/login': return { ...ok({ code: 803 }), candidateId: 'test-candidate' };
        case '/api/nuser/account/get':
          assert.equal(authenticated, true);
          lookups++;
          if (candidateId && extra.verify) return extra.verify();
          return ok({ profile: { userId: candidateId ? 200 : 100, nickname: 'Test' } });
        case '/api/user/playlist': return extra.playlists(new URL(url));
        case '/api/v6/playlist/detail': return extra.detail();
        default: throw new Error('Unexpected endpoint');
      }
    },
    async set({ candidateId }) { assert.equal(candidateId, 'test-candidate'); commits++; },
    async clear() { clears++; },
  };
  return { api: new MobileNetease(session, true), stats: () => ({ commits, clears, lookups }) };
}

test('concurrent account lookup and QR polling are shared and only the verified account is committed', async () => {
  const { api, stats } = mobileSession();
  const users = await Promise.all([api.account(), api.account()]);
  assert.equal(users[0].id, '100');
  assert.equal(stats().lookups, 1);
  const { sessionId } = await api.qrStart();
  const [first, second] = await Promise.all([api.qrCheck(sessionId), api.qrCheck(sessionId)]);
  assert.equal(first.status, 'confirmed');
  assert.deepEqual(first, second);
  assert.equal(stats().commits, 1);
  assert.equal((await api.account()).id, '200');
  await api.logout();
  assert.equal(await api.account(), null);
});

test('unverified QR login preserves the previous account and never clears its credential', async () => {
  const { api, stats } = mobileSession({ verify: () => ({ status: 503, data: {} }) });
  await api.account();
  const { sessionId } = await api.qrStart();
  await assert.rejects(api.qrCheck(sessionId));
  assert.equal((await api.account()).id, '100');
  assert.deepEqual(stats(), { commits: 0, clears: 0, lookups: 2 });
});

test('cancel while checking QR prevents committing a late confirmation', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { api, stats } = mobileSession({ verify: () => { started.resolve(); return response.promise; } });
  const { sessionId } = await api.qrStart();
  const pending = api.qrCheck(sessionId);
  await started.promise;
  api.qrCancel(sessionId);
  response.resolve({ status: 200, data: { code: 200, profile: { userId: 200, nickname: 'Test' } } });
  assert.equal((await pending).status, 'expired');
  assert.equal(stats().commits, 0);
});

for (const mode of [undefined, 'preview']) test('sign-out invalidates a late private playlist ' + (mode ?? 'response'), async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const { api } = mobileSession({ detail: () => { started.resolve(); return response.promise; } });
  const pending = api.playlistTracks('101', mode);
  await started.promise;
  await api.logout();
  response.resolve({ status: 200, data: { code: 200, playlist: { tracks: [{ id: 42, name: 'Test' }] } } });
  await assert.rejects(pending, /登录状态已变更/);
});

test('mobile requests five embedded preview rows and orders only the necessary follow-up details', async () => {
  const calls = [];
  const row = id => ({ id, name: 'Title ' + id, ar: [{ name: 'Singer ' + id }] });
  const api = new MobileNetease({
    async request({ url }) {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/api/v6/playlist/detail') {
        calls.push(['list', searchParams.get('n')]);
        return { status: 200, data: { code: 200, playlist: {
          trackIds: [3, 1, 7, 4, 2, 8, 9].map(id => ({ id })), tracks: [2, 4, 3].map(row),
        } } };
      }
      const ids = JSON.parse(searchParams.get('ids'));
      calls.push(['details', ...ids]);
      return { status: 200, data: { code: 200, songs: ids.reverse().map(row) } };
    },
  }, false);
  const preview = await api.playlistTracks('101', 'preview');
  assert.deepEqual(preview.map(t => [t.title, t.artist]), [3, 1, 7, 4, 2].map(id => ['Title ' + id, 'Singer ' + id]));
  assert.deepEqual(calls, [['list', '5'], ['details', 1, 7]]);
  assert.equal((await api.playlistTracks('101')).length, 7);
  assert.deepEqual(calls.slice(2), [['list', '0'], ['details', 1, 7, 8, 9]]);
});

test('playlist pagination continues beyond page eight and stops on a repeated page', async () => {
  let pages = 0;
  const { api } = mobileSession({ playlists: url => {
    pages++;
    const id = Math.min(9, Number(url.searchParams.get('offset')) + 1);
    return { status: 200, data: { code: 200, more: true, playlist: [{ id, name: 'List ' + id }] } };
  } });
  assert.equal((await api.playlists()).length, 9);
  assert.equal(pages, 10);
});

test('dynamic resolver recovery skips tried plugins, shares the budget and stops on cancellation', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'musicop-resolvers-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const catalog = new PluginCatalog(path.join(folder, 'installed'));
  const manifest = path.join(folder, 'manifest.json');
  for (const id of ['first', 'second', 'third']) {
    await writeFile(manifest, JSON.stringify({ apiVersion: 1, type: 'resolver', version: '1.0.0', id, name: id,
      endpoint: 'https://example.org/' + id, mediaOrigins: ['https://media.example.org'] }));
    await catalog.install(manifest, async () => true);
  }
  const queries = [];
  const controller = new AbortController();
  t.mock.method(require('../.test-build/main/public-https.js'), 'readPublicJson', async (url, opts) => {
    queries.push(url.pathname);
    assert.equal(opts.signal, controller.signal);
    assert.equal(url.searchParams.get('id'), '11');
    assert.ok(opts.timeoutMs <= 2300);
    if (url.pathname === '/third') controller.abort();
    return { status: 200, data: { url: 'https://media.example.org/q.mp3', durationMs: 180000, downloadAllowed: false } };
  });
  const state = { tried: new Set(), spentMs: 0 };
  const resolve = () => catalog.resolve('11', 180000, controller.signal, state);
  assert.equal((await resolve()).providerId, 'first');
  assert.equal((await resolve()).providerId, 'second');
  state.spentMs = 6000;
  assert.equal(await resolve(), undefined);
  assert.deepEqual(queries, ['/first', '/second']);
  state.spentMs = 5700;
  assert.equal(await resolve(), undefined);
  assert.equal(controller.signal.aborted, true);
  assert.equal(await resolve(), undefined);
  assert.deepEqual(queries, ['/first', '/second', '/third']);
});

test('resolver disclosure and same-ID replacement are confirmed before writing', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'musicop-consent-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const installed = path.join(folder, 'installed');
  const catalog = new PluginCatalog(installed);
  const file = path.join(folder, 'manifest.json');
  const resolver = { apiVersion: 1, type: 'resolver', version: '1.0.0', id: 'sample.catalog',
    name: 'Test', endpoint: 'https://example.org/service', mediaOrigins: ['https://media.example.org'] };
  await writeFile(file, JSON.stringify(resolver));
  assert.equal(await catalog.install(file, async (next, previous) => {
    assert.equal(next.resolverOrigin, 'https://example.org');
    assert.equal(previous, undefined);
    return false;
  }), null);
  assert.deepEqual(await catalog.list(), []);
  await catalog.install(file, async () => true);
  await writeFile(file, JSON.stringify(require('../examples/catalog-plugin.json')));
  assert.equal(await catalog.install(file, async (next, previous) => {
    assert.equal(previous.type, 'resolver');
    assert.equal(next.type, 'catalog');
    return false;
  }), null);
  assert.equal((await new PluginCatalog(installed).list())[0].type, 'resolver');
  await catalog.install(file, async () => true);
  assert.equal((await new PluginCatalog(installed).list())[0].type, 'catalog');
});

const sample = { source: 'netease', id: '123', title: 'Test', artist: 'Artist', album: 'Album', durationMs: 216500 };
const replyTrack = { rid: '123', name: 'Test', artist: 'Artist', album: 'Album', duration: '3分36秒',
  url: 'https://iot1.music.126.net/test.mp3' };

test('an HTTP success with a missing track is not a playable reply and allows another source', async () => {
  const endpoints = [];
  const result = await resolveFishTrack(sample, async url => {
    endpoints.push(url.origin + url.pathname);
    assert.equal(url.searchParams.get('id'), sample.id);
    assert.deepEqual([...url.searchParams.keys()].sort(), ['id', 'level', 'type']);
    return endpoints.length === 1
      ? { status: 200, data: { code: 404, data: null } }
      : { status: 200, data: { code: 200, data: replyTrack } };
  });
  assert.deepEqual(endpoints, [...FISH_ENDPOINTS]);
  assert.equal(result?.href, replyTrack.url);
});

test('metadata mismatch, preview duration and failed services cannot substitute a recording', async () => {
  for (const change of [{ rid: '124' }, { name: 'Other' }, { album: 'Live' }, { artist: 'Another' },
    { duration: '0分30秒' }, { duration: '3分99秒' }, { url: 'https://media.example.org/song.mp3' },
    { url: 'http://iot1.music.126.net/sample.mp3' }, { url: 'https://iot1.music.126.net/test.mp3?field=value' }]) {
    const result = await resolveFishTrack(sample, async () => ({ status: 200, data: { code: 200, data: { ...replyTrack, ...change } } }));
    assert.equal(result, undefined);
  }
  let attempts = 0;
  const result = await resolveFishTrack(sample, async () => {
    if (++attempts === 1) throw new Error('Offline');
    return { status: 200, data: { code: 404, data: null } };
  });
  assert.equal(result, undefined);
  assert.equal(attempts, FISH_ENDPOINTS.length);
  await resolveFishTrack({ ...sample, source: 'demo' }, async () => { attempts++; });
  assert.equal(attempts, FISH_ENDPOINTS.length);
});
