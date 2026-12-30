const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, writeFile, readdir, rm } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { UiStore } = require('../.test-build/main/ui-store.js');
const { MobileUiState } = require('../.test-build/mobile/ui-state.js');
const { Library } = require('../.test-build/renderer/library.js');
const { SaveQueue, flushSaves } = require('../.test-build/renderer/save-queue.js');
const { parseUiState, normalizeUiState, libraryLimits } = require('../.test-build/shared/ui-state.js');
const { demoSongs } = require('../.test-build/shared/demo.js');
const defaults = normalizeUiState({});

test('palette sharing is explicit and independent of simultaneous appearance and library saves', async t => {
  const file = await profile(t);
  const store = new UiStore(file);
  for (const value of [false, 1, 'true', null, {}]) {
    assert.equal(parseUiState(JSON.stringify({ paletteBridge: value })).paletteBridge, undefined);
  }
  assert.equal(store.read().paletteBridge, undefined);
  const dark = { ...defaults.appearance, theme: 'dark' };
  const shuffle = { ...defaults.library, playbackMode: 'shuffle' };
  await Promise.all([store.saveAppearance(dark), store.savePaletteBridge(true), store.saveLibrary(shuffle)]);
  const reopened = new UiStore(file);
  assert.deepEqual(reopened.read(), { appearance: dark, library: shuffle, paletteBridge: true });
  await Promise.all([reopened.savePaletteBridge(false), reopened.saveLibrary(shuffle)]);
  assert.deepEqual(new UiStore(file).read(), { appearance: dark, library: shuffle });
});

test('a floating palette can run by itself and changing it preserves every other preference', async t => {
  const file = await profile(t);
  for (const value of [false, 1, 'on', null, {}]) {
    assert.equal(parseUiState(JSON.stringify({ paletteHud: value })).paletteHud, undefined);
  }
  const store = new UiStore(file);
  const dark = { ...defaults.appearance, theme: 'dark' };
  const shuffle = { ...defaults.library, playbackMode: 'shuffle' };
  await Promise.all([store.savePaletteHud(true), store.saveAppearance(dark), store.saveLibrary(shuffle)]);
  const reopened = new UiStore(file);
  assert.deepEqual(reopened.read(), { appearance: dark, library: shuffle, paletteHud: true });
  await Promise.all([reopened.savePaletteBridge(true), reopened.savePaletteHud(false)]);
  assert.deepEqual(new UiStore(file).read(), { appearance: dark, library: shuffle, paletteBridge: true });
  await Promise.all([reopened.savePaletteHud(true), reopened.saveLibrary(shuffle)]);
  assert.equal(new UiStore(file).read().paletteBridge, true);
  assert.equal(new UiStore(file).read().paletteHud, true);
});

test('play next is a one-shot override of the exact next slot and keeps the saved mode', async t => {
  const file = await profile(t);
  const queue = ['301', '302', '303'].map(id => ({ song: { ...demoSongs[0], source: 'netease', id }, fromAccount: true }));
  const current = { ...queue[0], positionMs: 6200, queue, index: 0 };
  const writes = [];
  const library = new Library({ ...defaults.library, playbackMode: 'repeat' }, value => writes.push(value), assert.fail, assert.fail);
  library.rememberSelection(current);
  library.rememberSelection({ ...current, playNext: true });
  library.rememberSelection(current);
  assert.equal(writes.length, 3);
  const store = new UiStore(file);
  await store.saveLibrary(writes[1]);
  const restored = new UiStore(file).read().library;
  assert.equal(restored.playbackMode, 'repeat');
  assert.equal(restored.lastSelection.playNext, true);
  assert.equal(restored.lastSelection.queue[1].song.id, '302');
  for (const patch of [
    { playNext: 'true' }, { personalFM: true }, { queue: [queue[0]] },
    { queue: [queue[0], null, queue[2]] }, { queue: [] }, { index: 1 },
  ]) {
    const lastSelection = { ...current, playNext: true, ...patch };
    assert.equal(normalizeUiState({ library: { lastSelection } }).library.lastSelection.playNext, undefined);
  }
});

