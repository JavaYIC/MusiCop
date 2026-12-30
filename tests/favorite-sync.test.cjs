const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Favorites } = require('../.test-build/renderer/favorites.js');
const { defaultSelection } = require('../.test-build/renderer/favorite-sync-plan.js');
const { Library } = require('../.test-build/renderer/library.js');
const { normalizeUiState, librarySnapshot } = require('../.test-build/shared/ui-state.js');

const song = id => ({ source: 'netease', id: String(id), title: 'Track ' + id, artist: 'Actor', album: 'Album', durationMs: 120000 });
const tick = () => new Promise(resolve => setImmediate(resolve));
const ids = (...values) => new Set(values.map(String));
const prepare = async (here = [1,2], there = [2,3], mode = 'both', readOnly = false) => {
  const remote = ids(...there);
  const state = normalizeUiState({
    favoriteModes: { 11: mode, 12: 'both' },
    library: {
      liked: here.map(id => ({ song: song(id), addedAt: 500 })),
      lastSelection: { song: song(8), positionMs: 1500, fromAccount: false },
      playbackMode: 'shuffle', searchHistory: ['old'],
    },
  });
  if (readOnly) state.storageStatus = 'unavailable';
  const events = [];
  const stored = [];
  const local = new Library(state.library, snapshot => {
    stored.push(librarySnapshot(snapshot));
    events.push('save');
  }, () => {}, assert.fail);
  const api = {
    async favoriteIds(owner) { events.push('ids:' + owner); return [...remote]; },
    async favoriteSongs(owner, batch) { events.push('details:' + batch.length); return batch.map(song); },
    async setFavorite(owner, id, like) {
      assert.equal(like, true);
      events.push('add:' + id);
      remote.add(id);
    },
    async saveFavoriteMode() { events.push('mode'); },
  };
  const controls = { flush: () => true };
  const notices = [];
  const model = new Favorites(api, state, local, async () => controls.flush(), () => {}, key => notices.push(key));
  model.connect('11');
  await tick();
  events.length = 0;
  const preview = async () => {
    await model.previewSync();
    assert.equal(model.view.sync?.phase, 'preview');
    return model.view.sync.plan;
  };
  return { local, model, api, controls, events, stored, remote, preview, notices };
};

test('sync cannot enable cloud access, switch mode, or write before explicit confirmation', async () => {
  for (const mode of ['local','cloud','both']) {
    const { model, events } = await prepare([1],[2],mode,mode === 'both');
    await model.previewSync();
    assert.equal(model.view.sync, undefined);
    assert.deepEqual(events, []);
  }
  const { model, preview, events, api } = await prepare();
  await model.loadPage();
  events.length = 0;
  const plan = await preview();
  assert.deepEqual(events, ['ids:11']); // fresh IDs, cached details
  assert.equal(await model.choose('local'), false);
  assert.equal(await model.refresh(), false);
  await model.toggle(song(4));
  await model.applySync(plan, ids(987));
  assert.equal(model.view.sync.phase, 'preview');
  model.cancelSync();
  await model.applySync(plan, ids(1));
  assert.equal(model.view.sync, undefined);
  assert.deepEqual(events, ['ids:11']);
  api.favoriteIds = async () => ['0'];
  await model.previewSync();
  assert.equal(model.view.sync.reason, 'readFailed');
  assert.equal(model.view.read, 'failed');
});

test('two-way sync commits the device first, verifies the cloud and is idempotent', async () => {
  const { model, local, remote, stored, events, preview } = await prepare();
  const before = local.value;
  const plan = await preview();
  assert.deepEqual(defaultSelection(plan), ids(1,3));
  await Promise.all([model.applySync(plan, ids(1,3)), model.applySync(plan, ids(1,3))]);
  assert.deepEqual(events, ['ids:11','details:1','ids:11','save','add:1','ids:11','save']);
  assert.equal(stored.length, 2);
  assert.deepEqual(stored[0].liked.map(row => row.song.id), ['3','1','2']);
  assert.equal(local.value.lastSelection, before.lastSelection);
  assert.deepEqual(local.value.searchHistory, ['old']);
  assert.equal(local.value.playbackMode, 'shuffle');
  assert.deepEqual(new Set(stored.at(-1).favoriteSync[11]), ids(1,2,3));
  assert.deepEqual(remote, ids(1,2,3));
  assert.deepEqual(model.view.sync, { phase: 'result', reason: 'done', local: 1, cloud: 1, submitted: 1, selected: 2 });
  assert.deepEqual(model.view.counts, { all: 3, cloud: 3, local: 3, common: 3 });
  events.length = 0;
  const again = await preview();
  assert.equal(again.shared, 3);
  assert.equal(again.historyChanged, false);
  assert.equal(defaultSelection(again).size, 0);
  await model.applySync(again, ids());
  assert.deepEqual(events, ['ids:11','ids:11']);
});

