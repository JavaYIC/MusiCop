const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Favorites } = require('../.test-build/renderer/favorites.js');
const { Library } = require('../.test-build/renderer/library.js');
const { normalizeUiState } = require('../.test-build/shared/ui-state.js');

const song = (id, source = 'netease') => ({ source, id: String(id), title: 'Version', artist: 'Artist', album: 'Album', durationMs: 160000 });
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(mode = 'local', initial = []) {
  const events = [];
  const notices = [];
  const state = normalizeUiState({ favoriteModes: { 11: mode } });
  const local = new Library(state.library, () => events.push('save'), () => {}, assert.fail);
  const remote = new Set(initial.map(String));
  const prefs = { saving: true };
  const api = {
    saveFavoriteMode: async (owner, mode) => { events.push([owner, mode]); },
    favoriteIds: async () => [...remote],
    favoriteSongs: async (_, ids) => ids.map(id => song(id)),
    setFavorite: async (owner, id, liked) => {
      events.push([owner, id, liked]);
      if (liked) remote.add(id); else remote.delete(id);
    },
  };
  const model = new Favorites(api, state, local, async () => {
    events.push('flush');
    return prefs.saving;
  }, () => {}, message => notices.push(message));
  model.connect('11');
  return { model, events, notices, local, remote, api, prefs };
}

test('local hearts stay local, changing modes never migrates the library', async () => {
  const { model, local, remote, events } = setup('local', [2]);
  await model.toggle(song(1));
  assert.deepEqual(events, ['save', 'flush']);
  const library = local.value;
  await model.choose('cloud');
  await tick();
  assert.equal(model.hearts()(song(1)), 'empty');
  assert.equal(model.hearts()(song(2)), 'saved');
  await model.toggle(song(2));
  await model.toggle(song(1));
  assert.deepEqual([...remote], ['1']);
  assert.equal(local.value, library);
  await model.choose('both');
  await tick();
  assert.equal(model.hearts()(song(1)), 'saved');
  assert.equal(local.value, library);
  model.connect(null, true);
  assert.equal(model.mode, 'local');
  assert.equal(model.view.cloudCount, undefined);
  model.connect('12', true);
  assert.equal(model.view.first, true);
  model.connect('11', true);
  assert.equal(model.mode, 'both');
  assert.equal(model.view.first, false);
});

test('dual saves flush locally first, unlikes wait for confirmation and single-sided hearts are explicit', async () => {
  const { model, local, events, remote } = setup('both');
  await tick();
  const track = song(3);
  await model.toggle(track);
  assert.deepEqual(events, ['save', 'flush', ['11', '3', true]]);
  await model.toggle(track);
  assert.deepEqual(model.view.manager.actions, ['removeLocal', 'removeCloud', 'removeBoth']);
  await model.select('removeLocal');
  assert.equal(local.liked(track), false);
  assert.equal(remote.has('3'), true);
  assert.equal(model.hearts()(track), 'partial');
  await model.toggle(track);
  assert.deepEqual(model.view.manager.actions, ['addLocal', 'removeCloud']);
  await model.select('addLocal');
  await model.toggle(track);
  await model.select('removeCloud');
  assert.equal(local.liked(track), true);
  await model.toggle(track);
  assert.deepEqual(model.view.manager.actions, ['addCloud', 'removeLocal']);
  await model.select('addCloud');
  await model.toggle(track);
  await model.select('removeBoth');
  assert.equal(model.hearts()(track), 'empty');
  assert.deepEqual(events.slice(-3), [['11', '3', false], 'save', 'flush']);
});

test('duplicate taps, failed writes and ambiguous responses do not silently remove the remaining copy', async () => {
  const { model, api, local, notices, remote } = setup('both');
  await tick();
  const track = song(4);
  let calls = 0;
  api.setFavorite = async () => { calls++; throw new Error('uncertain'); };
  await Promise.all([model.toggle(track), model.toggle(track)]);
  assert.equal(calls, 1);
  assert.equal(notices.at(-1), 'localKept');
  assert.equal(model.hearts()(track), 'unknown');
  assert.equal(local.liked(track), true);
  remote.add('4');
  await model.toggle(track);
  assert.equal(calls, 1);
  assert.equal(model.hearts()(track), 'saved');
  await model.toggle(track);
  await model.select('removeBoth');
  assert.equal(local.liked(track), true);
  assert.equal(calls, 2);
  assert.equal(notices.at(-1), 'localKept');
});

