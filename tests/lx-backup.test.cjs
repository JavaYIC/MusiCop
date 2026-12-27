const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');
const { BackupSources, validAttempts } = require('../.test-build/shared/backup-sources.js');

const song = { source: 'netease', id: '12', artist: 'Artist', title: 'Track', album: 'Album', durationMs: 180000 };
const denied = { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: 'unavailable' };
const gd = { status: 200, data: { url: 'https://m701.music.126.net/song.mp3', br: 128, size: 2880000 } };
const plugin = { url: new URL('https://media.example.org/track.mp3'), pluginId: 'lx.demo', providerName: 'Demo LX' };
const builtins = { async fish() {}, async request() { return gd; } };

test('LX is opt-in, identifies the plugin and retries bad audio through the built-ins', async () => {
  let enabled = false, count = 0;
  const chain = new BackupSources({
    ...builtins,
    lx: { available: () => enabled, async resolve() { count++; return plugin; } },
  });
  const disabled = await chain.resolve(song);
  assert.deepEqual(disabled.media.backupAttempts, ['gd']);
  assert.equal(disabled.media.backupRemaining, undefined);
  assert.equal(count, 0);
  enabled = true;
  const result = await chain.start(song, denied);
  assert.equal(result.url, plugin.url.href);
  assert.equal(result.media.pluginId, plugin.pluginId);
  assert.equal(result.media.providerName, plugin.providerName);
  assert.equal(result.media.downloadToken, undefined);
  assert.equal(result.media.durationMs, song.durationMs);
  assert.deepEqual(result.media.backupAttempts, ['lx']);
  assert.throws(() => chain.retry(song.id, ['lx', 'gd']));
  enabled = false;
  const next = await chain.retry(song.id, result.media.backupAttempts);
  assert.deepEqual(next.media.backupAttempts, ['lx', 'gd']);
  assert.equal(next.media.pluginId, undefined);
  assert.equal(next.media.backupRemaining, true);
  assert.equal(count, 1);
});

test('slow LX gives GD a start after exactly 600 ms, loses priority and recovers after cooldown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  let now = 0, requests = 0;
  const chain = new BackupSources({
    ...builtins,
    async request() { requests++; return gd; },
    lx: {
      available: () => true,
      async resolve(_, signal) {
        if (now > 600_000) return plugin;
        signals.push(signal);
        return new Promise(() => {});
      },
    },
  }, () => now);
  for (let i = 0; i < 2; i++) {
    const pending = chain.resolve({ ...song, id: String(i + 1) });
    t.mock.timers.tick(599);
    await flush();
    assert.equal(requests, i);
    assert.equal(signals[i].aborted, false);
    now += 600;
    t.mock.timers.tick(1);
    assert.deepEqual((await pending).media.backupAttempts, ['gd']);
    assert.equal(signals[i].aborted, true);
  }
  assert.equal((await chain.resolve(song)).media.backupSource, 'gd');
  assert.equal(signals.length, 2);
  now += 11 * 60_000;
  assert.equal((await chain.resolve(song)).media.backupSource, 'lx');
});

test('LX errors trigger immediate failover and an explicit rate limit opens only its own circuit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const chain = new BackupSources({
    ...builtins,
    lx: {
      available: () => true,
      async resolve() {
        calls++;
        throw Object.assign(new Error('rate limit'), { status: 429 });
      },
    },
  });
  assert.deepEqual((await chain.resolve(song)).media.backupAttempts, ['lx', 'gd']);
  assert.deepEqual((await chain.resolve({ ...song, id: '2' })).media.backupAttempts, ['gd']);
  assert.equal(calls, 1);
});

test('cancelling speculation aborts LX and discards a late response without launching GD', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requests = 0, signal;
  const controller = new AbortController();
  const late = Promise.withResolvers();
  const chain = new BackupSources({
    ...builtins,
    async request() { requests++; return gd; },
    lx: { available: () => true, async resolve(_, cancel) { signal = cancel; return late.promise; } },
  });
  const pending = chain.start(song, denied, controller.signal);
  controller.abort();
  assert.equal(signal.aborted, true);
  late.resolve(plugin);
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(requests, 0);
  assert.deepEqual(await pending, denied);
  assert.throws(() => chain.retry(song.id, ['lx']));
});

test('the fifth provider is still a fallback when four attempts have been consumed', async () => {
  const chain = new BackupSources({
    ...builtins,
    lx: { available: () => true, async resolve() { return plugin; } },
  });
  const lastTwo = await chain.resolve(song, ['fish', 'kuwo', 'kuwoDirect']);
  assert.equal(lastTwo.media.backupRemaining, true);
  assert.equal(lastTwo.media.backupAttempts.length, 4);
  const last = await chain.resolve(song, lastTwo.media.backupAttempts);
  assert.equal(last.media.backupRemaining, false);
  assert.equal(validAttempts(last.media.backupAttempts), true);
  assert.equal(validAttempts(['lx', 'lx']), false);
  assert.deepEqual(last.media.backupAttempts, ['fish', 'kuwo', 'kuwoDirect', 'lx', 'gd']);
});
