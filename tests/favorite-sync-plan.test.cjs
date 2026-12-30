const test = require('node:test');
const assert = require('node:assert/strict');
const { planFavoriteSync, defaultSelection, selectedChanges } = require('../.test-build/renderer/favorite-sync-plan.js');
const { Library } = require('../.test-build/renderer/library.js');
const { normalizeUiState, librarySnapshot, libraryLimits } = require('../.test-build/shared/ui-state.js');

const song = (id, name = 'Song ' + id, source = 'netease') =>
  ({ source, id: String(id), title: name, artist: 'Singer', album: 'Edition ' + id, durationMs: 180000 });
const rows = (...songs) => songs.map(song => ({ song, addedAt: 1 }));
const ids = (...values) => new Set(values.map(String));
const details = (...list) => new Map(list.map(s => [s.id, s]));

test('sync preview uses the original NetEase id, reports missing/unsupported details and is read-only', () => {
  const local = rows(song(1), song(3), song(2, 'Other source', 'plugin'), song('bad'), song(3));
  const before = structuredClone(local);
  const plan = planFavoriteSync(local, ids(3, 2, 4, 5, 6),
    new Map([['2', song(2)], ['4', song(40)], ['5', song(5, 'Different', 'demo')]]));
  assert.equal(plan.shared, 1);
  assert.deepEqual(plan.skipped.map(item => item.reason), ['unsupported', 'unsupported', 'missing', 'missing', 'missing']);
  assert.deepEqual(defaultSelection(plan), ids(1, 2));
  assert.deepEqual(selectedChanges(plan, ids(2)), { local: [song(2)], cloud: [], valid: true });
  assert.deepEqual(selectedChanges(plan, ids(1)), { local: [], cloud: [song(1)], valid: true });
  assert.equal(selectedChanges(plan, ids(3)).valid, false);
  assert.equal(selectedChanges(plan, ids(4, 5)).valid, false);
  assert.deepEqual(local, before);
});

test('manual separation and similar editions require explicit choices in either direction', () => {
  const local = rows(song(1), song(2), song(4, 'ＦＯＯ  Bar'), song(8));
  const remote = details(song(3), song(5, 'foo bar'), { ...song(9, 'Song 8'), artist: 'Other Singer' });
  const plan = planFavoriteSync(local, ids(1, 3, 5, 9), remote, ['2','3','60']);
  assert.deepEqual(plan.guarded, ids(1, 2, 3));
  assert.deepEqual(plan.conflict.map(row => [row.id, row.reason, row.to]), [
    ['3','separated','local'], ['5','edition','local'], ['2','separated','cloud'], ['4','edition','cloud'],
  ]);
  assert.equal(plan.conflict[1].counterpart.id, '4');
  assert.deepEqual(defaultSelection(plan), ids(8, 9));
  assert.deepEqual(selectedChanges(plan, ids(2, 5)), { local: [song(5, 'foo bar')], cloud: [song(2)], valid: true });
  assert.equal(plan.conflict.length, 4);
});

test('import and account-scoped history persist together without replacing existing records or playlists', () => {
  const state = normalizeUiState({ library: {
    liked: rows(song(1)), lists: [{ id: 'keep', name: 'List', entries: rows(song(1)) }],
    favoriteSync: { '12': ['99','99','x',1], 'guest': ['3'], '13': true, constructor: ['7'] },
  } });
  const snapshots = [];
  const lib = new Library(state.library, snapshot => snapshots.push(snapshot), () => {}, assert.fail);
  assert.deepEqual(lib.value.favoriteSync, { 12: ['99'] });
  const old = lib.value;
  lib.applyFavoriteSync('11', [song(4), song(3)], ids(1, 3, 4));
  assert.equal(snapshots.length, 1);
  assert.deepEqual(lib.value.liked.map(row => row.song.id), ['4', '3', '1']);
  assert.equal(lib.value.liked[2], old.liked[0]);
  assert.equal(lib.value.lists, old.lists);
  assert.deepEqual(librarySnapshot(snapshots[0]).favoriteSync, { 11: ['1','3','4'], 12: ['99'] });
  lib.applyFavoriteSync('11', [], ids(3, 1, 4));
  assert.equal(snapshots.length, 1);
  for (const invalid of [[song(4)], [song(7), song(7)], [song(6,'Test','local')], [song(8,'')]]) {
    assert.throws(() => lib.applyFavoriteSync('11', invalid, ids(4)));
  }
  assert.throws(() => lib.applyFavoriteSync('guest', [song(5)], ids(1)));
  assert.equal(snapshots.length, 1);
  lib.applyFavoriteSync('11', [], new Set());
  assert.deepEqual(lib.value.favoriteSync, { 12: ['99'] });
});

test('at 12,000 tracks a full library can still export without truncating or displacing songs', () => {
  const entries = Array.from({ length: libraryLimits.tracks }, (_, i) => ({ song: song(i + 1), addedAt: 1 }));
  const plan = planFavoriteSync(entries, ids(1, 15000), details(song(15000)));
  assert.equal(plan.capacity, 0);
  assert.equal(plan.cloud.length, 11999);
  assert.equal(defaultSelection(plan).has('15000'), false);
  assert.equal(selectedChanges(plan, ids(15000)).valid, false);
  assert.equal(selectedChanges(plan, ids(7)).valid, true);
  const lib = new Library({ ...normalizeUiState({}).library, liked: entries }, assert.fail, assert.fail, assert.fail);
  assert.throws(() => lib.applyFavoriteSync('11', [song(15000)], ids(15000)));
  assert.equal(lib.value.liked, entries);
});
