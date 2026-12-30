const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { NeteaseProvider, NeteasePlaybackError } = require('../.test-build/main/netease.js');
const { MobileNetease } = require('../.test-build/mobile/netease.js');

const row = id => ({ id, name: 'Song ' + id, ar: [{ name: 'Artist' }], al: { name: 'Album' }, dt: 180000 });
const ok = body => ({ status: 200, body: { code: 200, ...body } });

function fixture(overrides = {}) {
  const requests = [];
  const client = {
    async cloudsearch() { return ok({ result: { songs: [row(11)] } }); },
    async song_detail({ ids }) {
      requests.push(ids);
      return ok({ songs: ids.split(',').map(Number).map(row) });
    },
    ...overrides,
  };
  // The parent directory deliberately does not exist. No real session or SDK is loaded.
  const session = path.join(tmpdir(), 'musicop-metadata-' + randomUUID(), 'unused.bin');
  return { provider: new NeteaseProvider(session, () => client), requests };
}

test('playlist dates survive missing tracks but stay out of previews and trusted playback metadata', async () => {
  const at = 1750000000000;
  const { provider } = fixture({
    async playlist_detail() {
      return ok({ playlist: { trackIds: [{ id: 11, at }, { id: 12, at: at + 1 }], tracks: [row(12)] } });
    },
  });
  const list = await provider.playlistTracks('1');
  assert.deepEqual(list.map(s => [s.id, s.playlistAddedAt]), [['11', at], ['12', at + 1]]);
  assert.equal((await provider.song('11')).playlistAddedAt, undefined);
  assert.ok((await provider.playlistTracks('1', 'preview')).every(s => s.playlistAddedAt === undefined));
});

