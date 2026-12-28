const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { setImmediate: flush } = require('node:timers/promises');
const { RemoteAudio } = require('../.test-build/main/remote-audio.js');
const { matchesVorbis } = require('../.test-build/main/ogg-tail.js');
const network = require('../.test-build/main/public-https.js');

const size = 225000, start = 131072, suffixSize = 98304;
const url = new URL('https://kw-er.kuwo.cn/demo.ogg');
const track = { source: 'netease', id: '11', artist: 'Band', album: 'Album', title: 'Track', durationMs: 190000 };
const data = Buffer.alloc(size);
data.write('OggS');
data[26] = 1;
data.fill(42, start);
function stream(offset, headers, bytes = data) {
  return Object.assign(Readable.from([bytes.subarray(offset, offset + 13000), bytes.subarray(offset + 13000)]),
    { statusCode: 206, headers: { 'content-range': 'bytes ' + offset + '-' + (size - 1) + '/' + size,
      'content-length': String(size - offset), 'content-type': 'audio/ogg', etag: '"entity"', ...headers } });
}

function vorbis() {
  const bytes = Buffer.alloc(size);
  bytes.write('OggS');
  bytes[5] = 2;
  bytes.writeUInt32LE(1634, 14);
  bytes.set([1, 30, 1], 26);
  bytes.write('vorbis', 29);
  bytes[39] = 2;
  bytes.writeUInt32LE(44100, 40);
  bytes[57] = 1;
  const end = bytes.subarray(size - 58);
  end.write('OggS');
  end[5] = 4;
  end.writeBigUInt64LE(190n * 44100n + 31n, 6);
  end.writeUInt32LE(1634, 14);
  end.writeUInt32LE(99, 18);
  end.set([1, 30], 26);
  return { bytes, head: bytes.subarray(0, 58), end };
}

test('conditional Vorbis timing needs a complete final page, matching serial and exact sample count', () => {
  const { head, end } = vorbis();
  assert.equal(matchesVorbis(head, end, 190000), true);
  assert.equal(matchesVorbis(head, end, 190003), false);
  assert.equal(matchesVorbis(head, end.subarray(0, 57), 190000), false);
  assert.equal(matchesVorbis(head.subarray(0, 57), end, 190000), false);
  for (const index of [0, 4, 5, 6, 18, 26, 27, 28, 29, 35, 39, 40, 57]) {
    const bad = Buffer.from(head);
    bad[index] ^= 64;
    assert.equal(matchesVorbis(bad, end, 190000), false);
  }
  for (const index of [0, 4, 5, 8, 14, 26, 27]) {
    const bad = Buffer.from(end);
    bad[index] ^= 64;
    assert.equal(matchesVorbis(head, bad, 190000), false);
  }
  const unknown = Buffer.from(end);
  unknown.fill(255, 6, 14);
  assert.equal(matchesVorbis(head, unknown, 190000), false);
});

test('only an identical Ogg entity can be handed to the player after strict verification', async t => {
  let tag = '"other"';
  const { bytes } = vorbis();
  const service = new RemoteAudio();
  t.after(() => service.discardPrepared());
  const calls = [];
  t.mock.method(network, 'openPublicHttps', async (_, { range }) => {
    calls.push(range);
    return range === 'bytes=-98304' ? stream(size - suffixSize, { etag: tag }, bytes) : stream(0, {}, bytes);
  });
  const prepare = () => service.prepareKuwo(track, url, new AbortController().signal, true, 'vorbis');
  assert.equal(await prepare(), 'invalid-media');
  tag = '"entity"';
  const granted = await prepare();
  assert.ok(granted instanceof URL);
  const get = offset => service.response(granted.pathname.split('/').at(-1),
    new Request(granted, { headers: { range: 'bytes=' + offset + '-' } }));
  assert.deepEqual(Buffer.from(await (await get(0)).arrayBuffer()), bytes);
  assert.deepEqual(Buffer.from(await (await get(start)).arrayBuffer()), bytes.subarray(start));
  assert.equal(calls.length, 4);
});

