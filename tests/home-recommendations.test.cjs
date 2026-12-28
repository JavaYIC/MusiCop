const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { NeteaseProvider, NeteaseError } = require('../.test-build/main/netease.js');

const reply = body => ({ status: 200, body: { code: 200, ...body } });
const track = id => ({ id, name: 'Title', dt: 201000, ar: [{ name: 'Singer' }], al: { name: 'Album' } });
const cover = 'https://p1.music.126.net/example.jpg';
const session = Symbol('mock session');

function fixture(client, connected = false) {
  // No persisted account, network access or Electron secret storage in these tests.
  const provider = new NeteaseProvider(join(tmpdir(), randomUUID(), 'unused'), () => client);
  if (connected) {
    provider.cookie = session;
    provider.profile = { id: '7', name: 'Example' };
  }
  return provider;
}

test('home counts omit invalid plays without losing playlists or reusing the track total', async () => {
  const invalid = [undefined, null, 0, -1, 3.5, NaN, Infinity, '124', Number.MAX_SAFE_INTEGER + 1];
  const result = invalid.map((playCount, index) => ({ id: index + 1, name: 'List', playCount, trackCount: 72 }));
  const lists = await fixture({ personalized: async () => reply({ result }) }).homePlaylists();
  assert.equal(lists.length, invalid.length);
  assert.ok(lists.every(list => list.playCount === undefined && list.trackCount === 72));
});

test('home guests skip private requests, normalize public suggestions and reject unsafe artwork', async () => {
  let privateCalls = 0;
  function unexpected() { privateCalls++; return reply({}); }
  const provider = fixture({
    recommend_songs: unexpected, personal_fm: unexpected, user_account: unexpected,
    async personalized(options) {
      assert.deepEqual(options, { randomCNIP: false, limit: 24 });
      return reply({ result: [
        null, { id: 'bad', name: 'Invalid' }, { id: 4, name: ' ' },
        { id: 71, name: 'New', picUrl: 'http://p1.music.126.net/example.jpg', trackCount: 9, playCount: 3684915 },
        { id: '71', name: 'Duplicate' },
        { id: 72, name: 'Next', picUrl: 'https://example.com/other.jpg', creator: { nickname: 'DJ' } },
      ] });
    },
    async personalized_newsong(options) {
      assert.deepEqual(options, { randomCNIP: false, limit: 20 });
      return reply({ result: [
        null, {}, { song: { id: 5, name: 'No artist' } },
        { id: 42, picUrl: cover, song: { id: 73, name: 'Actual', duration: 198000, artists: [{ name: 'Band' }],
          album: { name: 'Live' }, url: 'https://example.com/discard' } },
        { song: track(73) },
      ] });
    },
  });
  assert.deepEqual(await provider.homeDaily(), []);
  assert.deepEqual(await provider.homeFM(), []);
  assert.equal(privateCalls, 0);
  assert.deepEqual(await provider.homePlaylists(), [
    { id: '71', name: 'New', source: 'netease', cover, creator: undefined, trackCount: 9, playCount: 3684915 },
    { id: '72', name: 'Next', source: 'netease', cover: undefined, creator: 'DJ', trackCount: 0 },
  ]);
  const songs = await provider.homeNewSongs();
  assert.deepEqual(songs, [{ id: '73', source: 'netease', title: 'Actual', artist: 'Band', album: 'Live',
    cover, durationMs: 198000 }]);
  songs[0].title = 'changed';
  assert.equal((await provider.song('73')).title, 'Actual');
});

test('private cards require a verified account and coalesce only overlapping requests', async () => {
  let accountCalls = 0, fmCalls = 0;
  const check = options => assert.deepEqual(options, { randomCNIP: false, cookie: session });
  const provider = fixture({
    async user_account(options) {
      check(options);
      accountCalls++;
      return reply({ profile: { userId: 7, nickname: 'Example' } });
    },
    async recommend_songs(options) {
      check(options);
      return reply({ data: { dailySongs: [null, track(31), track(32), track(31)] } });
    },
    async personal_fm(options) {
      check(options);
      return reply({ data: [track(50 + ++fmCalls)] });
    },
  });
  provider.cookie = session;
  const [daily, first, repeated] = await Promise.all([provider.homeDaily(), provider.homeFM(), provider.homeFM()]);
  assert.equal(accountCalls, 1);
  assert.deepEqual(daily.map(t => t.id), ['31', '32']);
  assert.deepEqual(first.map(t => t.id), ['51']);
  assert.deepEqual(repeated, first);
  assert.equal((await provider.homeFM())[0].id, '52');
});

test('sign-out discards late private data and prevents it warming the next account’s catalogue', async () => {
  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  let details = 0;
  const provider = fixture({
    async recommend_songs() { started.resolve(); return result.promise; },
    async song_detail() { details++; return reply({ songs: [] }); },
  }, true);
  const pending = provider.homeDaily();
  await started.promise;
  provider.logout();
  result.resolve(reply({ data: { dailySongs: [track(31)] } }));
  assert.deepEqual(await pending, []);
  assert.equal(await provider.song('31'), undefined);
  assert.equal(details, 1);
});

test('a rate-limited section backs off independently, bounds the payload and hides upstream errors', async () => {
  let requests = 0;
  const provider = fixture({
    async personalized() { requests++; throw { status: 429, message: 'DO_NOT_FORWARD' }; },
    async personalized_newsong() {
      return reply({ result: Array.from({ length: 80 }, (_, i) => ({ song: track(i + 1) })) });
    },
  });
  await assert.rejects(provider.homePlaylists(), error =>
    error instanceof NeteaseError && error.statusCode === 429 && !error.message.includes('DO_NOT_FORWARD'));
  assert.deepEqual(await provider.homePlaylists(), []);
  assert.equal(requests, 1);
  assert.equal((await provider.homeNewSongs()).length, 20);
});