test('a failed local commit or mode save cannot opt into cloud writes', async () => {
  const { prefs, model, api, remote, notices } = setup('both');
  await tick();
  prefs.saving = false;
  await model.toggle(song(4));
  assert.equal(notices.at(-1), 'localFailed');
  assert.equal(remote.size, 0);
  api.saveFavoriteMode = async () => { throw new Error('disk full'); };
  assert.equal(await model.choose('cloud'), false);
  assert.equal(notices.at(-1), 'saveFailed');
  assert.equal(model.mode, 'both');
});

test('stale pages, reads and writes after account changes are ignored', async () => {
  const { model, api, local } = setup('both', [5]);
  await tick();
  let finish;
  api.favoriteSongs = () => new Promise(resolve => { finish = resolve; });
  const page = model.loadPage();
  model.connect(null);
  finish([song(5)]);
  await page;
  assert.deepEqual(model.entries(), []);
  model.connect('11');
  await tick();
  local.toggleLiked(song(5));
  await model.toggle(song(5));
  api.setFavorite = () => new Promise(resolve => { finish = resolve; });
  const write = model.select('removeBoth');
  model.connect('33');
  finish();
  await write;
  assert.equal(local.liked(song(5)), true);
  api.favoriteIds = () => new Promise(resolve => { finish = resolve; });
  model.connect('11');
  model.connect('33');
  finish(['6']);
  await tick();
  assert.equal(model.view.cloudCount, undefined);
  assert.equal(model.hearts()(song(6)), 'empty');
});

test('cloud pages are lazy, bounded, de-duplicated by ID and tolerate unavailable songs', async () => {
  const { model, api, local } = setup('both', Array.from({ length: 206 }, (_, i) => i + 1));
  await tick();
  assert.equal(model.entries().length, 0);
  const pages = [];
  api.favoriteSongs = async (_, ids) => {
    pages.push(ids.length);
    return [...ids.filter(id => id !== '17').reverse().map(id => song(id)), song(750)];
  };
  local.toggleLiked(song(2));
  local.toggleLiked(song(1, 'local'));
  await Promise.all([model.loadPage(true), model.loadPage(true)]);
  assert.deepEqual(pages, [100]);
  assert.equal(model.entries().length, 100);
  assert.equal(model.view.missing, 1);
  assert.equal(model.more, true);
  await model.loadPage(true);
  await model.loadPage();
  await model.loadPage();
  assert.deepEqual(pages, [100, 100, 6]);
  assert.equal(model.entries().length, 206);
  assert.equal(model.more, false);
  assert.deepEqual(model.entries().slice(0, 4).map(row => row.song.id), ['1', '2', '1', '3']);
});

test('non-NetEase tracks require explicit local storage and never use a same-named recording', async () => {
  const { model, local, events, notices } = setup('cloud');
  await tick();
  const file = song(123, 'local');
  await model.toggle(file);
  assert.equal(notices.at(-1), 'unsupported');
  assert.equal(local.liked(file), false);
  await model.choose('both');
  await tick();
  await model.toggle(file);
  assert.deepEqual(model.view.manager.actions, ['addLocal']);
  await model.select('addLocal');
  assert.equal(local.liked(file), true);
  assert.equal(model.hearts()(song(123)), 'empty');
  assert.deepEqual(events, [['11', 'both'], 'save', 'flush']);
});

test('failed refresh retains previously loaded rows and never synthesizes empty cloud membership', async () => {
  const { api, model, events } = setup('cloud', [10]);
  await tick();
  await model.loadPage();
  api.favoriteIds = async () => { throw new Error('offline'); };
  assert.equal(await model.refresh(), false);
  assert.equal(model.hearts()(song(10)), 'unknown');
  assert.equal(model.entries().length, 1);
  await model.toggle(song(99));
  assert.deepEqual(events, []);
});

test('an unresolved previous sign-in never silently reroutes cloud hearts to local storage', async () => {
  const { model, events, local } = setup('cloud');
  model.connect(null, false, true);
  assert.equal(model.view.accountUnknown, true);
  assert.equal(model.hearts()(song(10)), 'unknown');
  await model.toggle(song(10));
  assert.deepEqual(events, []);
  assert.equal(local.liked(song(10)), false);
  model.connect('11');
  await tick();
  assert.equal(model.view.accountUnknown, false);
  assert.equal(model.mode, 'cloud');
  await model.toggle(song(10));
  assert.deepEqual(events, [['11', '10', true]]);
  model.connect(null, false, true);
  assert.equal(await model.choose('local'), true);
  assert.equal(model.view.accountUnknown, false);
  await model.toggle(song(10));
  assert.equal(local.liked(song(10)), true);
});
