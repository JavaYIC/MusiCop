const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const network = require('../.test-build/main/public-https.js');
const { RemoteAudio } = require('../.test-build/main/remote-audio.js');
const { orderedTracks } = require('../.test-build/shared/playlist-tracks.js');
const { demoSongs } = require('../.test-build/shared/demo.js');
const { gdQuery } = require('../.test-build/shared/gd.js');
const { searchCatalog, requestRecording } = require('../.test-build/shared/kuwo-direct.js');
const { EventEmitter } = require('node:events');

const media = { url: 'https://media.example.org/sample.wav', providerName: 'Demo', downloadAllowed: true };
function incoming(headers = {}, statusCode = 200, data = 'RIFF') {
  const stream = Readable.from([Buffer.from(data)]);
  stream.statusCode = statusCode;
  stream.headers = { 'content-type': 'audio/wav', 'content-length': String(data.length), ...headers };
  return stream;
}
async function folder(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'musicop-transfer-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('built-in media sockets remain distinct from catalogue and plugin reads and rotate with DNS', async t => {
  const dns = require('node:dns/promises');
  const https = require('node:https');
  let ips = ['93.184.216.34'], agent;
  t.mock.method(dns, 'lookup', async () => ips.map(address => ({ address, family: 4 })));
  t.mock.method(https, 'get', (_, options, reply) => {
    agent = options.agent;
    const req = new EventEmitter();
    req.setTimeout = () => {};
    queueMicrotask(() => { reply(incoming({}, 200, '{}')); req.emit('close'); });
    return req;
  });
  const get = async (host, backup = true) => {
    const res = await network.openPublicHttps(new URL('https://' + host + '/song.ogg'), { media: true, backup });
    res.destroy();
    return agent;
  };
  const name = 'kw-er.kuwo.cn';
  const first = await get(name);
  assert.equal(first.options.keepAlive, true);
  assert.equal(await get(name, false), false);
  assert.equal(await get('untrusted.example.com'), false);
  assert.notEqual(await get('kw-bj.kuwo.cn'), first);
  assert.equal(await get(name), first);
  ips = ['93.184.216.35'];
  const next = await get(name);
  assert.notEqual(next, first);
  for (const suffix of ['aa', 'bb', 'cc', 'dd']) await get('kw-' + suffix + '.kuwo.cn');
  assert.notEqual(await get(name), next);
  ips.push('127.0.0.1');
  await assert.rejects(get(name), /受限制/);
});

test('only verified backup queries pool sockets, with fresh address checks on each use', async t => {
  const dns = require('node:dns/promises');
  const https = require('node:https');
  let ips = ['93.184.216.34'];
  const calls = [];
  t.mock.method(dns, 'lookup', async () => ips.map(address => ({ address, family: 4 })));
  t.mock.method(https, 'get', (_, options, reply) => {
    options.lookup('', {}, (_err, address) => calls.push({ agent: options.agent, address }));
    const req = new EventEmitter();
    req.setTimeout = () => {};
    queueMicrotask(() => { reply(incoming({}, 200, '{}')); req.emit('close'); });
    return req;
  });
  const options = { backup: true };
  await network.readPublicJson(gdQuery('1'), options);
  await network.readPublicJson(gdQuery('2'), options);
  ips = ['93.184.216.35'];
  await network.readPublicJson(gdQuery('2'), options);
  await network.readPublicJson(gdQuery('2'));
  await network.readPublicJson(new URL('https://music-api.gdstudio.xyz/other'), options);
  assert.equal(calls[0].agent.options.keepAlive, true);
  assert.equal(calls[0].agent, calls[1].agent);
  assert.notEqual(calls[1].agent, calls[2].agent);
  assert.equal(calls[2].address, ips[0]);
  assert.equal(calls[3].agent, false);
  assert.equal(calls[4].agent, false);

  const read = async (url, options) => {
    await network.readPublicJson(url, options);
    return calls.at(-1).agent;
  };
  const search = await read(searchCatalog('first'), options);
  const detail = await read(requestRecording('42'), options);
  assert.equal(search?.options?.keepAlive, true);
  assert.equal(detail?.options?.keepAlive, true);
  assert.notEqual(search, detail);
  assert.notEqual(search, calls[2].agent);
  assert.equal(await read(searchCatalog('second'), options), search);
  assert.equal(await read(requestRecording('43'), options), detail);
  assert.equal(await read(searchCatalog('third')), false);
  const changed = requestRecording('45');
  changed.searchParams.set('other', '1');
  assert.equal(await read(changed, options), false);
  assert.equal(await read(new URL('https://kw-er.kuwo.cn/song.mp3'), options), false);
  ips = ['93.184.216.36'];
  assert.notEqual(await read(searchCatalog('first'), options), search);
  assert.notEqual(await read(requestRecording('42'), options), detail);
  const sent = calls.length;
  ips.push('127.0.0.1');
  await assert.rejects(network.readPublicJson(gdQuery('2'), options), /受限制/);
  await assert.rejects(read(searchCatalog('third'), options), /受限制/);
  await assert.rejects(read(requestRecording('46'), options), /受限制/);
  assert.equal(calls.length, sent);
});