test('desktop search warms metadata but every playback still checks NetEase rights', async () => {
  let checks = 0;
  const { provider, requests } = fixture({
    async song_url({ id }) {
      checks++;
      assert.equal(id, '11');
      const item = checks === 1 ? { url: 'https://m1.music.126.net/fixture.mp3' } : { freeTrialInfo: {} };
      return ok({ data: [{ id, code: 200, ...item }] });
    },
  });
  const [result] = await provider.search('Song');
  result.title = 'modified';
  const first = await provider.song('11');
  assert.equal(first.title, 'Song 11');
  first.artist = 'modified';
  assert.equal((await provider.song('11')).artist, 'Artist');
  assert.deepEqual(requests, []);
  assert.equal(await provider.stream('11'), 'https://m1.music.126.net/fixture.mp3');
  await assert.rejects(provider.stream('11'), error =>
    error instanceof NeteasePlaybackError && error.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM');
  assert.equal(checks, 2);
});

function streamFixture({ status = 200, code = 200, rows }) {
  const body = { code, data: rows };
  const { provider } = fixture({ async song_url() { return { status, body }; } });
  const mobile = new MobileNetease({ async request() { return { status, data: body }; } }, false);
  return { provider, mobile };
}

const streamRow = { id: 11, code: 200, url: 'https://m1.music.126.net/test.mp3' };

test('desktop and mobile require a single successful matching track before accepting a CDN address', async () => {
  for (const id of [11, '11']) {
    const { provider, mobile } = streamFixture({ rows: [{ ...streamRow, id }] });
    assert.equal(await provider.stream('11'), streamRow.url);
    assert.equal((await mobile.stream('11', false)).url.href, streamRow.url);
  }
  const bad = [
    { id: 12 }, { id: '011' }, { id: undefined }, { id: [11] }, { code: undefined },
    { code: '200' }, { code: 404 }, { code: 500 }, { url: 'https://m1.music.126.net.example.org/test.mp3' },
    { url: 'https://m1.music.126.net/test.mp3#extra' }, { url: 'https://localhost/test.mp3' },
  ];
  for (const rows of [[], [streamRow, streamRow], ...bad.map(patch => [{ ...streamRow, ...patch }])]) {
    const { provider, mobile } = streamFixture({ rows });
    await assert.rejects(provider.stream('11'), error =>
      error instanceof NeteasePlaybackError && error.code === 'FULL_STREAM_UNAVAILABLE' && !error.preview);
    const result = await mobile.stream('11', false);
    assert.ok(!result?.url && !result?.preview);
  }
});

test('only a matching successful trial row supplies preview evidence, even if it contains a URL', async () => {
  for (const marker of [{ preview: true }, { freeTrialInfo: { end: 30 } }]) {
    for (const variant of [{}, { id: 12 }, { code: 500 }]) {
      const { provider, mobile } = streamFixture({ rows: [{ ...streamRow, ...marker, ...variant }] });
      const expected = !Object.keys(variant).length;
      await assert.rejects(provider.stream('11'), error =>
        error instanceof NeteasePlaybackError && error.preview === expected &&
        error.code === (expected ? 'LOGIN_REQUIRED_FOR_FULL_STREAM' : 'FULL_STREAM_UNAVAILABLE'));
      const item = await mobile.stream('11', false);
      assert.equal(!!item?.preview, expected);
      assert.ok(!item?.url);
    }
  }
});

test('access and rate restrictions in any response layer take precedence over a usable-looking URL', async () => {
  for (const code of [301, 401, 402, 403, 429, 451, '403']) {
    for (const reply of [{ status: code }, { code }, { rows: [{ ...streamRow, code, preview: true }] }]) {
      const { provider, mobile } = streamFixture({ rows: [streamRow], ...reply });
      await assert.rejects(provider.stream('11'), error =>
        !(error instanceof NeteasePlaybackError) && error.statusCode === Number(code) && !error.temporary);
      await assert.rejects(mobile.stream('11', false), /登录已失效|拒绝|过于频繁/);
    }
  }
});

test('transport failures are temporary, but aborts, client errors and invalid IDs are not', async () => {
  for (const [failure, expected] of [
    [new Error('disconnected'), true], [{ status: 503, body: { code: 200 } }, true],
    [{ status: 408 }, true], [{ status: 400 }, false], [{ status: 403 }, false],
    [{ name: 'AbortError' }, false], [{ status: 502, body: { code: 429 } }, false],
  ]) {
    const { provider } = fixture({ async song_url() { throw failure; } });
    await assert.rejects(provider.stream('11'), error => error.temporary === expected);
    await assert.rejects(provider.stream('bad'), error => !error.temporary);
  }
  const mobile = new MobileNetease({ async request() { throw new Error('disconnected'); } }, false);
  assert.equal(await mobile.stream('11', false), undefined);
  const failed = status => streamFixture({ status, rows: [streamRow] }).mobile.stream('11', false);
  assert.equal(await failed(503), undefined);
  await assert.rejects(failed(400), /未返回可用数据/);
});

test('desktop playlists reuse included rows and only the matching ordered details', async () => {
  const { provider, requests } = fixture({
    async playlist_detail() {
      return ok({ playlist: { trackIds: [{ id: 22 }, { id: 11 }], tracks: [row(11), row(33)] } });
    },
  });
  const tracks = await provider.playlistTracks('123');
  assert.deepEqual(tracks.map(t => t.id), ['22', '11']);
  tracks[0].album = 'modified';
  assert.equal((await provider.song('22')).album, 'Album');
  assert.equal((await provider.song('11')).title, 'Song 11');
  await provider.song('33');
  assert.deepEqual(requests, ['22', '33']);
  provider.logout();
  await provider.song('11');
  assert.deepEqual(requests, ['22', '33', '11']);
});

test('playlist previews resolve only missing IDs in the first five and never truncate full playback', async () => {
  const { provider, requests } = fixture({
    async playlist_detail() {
      return ok({ playlist: {
        trackIds: [7, 7, 'bad', 3, 2, 6, 9, 1, 5].map(id => ({ id })),
        tracks: [1, 9, 2, 7].map(row),
      } });
    },
  });
  const first = await provider.playlistTracks('123', 'preview');
  assert.deepEqual(first.map(t => t.id), ['7', '3', '2', '6', '9']);
  assert.deepEqual(first.map(t => [t.title, t.artist]), [7, 3, 2, 6, 9].map(id => ['Song ' + id, 'Artist']));
  assert.deepEqual(requests, ['3,6']);
  await provider.song('7');
  assert.deepEqual(requests, ['3,6', '7'], 'hover must not replace playback metadata');
  const all = await provider.playlistTracks('123');
  assert.deepEqual(all.map(t => t.id), ['7', '3', '2', '6', '9', '1', '5']);
  assert.deepEqual(requests, ['3,6', '7', '3,6,5']);
});

test('playlist previews without explicit IDs use at most five unique valid embedded rows', async () => {
  const { provider, requests } = fixture({
    async playlist_detail() {
      return ok({ playlist: { tracks: [{ id: 4 }, ...[7, 7, 4, 3, 2, 9, 5].map(row)] } });
    },
  });
  assert.deepEqual((await provider.playlistTracks('123', 'preview')).map(t => t.id), ['7', '4', '3', '2', '9']);
  assert.deepEqual(requests, []);
});

test('desktop discards a delayed playlist preview on session reset before fetching any missing details', async () => {
  const started = Promise.withResolvers();
  const held = Promise.withResolvers();
  const { provider, requests } = fixture({
    playlist_detail() { started.resolve(); return held.promise; },
  });
  const result = provider.playlistTracks('123', 'preview');
  await started.promise;
  provider.logout();
  held.resolve(ok({ playlist: { trackIds: [{ id: 11 }] } }));
  await assert.rejects(result, /登录状态已变更/);
  assert.deepEqual(requests, []);
});

test('missing, incomplete and mismatched metadata never satisfy a subsequent lookup', async () => {
  const { provider, requests } = fixture({
    async cloudsearch() {
      return ok({ result: { songs: [
        { ...row(1), name: ' ' }, { ...row(2), ar: [] }, { ...row(3), al: {} }, { ...row(4), dt: NaN },
      ] } });
    },
  });
  await provider.search('Song');
  for (const id of ['1', '2', '3', '4']) await provider.song(id);
  assert.deepEqual(requests, ['1', '2', '3', '4']);

  const replies = [[], [row(99)], [{ ...row(11), dt: 0 }], [row(11)]];
  const other = fixture({ async song_detail() { return ok({ songs: replies.shift() }); } }).provider;
  assert.equal(await other.song('11'), undefined);
  assert.equal(await other.song('11'), undefined);
  assert.equal((await other.song('11')).durationMs, 0);
  assert.equal((await other.song('11')).durationMs, 180000);
  assert.equal((await other.song('11')).durationMs, 180000);
});

test('metadata has a fixed five-minute lifetime and bounded capacity', async t => {
  let clock = 1000;
  t.mock.method(Date, 'now', () => clock);
  const { provider, requests } = fixture({
    async playlist_detail() {
      return ok({ playlist: { tracks: Array.from({ length: 1001 }, (_, i) => row(i + 1)) } });
    },
  });
  assert.equal((await provider.playlistTracks('123')).length, 1001);
  await provider.song('1001');
  assert.deepEqual(requests, ['1001']);
  clock += 299999;
  await provider.song('1');
  assert.deepEqual(requests, ['1001']);
  clock++;
  await provider.song('1');
  assert.deepEqual(requests, ['1001', '1']);
});

test('active queue retains provider rows past expiry and catalogue eviction, never renderer fields or rights', async t => {
  let clock = 1000;
  t.mock.method(Date, 'now', () => clock);
  let start = 1, rights = 0;
  const { provider, requests } = fixture({
    async playlist_detail() {
      return ok({ playlist: { tracks: Array.from({ length: 12000 }, (_, i) => row(start + i)) } });
    },
    async song_url({ id }) {
      rights++;
      return ok({ data: [{ id, code: 200, freeTrialInfo: {} }] });
    },
  });
  const songs = await provider.playlistTracks('123');
  const queue = [0, 1000, 11999].map(i => ({ song: { ...songs[i], title: 'Untrusted' }, fromAccount: true }));
  provider.retainPlayback({ ...queue[1], index: 1, queue });
  start = 12001;
  await provider.playlistTracks('124');
  clock += 300001;
  for (const item of queue) {
    const { id } = item.song;
    const copy = await provider.song(id);
    assert.equal(copy.title, 'Song ' + id);
    copy.artist = 'not trusted';
    assert.equal((await provider.song(id)).artist, 'Artist');
  }
  assert.deepEqual(requests, []);
  for (let i = 0; i < 2; i++) await assert.rejects(provider.stream('1001'), e => e.preview === true);
  assert.equal(rights, 2);
  provider.retainPlayback({ ...queue[0], queue: [queue[0]], index: 0 });
  await provider.song('1001');
  provider.logout();
  await provider.song('1');
  assert.deepEqual(requests, ['1001', '1']);
});

test('before queue save, an expired or overflowed track survives a temporary detail failure only', async t => {
  let clock = 10, failure = 503;
  t.mock.method(Date, 'now', () => clock);
  const { provider } = fixture({
    async playlist_detail() { return ok({ playlist: { tracks: Array.from({ length: 1001 }, (_, i) => row(i + 1)) } }); },
    async song_detail() {
      if (failure) throw { status: failure };
      return ok({ songs: [row(99000)] });
    },
  });
  await provider.playlistTracks('120');
  assert.equal((await provider.song('1001')).id, '1001');
  clock += 300001;
  assert.equal((await provider.song('1')).artist, 'Artist');
  failure = 403;
  await assert.rejects(provider.song('1'), e => e.statusCode === 403);
  failure = 0;
  assert.equal(await provider.song('1001'), undefined);
  failure = 503;
  await assert.rejects(provider.song('1'));
  await assert.rejects(provider.song('1001'));
  provider.logout();
  await assert.rejects(provider.song('2'));
});

test('a restored queue can only pin IDs for future verified NetEase rows, isolated by platform and session', async t => {
  let clock = 0, calls = 0;
  t.mock.method(Date, 'now', () => clock);
  const { provider } = fixture({
    async song_detail({ ids }) {
      if (++calls === 1 || calls > 2) throw { status: 502 };
      return ok({ songs: [row(Number(ids))] });
    },
  });
  const item = { song: { source: 'netease', id: '11', title: 'fake' }, fromAccount: false };
  provider.retainPlayback(item);
  await assert.rejects(provider.song('11'));
  assert.equal((await provider.song('11')).title, 'Song 11');
  clock += 300001;
  await provider.song('11');
  assert.equal(calls, 2);
  provider.retainPlayback({ ...item, song: { ...item.song, source: 'local' } });
  assert.equal((await provider.song('11')).title, 'Song 11');
  assert.equal(calls, 3);
  provider.logout();
  await assert.rejects(provider.song('11'));
});

test('concurrent details share one request, return independent snapshots and release failures', async () => {
  let calls = 0;
  const { provider } = fixture({
    async song_detail() {
      if (++calls === 1) throw Error('offline');
      return ok({ songs: [row(11)] });
    },
  });
  await assert.rejects(provider.song('11'));
  const [a, b] = await Promise.all([provider.song('11'), provider.song('11')]);
  a.title = 'changed';
  assert.equal(b.title, 'Song 11');
  assert.equal((await provider.song('11')).title, 'Song 11');
  assert.equal(calls, 2);
});

test('logout discards pending lookups and late results cannot repopulate the new session', async () => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const { provider } = fixture({
    async song_detail() {
      if (++calls === 1) await gate.promise;
      return ok({ songs: [row(11)] });
    },
  });
  const previous = provider.song('11');
  provider.logout();
  await provider.song('11');
  assert.equal(calls, 2);
  provider.logout();
  gate.resolve();
  await previous;
  await provider.song('11');
  assert.equal(calls, 3);
});