async function fixture(t, options = {}) {
  const calls = [];
  const service = new RemoteAudio();
  t.after(() => service.discardPrepared());
  t.mock.method(network, 'openPublicHttps', async (u, { range, signal, media }) => {
    assert.equal(u.href, url.href);
    assert.equal(media, true);
    calls.push(range);
    if (range === 'bytes=-98304') {
      if (options.pending) await options.pending.promise;
      if (options.hang) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort'))));
      const suffix = stream(size - suffixSize, options.headers);
      if (options.invalid) suffix.statusCode = 200;
      return suffix;
    }
    const pos = Number(range.match(/\d+/)[0]);
    return stream(pos);
  });
  const value = await service.prepareKuwo(track, url, new AbortController().signal, true);
  const get = offset => service.response(value.pathname.split('/').at(-1),
    new Request(value, { headers: { range: 'bytes=' + offset + '-' } }));
  const head = await get(0);
  assert.deepEqual(Buffer.from(await head.arrayBuffer()), data);
  await flush();
  return { get, calls, service };
}

test('Ogg duration read uses a bounded, single-use slice of the matching file', async t => {
  const { get, calls } = await fixture(t);
  const response = await get(start);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 131072-224999/225000');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(start));
  assert.deepEqual(calls.sort(), ['bytes=-98304', 'bytes=0-']);
  await (await get(start)).arrayBuffer();
  assert.equal(calls.length, 3);
});

test('an in-flight matching suffix can finish without duplicating the HTTP read', async t => {
  const pending = Promise.withResolvers();
  const { get, calls } = await fixture(t, { pending });
  const reading = get(start);
  pending.resolve();
  assert.deepEqual(Buffer.from(await (await reading).arrayBuffer()), data.subarray(start));
  assert.equal(calls.length, 2);
});

test('Chromium can read the final partial block once after the initial Ogg seek', async t => {
  const { get, calls } = await fixture(t);
  const last = start + 65536;
  for (const offset of [start, 32768, last]) {
    const reply = await get(offset);
    assert.equal(reply.headers.get('content-range'), 'bytes ' + offset + '-224999/225000');
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), data.subarray(offset));
  }
  assert.deepEqual(calls.slice(2), ['bytes=32768-']);
  await (await get(last)).arrayBuffer();
  assert.equal(calls.at(-1), 'bytes=196608-');
});

test('a concurrent duplicate, unrelated offset or discarded suffix cannot reuse the block', async t => {
  const pending = Promise.withResolvers();
  const { get, calls, service } = await fixture(t, { pending });
  const first = get(start);
  const duplicate = get(start);
  pending.resolve();
  for (const reply of await Promise.all([first, duplicate])) {
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), data.subarray(start));
  }
  await (await get(start + 1024)).arrayBuffer();
  service.discardPrepared();
  await (await get(start + 65536)).arrayBuffer();
  assert.deepEqual(calls.slice(2), ['bytes=131072-', 'bytes=132096-', 'bytes=196608-']);
});

for (const [what, options] of Object.entries({
  changed: { headers: { etag: '"another"' } }, weak: { headers: { etag: 'W/"entity"' } },
  length: { headers: { 'content-length': '120' } }, badRange: { headers: { 'content-range': 'bytes 1-5/6' } },
  invalid: { invalid: true }, wrongType: { headers: { 'content-type': 'audio/mpeg' } },
  cancelled: { discard: true }, stalled: { hang: true }, seek: { offset: 60000 },
})) test('Ogg cached tail must yield to the normal read on ' + what, async t => {
  const { get, calls, service } = await fixture(t, options);
  if (options.discard) service.discardPrepared();
  const n = options.offset || start;
  const response = await get(n);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(n));
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1), 'bytes=' + n + '-');
});
