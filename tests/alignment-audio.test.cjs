const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const { Readable } = require('node:stream');
const { createHash } = require('node:crypto');
const { PlaybackAudioCache } = require('../.test-build/main/lyric-generation/playback-cache.js');
const { recordings, officialAlignmentGrant } = require('../.test-build/main/lyric-generation/audio.js');
const web = require('../.test-build/main/public-https.js');

const song = { source: 'netease', id: '53', title: 'Sample', artist: 'Singer', album: 'Studio', durationMs: 5000 };
const bytes = Buffer.from('sample bytes');
const media = { downloadAllowed: true };
const grantRow = {
  id: 53, code: 200, fee: 0, type: 'mp3', size: bytes.length, url: 'https://m8.music.126.net/free/track.mp3',
  md5: createHash('md5').update(bytes).digest('hex'),
};
const signal = new AbortController().signal;

function response(data = bytes) {
  const stream = Readable.from([data]);
  return Object.assign(stream, { headers: { 'content-type': 'audio/mpeg', 'content-length': String(data.length) },
    statusCode: 200, complete: true });
}

test('playback cache accepts only finished, permitted and intact responses for the exact song', () => {
  const cache = new PlaybackAudioCache();
  const headers = { 'content-length': '12' };
  const incoming = Object.assign(new EventEmitter(), { headers, statusCode: 200, complete: true });
  const type = 'audio/mpeg';
  assert.equal(cache.capture(song, { downloadAllowed: false }, incoming, type, signal), undefined);
  for (const range of ['bytes 1-12/13', 'bytes 0-11/20', 'bytes 0-12/12', undefined]) {
    assert.equal(cache.capture(song, media, { statusCode: 206, headers: { ...headers, 'content-range': range } },
      type, signal), undefined);
  }
  const short = cache.capture(song, media, incoming, type, signal);
  short(bytes.subarray(1)); short();
  assert.equal(cache.get(song), undefined);
  const incomplete = cache.capture(song, media, incoming, type, signal);
  incomplete(bytes); incoming.complete = false; incomplete();
  assert.equal(cache.get(song), undefined);
  const abort = new AbortController();
  incoming.complete = true;
  const stopped = cache.capture(song, media, incoming, type, abort.signal);
  stopped(bytes); abort.abort(); stopped();
  assert.equal(cache.get(song), undefined);
  const plugin = new AbortController();
  incoming.statusCode = 206;
  incoming.headers['content-range'] = 'bytes 0-11/12';
  const capture = cache.capture(song, media, incoming, type, signal, plugin.signal);
  capture(bytes.subarray(0, 4)); capture(bytes.subarray(4));
  assert.equal(cache.get(song), undefined);
  capture();
  assert.deepEqual(cache.get(song).bytes, bytes);
  assert.equal(cache.get({ ...song, title: 'Sample (Live)' }), undefined);
  assert.equal(cache.get({ ...song, id: '54' }), undefined);
  plugin.abort();
  assert.equal(cache.get(song), undefined);
});

test('an official URL alone, a preview, a paid, changed or malformed result grants nothing', () => {
  for (const bad of [
    { code: -105 }, { fee: 1 }, { fee: 8 }, { freeTrialInfo: {} }, { preview: true }, { isPaid: true },
    { noDownload: 1 }, { canDownload: false }, { downloadable: false }, { trial: true }, { size: -1 },
    { size: 1024 ** 3 }, { md5: null }, { type: 'flac' }, { id: 54 }, { url: 'https://example.org/test.mp3' },
  ]) assert.equal(officialAlignmentGrant(song.id, { ...grantRow, ...bad }), undefined);
  assert.equal(officialAlignmentGrant(song.id, [grantRow, grantRow]), undefined);
  assert.equal(officialAlignmentGrant(song.id, [grantRow]).bytes, bytes.length);
});

const sources = () => ({
  song: async () => song, local: async () => undefined, cached: () => undefined,
  official: async () => officialAlignmentGrant(song.id, grantRow), alternate: async () => undefined,
});

test('local then playback cache then a verified download, with automatic cleanup on every exit', async t => {
  const events = [];
  const options = {
    ...sources(), local: async () => { events.push('local'); return { file: 'local' }; },
    cached: () => { events.push('cache'); return { bytes, extension: '.mp3' }; },
  };
  t.mock.method(web, 'openPublicHttps', async () => { events.push('download'); return response(); });
  const stream = recordings(options, song, signal, () => {});
  assert.equal((await stream.next()).value.method, 'local');
  assert.deepEqual(events, ['local']);
  const cached = (await stream.next()).value;
  assert.equal(cached.method, 'cache');
  assert.deepEqual(await fs.readFile(cached.file), bytes);
  assert.deepEqual(events, ['local', 'cache']);
  const online = (await stream.next()).value;
  assert.equal(online.method, 'online');
  await assert.rejects(fs.access(cached.file), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(online.file), bytes);
  await stream.return();
  await assert.rejects(fs.access(online.file), { code: 'ENOENT' });
  assert.deepEqual(events, ['local', 'cache', 'download']);
});

test('partial, wrong hash, stale metadata and revoked downloads never reach the aligner', async t => {
  const probe = t.mock.method(web, 'openPublicHttps', async () => response());
  for (const change of [{ statusCode: 206 }, { statusCode: 302 }, { complete: false }, { headers: {} }]) {
    probe.mock.mockImplementation(async () => Object.assign(response(), change));
    assert.equal((await recordings(sources(), song, signal, () => {}).next()).done, true);
  }
  probe.mock.mockImplementation(async () => response(Buffer.alloc(bytes.length)));
  assert.equal((await recordings(sources(), song, signal, () => {}).next()).done, true);
  const options = { ...sources(), official: async () => undefined, alternate: async () => ({
    url: new URL(grantRow.url), revoked: AbortSignal.abort(),
  }) };
  assert.equal((await recordings(options, song, signal, () => {}).next()).done, true);
  assert.equal((await recordings(sources(), { ...song, durationMs: 30000 }, signal, () => {}).next()).done, true);
  assert.equal(probe.mock.callCount(), 5);
});

test('cancellation does not wait for a slow catalog and cannot dispatch a late download', async () => {
  const ctrl = new AbortController();
  let resolve;
  const slow = new Promise(r => { resolve = r; });
  let launches = 0;
  const gen = recordings({ ...sources(), song: () => slow }, song, ctrl.signal, () => launches++);
  const pending = gen.next();
  ctrl.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  resolve(song);
  assert.equal(launches, 0);
});