test('audio grants hide remote URLs and enforce range, lifetime and download privileges', async t => {
  const audio = new RemoteAudio();
  const playback = audio.register(demoSongs[0], { ...media, downloadAllowed: false });
  assert.ok(playback.url.startsWith('app://player/stream/'));
  assert.equal(JSON.stringify(playback).includes('example.org'), false);
  assert.equal(playback.media.downloadToken, undefined);
  const token = playback.url.split('/').pop();
  await assert.rejects(audio.download(null, token), /失效/);
  const open = t.mock.method(network, 'openPublicHttps', async () => incoming({ 'content-range': 'bytes 0-3/100' }, 206));
  const response = range => audio.response(token, new Request(playback.url, { headers: { Range: range } }));
  for (const range of ['bytes=-0', 'bytes=5-3', 'bytes=-', 'bytes=1-2,3-4']) {
    assert.equal((await response(range)).status, 416);
  }
  assert.equal(open.mock.callCount(), 0);
  const ok = await response('bytes=0-3');
  assert.equal(ok.status, 206);
  assert.equal(ok.headers.get('content-range'), 'bytes 0-3/100');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await ok.text(), 'RIFF');
  assert.equal(open.mock.calls[0].arguments[1].range, 'bytes=0-3');
  const later = Date.now() + 3_600_100;
  t.mock.method(Date, 'now', () => later);
  assert.equal((await response('bytes=0-3')).status, 404);
  assert.equal(open.mock.callCount(), 1);
});

test('the relay refuses redirection, invalid media, network failures and excessive files', async t => {
  const audio = new RemoteAudio();
  const playback = audio.register(demoSongs[0], media);
  const token = playback.media.downloadToken;
  const responses = [
    incoming({}, 302),
    incoming({ 'content-type': 'text/html' }),
    incoming({ 'content-length': String(129 * 1024 * 1024) }),
    incoming({ 'content-range': 'bytes 1-3/999999999' }, 206),
  ];
  t.mock.method(network, 'openPublicHttps', async () => {
    if (!responses.length) throw new Error('offline');
    return responses.shift();
  });
  for (let n = 0; n < 5; n++) {
    const res = await audio.response(token, new Request(playback.url));
    assert.equal(res.status, 502);
    assert.equal(await res.text(), '');
  }
});

