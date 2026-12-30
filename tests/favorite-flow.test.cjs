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

test('collection-wide actions load every page, keep order and never write back', async () => {
  const ids = Array.from({ length: 205 }, (_, i) => String(i + 100));
  const { model, events, api } = setup('cloud', ids);
  await tick();
  const calls = [];
  api.favoriteSongs = async (_, page) => { calls.push(page.length); return page.map(id => song(id)); };
  assert.equal(await model.completeList(() => true), true);
  assert.deepEqual(calls, [100, 100, 5]);
  assert.deepEqual(model.entries().map(entry => entry.song.id), ids);
  assert.equal(await model.completeList(() => true), true);
  assert.equal(calls.length, 3);
  assert.deepEqual(events, []);
});

test('switching views, switching accounts or a failed page cancels a pending collection-wide action', async () => {
  for (const reason of ['leave', 'owner', 'failed']) {
    const { model, api, events } = setup('cloud', Array.from({ length: 206 }, (_, i) => i + 1));
    await tick();
    let current = true;
    let calls = 0;
    api.favoriteSongs = async (_, ids) => {
      calls++;
      if (reason === 'failed') throw new Error('fixture offline');
      if (reason === 'owner') model.connect(null);
      if (reason === 'leave') current = false;
      return ids.map(id => song(id));
    };
    assert.equal(await model.completeList(() => current), false, reason);
    assert.equal(calls, 1);
    assert.deepEqual(events, []);
  }
});

test('a deliberate cloud-only removal remains guarded even before the first full sync', async () => {
  const { model, local, remote } = setup('both', [4]);
  local.toggleLiked(song(4));
  await tick();
  await model.toggle(song(4));
  await model.select('removeCloud');
  assert.equal(remote.has('4'), false);
  assert.equal(local.liked(song(4)), true);
  assert.deepEqual(local.value.favoriteSync, { 11: ['4'] });
});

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
  assert.deepEqual(events, ['save', 'flush', ['11', '3', true], 'save', 'flush']);
  assert.deepEqual(local.value.favoriteSync, { 11: ['3'] });
  await model.toggle(track);
  assert.deepEqual(model.view.manager.actions, ['removeLocal', 'removeCloud', 'removeBoth']);
  await model.select('removeLocal');
  assert.equal(local.liked(track), false);
  assert.deepEqual(local.value.favoriteSync, { 11: ['3'] });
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
  assert.equal(model.entries().length, 101); // Two local rows and 99 new details.
  assert.equal(model.view.missing, 1);
  assert.equal(model.more, true);
  await model.loadPage(true);
  await model.loadPage();
  await model.loadPage();
  assert.deepEqual(pages, [100, 100, 5]); // ID 2 already has local metadata.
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

test('source filters use full ID membership and exact original identity before details arrive', async () => {
  const { model, local, api, remote } = setup('local', [3, 4, 5, 8]);
  const requests = [];
  api.favoriteSongs = async (_, ids) => { requests.push(ids); return ids.map(id => song(id)); };
  for (const track of [song(3), song(4, 'local'), song(7), song(8)]) local.toggleLiked(track);
  const original = structuredClone(local.value);
  await model.choose('local', true);
  await tick();
  assert.equal(model.view.merged, true);
  assert.deepEqual(model.view.counts, { all: 6, local: 4, cloud: 4, common: 2 });
  const rows = () => model.entries().map(item => item.song.source + ':' + item.song.id + ':' + item.favoriteSource);
  model.setFilter('common');
  assert.deepEqual(rows(), ['netease:8:common', 'netease:3:common']);
  assert.equal(model.more, false);
  await model.loadPage();
  model.setFilter('local');
  await model.loadPage();
  assert.equal(rows().length, 4);
  assert.deepEqual(requests, []);
  model.setFilter('cloud');
  assert.deepEqual(rows(), ['netease:3:common', 'netease:8:common']);
  await model.loadPage();
  assert.deepEqual(requests, [['4', '5']]);
  assert.deepEqual(rows(), ['netease:3:common', 'netease:4:cloud', 'netease:5:cloud', 'netease:8:common']);
  model.setFilter('all');
  assert.deepEqual(rows(), ['netease:8:common', 'netease:7:local', 'local:4:local', 'netease:3:common',
    'netease:4:cloud', 'netease:5:cloud']);
  assert.equal(model.fromAccount(song(4)), true);
  assert.equal(model.fromAccount(song(3)), false);
  assert.equal(model.fromAccount(song(4, 'local')), false);
  assert.deepEqual(local.value, original);
  assert.deepEqual([...remote], ['3', '4', '5', '8']);
});