test('a confirmed baseline catches later removals, keeps conflicts on skip and supports choosing just one side', async () => {
  const { model, local, remote, events, preview } = await prepare([1,2],[1,2]);
  const plan = await preview();
  assert.equal(local.value.favoriteSync, undefined);
  assert.equal(plan.historyChanged, true);
  await model.applySync(plan, ids());
  local.toggleLiked(song(1));
  remote.delete('2');
  events.length = 0;
  const conflict = await preview();
  assert.equal(defaultSelection(conflict).size, 0);
  assert.equal(conflict.conflict.length, 2);
  await model.applySync(conflict, ids());
  assert.equal(local.liked(song(1)), false);
  assert.equal(remote.has('2'), false);
  const repeat = await preview();
  await model.applySync(repeat, ids(1));
  assert.equal(local.liked(song(1)), true);
  assert.equal(remote.has('2'), false);
  assert.equal(events.some(x => x.startsWith('add:')), false);
  model.connect('12');
  await tick();
  const other = await preview();
  assert.equal(other.conflict.length, 0);
  assert.deepEqual(defaultSelection(other), ids(2));
});

test('a remote unlike after a dual heart or manual repair is a conflict before the first library sync', async () => {
  for (const action of ['addBoth', 'addLocal', 'addCloud']) {
    const { model, local, remote, preview, notices } = await prepare(action === 'addCloud' ? [1] : [], action === 'addLocal' ? [1] : []);
    await model.toggle(song(1));
    if (action !== 'addBoth') await model.select(action);
    assert.ok(['addedBoth', 'localAdded', 'addedCloud'].includes(notices.at(-1)));
    assert.equal(local.liked(song(1)), true);
    assert.equal(remote.has('1'), true);
    remote.delete('1');
    const plan = await preview();
    assert.equal(plan.conflict[0].reason, 'separated');
    assert.equal(defaultSelection(plan).size, 0);
  }
});

test('different remote or local membership invalidates the preview with zero sync writes', async () => {
  for (const change of ['here','there']) {
    const { model, local, remote, events, preview } = await prepare();
    const plan = await preview();
    if (change === 'here') local.toggleLiked(song(4));
    else { remote.delete('2'); remote.add('4'); }
    events.length = 0;
    await model.applySync(plan, ids(1,3));
    assert.equal(model.view.sync.reason, 'changed');
    assert.ok(!events.some(value => value === 'save' || value.startsWith('add')));
    assert.equal(local.liked(song(3)), false);
    assert.equal(remote.has('1'), false);
  }
});

test('failed local save blocks all uploads, with no false success or lost originals', async () => {
  const { local, controls, model, preview, remote, stored } = await prepare();
  const plan = await preview();
  controls.flush = () => stored.length === 0;
  await model.applySync(plan, ids(1,3));
  assert.equal(model.view.sync.reason, 'localFailed');
  assert.equal(model.view.sync.local, 0);
  assert.equal(local.liked(song(1)), true);
  assert.equal(remote.has('1'), false);
});

test('only the confirmed subset is counted when the service refuses the next change', async () => {
  const { api, model, remote, preview, local } = await prepare([1,2,3], [4]);
  const sent = [];
  api.setFavorite = async (owner, id) => {
    sent.push(id);
    if (id === '2') throw new Error('Rejected');
    remote.add(id);
  };
  const plan = await preview();
  await model.applySync(plan, defaultSelection(plan));
  assert.deepEqual(sent, ['1','2']);
  assert.deepEqual(model.view.sync, { phase: 'result', reason: 'writeFailed', submitted: 2, cloud: 1, local: 1, selected: 4 });
  assert.equal(local.liked(song(4)), true);
  const retry = await preview();
  assert.deepEqual(defaultSelection(retry), ids(2,3));
  assert.deepEqual(sent, ['1','2']);
});

test('large exports verify every twenty writes and stop when another client changed the library', async t => {
  const { model, api, preview, remote } = await prepare(Array.from({ length: 24 }, (_, i) => i+1), []);
  const plan = await preview();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  api.setFavorite = async (_, id) => {
    sent.push(id);
    remote.add(id);
    if (sent.length === 12) remote.add('99');
  };
  const work = model.applySync(plan, defaultSelection(plan));
  for (let i = 0; i < 24; ++i) {
    await tick();
    t.mock.timers.tick(500);
  }
  await work;
  assert.equal(sent.length, 20);
  assert.equal(model.view.sync.reason, 'changed');
  assert.equal(model.view.sync.cloud, 20);
  assert.equal(model.view.counts.cloud, 21);
  assert.equal(remote.has('99'), true);
});

