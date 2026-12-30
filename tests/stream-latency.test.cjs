const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: flush } = require('node:timers/promises');
const { PlaybackPlanner } = require('../.test-build/shared/playback-planner.js');
const { BackupSources } = require('../.test-build/shared/backup-sources.js');
const { NeteaseProvider } = require('../.test-build/main/netease.js');
const { KuwoProvider } = require('../.test-build/shared/kuwo.js');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const track = { id: '16', source: 'netease', artist: 'Band', title: 'Title', album: 'Album', durationMs: 180000 };
const preview = { ok: false, code: 'LOGIN_REQUIRED_FOR_FULL_STREAM', message: 'preview', preview: true };
const missing = { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: 'none' };
const release = { ok: true, url: 'https://m2.music.126.net/test.mp3', media: { publicRelease: true } };
const backup = { ok: true, url: 'https://kw-er.kuwo.cn/test.ogg' };

test('artist search uses its own rank, validates the full artist list and reuses only the mapping', async () => {
  const song = { ...track, artist: 'Band / Singer' };
  const row = { song: song.title, album: song.album, rid: 'MUSIC_42', time: '180', singer: 'Band&Singer' };
  const wrong = { ...row, singer: 'Band' };
  const calls = [];
  const cache = { read: async () => cache.data, write: async value => { cache.data = value; } };
  const request = async url => {
    const msg = url.searchParams.get('msg'), n = url.searchParams.get('n');
    calls.push([msg, n]);
    const data = msg === 'Title' ? [wrong] : n ? { ...row, id: 42, url: backup.url } : [wrong, row];
    return { status: 200, data: { code: 1, data } };
  };
  for (let i = 0; i < 2; i++) assert.equal((await new KuwoProvider(request, cache, true).resolve(song)).href, backup.url);
  assert.deepEqual(calls, [['Title', null], ['Title Band', null], ['Title Band', '2'], ['Title Band', '2']]);
  assert.equal(JSON.stringify(cache.data).includes('Title'), false);
});

test('a filtered page cannot prove single uniqueness or trigger follow-up on an error', async () => {
  for (const mode of ['single', 'error', 'cancel']) {
    const signal = new AbortController();
    let calls = 0;
    const provider = new KuwoProvider(async url => {
      calls++;
      if (mode === 'error') return { status: 429 };
      if (mode === 'cancel') signal.abort();
      assert.equal(url.searchParams.has('n'), false);
      const data = calls === 1 ? [{}] : [{ song: 'Title', album: 'Title', rid: 'MUSIC_42', time: '180', singer: 'Band' }];
      return { status: 200, data: { code: 1, data } };
    }, undefined, true);
    if (mode === 'error') await assert.rejects(provider.resolve(track, signal.signal), { status: 429 });
    else assert.equal(await provider.resolve(track, signal.signal), undefined);
    assert.equal(calls, mode === 'single' ? 2 : 1);
  }
});

function provider() {
  const row = {
    id: 16, name: track.title, ar: [{ id: 3, name: track.artist }], al: { name: track.album }, dt: track.durationMs,
    h: { size: 7200000, br: 320000, vd: -2000 }, l: { size: 2880000, br: 128000, vd: -2100 },
  };
  const target = { ...row, id: 17, al: { name: 'Second Album' }, fee: 8, privilege: { pl: 128000 } };
  const ok = body => ({ status: 200, body: { code: 200, ...body } });
  const state = { searches: 0, grants: 0, entry: {} };
  const client = {
    async cloudsearch() {
      state.searches++;
      state.cancel?.();
      return ok({ result: { songs: [row, target] } });
    },
    async song_url({ id }) {
      state.grants++;
      return ok({ data: [{ id: Number(id), code: 200, url: release.url, time: track.durationMs,
        size: 2880000, br: 128000, ...state.entry }] });
    },
  };
  return { state, api: new NeteaseProvider(join(tmpdir(), randomUUID(), 'absent'), () => client) };
}

