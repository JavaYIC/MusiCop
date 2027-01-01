const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');
const { PlaybackPlanner } = require('../.test-build/shared/playback-planner.js');
const { BackupSources } = require('../.test-build/shared/backup-sources.js');

const direct = { ok: true, url: 'https://m1.music.126.net/official.mp3' };
const preview = { ok: false, code: 'LOGIN_REQUIRED_FOR_FULL_STREAM', message: 'preview', preview: true };
const missing = { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: 'missing' };
const gd = { status: 200, data: { url: 'https://m7.music.126.net/gd.mp3', br: 128, size: 2880000 } };
function fixture() {
  const events = [];
  const state = { official: async () => direct, request: async () => gd, now: 0 };
  const backups = new BackupSources({
    async request(url, signal) {
      events.push(url.hostname === 'oiapi.net' ? 'kuwo' : url.hostname === 'search.kuwo.cn' ? 'kuwoDirect' : 'gd');
      return state.request(signal);
    },
    async fish(_, signal) { events.push('fish'); return state.fish?.(signal); },
  }, () => state.now);
  const planner = new PlaybackPlanner({
    official: async id => { events.push('check ' + id); return state.official(id); },
    async song(id) {
      events.push('song ' + id);
      return { id, source: 'netease', title: 'Track', album: 'Album', artist: 'Artist', durationMs: 180000 };
    },
    grant(url) { events.push('grant'); return url; },
    backups,
  }, () => state.now);
  return { planner, events, state, backups };
}

test('next-track preparation is single-use, official-only, coalesces in progress and never grants early', async () => {
  const { planner, events, state } = fixture();
  const gate = Promise.withResolvers();
  state.official = () => gate.promise;
  planner.prepareNext('11');
  planner.prepareNext('11');
  const started = planner.play('11');
  assert.deepEqual(events, ['check 11']);
  gate.resolve(direct);
  assert.deepEqual(await started, direct);
  await planner.play('11');
  assert.deepEqual(events, ['check 11', 'grant', 'check 11', 'grant']);
  events.length = 0;
  state.official = async () => preview;
  planner.prepareNext('22');
  await flush();
  assert.deepEqual(events, ['check 22']);
  assert.equal((await planner.play('22')).media.backupSource, 'gd');
  assert.deepEqual(events, ['check 22', 'song 22', 'gd', 'grant']);
});

test('a stale, cancelled, expired, mismatched or failed preparation cannot authorize playback', async () => {
  for (const mode of ['cancel', 'expired', 'different', 'logout', 'error', 'temporary']) {
    const { planner, events, state } = fixture();
    state.official = async () => {
      if (mode === 'error') throw Error('temporary outage');
      return mode === 'temporary' ? { ...missing, temporary: true } : preview;
    };
    planner.prepareNext('11');
    if (mode === 'cancel') planner.prepareNext('');
    if (mode === 'expired') state.now += 16000;
    if (mode === 'logout') planner.resetSession();
    state.official = async () => direct;
    const id = mode === 'different' ? '22' : '11';
    assert.deepEqual(await planner.play(id), direct);
    assert.deepEqual(events, ['check 11', 'check ' + id, 'grant']);
  }
});

test('a confirmed preview can overlap on repeat, but the official result wins and cancels the lookup', async () => {
  const { planner, events, state } = fixture();
  state.official = async () => preview;
  await planner.play('11');
  events.length = 0;
  const gate = Promise.withResolvers();
  state.official = () => gate.promise;
  let cancelled = false;
  state.request = signal => new Promise(resolve => signal.addEventListener('abort', () => {
    cancelled = true;
    resolve(gd);
  }));
  const again = planner.play('11');
  await flush();
  assert.deepEqual(events, ['check 11', 'gd']);
  gate.resolve(direct);
  assert.deepEqual(await again, direct);
  assert.equal(cancelled, true);
  events.length = 0;
  await planner.play('11');
  assert.deepEqual(events, ['check 11', 'grant']);
});