test('local-only merged hearts never write to NetEase, even when removing a shared song', async () => {
  const { model, local, remote, events } = setup('local', [30, 40]);
  local.toggleLiked(song(30));
  await model.choose('local', true);
  await tick();
  await model.loadPage();
  assert.equal(model.hearts()(song(40)), 'empty');
  await model.toggle(song(40));
  assert.equal(model.hearts()(song(40)), 'saved');
  assert.equal(model.view.counts.common, 2);
  model.setFilter('common');
  await model.toggle(song(30));
  assert.deepEqual(model.entries().map(row => row.song.id), ['40']);
  model.setFilter('all');
  assert.equal(model.entries().find(row => row.song.id === '30').favoriteSource, 'cloud');
  assert.equal(model.fromAccount(song(30)), true);
  assert.equal(model.more, false);
  assert.equal(events.some(event => Array.isArray(event) && event.length === 3), false);
  assert.deepEqual([...remote], ['30', '40']);
  await model.choose('local', false);
  assert.equal(model.view.merged, false);
  assert.deepEqual(model.entries(), local.value.liked);
  assert.equal(model.view.cloudCount, undefined);
});

test('cloud-only merged hearts preserve local records and queue ownership across filters and logout', async () => {
  const { model, local, remote } = setup('local', [2, 3]);
  local.toggleLiked(song(1));
  local.toggleLiked(song(2));
  const saved = structuredClone(local.value);
  await model.choose('cloud', true);
  await tick();
  await model.loadPage();
  assert.equal(model.hearts()(song(1)), 'empty');
  await model.toggle(song(1));
  assert.deepEqual(model.view.counts, { all: 3, local: 2, cloud: 3, common: 2 });
  await model.toggle(song(2));
  assert.equal(model.entries().find(row => row.song.id === '2').favoriteSource, 'local');
  assert.deepEqual([...remote], ['3', '1']);
  assert.deepEqual(local.value, saved);
  model.setFilter('cloud');
  assert.equal(model.fromAccount(song(1)), false);
  assert.equal(model.fromAccount(song(3)), true);
  model.connect(null);
  assert.equal(model.view.filter, 'all');
  assert.deepEqual(model.entries(), saved.liked);
  model.connect('22');
  assert.equal(model.view.merged, false);
  model.connect('11');
  await tick();
  assert.equal(model.view.merged, true);
  assert.equal(model.mode, 'cloud');
  assert.equal(model.view.filter, 'all');
});

test('switching tabs during a slow page and refresh cannot leak results into the wrong filter', async () => {
  const { model, api, local } = setup('both', [1, 3]);
  local.toggleLiked(song(1));
  await tick();
  let finish;
  api.favoriteSongs = () => new Promise(resolve => { finish = resolve; });
  const pending = model.loadPage();
  model.setFilter('common');
  assert.equal(model.view.page, 'off');
  finish([song(3)]);
  await pending;
  assert.deepEqual(model.entries().map(item => item.song.id), ['1']);
  api.favoriteIds = async () => { throw new Error('offline'); };
  await model.refresh();
  assert.equal(model.view.read, 'failed');
  assert.equal(model.view.counts.common, 1);
  assert.equal(model.hearts()(song(1)), 'unknown');
  api.favoriteIds = async () => [3];
  await model.refresh();
  assert.equal(model.view.counts.common, 0);
  assert.deepEqual(model.entries(), []);
  model.setFilter('cloud');
  assert.deepEqual(model.entries().map(item => item.song.id), ['3']);
  model.setFilter('unknown');
  assert.equal(model.view.filter, 'cloud');
});

test('an unknown first read cannot become a zero count or claim local-only membership', async () => {
  const { model, api, local } = setup();
  local.toggleLiked(song(3));
  api.favoriteIds = async () => { throw new Error('offline'); };
  await model.choose('local', true);
  await tick();
  assert.equal(model.view.read, 'failed');
  assert.equal(model.view.counts.all, undefined);
  assert.equal(model.entries()[0].favoriteSource, 'unconfirmed');
  model.setFilter('common');
  assert.equal(model.view.filter, 'all');
  await model.toggle(song(7));
  assert.equal(local.liked(song(7)), true);
  api.favoriteIds = async () => [7, 7];
  await model.refresh();
  assert.deepEqual(model.view.counts, { local: 2, cloud: 1, common: 1, all: 2 });
});

test('large overlapping catalogs need details only for the cloud-exclusive IDs', async () => {
  const { model, local, api } = setup('local', Array.from({ length: 12005 }, (_, i) => i + 1));
  local.value.liked = Array.from({ length: 12000 }, (_, i) => ({ song: song(i + 1), addedAt: i + 1 }));
  const calls = [];
  api.favoriteSongs = async (_, ids) => { calls.push(ids); return ids.map(id => song(id)); };
  await model.choose('local', true);
  await tick();
  assert.deepEqual(model.view.counts, { local: 12000, cloud: 12005, common: 12000, all: 12005 });
  await model.loadPage(true);
  assert.deepEqual(calls, [['12001', '12002', '12003', '12004', '12005']]);
  assert.equal(model.entries().length, 12005);
  assert.equal(model.more, false);
});
