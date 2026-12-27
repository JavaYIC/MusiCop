const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { setImmediate: flush } = require('node:timers/promises');
const { RemoteAudio } = require('../.test-build/main/remote-audio.js');
const network = require('../.test-build/main/public-https.js');

const size = 225000, start = 131072, suffixSize = 98304;
const url = new URL('https://kw-er.kuwo.cn/demo.ogg');
const track = { source: 'netease', id: '11', artist: 'Band', album: 'Album', title: 'Track', durationMs: 190000 };
const data = Buffer.alloc(size);
data.write('OggS');
data[26] = 1;
data.fill(42, start);
function stream(offset, headers) {
  return Object.assign(Readable.from([data.subarray(offset, offset + 13000), data.subarray(offset + 13000)]),
    { statusCode: 206, headers: { 'content-range': 'bytes ' + offset + '-' + (size - 1) + '/' + size,
      'content-length': String(size - offset), 'content-type': 'audio/ogg', etag: '"entity"', ...headers } });
}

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
