const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SourceDiagnostics, sourceError } = require('../.test-build/shared/source-diagnostics.js');
const { resolveLx } = require('../.test-build/main/lx-playback.js');

const song = { source: 'netease', id: '123', title: 'Track', artist: 'Artist', album: 'Album', durationMs: 180000 };
const offers = { wy: ['128k'], kw: ['320k'], tx: ['flac'] };
const catalog = {
  async find(source) {
    return { source, songmid: '456', name: song.title, singer: song.artist, albumName: song.album, durationMs: song.durationMs };
  },
};
const invoke = async ({ source }) => 'https://media.example.org/' + source + '.mp3';

test('diagnostics classify failures, deduplicate per source and keep upstream details private', () => {
  const diagnostics = new SourceDiagnostics();
  const report = diagnostics.report('lx');
  for (const status of [401, 403, 429, 503]) {
    report(sourceError(Object.assign(new Error('private upstream details'), { status })));
  }
  report(sourceError(Object.assign(new Error(), { name: 'TimeoutError' })));
  report(sourceError('unknown failure'));
  diagnostics.fallback('lx', 'no-audio');
  diagnostics.report('gd')('blocked');
  diagnostics.fallback('fish', 'no-audio');
  const previous = diagnostics.snapshot();
  assert.deepEqual(previous, [
    { source: 'lx', issue: 'blocked' }, { source: 'lx', issue: 'rate-limit' },
    { source: 'lx', issue: 'network' }, { source: 'lx', issue: 'timeout' },
    { source: 'gd', issue: 'blocked' }, { source: 'fish', issue: 'no-audio' },
  ]);
  const resumed = new SourceDiagnostics(previous);
  resumed.report('gd')('blocked');
  assert.deepEqual(resumed.snapshot(), previous);
  previous.length = 0;
  assert.deepEqual(resumed.snapshot(), diagnostics.snapshot());
});

test('LX preflights each platform and continues after a short file and a failed request', async () => {
  const signal = new AbortController().signal;
  const attempts = [], issues = [];
  const result = await resolveLx(song, offers, signal, catalog, invoke, {
    async inspect(url, duration, passedSignal) {
      attempts.push([url.pathname, duration, passedSignal === signal]);
      return { '/wy.mp3': 'short-media', '/kw.mp3': 'network', '/tx.mp3': 'ok' }[url.pathname];
    },
    report: issue => issues.push(issue),
  });
  assert.deepEqual(attempts, ['/wy.mp3', '/kw.mp3', '/tx.mp3'].map(path => [path, song.durationMs, true]));
  assert.deepEqual(issues, ['short-media', 'network']);
  assert.equal(result, 'https://media.example.org/tx.mp3');
});

test('a thrown LX preflight error does not prevent the next platform from playing', async () => {
  const issues = [];
  const result = await resolveLx(song, offers, new AbortController().signal, catalog, invoke, {
    async inspect(url) {
      if (url.pathname === '/wy.mp3') throw new Error('connection closed');
      return 'ok';
    },
    report: issue => issues.push(issue),
  });
  assert.equal(result, 'https://media.example.org/kw.mp3');
  assert.deepEqual(issues, ['network']);
});

test('LX reports a rejected catalog request as a network error and tries the next catalog', async () => {
  const issues = [];
  const result = await resolveLx(song, { kw: ['128k'], tx: ['128k'] }, new AbortController().signal, {
    async find(source) {
      if (source === 'kw') throw new Error('connection closed');
      return catalog.find(source);
    },
  }, invoke, {
    async inspect() { return 'ok'; },
    report: issue => issues.push(issue),
  });
  assert.equal(result, 'https://media.example.org/tx.mp3');
  assert.deepEqual(issues, ['network']);
});

test('LX skips rejected URLs and absent catalog matches without opening their media', async () => {
  const calls = [], issues = [];
  const result = await resolveLx(song, offers, new AbortController().signal, {
    async find(source) { if (source === 'tx') return catalog.find(source); },
  }, async play => {
    calls.push(play.source);
    return play.source === 'wy' ? 'https://127.0.0.1/test.mp3' : invoke(play);
  }, {
    async inspect(url) { calls.push(url.pathname); return 'ok'; },
    report: issue => issues.push(issue),
  });
  assert.deepEqual(issues, ['blocked', 'no-match']);
  assert.deepEqual(calls, ['wy', 'tx', '/tx.mp3']);
  assert.equal(result, 'https://media.example.org/tx.mp3');
});

test('cancelling an LX preflight stops further catalog requests without a failure note', async () => {
  const controller = new AbortController();
  const calls = [];
  const result = await resolveLx(song, offers, controller.signal, {
    async find(source) { calls.push(source); },
  }, invoke, {
    async inspect(url) { calls.push(url.pathname); controller.abort(); return 'network'; },
    report: issue => calls.push(issue),
  });
  assert.equal(result, undefined);
  assert.deepEqual(calls, ['/wy.mp3']);
});