test('uncertain or ignored cloud writes require a new preview, never a blind retry', async () => {
  for (const fail of [true,false]) {
    const { model, api, preview, remote } = await prepare();
    const plan = await preview();
    let sent = 0;
    api.setFavorite = async () => {
      sent++;
      if (fail) api.favoriteIds = async () => { throw new Error('No response'); };
    };
    await model.applySync(plan, ids(1));
    assert.equal(model.view.sync.reason, 'unconfirmed');
    assert.equal(model.view.sync.cloud, 0);
    assert.equal(sent, 1);
    assert.equal(model.view.read, fail ? 'failed' : 'ready');
    assert.equal(remote.has('1'), false);
  }
});

test('stop waits for one in-flight change, confirms it, and never starts the next song', async () => {
  const { model, api, preview, remote } = await prepare([1,2,3], []);
  const plan = await preview();
  const write = Promise.withResolvers();
  const sent = [];
  api.setFavorite = async (owner, id) => { sent.push(id); await write.promise; remote.add(id); };
  const applying = model.applySync(plan, ids(1,2,3));
  await tick();
  model.cancelSync();
  assert.equal(model.view.sync.stopping, true);
  write.resolve();
  await applying;
  assert.deepEqual(sent, ['1']);
  assert.equal(model.view.sync.reason, 'stopped');
  assert.equal(model.view.sync.cloud, 1);
  assert.deepEqual(remote, ids(1));
});

test('changing accounts discards both pending reads and late write completions', async () => {
  for (const phase of ['reading','checking','uploading']) {
    const { api, local, model, preview } = await prepare([1,2],[3]);
    const gate = Promise.withResolvers();
    const writes = [];
    api.setFavorite = async (owner, id) => { writes.push([owner,id]); await gate.promise; };
    let work;
    if (phase === 'reading') {
      api.favoriteSongs = async () => { await gate.promise; return [song(3)]; };
      work = model.previewSync();
    } else {
      const plan = await preview();
      if (phase === 'checking') api.favoriteIds = async () => { await gate.promise; return ['3']; };
      work = model.applySync(plan, ids(1,2));
    }
    await tick();
    api.favoriteIds = async () => ['8'];
    model.connect('12');
    await tick();
    gate.resolve();
    await work;
    assert.equal(model.view.owner, '12');
    assert.equal(model.view.sync, undefined);
    assert.deepEqual(writes, phase === 'uploading' ? [['11','1']] : []);
    assert.deepEqual(model.view.counts, { all: 3, local: 2, cloud: 1, common: 0 });
    assert.equal(local.liked(song(3)), false);
  }
});

test('203 missing details are read in bounded pages, omissions skipped, selected songs stored together', async () => {
  const { api, preview, model, local, stored } = await prepare([], Array.from({ length: 203 }, (_, i) => i+1));
  const pages = [];
  api.favoriteSongs = async (_, batch) => {
    pages.push(batch.length);
    return [song(99999), ...batch.filter(id => id !== '20').reverse().map(song)];
  };
  const plan = await preview();
  assert.deepEqual(pages, [100,100,3]);
  assert.equal(plan.local.length, 202);
  assert.equal(plan.skipped.length, 1);
  assert.equal(model.view.missing, 1);
  await model.applySync(plan, defaultSelection(plan));
  assert.equal(model.view.sync.local, 202);
  assert.equal(stored.length, 1);
  assert.equal(local.value.liked[0].song.id, '1');
  assert.equal(local.value.liked[201].song.id, '203');
  assert.equal(local.liked(song(20)), false);
  assert.equal(local.liked(song(99999)), false);
});

test('a cancelled paged preview stops after its outstanding read and never publishes stale tracks', async () => {
  const { api, model, stored } = await prepare([],Array.from({ length: 101 }, (_, i) => i + 1));
  const gate = Promise.withResolvers();
  let pages = 0;
  api.favoriteSongs = async (_, batch) => { pages++; await gate.promise; return batch.map(song); };
  const reading = model.previewSync();
  await tick();
  model.cancelSync();
  gate.resolve();
  await reading;
  assert.equal(model.view.sync, undefined);
  assert.equal(pages, 1);
  assert.deepEqual(model.entries(), []);
  assert.deepEqual(stored, []);
});