test('other release caches the listing only and rejects changed rights, trials and unexpected media', async () => {
  const { api, state } = provider();
  const signal = new AbortController().signal;
  assert.equal(await api.publicRelease(track, signal), release.url);
  for (const entry of [{ id: 16 }, { freeTrialInfo: {} }, { preview: true }, { code: 404 }, { time: 30000 },
    { size: 480000 }, { url: 'https://other.example/file.mp3' }, { url: 'https://music.126.net/a.mp3' }]) {
    state.entry = entry;
    assert.equal(await api.publicRelease(track, signal), undefined);
  }
  assert.equal(state.searches, 1);
  assert.equal(state.grants, 9);
  state.entry = { code: 429 };
  assert.equal(await api.publicRelease(track, signal), undefined);
  state.entry = {};
  assert.equal(await api.publicRelease(track, signal), undefined);
  assert.equal(state.grants, 10);
});

test('MP3 padding on a public listing requires its exact encoding and never admits trials or unrelated files', async () => {
  const { api, state } = provider();
  const signal = new AbortController().signal;
  const padded = { time: track.durationMs + 27, type: 'mp3' };
  state.entry = padded;
  assert.equal(await api.publicRelease(track, signal), release.url);
  for (const change of [
    { time: track.durationMs - 1 }, { time: track.durationMs + 54 }, { time: String(padded.time) },
    { size: 2880001 }, { type: 'flac' }, { type: undefined }, { br: 128001 }, { id: 16 },
    { preview: true }, { freeTrialInfo: {} }, { code: 404 },
  ]) {
    state.entry = { ...padded, ...change };
    assert.equal(await api.publicRelease(track, signal), undefined);
  }
  assert.equal(state.searches, 1);
});

test('an abandoned catalogue lookup never starts the URL request', async () => {
  const { api, state } = provider();
  const control = new AbortController();
  state.cancel = () => control.abort();
  assert.equal(await api.publicRelease(track, control.signal), undefined);
  assert.equal(state.searches, 1);
  assert.equal(state.grants, 0);
});

test('an old session cannot restore the release cache or finish a media grant', async () => {
  const { api, state } = provider();
  const signal = new AbortController().signal;
  state.cancel = () => api.logout();
  assert.equal(await api.publicRelease(track, signal), undefined);
  assert.equal(state.grants, 0);
  state.cancel = undefined;
  assert.equal(await api.publicRelease(track, signal), release.url);
  assert.equal(state.searches, 2);
  const old = api.client().song_url;
  api.client().song_url = async args => {
    const reply = await old(args);
    api.logout();
    return reply;
  };
  assert.equal(await api.publicRelease(track, signal), undefined);
});

const fixture = extra => new PlaybackPlanner({
  official: async () => preview, song: async () => track, backups: { start: async () => missing, resetSession() {} },
  ...extra,
});

test('parallel desktop metadata never delays a primary stream or grants a backup early', async () => {
  const check = Promise.withResolvers();
  const events = [];
  const planner = fixture({
    parallelMetadata: true,
    official: () => check.promise,
    song: () => { events.push('metadata'); return new Promise(() => {}); },
    publicRelease: async () => { events.push('lookup'); return release; },
    backups: { start: async () => { events.push('other'); return backup; } },
  });
  const task = planner.play(track.id);
  assert.deepEqual(events, ['metadata']);
  check.resolve(backup);
  assert.equal(await task, backup);
  assert.deepEqual(events, ['metadata']);
});

test('public recording is limited to a confirmed preview and cannot conceal a valid backup', async () => {
  for (const kind of ['missing', 'error', 'later', 'absent']) {
    let called = false;
    const planner = fixture({
      official: async () => kind === 'missing' ? missing : preview,
      publicRelease: async () => { called = true; if (kind === 'error') throw new Error('offline'); },
      backups: { start: async () => { if (kind === 'later') await flush(); return backup; } },
    });
    assert.equal(await planner.play(track.id), backup);
    assert.equal(called, kind !== 'missing');
  }
});