test('early GD success only gets a grant and a fresh continuation after the official decision', async () => {
  const { planner, events, state } = fixture();
  state.official = async () => preview;
  await planner.play('11');
  events.length = 0;
  const gate = Promise.withResolvers();
  state.official = () => gate.promise;
  const replay = planner.play('11');
  await flush();
  assert.deepEqual(events, ['check 11', 'gd']);
  gate.resolve(preview);
  const winner = await replay;
  assert.deepEqual(winner.media.backupAttempts, ['gd']);
  assert.deepEqual(events, ['check 11', 'gd', 'grant']);
  const exhausted = await planner.play('11', ['gd']);
  assert.equal(exhausted.code, preview.code);
  assert.deepEqual(events.slice(3), ['fish', 'kuwo', 'kuwoDirect']);
});

test('no speculation for missing URLs, other songs, changed sessions or old preview records', async () => {
  for (const mode of ['missing', 'different', 'logout', 'expired']) {
    const { planner, events, state } = fixture();
    state.official = async () => mode === 'missing' ? missing : preview;
    await planner.play('11');
    if (mode === 'logout') planner.resetSession();
    if (mode === 'expired') state.now += 301000;
    events.length = 0;
    state.official = async () => direct;
    const id = mode === 'different' ? '22' : '11';
    await planner.play(id);
    assert.deepEqual(events, ['check ' + id, 'grant']);
  }
});

test('a refused repeat cannot grant speculative media or leave stale preview evidence', async () => {
  const { planner, events, state } = fixture();
  state.official = async () => preview;
  await planner.play('11');
  events.length = 0;
  state.official = async () => { throw Error('denied'); };
  await assert.rejects(planner.play('11'), /denied/);
  assert.ok(!events.includes('grant'));
  await assert.rejects(planner.play('11', ['gd']), /Invalid/);
  events.length = 0;
  state.official = async () => direct;
  await planner.play('11');
  assert.deepEqual(events, ['check 11', 'grant']);
});

test('switching accounts discards a pending repeat, its authorization and previous continuations', async () => {
  const { planner, events, state, backups } = fixture();
  state.official = async () => preview;
  await planner.play('11');
  const gate = Promise.withResolvers();
  state.official = () => gate.promise;
  events.length = 0;
  const replay = planner.play('11');
  await flush();
  planner.resetSession();
  gate.resolve(direct);
  await assert.rejects(replay, /登录状态/);
  assert.ok(!events.includes('grant'));
  assert.throws(() => backups.retry('11', ['gd']));
});

test('switching tracks prevents a late official preview from launching a third-party lookup', async () => {
  const { planner, events, state } = fixture();
  const gate = Promise.withResolvers();
  state.official = async id => id === '11' ? gate.promise : direct;
  const abandoned = planner.play('11');
  assert.deepEqual(await planner.play('22'), direct);
  gate.resolve(preview);
  await assert.rejects(abandoned, /切换歌曲/);
  assert.deepEqual(events, ['check 11', 'check 22', 'grant']);
});

for (const stage of ['first', 'retry', 'repeat']) {
  test(`switching songs or sessions aborts active ${stage} probes and discards late media`, async () => {
    for (const reset of [false, true]) {
      const { planner, state, events } = fixture();
      state.official = async () => preview;
      const first = stage === 'first' ? undefined : await planner.play('11');
      const attempts = stage === 'retry' ? first.media.backupAttempts : [];
      const official = Promise.withResolvers();
      const media = Promise.withResolvers();
      const signals = [];
      state.official = async id => id === '22' ? direct : stage === 'repeat' ? official.promise : preview;
      state.request = state.fish = signal => {
        signals.push(signal);
        return media.promise;
      };
      events.length = 0;
      const abandoned = planner.play('11', attempts);
      await flush();
      assert.ok(signals.length && signals.every(s => !s.aborted));
      const discarded = assert.rejects(abandoned, reset ? /登录状态/ : /切换歌曲/);
      if (reset) planner.resetSession();
      else assert.deepEqual(await planner.play('22'), direct);
      assert.ok(signals.every(s => s.aborted));
      const calls = events.slice();
      official.resolve(preview);
      media.resolve(stage === 'retry' ? new URL(direct.url) : gd);
      await discarded;
      await flush();
      assert.deepEqual(events, calls);
      assert.equal(events.filter(e => e === 'grant').length, reset ? 0 : 1);
    }
  });
}