test('playlist download only saves explicitly allowed audio, skips duplicates and never overwrites existing files', async t => {
  const dir = await folder(t);
  const audio = new RemoteAudio();
  let prompts = 0, requests = 0;
  const progress = [];
  t.mock.method(network, 'openPublicHttps', async () => { requests++; return incoming(); });
  const resolve = async id => ({
    song: { ...demoSongs[0], source: 'netease', id: id === '6' ? '99' : id, title: 'Track ' + id, artist: 'Band' },
    media: { ...media, downloadAllowed: id !== '2' },
  });
  const choose = async () => { prompts++; return dir; };
  await writeFile(path.join(dir, 'Track 3 - Band.wav'), 'mine');
  const result = await audio.downloadPlaylist(null, ['1', '2', '3', '1', '5', '6'], 'en', resolve, p => progress.push(p), choose);
  assert.deepEqual(result, { total: 5, saved: 2, skipped: 3, failed: 0, stopped: false });
  assert.equal(prompts, 1);
  assert.equal(requests, 2);
  assert.equal(progress.length, 5);
  assert.equal(progress[0].saved, 1);
  assert.equal(await readFile(path.join(dir, 'Track 3 - Band.wav'), 'utf8'), 'mine');
  assert.equal(await readFile(path.join(dir, 'Track 5 - Band.wav'), 'utf8'), 'RIFF');
  assert.equal((await readdir(dir)).length, 3);
  assert.equal(audio.activeDownload, undefined);
  for (const ids of [null, [], [1], ['../file'], ['1', 'invalid'], Array(12001).fill('1')]) {
    await assert.rejects(audio.downloadPlaylist(null, ids, 'en', resolve, () => {}, choose), /无效/);
  }
  assert.equal(prompts, 1);
});

test('playlist cancellation stops after the current lookup, before the folder prompt, without revoking playback', async () => {
  const audio = new RemoteAudio();
  const hold = Promise.withResolvers(), started = Promise.withResolvers();
  let calls = 0, prompts = 0;
  const choose = async () => { prompts++; };
  const pending = audio.downloadPlaylist(null, ['1', '2'], 'en', async id => {
    calls++; started.resolve(); await hold.promise;
    return { song: { ...demoSongs[0], source: 'netease', id }, media };
  }, () => {}, choose);
  await started.promise;
  await assert.rejects(audio.downloadPlaylist(null, ['3'], 'en', async () => {}, () => {}, choose), /正在下载/);
  const closing = audio.activeDownload.cancel();
  hold.resolve();
  await closing;
  assert.equal((await pending).stopped, true);
  assert.equal(audio.activeDownload, undefined);
  assert.equal(prompts, 0);
  assert.equal(calls, 1);
  const result = await audio.downloadPlaylist(null, ['1', '2', '3'], 'en', async () => { throw new Error('offline'); }, () => {}, choose);
  assert.deepEqual(result, { total: 3, saved: 0, skipped: 0, failed: 2, stopped: true });
});

test('download cancellation, wrong extension, short file and changed destination preserve user data', async t => {
  const dir = await folder(t);
  const output = path.join(dir, 'recording.wav');
  await writeFile(output, 'original');
  let choice = { canceled: true };
  const audio = new RemoteAudio(async () => choice);
  const token = audio.register(demoSongs[0], media).media.downloadToken;
  const open = t.mock.method(network, 'openPublicHttps', async () => incoming({ 'content-length': '10' }));
  assert.equal(await audio.download(null, token), 'cancelled');
  choice = { canceled: false, filePath: output + '.txt' };
  await assert.rejects(audio.download(null, token), /扩展名/);
  assert.equal(open.mock.callCount(), 0);
  choice.filePath = output;
  await assert.rejects(audio.download(null, token), /不完整/);
  assert.equal(await readFile(output, 'utf8'), 'original');
  open.mock.mockImplementation(async () => {
    await writeFile(output, 'edited by user');
    return incoming();
  });
  await assert.rejects(audio.download(null, token), /发生了变化/);
  assert.equal(await readFile(output, 'utf8'), 'edited by user');
  open.mock.mockImplementation(async () => incoming());
  assert.equal(await audio.download(null, token), 'saved');
  assert.equal(await readFile(output, 'utf8'), 'RIFF');
  assert.deepEqual(await readdir(dir), ['recording.wav']);
});

test('invalid playlist batch sizes fail immediately', async () => {
  for (const batch of [0, -1, 1.1, Number.NaN]) {
    await assert.rejects(orderedTracks(['1'], [], batch, async () => []), RangeError);
  }
});