test('public recording winner cancels competitors and permits exactly one fallback after media rejection', async () => {
  let old, count = 0, checks = 0;
  const planner = fixture({
    publicRelease: async () => { checks++; return release; },
    backups: { start: async (_, __, signal) => {
      if (++count > 1) return backup;
      old = signal;
      return new Promise(() => {});
    } },
  });
  assert.equal(await planner.play(track.id), release);
  assert.equal(old.aborted, true);
  assert.equal(await planner.play(track.id, 'public-release'), backup);
  await assert.rejects(planner.play(track.id, 'public-release'), /Invalid release/);
  assert.equal(checks, 1);
  assert.equal(count, 2);
});

test('failed or stale release requests cannot pin playback or revive an old selection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancel of [true, false]) {
    let stop;
    const request = Promise.withResolvers();
    const planner = fixture({ publicRelease: (_, signal) => { stop = signal; return request.promise; } });
    const pending = planner.play(track.id);
    await flush();
    assert.equal(stop.aborted, false);
    if (cancel) planner.cancel();
    else t.mock.timers.tick(1600);
    if (cancel) await assert.rejects(pending, /切换/);
    else assert.equal(await pending, missing);
    assert.equal(stop.aborted, true);
    request.resolve(release);
    await flush();
    await assert.rejects(planner.play(track.id, 'public-release'), /Invalid release/);
  }
});

test('a public release can finish during an ongoing backup lookup without extending its wait', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const winner of ['release', 'backup', 'neither', 'cancel', 'ceiling']) {
    const other = Promise.withResolvers();
    const pendingRelease = Promise.withResolvers();
    let signal;
    const planner = fixture({
      backups: { start: () => other.promise, resetSession() {} },
      publicRelease: (_, active) => { signal = active; return pendingRelease.promise; },
    });
    const pending = planner.play(track.id);
    await flush();
    t.mock.timers.tick(2000);
    await flush();
    assert.equal(signal.aborted, false);
    if (winner === 'release') {
      pendingRelease.resolve(release);
      assert.equal(await pending, release);
    } else if (winner === 'cancel') {
      planner.cancel();
      other.resolve(missing);
      await assert.rejects(pending, /切换/);
    } else {
      if (winner === 'ceiling') {
        t.mock.timers.tick(4000);
        await flush();
        assert.equal(signal.aborted, true);
      }
      const expected = winner === 'backup' ? backup : missing;
      other.resolve(expected);
      assert.equal(await pending, expected);
    }
    assert.equal(signal.aborted, true);
    pendingRelease.resolve(release);
    other.resolve(missing);
    await flush();
  }
});

test('a validated catalogue hit can beat a pending LX request without waiting for its timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  let slow;
  const row = { rid: 'MUSIC_42', song: 'Title', singer: 'Band', album: 'Album', time: '180' };
  const chain = new BackupSources({
    parallelCatalog: true, fish: async () => events.push('fish'),
    lx: { available: () => true, resolve: (_, signal) => {
      slow = signal; events.push('lx'); return new Promise(() => {});
    } },
    async inspect(_, ms) { events.push('inspect ' + ms); return 'ok'; },
    async request(url) {
      const detail = url.searchParams.has('n');
      events.push(url.hostname + (detail ? ' detail' : ' search'));
      const data = detail ? { ...row, id: 42, url: backup.url } : { items: [row] };
      return { status: 200, data: { code: 1, data } };
    },
  });
  const outcome = await chain.start(track, missing);
  assert.equal(outcome.url, backup.url);
  assert.deepEqual(outcome.media.backupAttempts, ['kuwo']);
  assert.equal(slow.aborted, true);
  t.mock.timers.tick(10000);
  await flush();
  assert.deepEqual(events, ['lx', 'oiapi.net search', 'oiapi.net detail', 'inspect 180000']);
});
