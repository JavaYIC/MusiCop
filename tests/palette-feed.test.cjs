const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');
const { PaletteFeed } = require('../.test-build/renderer/palette/feed.js');

const primary = [{ hex: '#A73742', weight: 1 }];
const secondary = [{ hex: '#0057AE', weight: 1 }];

function observer() {
  const reads = [];
  const events = [];
  const feed = new PaletteFeed((url, upcoming) => new Promise((resolve, reject) => {
    reads.push({ url, upcoming, resolve, reject });
  }), (colors, changed, loading) => events.push({ colors, changed, loading }));
  return { feed, reads, events };
}

test('late and pending artwork cannot replace a later selection, even after a return to the same URL', async () => {
  const { feed, reads, events } = observer();
  feed.select('track1', 'coverA');
  feed.select('track2', 'coverB');
  feed.select('track3', 'coverA');
  assert.equal(reads.length, 2);
  reads[0].resolve(primary);
  await flush();
  reads[1].resolve(secondary);
  await flush();
  assert.equal(events.length, 4);
  assert.deepEqual(events.at(-1), { colors: primary, changed: false, loading: false });
  feed.select('track3', 'coverA');
  assert.equal(events.length, 4);
  feed.select('track4', 'coverA');
  assert.deepEqual(events.at(-1), { colors: primary, changed: true, loading: false });
  feed.select('track4', 'coverB');
  assert.deepEqual(events.at(-1), { colors: secondary, changed: true, loading: false });
  assert.equal(reads.length, 2);
});

test('upcoming artwork is silent until selected and a pending prefetch is shared', async () => {
  const { feed, reads, events } = observer();
  feed.prepare('next');
  feed.prepare('next');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].upcoming, true);
  reads[0].resolve(primary);
  await flush();
  assert.deepEqual(events, []);
  feed.select('track1', 'next');
  assert.deepEqual(events, [{ colors: primary, changed: true, loading: false }]);
  feed.prepare('last');
  feed.select('track2', 'last');
  reads[1].resolve(secondary);
  await flush();
  assert.equal(reads.length, 2);
  assert.deepEqual(events.at(-1), { colors: secondary, changed: false, loading: false });
});

test('unavailable covers never leak theme colors and disabled feeds discard late work', async () => {
  const { feed, reads, events } = observer();
  feed.select('absent');
  assert.deepEqual(events.at(-1), { colors: [], changed: true, loading: false });
  feed.select('track1', 'cannot-read');
  reads[0].reject(new Error('unavailable'));
  await flush();
  assert.deepEqual(events.at(-1), { colors: [], changed: false, loading: false });
  feed.select('track2', 'cannot-read');
  feed.close();
  const count = events.length;
  reads[1].resolve(primary);
  feed.select('track3', 'other');
  feed.prepare('extra');
  await flush();
  assert.equal(events.length, count);
  assert.equal(reads.length, 2);
});
