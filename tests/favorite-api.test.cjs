const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { favoriteApi, changeFavoriteMode, favoriteMode, normalizeFavoriteModes, parseFavoriteIds, cloudSongId,
  mergedFavorites, normalizeFavoriteMerge } =
  require('../.test-build/shared/favorites.js');
const { UiStore } = require('../.test-build/main/ui-store.js');
const { MobileUiState } = require('../.test-build/mobile/ui-state.js');
const { NeteaseProvider } = require('../.test-build/main/netease.js');
const { MobileNetease } = require('../.test-build/mobile/netease.js');
const { demoSongs } = require('../.test-build/shared/demo.js');

async function folder(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'musicop-favorites-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const ok = body => ({ status: 200, body: { code: 200, ...body } });
const track = id => ({ id, name: 'Song ' + id, ar: [{ name: 'Singer' }], al: { name: 'Album' }, dt: 123400 });
const owner = '923';
function prefs() {
  return {
    favoriteModes: {},
    saveFavoriteMode(id, mode) { this.favoriteModes = changeFavoriteMode(this.favoriteModes, id, mode); },
  };
}
async function desktop(t, client) {
  const provider = new NeteaseProvider(path.join(await folder(t), 'unused'), () => client);
  await provider.account();
  provider.cookie = 'synthetic';
  provider.profile = { id: owner, name: 'Fixture' };
  const api = favoriteApi(provider, prefs());
  await api.saveFavoriteMode(owner, 'cloud');
  return { provider, api };
}

test('only exact NetEase IDs can enter the cloud, malformed lists never imply an empty collection', () => {
  assert.deepEqual(parseFavoriteIds([42, '42', '9007199254740997', 9]), ['42', '9007199254740997', '9']);
  for (const raw of [null, {}, undefined, [1, null], [0], ['09'], [9007199254740996], [true]]) {
    assert.throws(() => parseFavoriteIds(raw));
  }
  for (const source of ['local', 'podcast', 'plugin', 'demo']) assert.equal(cloudSongId({ source, id: '42' }), undefined);
  assert.equal(cloudSongId({ source: 'netease', id: '42' }), '42');
  assert.equal(cloudSongId({ source: 'netease', id: '42.0' }), undefined);
  assert.deepEqual(normalizeFavoriteModes({ guest: 'both', '42': 'cloud', '13': 'migrate', constructor: 'both' }), { 42: 'cloud' });
  assert.equal(favoriteMode({ guest: 'cloud' }, null), 'local');
  assert.equal(favoriteMode({ 92: 'cloud' }, '93'), 'local');
});

function targetFixture() {
  const mine = { id: 234, name: 'My list', userId: Number(owner), creator: { userId: owner }, specialType: 0 };
  const rows = [{ ...mine, id: 201, specialType: 5 }, { ...mine, id: 202, userId: 100 },
    { ...mine, id: 203, subscribed: true }, { ...mine, id: 204, creator: { userId: 100 } },
    { ...mine, id: 205, specialType: undefined }, mine];
  const written = [];
  const ids = [12];
  const snapshot = () => ok({ playlist: { ...mine, trackCount: ids.length, trackIds: ids.map(id => ({ id })) } });
  const client = {
    async user_playlist({ uid, offset }) {
      assert.equal(uid, owner);
      return ok({ playlist: offset ? rows.slice(5) : rows.slice(0, 5), more: !offset });
    },
    async playlist_detail({ id }) { assert.equal(id, '234'); return snapshot(); },
    async playlist_track_add({ pid, ids: song }) {
      written.push({ pid, song });
      ids.push(Number(song));
      return ok({});
    },
  };
  return { client, mine, written, snapshot };
}

test('manual cloud filing lists just owned normal playlists and never changes the heart', async t => {
  const { client, written } = targetFixture();
  const { provider } = await desktop(t, client);
  await assert.rejects(provider.addPlaylistSong(owner, '234', '45'));
  await assert.rejects(provider.ownedPlaylists('2', '45'));
  for (const bad of ['45,46', '045', 45, null]) await assert.rejects(provider.ownedPlaylists(owner, bad));
  const choices = await provider.ownedPlaylists(owner, '45');
  assert.deepEqual(choices.map(item => item.id), ['234']);
  for (const bad of ['201', '202', '203', '204', '205', '234,235', 234]) {
    await assert.rejects(provider.addPlaylistSong(owner, bad, '45'));
  }
  await assert.rejects(provider.addPlaylistSong(owner, '234', '46'));
  await assert.rejects(provider.addPlaylistSong('99', '234', '45'));
  assert.deepEqual(written, []);
  const add = provider.addPlaylistSong(owner, '234', '45');
  await assert.rejects(provider.addPlaylistSong(owner, '234', '45'));
  assert.deepEqual(await add, { status: 'added', count: 2 });
  await assert.rejects(provider.addPlaylistSong(owner, '234', '45'));
  await provider.ownedPlaylists(owner, '45');
  assert.deepEqual(await provider.addPlaylistSong(owner, '234', '45'), { status: 'exists', count: 2 });
  assert.deepEqual(written, [{ pid: '234', song: '45' }]);
});

test('recheck ownership, session, name and complete membership before a single cloud write', async t => {
  for (const patch of [{ specialType: 5 }, { userId: '77' }, { id: '99' }, { name: 'Renamed' }]) {
    const { client, mine, written } = targetFixture();
    const { provider } = await desktop(t, client);
    await provider.ownedPlaylists(owner, '45');
    Object.assign(mine, patch);
    await assert.rejects(provider.addPlaylistSong(owner, '234', '45'));
    assert.deepEqual(written, []);
  }
  const { client, written, snapshot } = targetFixture();
  const { provider } = await desktop(t, client);
  await provider.ownedPlaylists(owner, '45');
  client.playlist_detail = async () => {
    const result = snapshot();
    result.body.playlist.trackCount = 30;
    return result;
  };
  await assert.rejects(provider.addPlaylistSong(owner, '234', '45'));
  client.playlist_detail = async () => {
    provider.profile = { id: '99', name: 'Switched' };
    return snapshot();
  };
  await assert.rejects(provider.addPlaylistSong(owner, '234', '45'));
  assert.deepEqual(written, []);
});

test('never retry a cloud mutation or report success without readback', async t => {
  const { client } = targetFixture();
  let sent = 0;
  client.playlist_track_add = async () => {
    if (++sent === 1) throw new Error('lost response');
    return ok({});
  };
  const { provider } = await desktop(t, client);
  for (const id of ['45', '46']) {
    await provider.ownedPlaylists(owner, id);
    assert.equal((await provider.addPlaylistSong(owner, '234', id)).status, 'unconfirmed');
    await assert.rejects(provider.addPlaylistSong(owner, '234', id));
  }
  assert.equal(sent, 2);
});

test('desktop and mobile remember per-account choices without replacing existing libraries or appearance', async t => {
  const file = path.join(await folder(t), 'ui-state.json');
  let text = null;
  const storage = { getItem: () => text, setItem: (_, value) => { text = value; } };
  for (const open of [() => new UiStore(file), () => new MobileUiState(storage)]) {
    const store = open();
    assert.equal(store.newProfile, true);
    const initial = store.read();
    const library = { ...initial.library, liked: [{ song: demoSongs[0], addedAt: 123 }], playbackMode: 'shuffle' };
    const appearance = { ...initial.appearance, theme: 'dark' };
    await Promise.all([store.saveLibrary(library), store.saveAppearance(appearance)]);
    assert.equal(open().newProfile, false);
    assert.equal(open().favoriteModes, undefined);
    const existing = open().read();
    assert.equal(existing.library.liked[0].song.id, demoSongs[0].id);
    await Promise.all([store.saveFavoriteMode('24', 'both'), store.saveLibrary(library),
      store.saveFavoriteMode(null, 'local'), store.saveAppearance(appearance), store.saveFavoriteMode(owner, 'cloud')]);
    assert.deepEqual(open().read(), { ...existing, favoriteModes: { 24: 'both', guest: 'local', 923: 'cloud' } });
    await assert.rejects(async () => store.saveFavoriteMode(null, 'cloud'));
    assert.equal(open().favoriteModes.guest, 'local');
  }
});

test('cloud calls require a matching account, opt-in and validated arguments before dispatch', async () => {
  let calls = 0;
  const hit = async () => { calls++; };
  const api = favoriteApi({ account: async () => ({ id: owner }), favoriteIds: hit, favoriteSongs: hit, setFavorite: hit }, prefs());
  await assert.rejects(api.favoriteIds(owner));
  await assert.rejects(api.setFavorite(owner, '1', true));
  await assert.rejects(api.saveFavoriteMode(null, 'both'));
  await assert.rejects(api.saveFavoriteMode('1', 'both'));
  await assert.rejects(api.saveFavoriteMode(owner, 'auto'));
  await api.saveFavoriteMode(owner, 'both');
  for (const ids of [[], [1], ['1', '1'], ['-1'], ['1,3'], Array.from({ length: 101 }, (_, i) => String(i + 1))]) {
    await assert.rejects(api.favoriteSongs(owner, ids));
  }
  for (const args of [['24', '12', false], [owner, 11, true], [owner, '1', 'false'], [owner, '1&2', true]]) {
    await assert.rejects(api.setFavorite(...args));
  }
  assert.equal(calls, 0);
  await api.setFavorite(owner, '1', true);
  assert.equal(calls, 1);
});

test('displaying a second library does not authorize cloud mutations or other accounts', async t => {
  const file = path.join(await folder(t), 'ui-state.json');
  let text = null;
  const storage = { getItem: () => text, setItem: (_, value) => { text = value; } };
  for (const open of [() => new UiStore(file), () => new MobileUiState(storage)]) {
    const store = open();
    let user = '12';
    const writes = [];
    const api = favoriteApi({
      account: async () => ({ id: user }),
      favoriteIds: async () => ['7'], favoriteSongs: async () => [track(7)],
      setFavorite: async (...args) => { writes.push(args); },
    }, store);
    await assert.rejects(api.saveFavoriteMode(null, 'local', true));
    for (const invalid of [1, 'false', null, {}]) await assert.rejects(api.saveFavoriteMode(user, 'local', invalid));
    await api.saveFavoriteMode(user, 'local', true);
    assert.deepEqual(await api.favoriteIds(user), ['7']);
    assert.equal((await api.favoriteSongs(user, ['7'])).length, 1);
    await assert.rejects(api.setFavorite(user, '7', false));
    await assert.rejects(api.setFavorite(user, '7', true));
    await assert.rejects(api.favoriteIds('15'));
    user = '15';
    await assert.rejects(api.favoriteIds(user));
    await api.saveFavoriteMode(user, 'cloud', true);
    await api.setFavorite(user, '7', false);
    assert.deepEqual(writes, [['15', '7', false]]);
    const initial = store.read();
    await Promise.all([store.saveLibrary(initial.library), store.saveFavoriteMode('25', 'both'),
      store.saveAppearance(initial.appearance), store.saveFavoriteMode(null, 'local')]);
    const reopened = open();
    assert.deepEqual(reopened.favoriteMerge, ['12', '15']);
    assert.equal(mergedFavorites(reopened, '25'), true);
    assert.equal(mergedFavorites(reopened, null), false);
    assert.equal(mergedFavorites(reopened, '47'), false);
    assert.equal(favoriteMode(reopened.favoriteModes, '12'), 'local');
    await reopened.saveFavoriteMode('15', 'cloud', false);
    assert.deepEqual(open().favoriteMerge, ['12']);
    user = '12';
    await reopened.saveFavoriteMode(user, 'local', false);
    await assert.rejects(favoriteApi({ account: async () => ({ id: user }), favoriteIds: async () => [] }, reopened).favoriteIds(user));
    assert.equal(open().read().favoriteMerge, undefined);
    assert.deepEqual(open().read().library, initial.library);
  }
});

test('legacy and malformed merge preferences fail closed without changing destination choices', () => {
  const modes = { guest: 'local', 12: 'both', 15: 'local', 19: 'cloud' };
  assert.deepEqual(normalizeFavoriteMerge(['guest', '12', '15', '15', '22', '19', 19, '__proto__'], modes), ['15', '19']);
  for (const invalid of [undefined, null, true, '15', { 15: true }, [19], ['guest'], ['12']]) {
    assert.equal(normalizeFavoriteMerge(invalid, modes), undefined);
  }
  assert.equal(mergedFavorites({ favoriteModes: modes }, '12'), true);
  assert.equal(mergedFavorites({ favoriteModes: modes }, '15'), false);
  assert.equal(mergedFavorites({ favoriteMerge: ['15'] }, '15'), false);
});

test('desktop uses the installed SDK with an offline transport and can really send false', async t => {
  const like = require('@neteasecloudmusicapienhanced/api/module/like.js');
  const likelist = require('@neteasecloudmusicapienhanced/api/module/likelist.js');
  const calls = [];
  const { api } = await desktop(t, {
    likelist: query => likelist(query, async (endpoint, data) => {
      assert.equal(endpoint, '/api/song/like/get');
      assert.equal(data.uid, owner);
      return ok({ ids: [7, 9, 7, 12] });
    }),
    like: query => like(query, async (endpoint, data) => {
      assert.equal(endpoint, '/api/radio/like');
      calls.push([data.trackId, data.like]);
      return ok({});
    }),
    song_detail: async ({ ids }) => {
      assert.equal(ids, '7,9,12');
      return ok({ songs: [track(9), track(67), track(7)] });
    },
  });
  const ids = await api.favoriteIds(owner);
  assert.deepEqual(ids, ['7', '9', '12']);
  assert.deepEqual((await api.favoriteSongs(owner, ids)).map(song => song.id), ['7', '9']);
  await api.setFavorite(owner, '7', true);
  await api.setFavorite(owner, '7', false);
  assert.deepEqual(calls, [['7', true], ['7', false]]);
});

test('desktop rejects duplicate actions, stale sessions, malformed lists and a rejected write', async t => {
  let resolve;
  const wait = new Promise(done => { resolve = done; });
  let calls = 0;
  const { provider, api } = await desktop(t, {
    likelist: async () => ok({}),
    like: async () => ++calls === 1 ? ok({ code: 401 }) : wait,
  });
  await assert.rejects(api.favoriteIds(owner));
  await assert.rejects(api.setFavorite(owner, '9', true));
  const pending = api.setFavorite(owner, '9', false);
  await assert.rejects(api.setFavorite(owner, '9', false));
  await assert.rejects(api.saveFavoriteMode(owner, 'local'));
  assert.equal(calls, 2);
  provider.logout();
  resolve(ok({}));
  await assert.rejects(pending);
  await assert.rejects(api.setFavorite(owner, '1', true));
  assert.equal(calls, 2);
});

test('mobile queries only the signed-in principal and serializes changes with logout', async () => {
  const events = [];
  const session = {
    request: async ({ url, authenticated }) => {
      const ptr = new URL(url);
      assert.equal(authenticated, true);
      assert.equal(ptr.origin, 'https://music.163.com');
      events.push(ptr.pathname + ptr.search);
      const data = { code: 200, profile: { userId: Number(owner), nickname: 'Fixture' }, ids: [12], songs: [track(12)] };
      return { status: 200, data };
    },
    clear: async () => { events.push('clear'); },
  };
  const provider = new MobileNetease(session, true);
  const api = favoriteApi(provider, prefs());
  await api.saveFavoriteMode(owner, 'both');
  assert.deepEqual(await api.favoriteIds(owner), ['12']);
  assert.deepEqual((await api.favoriteSongs(owner, ['12'])).map(song => song.id), ['12']);
  await api.setFavorite(owner, '12', false);
  await provider.logout();
  await assert.rejects(api.setFavorite(owner, '12', true));
  assert.deepEqual(events, ['/api/nuser/account/get', '/api/song/like/get?uid=923', '/api/song/detail/?ids=%5B12%5D',
    '/api/radio/like?trackId=12&like=false', 'clear']);
});
