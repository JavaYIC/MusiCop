const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { NeteaseProvider, NeteasePlaybackError } = require('../.test-build/main/netease.js');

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

test('desktop search warms metadata but every playback still checks NetEase rights', async () => {
  let checks = 0;
  const { provider, requests } = fixture({
    async song_url({ id }) {
      checks++;
      assert.equal(id, '11');
      const item = checks === 1 ? { url: 'https://m1.music.126.net/fixture.mp3' } : { freeTrialInfo: {} };
      return ok({ data: [item] });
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
