const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const { RemoteAudio } = require('../.test-build/main/remote-audio.js');
const network = require('../.test-build/main/public-https.js');

const url = new URL('https://kw-er.kuwo.cn/content/test.ogg');
const track = { source: 'netease', id: '42', artist: 'Music', album: 'Album', title: 'Test', durationMs: 200000 };
const bytes = Buffer.alloc(30000);
bytes.write('OggS');
bytes[26] = 1;
bytes.fill(0xad, 8192, 19000);
bytes.fill(0xbb, 19000);
function stream(data = bytes, offset = 0) {
  return Object.assign(Readable.from([data.subarray(offset, 100), data.subarray(Math.max(offset, 100), 11234),
    data.subarray(Math.max(offset, 11234))].filter(x => x.length)), {
    statusCode: 206,
    headers: { 'content-range': 'bytes ' + offset + '-' + (data.length - 1) + '/' + data.length,
      'content-type': 'audio/ogg', 'content-length': String(data.length - offset) },
  });
}
function request(value, range = 'bytes=0-') {
  return new Request(value, { headers: { range } });
}
function id(value) { return value.pathname.split('/').at(-1); }

test('validated Kuwo startup transfers every byte once and separates resolver cancellation from playback', async t => {
  const service = new RemoteAudio();
  const source = stream();
  const networkCall = t.mock.method(network, 'openPublicHttps', async (target, options) => {
    assert.equal(target.href, url.href);
    assert.equal(options.media, true);
    assert.equal(options.range, 'bytes=0-');
    return source;
  });
  const resolver = new AbortController();
  const value = await service.prepareKuwo(track, url, resolver.signal);
  assert.equal(value.protocol, 'app:');
  resolver.abort();
  const reply = await service.response(id(value), request(value));
  assert.equal(reply.status, 206);
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()), bytes);
  assert.equal(networkCall.mock.callCount(), 1);
  networkCall.mock.mockImplementation(async () => stream());
  const second = await service.response(id(value), request(value));
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), bytes);
  assert.equal(networkCall.mock.callCount(), 2);
});

test('seek and expiry release the cold start connection and use a fresh validated range', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = new RemoteAudio();
  const requests = [];
  const bodies = [];
  t.mock.method(network, 'openPublicHttps', async (_, o) => {
    requests.push(o.range);
    const res = stream(bytes, o.range === 'bytes=16000-' ? 16000 : 0);
    bodies.push(res);
    return res;
  });
  const signal = new AbortController().signal;
  const value = await service.prepareKuwo(track, url, signal);
  const seek = await service.response(id(value), request(value, 'bytes=16000-'));
  assert.equal(bodies[0].destroyed, true);
  assert.deepEqual(Buffer.from(await seek.arrayBuffer()), bytes.subarray(16000));
  const second = await service.prepareKuwo(track, url, signal);
  t.mock.timers.tick(2100);
  assert.equal(bodies[2].destroyed, true);
  const reply = await service.response(id(second), request(second));
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()), bytes);
  assert.deepEqual(requests, ['bytes=0-', 'bytes=16000-', 'bytes=0-', 'bytes=0-']);
});

test('an unapproved host, preview, invalid stream or aborted transfer cannot be handed off', async t => {
  const service = new RemoteAudio();
  const controller = new AbortController();
  const networkCall = t.mock.method(network, 'openPublicHttps', async () => stream(Buffer.alloc(30000)));
  assert.equal(await service.prepareKuwo(track, new URL('https://other.example/test.ogg'), controller.signal), 'blocked');
  assert.equal(networkCall.mock.callCount(), 0);
  assert.equal(await service.prepareKuwo(track, url, controller.signal), 'invalid-media');
  const tiny = Buffer.alloc(8200);
  tiny.set([0xff, 0xfb, 0x90, 0x64]);
  networkCall.mock.mockImplementation(async () => stream(tiny));
  assert.equal(await service.prepareKuwo(track, url, controller.signal), 'short-media');
  const hanging = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-type': 'audio/ogg' } });
  networkCall.mock.mockImplementation(async () => hanging);
  const pending = service.prepareKuwo(track, url, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.equal(await pending, 'cancelled');
  assert.equal(hanging.destroyed, true);
});

test('a change of selection or a new winning stream closes any unused grant body', async t => {
  const service = new RemoteAudio();
  const bodies = [];
  t.mock.method(network, 'openPublicHttps', async () => { const s = stream(); bodies.push(s); return s; });
  const signal = new AbortController().signal;
  await service.prepareKuwo(track, url, signal);
  await service.prepareKuwo(track, url, signal);
  assert.equal(bodies[0].destroyed, true);
  assert.equal(bodies[1].destroyed, false);
  service.discardPrepared();
  assert.equal(bodies[1].destroyed, true);
});