test('personal FM is explicit, account-only and independent of the previous playback mode', async t => {
  const file = await profile(t);
  const item = id => ({ song: { ...demoSongs[0], source: 'netease', id }, fromAccount: true });
  const queue = [item('301'), item('302')];
  const selection = { ...queue[1], positionMs: 6200, queue, index: 1 };
  const writes = [];
  const library = new Library({ ...defaults.library, playbackMode: 'shuffle' }, value => writes.push(value), assert.fail, assert.fail);
  library.rememberSelection(selection);
  library.rememberSelection({ ...selection, personalFM: true });
  library.rememberSelection(selection);
  assert.equal(writes.length, 3, 'Changing only the FM flag must be saved');
  const store = new UiStore(file);
  for (const state of writes) {
    await store.saveLibrary(state);
    const restored = new UiStore(file).read().library;
    assert.equal(restored.playbackMode, 'shuffle');
    assert.equal(restored.lastSelection.personalFM, state.lastSelection.personalFM);
    assert.equal(restored.lastSelection.index, 1);
    assert.equal(restored.lastSelection.positionMs, 6200);
  }
  for (const patch of [
    { personalFM: 'true' }, { index: 0 }, { queue: [] }, { queue: undefined },
    { queue: [null, queue[1]] }, { queue: [{ ...queue[0], fromAccount: false }, queue[1]] },
    { queue: [{ song: demoSongs[0], fromAccount: true }, queue[1]] },
  ]) {
    const lastSelection = { ...selection, personalFM: true, ...patch };
    const restored = parseUiState(JSON.stringify({ library: { lastSelection } })).library.lastSelection;
    assert.equal(restored.personalFM, undefined);
    assert.equal(restored.song.id, '302');
  }
});

test('playback mode is independent of the queue and survives desktop and mobile restarts', async t => {
  const file = await profile(t);
  let raw;
  const storage = { getItem: () => raw ?? null, setItem: (_, value) => { raw = value; } };
  const item = { song: demoSongs[1], fromAccount: true };
  const selection = { ...item, positionMs: 7300, index: 0, queue: [item] };
  const store = new UiStore(file);
  const writes = [];
  const library = new Library({ ...defaults.library, lastSelection: selection }, state => {
    writes.push(store.saveLibrary(state));
    new MobileUiState(storage).saveLibrary(state);
  }, assert.fail, assert.fail);
  for (const mode of ['shuffle', 'repeat', 'linear']) {
    library.rememberMode(mode);
    library.rememberMode(mode);
    assert.equal(writes.length, 1);
    await writes.pop();
    for (const saved of [new UiStore(file).read(), new MobileUiState(storage).read()]) {
      assert.equal(saved.library.playbackMode, mode);
      assert.equal(saved.library.lastSelection.positionMs, 7300);
      assert.equal(saved.library.lastSelection.queue[0].fromAccount, true);
      assert.deepEqual(saved.library.recent, []);
    }
  }
  for (const playbackMode of [undefined, 'invalid', null, 1, {}]) {
    assert.equal(normalizeUiState({ library: { playbackMode } }).library.playbackMode, 'linear');
  }
});

test('last selection survives restart independently of playback history and appearance', async t => {
  const file = await profile(t);
  const store = new UiStore(file);
  const writes = [];
  const library = new Library(store.read().library, state => writes.push(store.saveLibrary(state)), () => {}, assert.fail);
  library.play(demoSongs[0]);
  library.rememberSelection({ song: demoSongs[1], fromAccount: false });
  library.rememberSelection({ song: demoSongs[2], fromAccount: false });
  library.toggleLiked(demoSongs[1]);
  await Promise.all([...writes, store.saveAppearance({ ...store.read().appearance, theme: 'dark' })]);
  const saved = new UiStore(file).read();
  assert.equal(saved.library.lastSelection.song.id, 'lantern');
  assert.equal(saved.library.lastSelection.fromAccount, false);
  assert.deepEqual(saved.library.recent.map(row => row.song.id), ['morning']);
  assert.equal(saved.library.liked[0].song.id, 'shore');
  assert.equal(saved.appearance.theme, 'dark');
});

test('queue preserves repeated songs, their positions and account origin across disk saves', async t => {
  const file = await profile(t);
  const item = { song: demoSongs[0], fromAccount: false };
  const other = { song: { ...demoSongs[1], source: 'netease', id: '301' }, fromAccount: true };
  const queue = [item, other, item];
  const saved = { ...item, queue, index: 2, positionMs: 12876 };
  await new UiStore(file).saveLibrary({ ...defaults.library, lastSelection: saved });
  const selection = new UiStore(file).read().library.lastSelection;
  assert.equal(selection.index, 2);
  assert.equal(selection.positionMs, 12876);
  assert.deepEqual(selection.queue.map(row => row.song.id), ['morning', '301', 'morning']);
  assert.deepEqual(selection.queue.map(row => row.fromAccount), [false, true, false]);
});