test('an old selection without duration requires matching public metadata before its first grant', async () => {
  for (const patch of [{}, { durationMs: 0 }, { durationMs: NaN }, { id: '22' }, { source: 'plugin' }]) {
    const events = [];
    const planner = new PlaybackPlanner({
      async official() { return direct; },
      async song(id) { return { id, source: 'netease', durationMs: 241000, ...patch }; },
      grant(url) { events.push('grant'); return url; },
      backups: { start: assert.fail },
    });
    const result = await planner.play('11', [], true);
    const valid = !Object.keys(patch).length;
    assert.equal(result.ok, valid);
    assert.equal(events.includes('grant'), valid);
    if (valid) assert.equal(result.media.durationMs, 241000);
    else await assert.rejects(planner.play('11', 'official'), /Invalid/);
  }
});

test('rejected primary media continues from metadata without repeating rights checks or assuming a preview', async () => {
  const events = [];
  const metadata = Promise.withResolvers();
  const planner = new PlaybackPlanner({
    parallelMetadata: true,
    async official() { events.push('official'); return direct; },
    song() { events.push('metadata'); return metadata.promise; },
    async alternate(track, signal, progress) {
      const id = ['one', 'two'].find(id => !progress.tried.has(id));
      assert.equal(signal.aborted, false);
      assert.equal(track.id, '11');
      if (!id) return;
      events.push(id);
      progress.tried.add(id);
      return { ok: true, url: 'app://player/stream/' + id, media: { pluginId: id, providerName: id } };
    },
    async publicRelease() { events.push('unexpected release'); },
    backups: { async start(_, failure) { events.push('backups'); return failure; } },
  });
  assert.deepEqual(await planner.play('11'), direct);
  await assert.rejects(planner.play('11', 'alternate'), /Invalid/);
  await assert.rejects(planner.play('12', 'official'), /Invalid/);
  await assert.rejects(planner.play('11', ['gd']), /Invalid/);
  const first = planner.play('11', 'official');
  await flush();
  assert.deepEqual(events, ['official', 'metadata']);
  metadata.resolve({ source: 'netease', id: '11', durationMs: 180000 });
  assert.equal((await first).media.alternate, true);
  await assert.rejects(planner.play('11', 'official'), /Invalid/);
  assert.equal((await planner.play('11', 'alternate')).media.pluginId, 'two');
  const failure = await planner.play('11', 'alternate');
  assert.equal(failure.code, 'FULL_STREAM_UNAVAILABLE');
  await assert.rejects(planner.play('11', 'alternate'), /Invalid/);
  assert.deepEqual(events, ['official', 'metadata', 'one', 'two', 'backups']);
});

test('a failed registered resolver continues with the original guest prompt and the same verified track', async () => {
  const events = [];
  const track = { source: 'netease', id: '11', durationMs: 180000 };
  const planner = new PlaybackPlanner({
    async official() { events.push('official'); return preview; },
    async song() { events.push('song'); return track; },
    async alternate(_, __, progress) {
      if (progress.tried.size) throw new Error('second resolver unavailable');
      progress.tried.add('first');
      return { ok: true, url: 'app://player/stream/first', media: { providerName: 'first' } };
    },
    async publicRelease() { events.push('release'); },
    backups: { async start(song, failure) { events.push('backup'); assert.equal(song, track); return failure; } },
  });
  assert.ok((await planner.play(track.id)).media.alternate);
  const denied = await planner.play(track.id, 'alternate');
  assert.equal(denied.code, preview.code);
  assert.deepEqual(events, ['official', 'song', 'backup', 'release']);
});

test('new selections and session changes discard direct and backup continuations', async () => {
  for (const reset of [false, true]) {
    const { planner, state } = fixture();
    await planner.play('11');
    if (reset) planner.resetSession();
    else await planner.play('22');
    await assert.rejects(planner.play('11', 'official'), /Invalid/);
    state.official = async () => missing;
    const backup = await planner.play('11');
    if (reset) planner.resetSession();
    else await planner.play('22');
    await assert.rejects(planner.play('11', backup.media.backupAttempts), /Invalid/);
  }
});

