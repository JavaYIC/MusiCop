const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { PlaybackPlanner } = require('../.test-build/shared/playback-planner.js');
const { playbackLibrary } = require('../.test-build/main/playback-library.js');

const track = { id: '12', source: 'netease', title: 'Title', artist: 'Band', album: 'Album', durationMs: 180000 };
const url = 'app://player/local-recording/00000000-0000-4000-8000-000000000001';
const official = { ok: true, url: 'https://m2.music.126.net/full.mp3' };
const preview = { ok: false, code: 'LOGIN_REQUIRED_FOR_FULL_STREAM', message: 'preview', preview: true };

test('a verified local match precedes even a prepared official stream, without granting a network URL', async () => {
  for (const prepared of [false, true]) {
    let calls = 0;
    const planner = new PlaybackPlanner({
      local: async song => { assert.deepEqual(song, track); return url; },
      official: async () => { calls++; return official; }, song: async () => track,
      grant: () => assert.fail('unexpected network grant')
    });
    if (prepared) planner.prepareNext(track.id);
    const result = await planner.play(track.id, [], true);
    assert.equal(result.url, url);
    assert.equal(result.media.durationMs, track.durationMs);
    assert.equal(calls, Number(prepared));
  }
});

test('a local decoder failure continues once at the official provider, then recovers from a preview', async () => {
  const calls = [];
  const planner = new PlaybackPlanner({
    song: async () => { calls.push('metadata'); return track; },
    local: async () => { calls.push('local'); return url; },
    official: async () => { calls.push('official'); return preview; },
    backups: { start: async (song, failure) => {
      assert.deepEqual(song, track);
      assert.equal(failure.code, preview.code);
      calls.push('backup');
      return { ok: true, media: { backupSource: 'kuwo' }, url: 'https://kw-er.kuwo.cn/test.ogg' };
    } }
  });
  assert.equal((await planner.play(track.id)).url, url);
  await assert.rejects(planner.play('13', 'official'), /Invalid stream retry/);
  assert.equal((await planner.play(track.id, 'official')).media.backupSource, 'kuwo');
  await assert.rejects(planner.play(track.id, 'official'), /Invalid stream retry/);
  assert.deepEqual(calls, ['metadata', 'local', 'official', 'backup']);
});

test('wrong reference, inaccessible folder and hung reads never select local media or block the online chain', async () => {
  for (const mode of ['wrong', 'missing', 'hang']) {
    let observed;
    const planner = new PlaybackPlanner({
      song: async () => mode === 'wrong' ? { ...track, id: '13' } : track,
      local: async (_, signal) => {
        observed = signal;
        if (mode === 'hang') return new Promise(() => {});
        throw new Error('unmounted');
      },
      official: async () => official,
    });
    assert.deepEqual(await planner.play(track.id), official);
    if (mode === 'wrong') assert.equal(observed, undefined);
    if (mode === 'hang') assert.equal(observed.aborted, true);
  }
});

test('a slow local hit survives an official preview, with no duplicate read or retry loop', async () => {
  let finishRead;
  const read = new Promise(done => { finishRead = done; });
  const calls = [];
  const planner = new PlaybackPlanner({
    song: async () => track,
    local: async () => { calls.push('local'); return read; },
    official: async () => { calls.push('official'); finishRead(url); return preview; },
    backups: { start: async () => { calls.push('backup'); return official; } }
  });
  assert.equal((await planner.play(track.id)).url, url);
  assert.deepEqual(await planner.play(track.id, 'official'), official);
  assert.deepEqual(calls, ['local', 'official', 'backup']);
});

test('a cancelled local read must not start a stale song or request online playback', async () => {
  let started, calls = 0;
  const reading = new Promise(done => { started = done; });
  const planner = new PlaybackPlanner({
    song: async () => track,
    local: async (_, signal) => { started(signal); return new Promise(() => {}); },
    official: async () => { calls++; return official; },
  });
  const pending = planner.play(track.id);
  const signal = await reading;
  planner.cancel();
  await assert.rejects(pending, /已切换歌曲/);
  assert.equal(signal.aborted, true);
  assert.equal(calls, 0);
});

test('lyric generation settings do not opt a profile into local playback', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'local-profile-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const config = JSON.stringify({ version: 1, directory: profile });
  await writeFile(join(profile, 'sofa.json'), config);
  assert.equal(await playbackLibrary(profile), undefined);
  const file = join(profile, 'local-playback.json');
  await writeFile(file, '{');
  assert.equal(await playbackLibrary(profile), undefined);
  await writeFile(file, '\uFEFF' + config);
  assert.ok(await playbackLibrary(profile));
});