test('a full queue survives a restart and a partial or oversized write cannot replace it', async t => {
  const file = await profile(t);
  const store = new UiStore(file);
  let raw;
  const storage = { getItem: () => raw ?? null, setItem: (_, value) => { raw = value; } };
  const mobile = new MobileUiState(storage);
  const limit = libraryLimits.tracks;
  const current = { song: { ...demoSongs[1], source: 'netease', id: '77', durationMs: 200000,
    isrc: 'us-abc-21-09876' }, fromAccount: true };
  const other = { song: demoSongs[0], fromAccount: false };
  const queue = Array(limit).fill(other);
  queue[0] = queue[limit - 1] = current;
  const selection = { ...current, queue, index: limit - 1, positionMs: 52100 };
  const snapshot = lastSelection => ({ ...defaults.library, lastSelection, playbackMode: 'shuffle' });
  await store.saveLibrary(snapshot(selection));
  mobile.saveLibrary(snapshot(selection));
  const before = await readFile(file, 'utf8');
  const previous = raw;
  for (const patch of [
    { queue: [...queue, other] }, { queue: [null, current], index: 1 }, { index: 1 },
    { queue: [], index: 0 }, { queue: null }, { fromAccount: false },
  ]) {
    const malformed = snapshot({ ...selection, ...patch });
    await assert.rejects(store.saveLibrary(malformed), /snapshot/);
    assert.throws(() => mobile.saveLibrary(malformed), /snapshot/);
  }
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal(raw, previous);
  for (const { library } of [new UiStore(file).read(), new MobileUiState(storage).read()]) {
    const saved = library.lastSelection;
    assert.equal(library.playbackMode, 'shuffle');
    assert.equal(saved.queue.length, limit);
    assert.equal(saved.index, limit - 1);
    assert.equal(saved.queue[saved.index].song.isrc, 'USABC2109876');
    assert.equal(saved.positionMs, 52100);
    assert.equal(saved.fromAccount, true);
  }
});

test('oversized legacy queues retain the selected occurrence and a bounded, ordered window', () => {
  const limit = libraryLimits.tracks;
  const queue = Array.from({ length: limit * 2 + 1 }, (_, slot) => ({
    song: { ...demoSongs[0], source: 'netease', id: String(slot + 1) }, fromAccount: slot % 2 === 0,
  }));
  for (const index of [0, limit, queue.length - 1]) {
    const lastSelection = { ...queue[index], queue, index, positionMs: 9300 };
    const saved = parseUiState(JSON.stringify({ library: { lastSelection } })).library.lastSelection;
    assert.equal(saved.queue.length, limit);
    assert.equal(saved.index, index === 0 ? 0 : index === limit ? limit / 2 : limit - 1);
    assert.equal(saved.positionMs, 9300);
    const start = index - saved.index;
    assert.deepEqual(saved.queue.map(item => [item.song.id, item.fromAccount]),
      queue.slice(start, start + limit).map(item => [item.song.id, item.fromAccount]));
  }
});

test('queue recovery keeps valid rows, corrects indices and rejects unsafe time or identity', () => {
  const first = { song: demoSongs[0], fromAccount: false };
  const current = { song: demoSongs[1], fromAccount: false };
  const read = patch => normalizeUiState({ library: { lastSelection: {
    ...current, queue: [null, first, current], index: 2, positionMs: 17999, ...patch,
  } } }).library.lastSelection;
  assert.equal(read({}).index, 1);
  assert.equal(read({}).positionMs, 17999);
  assert.equal(read({ index: 1 }).queue, undefined);
  for (const positionMs of [-1, Infinity, NaN, '12', 24000, 1e8]) assert.equal(read({ positionMs }).positionMs, 0);
  assert.deepEqual(read({ queue: [], index: -1 }).queue, []);
});