test('revoked plugin grants cannot be reused or finish saving over a user file', async t => {
  const dir = await folder(t);
  const destination = path.join(dir, 'track.wav');
  await writeFile(destination, 'old copy');
  const choose = Promise.withResolvers();
  const audio = new RemoteAudio(() => choose.promise);
  const plugin = { ...media, providerId: 'fixture', providerKind: 'plugin' };
  const registered = audio.register(demoSongs[0], plugin);
  assert.equal(registered.media.pluginId, 'fixture');
  const token = registered.media.downloadToken;
  const builtin = audio.register(demoSongs[1], { ...plugin, providerKind: 'builtin' });
  const other = audio.register(demoSongs[2], { ...plugin, providerId: 'other' });
  const open = t.mock.method(network, 'openPublicHttps', async () => incoming());
  const pending = audio.download(null, token);
  audio.revokePlugin('fixture');
  choose.resolve({ canceled: false, filePath: destination });
  await assert.rejects(pending, /失效/);
  await assert.rejects(audio.download(null, token), /失效/);
  assert.equal((await audio.response(token, new Request(registered.url))).status, 404);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(await readFile(destination, 'utf8'), 'old copy');
  for (const allowed of [builtin, other]) {
    const response = await audio.response(allowed.media.downloadToken, new Request(allowed.url));
    assert.equal(await response.text(), 'RIFF');
  }
});

test('uninstall during a transfer cancels the request and removes its partial download', async t => {
  const dir = await folder(t);
  const destination = path.join(dir, 'track.wav');
  const audio = new RemoteAudio(async () => ({ canceled: false, filePath: destination }));
  const stream = new Readable({ read() {} });
  stream.headers = { 'content-type': 'audio/wav' };
  stream.statusCode = 200;
  const started = Promise.withResolvers();
  t.mock.method(network, 'openPublicHttps', async (url, { signal }) => {
    started.resolve(signal);
    return stream;
  });
  const playback = audio.register(demoSongs[0], { ...media, providerKind: 'plugin', providerId: 'test' });
  const download = audio.download(null, playback.media.downloadToken);
  const signal = await started.promise;
  stream.push(Buffer.from('RIFF'));
  await new Promise(resolve => setImmediate(resolve));
  // The grant has left the playback cache, but must remain revocable.
  for (let n = 0; n < 130; n++) audio.register(demoSongs[1], media);
  audio.revokePlugin('test');
  assert.equal(signal.aborted, true);
  await assert.rejects(download, /失败|失效/);
  assert.deepEqual(await readdir(dir), []);
});

test('cancel and close drains the pending file write without damaging the existing destination', async t => {
  const dir = await folder(t);
  const destination = path.join(dir, 'recording.wav');
  await writeFile(destination, 'original');
  const audio = new RemoteAudio(async () => ({ canceled: false, filePath: destination }));
  const token = audio.register(demoSongs[0], media).media.downloadToken;
  const stream = new Readable({ read() {} });
  stream.headers = { 'content-type': 'audio/wav' };
  stream.statusCode = 200;
  const started = Promise.withResolvers();
  const request = t.mock.method(network, 'openPublicHttps', async (_url, { signal }) => {
    started.resolve(signal);
    return stream;
  });
  const writing = audio.download(null, token);
  const signal = await started.promise;
  const transfer = audio.activeDownload;
  assert.ok(transfer);
  await assert.rejects(audio.download(null, token), /正在下载/);
  stream.push(Buffer.from('RIFF'));
  for (let i = 0; i < 50 && (await readdir(dir)).length === 1; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal((await readdir(dir)).length, 2);
  await transfer.cancel();
  assert.equal(signal.aborted, true);
  assert.equal(audio.activeDownload, undefined);
  assert.deepEqual(await readdir(dir), ['recording.wav']);
  assert.equal(await readFile(destination, 'utf8'), 'original');
  assert.equal(await writing, 'cancelled');
  request.mock.mockImplementation(async () => incoming());
  assert.equal(await audio.download(null, token), 'saved');
  assert.equal(await readFile(destination, 'utf8'), 'RIFF');
});