test('a stale resolver can neither return its registered media nor continue into backups', async () => {
  for (const reset of [false, true]) {
    const gate = Promise.withResolvers();
    let signal, queries = 0;
    const planner = new PlaybackPlanner({
      async official() { return direct; },
      async song(id) { return { source: 'netease', id, durationMs: 180000 }; },
      async alternate(_, current) { signal = current; return gate.promise; },
      backups: { resetSession() {}, async start() { queries++; return missing; } },
    });
    await planner.play('11');
    const abandoned = planner.play('11', 'official');
    await flush();
    assert.equal(signal.aborted, false);
    if (reset) planner.resetSession();
    else await planner.play('22');
    assert.equal(signal.aborted, true);
    gate.resolve({ ok: true, url: 'app://player/stream/old', media: { providerName: 'old' } });
    await assert.rejects(abandoned, reset ? /登录状态/ : /切换歌曲/);
    await assert.rejects(planner.play('11', 'alternate'), /Invalid/);
    assert.equal(queries, 0);
  }
});

test('a superseded lookup settling cannot detach the next selection from cancellation', async () => {
  const { planner, state } = fixture();
  state.official = async () => missing;
  const signals = [];
  state.request = signal => {
    signals.push(signal);
    return new Promise(() => {});
  };
  const first = assert.rejects(planner.play('11'), /切换歌曲/);
  await flush();
  const initial = signals.splice(0);
  const second = assert.rejects(planner.play('22'), /切换歌曲/);
  await first;
  await flush();
  assert.ok(initial.length && initial.every(s => s.aborted));
  assert.ok(signals.length && signals.every(s => !s.aborted));
  planner.cancel();
  await second;
  assert.ok(signals.every(s => s.aborted));
});

test('preflight verifies metadata and a public release after a preview, with no early grant', async () => {
  const events = [];
  const planner = new PlaybackPlanner({
    parallelMetadata: true,
    official: async () => preview,
    song: async id => { events.push('metadata'); return { id, source: 'netease', durationMs: 5000 }; },
    warmLocal: async () => { events.push('warm'); return false; },
    local: async () => { events.push('local'); },
    publicRelease: async () => { events.push('release'); return { ...direct, media: { publicRelease: true } }; },
    grant: url => { events.push('grant'); return url; },
    backups: { start: async () => missing },
  });
  planner.prepareNext('11');
  await flush();
  assert.deepEqual(events, ['metadata', 'warm', 'release']);
  assert.ok((await planner.play('11')).media.publicRelease);
  assert.deepEqual(events, ['metadata', 'warm', 'release', 'local', 'grant']);
  assert.deepEqual(await planner.play('11', 'public-release'), missing);
});

test('local preflight is revocable, never grants and cannot suppress revalidation', async () => {
  let signal, reads = 0;
  const planner = new PlaybackPlanner({
    parallelMetadata: true, official: async () => direct,
    song: async id => ({ id, source: 'netease', durationMs: 5000 }),
    warmLocal: async (_, s) => { signal = s; return true; },
    local: async () => { reads++; },
    publicRelease: async () => assert.fail('unexpected release lookup'),
    backups: { resetSession() {} },
  });
  planner.prepareNext('11');
  await flush();
  assert.equal(reads, 0);
  planner.resetSession();
  assert.equal(signal.aborted, true);
  planner.prepareNext('12');
  await flush();
  assert.deepEqual(await planner.play('12'), direct);
  assert.equal(reads, 1);
  assert.equal(signal.aborted, true);
});

test('late service errors after cancellation cannot pollute the failure history', async () => {
  const { planner, state } = fixture();
  const gate = Promise.withResolvers();
  state.official = () => gate.promise;
  const play = planner.play('12');
  planner.cancel();
  gate.reject(new Error('provider'));
  await assert.rejects(play, /已切换歌曲/);
});