test('invalid selection does not erase legacy history, and only safe metadata is restored', () => {
  const recent = [{ song: demoSongs[0], addedAt: 1 }];
  for (const lastSelection of [undefined, null, { song: { ...demoSongs[1], id: '../bad' } }]) {
    const result = parseUiState(JSON.stringify({ library: { recent, lastSelection } }));
    assert.equal(result.library.lastSelection, undefined);
    assert.equal(result.library.recent[0].song.id, 'morning');
  }
  let stored;
  const storage = { getItem: () => stored ?? null, setItem: (_, data) => { stored = data; } };
  const song = { ...demoSongs[1], source: 'netease', id: '12345', cover: 'file:///not-art', stream: 'discard' };
  new MobileUiState(storage).saveLibrary({ ...defaults.library, lastSelection: { song, fromAccount: true } });
  const selected = new MobileUiState(storage).read().library.lastSelection;
  assert.equal(selected.fromAccount, true);
  assert.equal(selected.song.id, '12345');
  assert.equal(selected.song.cover, undefined);
  assert.ok(!stored.includes('discard'));
});

async function profile(t) {
  const folder = await mkdtemp(path.join(tmpdir(), 'musicop-data-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return path.join(folder, 'ui-state.json');
}

test('interleaved library and appearance writes survive a restart and leave no partial files', async t => {
  const file = await profile(t);
  const store = new UiStore(file);
  await Promise.all([
    store.saveLibrary({ ...defaults.library, searchHistory: ['first'] }),
    store.saveAppearance({ ...store.read().appearance, language: 'en', theme: 'dark' }),
    store.saveLibrary({ ...defaults.library, searchHistory: ['second'] }),
  ]);
  await store.flush();
  assert.equal(store.saving, false);
  const state = new UiStore(file).read();
  assert.equal(state.appearance.language, 'en');
  assert.equal(state.appearance.theme, 'dark');
  assert.deepEqual(state.library.searchHistory, ['second']);
  assert.deepEqual((await readdir(path.dirname(file))).sort(), ['ui-state.json', 'ui-state.json.bak']);
});

test('a broken primary falls back to the last valid backup without rotating corruption over it', async t => {
  const file = await profile(t);
  const bad = '{"library":';
  await writeFile(file, bad);
  await writeFile(file + '.bak', JSON.stringify({ library: { searchHistory: ['restored'] } }));
  const store = new UiStore(file);
  assert.equal(store.read().storageStatus, 'recovered');
  assert.deepEqual(store.read().library.searchHistory, ['restored']);
  await store.saveAppearance({ ...store.read().appearance, theme: 'dark' });
  const names = await readdir(path.dirname(file));
  const original = names.find(name => name.startsWith('ui-state.json.damaged-'));
  assert.ok(original);
  assert.equal(await readFile(path.join(path.dirname(file), original), 'utf8'), bad);
  assert.deepEqual(new UiStore(file).read().library.searchHistory, ['restored']);
  assert.deepEqual(parseUiState(await readFile(file + '.bak', 'utf8')).library.searchHistory, ['restored']);
});

test('invalid files without a usable backup are read-only on desktop and mobile', async t => {
  const file = await profile(t);
  for (const bad of ['{', 'null', '[]', '{"library":null}', '{"library":{"lists":{}}}',
    '{"library":{"lists":[{"id":"old","name":"Old","entries":{}}]}}', '{"library":{"liked":[{"song":null}]}}']) {
    await writeFile(file, bad);
    const desktop = new UiStore(file);
    assert.equal(desktop.read().storageStatus, 'unavailable');
    await assert.rejects(desktop.saveLibrary(defaults.library));
    assert.equal(await readFile(file, 'utf8'), bad);
    let touched = false;
    const mobile = new MobileUiState({ getItem: () => bad, setItem: () => { touched = true; } });
    assert.equal(mobile.read().storageStatus, 'unavailable');
    assert.throws(() => mobile.saveAppearance(defaults.appearance));
    assert.equal(touched, false);
  }
  assert.throws(() => new MobileUiState(undefined).saveLibrary(defaults.library));
});

test('mobile quota failure does not replace the previous state in memory', () => {
  let full = true;
  const storage = new MobileUiState({
    getItem: () => '{"appearance":{"theme":"dark"}}',
    setItem: () => { if (full) throw new Error('quota'); },
  });
  assert.throws(() => storage.saveAppearance({ ...storage.read().appearance, theme: 'light' }));
  assert.equal(storage.read().appearance.theme, 'dark');
  full = false;
  storage.saveAppearance({ ...storage.read().appearance, theme: 'light' });
  assert.equal(storage.read().appearance.theme, 'light');
});

test('incomplete replacement requests cannot clear a valid desktop or mobile library', async t => {
  const file = await profile(t);
  const data = JSON.stringify({ library: { liked: [{ song: demoSongs[0], addedAt: 9 }] }, appearance: { theme: 'dark' } });
  await writeFile(file, data);
  const desktop = new UiStore(file);
  let writes = 0;
  const mobile = new MobileUiState({ getItem: () => data, setItem: () => { writes++; } });
  const library = desktop.read().library;
  for (const value of [null, {}, { liked: [] }, { ...library, recent: [null] },
      { ...library, lists: [{ id: 'list', name: 'A' }] },
      { ...library, lists: [{ id: 'list', name: 'A', entries: [{ song: {} }] }] },
      { ...library, searchHistory: Array(libraryLimits.history + 1).fill('term') }]) {
    await assert.rejects(desktop.saveLibrary(value), /snapshot/);
    assert.throws(() => mobile.saveLibrary(value), /snapshot/);
  }
  for (const value of [{}, { ...defaults.appearance, theme: 'invalid' }]) {
    await assert.rejects(desktop.saveAppearance(value), /snapshot/);
    assert.throws(() => mobile.saveAppearance(value), /snapshot/);
  }
  assert.equal(writes, 0);
  assert.equal(await readFile(file, 'utf8'), data);
  assert.deepEqual(desktop.read(), mobile.read());
  assert.equal(desktop.saving, false);
  assert.equal(mobile.read().library.liked.length, 1);
  assert.equal(mobile.read().appearance.theme, 'dark');
});

test('out-of-range dates, malformed rows, duplicates and non-HTTPS artwork are normalized', () => {
  const song = { ...demoSongs[0], cover: 'file:///private' };
  const { library } = normalizeUiState({ library: { recent: [
    { song, addedAt: 1e90 }, { song, addedAt: 20 }, null, { song: { ...song, source: 'unknown' } },
  ] } });
  assert.equal(library.recent.length, 1);
  assert.equal(library.recent[0].addedAt, 0);
  assert.equal(library.recent[0].song.cover, undefined);
});

test('pending writes coalesce to the latest snapshot, errors remain retryable', async () => {
  const calls = [];
  const changes = [];
  const gate = Promise.withResolvers();
  let failing = true;
  const saves = new SaveQueue(async value => {
    calls.push(value.id);
    if (value.id === 1) await gate.promise;
    if (failing) throw new Error('quota');
  }, failed => changes.push(failed));
  saves.submit({ id: 1 });
  saves.submit({ id: 2 });
  saves.submit({ id: 3 });
  gate.resolve();
  await saves.retry();
  assert.deepEqual(calls, [1, 3]);
  assert.deepEqual(changes, [true]);
  failing = false;
  await saves.retry();
  assert.deepEqual(calls, [1, 3, 3]);
  assert.deepEqual(changes, [true, false]);
});

test('playlist add, deduplicate, remove and capacity checks preserve prior entries', () => {
  let changes = 0;
  let warnings = 0;
  const library = new Library(normalizeUiState({}).library, () => {}, () => changes++, () => warnings++);
  const id = library.create('A');
  assert.equal(library.add(id, demoSongs[0]), true);
  assert.equal(library.add(id, demoSongs[0]), false);
  assert.equal(library.playlist(id).entries.length, 1);
  library.removeTrack(id, demoSongs[0]);
  assert.equal(library.playlist(id).entries.length, 0);
  assert.equal(changes, 3);
  library.rememberSearch('MusiCop');
  library.rememberSearch('musicop');
  assert.deepEqual(library.value.searchHistory, ['musicop']);
  library.clearSearches();
  assert.deepEqual(library.value.searchHistory, []);
  library.value.liked = Array(libraryLimits.tracks).fill({ song: demoSongs[0] });
  assert.equal(library.toggleLiked(demoSongs[1]), false);
  assert.equal(warnings, 1);
  assert.equal(library.value.liked.length, libraryLimits.tracks);
});

test('copying tracks respects the visible order and applies one complete, deduplicated update', () => {
  let saves = 0, warnings = 0;
  const library = new Library(normalizeUiState({}).library, () => saves++, () => {}, () => warnings++);
  const [a, b, c] = demoSongs;
  const id = library.create('Subset', [c, a, c]);
  assert.deepEqual(library.playlist(id).entries.map(row => row.song), [c, a]);
  const snapshot = library.playlist(id);
  assert.equal(library.addMany(id, [a, b, b, c]), 1);
  assert.deepEqual(library.playlist(id).entries.map(row => row.song), [c, a, b]);
  assert.equal(snapshot.entries.length, 2);
  assert.equal(library.addMany(id, [a, b, c]), 0);
  assert.equal(saves, 2);
  const overflow = Array.from({ length: libraryLimits.tracks }, (_, n) => ({ ...c, id: String(n) }));
  const unchanged = library.value;
  assert.equal(library.addMany(id, overflow), undefined);
  assert.equal(library.create('Too many', [...overflow, c]), undefined);
  assert.equal(warnings, 2);
  assert.equal(saves, 2);
  assert.equal(library.value, unchanged);
});

test('legacy partial profiles and repeated song IDs remain readable', () => {
  const entry = { song: demoSongs[0], addedAt: 7 };
  const state = parseUiState(JSON.stringify({ library: { liked: [entry, entry], lists: [{ id: 'old', name: 'Old' }] } }));
  assert.equal(state.library.liked.length, 1);
  assert.deepEqual(state.library.lists[0].entries, []);
  assert.equal(state.storageStatus, undefined);
});

test('reorder supports moving to either end without dropping other lists', () => {
  let writes = 0;
  const library = new Library(normalizeUiState({}).library, () => writes++, () => {}, () => {});
  const first = library.create('A');
  const second = library.create('B');
  library.create('C');
  const names = () => library.value.lists.map(item => item.name);
  library.move('lists', first, '');
  assert.deepEqual(names(), ['B', 'C', 'A']);
  library.move('lists', first, second);
  assert.deepEqual(names(), ['A', 'B', 'C']);
  library.move('lists', second, 'missing');
  library.move('lists', 'missing', first);
  assert.deepEqual(names(), ['A', 'B', 'C']);
  assert.equal(writes, 5);
});

test('migration preserves existing settings and never restores a signed-out session', async t => {
  const { migrateLegacyProfile } = require('../.test-build/main/profile-migration.js');
  const { mkdir } = require('node:fs/promises');
  const base = path.dirname(await profile(t));
  const legacy = path.join(base, 'LiuSheng');
  const current = path.join(base, 'MusiCop');
  const session = 'netease-session.bin';
  await mkdir(path.join(legacy, 'plugins'), { recursive: true });
  await mkdir(current);
  await writeFile(path.join(legacy, 'ui-state.json'), 'old');
  await writeFile(path.join(current, 'ui-state.json'), 'current');
  await writeFile(path.join(legacy, session), Buffer.from([1, 2, 3]));
  await writeFile(path.join(legacy, 'plugins/catalog-demo.json'), '{}');
  await migrateLegacyProfile(base, current);
  assert.equal(await readFile(path.join(current, 'ui-state.json'), 'utf8'), 'current');
  assert.equal(await readFile(path.join(current, 'plugins/catalog-demo.json'), 'utf8'), '{}');
  assert.deepEqual(await readFile(path.join(current, session)), Buffer.from([1, 2, 3]));
  await rm(path.join(current, session));
  await migrateLegacyProfile(base, current);
  await assert.rejects(readFile(path.join(current, session)), { code: 'ENOENT' });
});

test('only the edited list drops its full, pending and preview data', async () => {
  const { PlaylistCache } = require('../.test-build/renderer/playlist-cache.js');
  const cache = new PlaylistCache();
  cache.set('a', [demoSongs[0]]);
  cache.set('b', [demoSongs[1]]);
  cache.invalidate('a');
  assert.equal(cache.get('a'), undefined);
  assert.deepEqual(cache.get('b'), [demoSongs[1]]);
  await cache.preview('a', async () => [demoSongs[2]]);
  assert.deepEqual(cache.readyPreview('a'), [demoSongs[2]]);
  const pending = Promise.withResolvers();
  const before = cache.read('a', () => pending.promise);
  cache.invalidate('a');
  assert.equal(cache.readyPreview('a'), undefined);
  assert.deepEqual(await cache.read('a', async () => [demoSongs[0]]), [demoSongs[0]]);
  pending.resolve([]);
  await before;
});

test('local recommendation preferences accept only exact NetEase IDs and never affect favorites', () => {
  const writes = [];
  const liked = [{ song: demoSongs[0], addedAt: 100 }];
  const lib = new Library({ ...defaults.library, liked }, snapshot => writes.push(snapshot), () => {}, assert.fail);
  const track = { ...demoSongs[0], source: 'netease', id: '345' };
  for (const value of [demoSongs[0], { ...track, source: 'local' }, { ...track, id: '345,346' }]) {
    assert.equal(lib.toggleDislike(value), undefined);
  }
  assert.equal(writes.length, 0);
  assert.equal(lib.toggleDislike(track), true);
  assert.deepEqual(normalizeUiState({ library: writes[0] }).library.hiddenRecommendations, ['345']);
  assert.equal(lib.toggleDislike(track), false);
  assert.equal(normalizeUiState({ library: writes[1] }).library.hiddenRecommendations, undefined);
  assert.equal(lib.value.liked, liked);
});

test('playlist cache limits total tracks, shares requests and isolates sign-in changes', async () => {
  const { PlaylistCache } = require('../.test-build/renderer/playlist-cache.js');
  const cache = new PlaylistCache();
  const large = Array(libraryLimits.tracks).fill(demoSongs[0]);
  cache.set('a', large);
  cache.set('b', [...demoSongs]);
  assert.equal(cache.get('a'), undefined);
  assert.deepEqual(cache.get('b'), demoSongs);
  cache.set('a', [...large, demoSongs[0]]);
  assert.equal(cache.get('a'), undefined);
  cache.clear();
  const gate = Promise.withResolvers();
  const old = cache.read('a', () => gate.promise);
  assert.equal(cache.read('a', () => assert.fail('duplicate lookup')), old);
  cache.clear();
  const current = cache.read('a', async () => [demoSongs[2]]);
  gate.resolve([demoSongs[0]]);
  assert.deepEqual(await current, [demoSongs[2]]);
  assert.deepEqual(await old, [demoSongs[0]]);
  await assert.rejects(cache.read('a', async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual(await cache.read('a', async () => []), []);
});

test('playlist previews share requests, stay separate from playback, and expire on account change', async () => {
  const { PlaylistCache } = require('../.test-build/renderer/playlist-cache.js');
  const cache = new PlaylistCache();
  const all = Array.from({ length: 8 }, (_, i) => ({ ...demoSongs[0], id: String(i) }));
  const unexpected = () => assert.fail('redundant lookup');
  const gate = Promise.withResolvers();
  const old = cache.preview('a', () => gate.promise);
  assert.equal(cache.preview('a', unexpected), old);
  assert.deepEqual(await cache.read('a', async () => all), all);
  assert.equal(cache.get('a'), undefined);
  cache.clear();
  const fresh = cache.preview('a', async () => [demoSongs[1]]);
  gate.resolve(all);
  assert.deepEqual(await old, all.slice(0, 5));
  assert.deepEqual(await cache.preview('a', unexpected), await fresh);
  assert.deepEqual(await fresh, [demoSongs[1]]);
  cache.set('a', all);
  assert.deepEqual(await cache.preview('a', unexpected), all.slice(0, 5));
  assert.equal(cache.get('a').length, 8);
  await assert.rejects(cache.preview('b', async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual(await cache.preview('b', async () => []), []);
});

test('visible shelves warm three at a time, prioritize a hovered card and discard obsolete jobs', async () => {
  const { PlaylistCache } = require('../.test-build/renderer/playlist-cache.js');
  const cache = new PlaylistCache();
  const shelf = Array.from({ length: 12 }, (_, i) => ({ source: 'netease', id: String(i) }));
  const songs = Array.from({ length: 9 }, (_, i) => ({ ...demoSongs[0], id: String(i) }));
  const gates = shelf.map(() => Promise.withResolvers());
  const calls = [];
  const request = ({ id }) => { calls.push(id); return gates[id].promise; };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  cache.warmShelf(shelf, request);
  await flush();
  assert.deepEqual(calls, ['0', '1', '2']);
  const joined = cache.preview('netease:0', () => assert.fail('duplicate read'));
  const urgent = cache.preview('netease:10', () => request(shelf[10]));
  await flush();
  assert.deepEqual(calls, ['0', '1', '2', '10']);
  gates[10].resolve(songs);
  assert.deepEqual(await urgent, songs.slice(0, 5));
  assert.deepEqual(cache.readyPreview('netease:10'), songs.slice(0, 5));
  assert.equal(cache.get('netease:10'), undefined);
  cache.warmShelf(shelf.slice(9), request);
  gates[0].resolve(songs);
  await joined;
  await flush();
  assert.deepEqual(calls, ['0', '1', '2', '10', '9']);
  cache.stopWarming();
  for (const gate of gates) gate.resolve(songs);
  await flush();
  assert.equal(calls.length, 5);
});

test('an account change frees warmup slots and late previews cannot reach the next account', async () => {
  const { PlaylistCache } = require('../.test-build/renderer/playlist-cache.js');
  const cache = new PlaylistCache();
  const shelf = Array.from({ length: 6 }, (_, i) => ({ source: 'netease', id: String(i) }));
  const gate = Promise.withResolvers();
  let calls = 0;
  cache.warmShelf(shelf, () => { calls++; return gate.promise; });
  await new Promise(resolve => setImmediate(resolve));
  cache.clear();
  cache.warmShelf(shelf.slice(0, 1), async () => [demoSongs[1]]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cache.readyPreview('netease:0'), [demoSongs[1]]);
  gate.resolve([demoSongs[0]]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 3);
  assert.deepEqual(cache.readyPreview('netease:0'), [demoSongs[1]]);
  assert.equal(cache.readyPreview('netease:1'), undefined);
});

test('preview refresh keeps the last good first five visible and allows retry on failure', async t => {
  const { PlaylistCache } = require('../.test-build/renderer/playlist-cache.js');
  const cache = new PlaylistCache();
  const clock = t.mock.method(Date, 'now', () => 1000);
  await cache.preview('k', async () => [demoSongs[0]]);
  clock.mock.mockImplementation(() => 122000);
  const gate = Promise.withResolvers();
  const refresh = cache.preview('k', () => gate.promise);
  assert.deepEqual(cache.readyPreview('k'), [demoSongs[0]]);
  gate.reject(new Error('offline'));
  await assert.rejects(refresh, /offline/);
  assert.deepEqual(cache.readyPreview('k'), [demoSongs[0]]);
  await cache.preview('k', async () => [demoSongs[1]]);
  assert.deepEqual(cache.readyPreview('k'), [demoSongs[1]]);
  cache.clear();
  assert.equal(cache.readyPreview('k'), undefined);
});

test('structurally valid JSON cannot silently discard unreadable tracks or playlists', async t => {
  const file = await profile(t);
  const backup = JSON.stringify({ library: { liked: [{ song: demoSongs[0] }] } });
  await writeFile(file + '.bak', backup);
  const unsupported = { id: 'one', title: 'One', source: 'another-source' };
  for (const library of [
    { liked: [{ song: {} }] },
    { recent: [{ song: unsupported }] },
    { lists: [{ id: '??', name: 'My list' }] },
    { lists: [{ id: 'old', name: 'My list', entries: [{ song: unsupported }] }] },
    { lists: [{ id: 'same', name: 'First' }, { id: 'same', name: 'Second' }] },
    { pinned: [{}] },
    { pinned: Array(libraryLimits.lists + 1).fill({ source: 'netease', name: 'Test', id: '1' }) },
  ]) {
    const bad = JSON.stringify({ library });
    await writeFile(file, bad);
    const store = new UiStore(file);
    assert.equal(store.read().storageStatus, 'recovered');
    assert.equal(store.read().library.liked[0].song.id, 'morning');
    assert.equal(await readFile(file, 'utf8'), bad);
    const mobile = new MobileUiState({ getItem: () => bad, setItem: () => assert.fail('overwrote malformed data') });
    assert.equal(mobile.read().storageStatus, 'unavailable');
    assert.throws(() => mobile.saveAppearance(defaults.appearance));
  }
});

test('the close barrier waits for new saves to a previously idle section and reports late failures', async () => {
  for (const fail of [false, true]) {
    const first = Promise.withResolvers();
    const last = Promise.withResolvers();
    const library = new SaveQueue(() => first.promise, () => {});
    const appearance = new SaveQueue(() => last.promise, () => {});
    library.submit({ changed: true });
    let finished = false;
    const closing = flushSaves(library, appearance).finally(() => { finished = true; });
    await new Promise(resolve => setImmediate(resolve));
    appearance.submit({ changed: true });
    first.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false, 'the second write is still outstanding');
    if (fail) last.reject(new Error('quota'));
    else last.resolve();
    assert.equal(await closing, !fail);
  }
});
