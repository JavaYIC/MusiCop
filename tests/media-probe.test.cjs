const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const { probeMedia } = require('../.test-build/main/media-probe.js');
const url = new URL('https://media.example.org/track.mp3');
const signal = new AbortController().signal;
const frame = Buffer.alloc(8192);
frame.set([0xff, 0xfb, 0x90, 0x64]);

function fixture(bytes, options = {}) {
  const res = Readable.from([bytes.subarray(0, 6), bytes.subarray(6)]);
  const headers = {
    'content-type': options.type ?? 'application/octet-stream',
    'content-length': String(bytes.length),
    'content-range': 'bytes 0-' + (bytes.length - 1) + '/3200000',
    ...options.headers,
  };
  return Object.assign(res, { headers, statusCode: options.status ?? 206 });
}

async function run(res, expected = 180000) {
  const outcome = await probeMedia(url, expected, signal, { open: async (_url, options) => {
    assert.equal(options.range, 'bytes=0-8191');
    assert.equal(options.media, true);
    assert.deepEqual(Object.keys(options).sort(), ['media', 'range', 'signal']);
    return res;
  } });
  assert.equal(res.destroyed, true);
  return outcome;
}

test('ambiguous catalogue audio must prove CBR payload size and gapless timing in the normal prefix', async () => {
  const bytes = Buffer.alloc(8192);
  bytes.set([73, 68, 51, 3, 0, 0, 0, 0, 0, 95]);
  bytes.set([0xff, 0xfb, 0xe0, 0x64], 105);
  const info = 105 + 36, lame = info + 120;
  bytes.write('Info', info);
  bytes.writeUInt32BE(15, info + 4);
  bytes.writeUInt32BE(7681, info + 8);
  bytes.writeUInt32BE(8026905, info + 12);
  bytes.write('LAME', lame);
  bytes.writeUIntBE((576 << 12) + 1606, lame + 21, 3);
  const check = (buffer, referenceMp3Bytes = 8026950, total = 8027138, expected = 200600) =>
    probeMedia(url, expected, signal, { referenceMp3Bytes,
      open: async () => fixture(buffer, { headers: { 'content-range': 'bytes 0-8191/' + total } }) });
  assert.equal(await check(bytes), 'ok');
  assert.equal(await check(bytes, 8026950, 8027010), 'ok');
  assert.equal(await check(bytes, 8026950, '*'), 'invalid-media');
  assert.equal(await check(bytes, 8026904), 'invalid-media');
  assert.equal(await check(bytes, 8027905), 'invalid-media');
  assert.equal(await check(bytes, 8026950, 8027137), 'invalid-media');
  assert.equal(await check(bytes, 8026950, 8027138, 200610), 'invalid-media');
  for (const off of [0, 9, 107, info, info + 7, info + 10, info + 15, lame, lame + 21]) {
    const changed = Buffer.from(bytes);
    changed[off] ^= 0x40;
    assert.equal(await check(changed), 'invalid-media', 'offset ' + off);
  }
  for (const magic of ['fLaC', 'OggS', 'ID3']) {
    const changed = Buffer.alloc(8192);
    changed.write(magic);
    assert.equal(await check(changed), 'invalid-media');
  }
});

test('media probe accepts anonymous partial audio and uses the whole file size, not the range size', async () => {
  assert.equal(await run(fixture(frame)), 'ok');
  assert.equal(await run(fixture(frame, { type:'video/mp4' })), 'invalid-media');
  assert.equal(await run(fixture(frame, { type:'audio/unknown' })), 'invalid-media');
  const chunked = fixture(frame, { headers: { 'content-range': 'bytes 0-8191/*', 'content-length': undefined } });
  assert.equal(await run(chunked), 'ok');
  const short = fixture(frame, { headers: { 'content-range': 'bytes 0-8191/176000' } });
  assert.equal(await run(short), 'short-media');
  const tagged = Buffer.alloc(8192);
  tagged.write('ID3');
  tagged[3] = 4;
  tagged[7] = 1; // Metadata extends beyond the probe.
  assert.equal(await run(fixture(tagged)), 'ok');
  tagged[9] = 255;
  assert.equal(await run(fixture(tagged)), 'invalid-media');
});

test('media probe checks MPEG frame count, FLAC sample count and MP4 movie duration', async () => {
  const mp3 = Buffer.from(frame);
  mp3.write('Xing', 36);
  mp3.writeUInt32BE(1, 40);
  mp3.writeUInt32BE(6891, 44);
  const flac = Buffer.alloc(100);
  flac.write('fLaC');
  flac.writeUIntBE(34, 5, 3);
  flac.writeUIntBE(44100 * 16, 18, 3);
  flac.writeUIntBE(44100 * 180, 21, 5);
  const mp4 = Buffer.alloc(90);
  mp4.writeUInt32BE(16, 0);
  mp4.write('ftypM4A ', 4);
  mp4.write('moov', 20);
  mp4.write('mvhd', 28);
  mp4.writeUInt32BE(1000, 44);
  mp4.writeUInt32BE(180000, 48);
  for (const data of [mp3, flac, mp4]) assert.equal(await run(fixture(data)), 'ok');
  mp3.writeUInt32BE(420, 44);
  flac.writeUIntBE(44100 * 11, 21, 5);
  mp4.writeUInt32BE(11000, 48);
  for (const data of [mp3, flac, mp4]) assert.equal(await run(fixture(data)), 'short-media');
});

test('media probe rejects false media, malformed ranges and incomplete transfers', async () => {
  for (const res of [
    fixture(Buffer.from('{"message":"not audio"}'), { type: 'audio/mpeg' }),
    fixture(Buffer.from('<!doctype html>not audio')),
    fixture(frame, { type: 'text/html' }),
    fixture(frame, { headers: { 'content-range': 'bytes 1-8192/3000000' } }),
    fixture(frame, { headers: { 'content-range': 'bytes 0-8191/5000' } }),
    fixture(frame, { headers: { 'content-range': undefined } }),
    fixture(frame.subarray(0, 350), { headers: { 'content-range': 'bytes 0-8191/3200000', 'content-length': '8192' } }),
  ]) assert.equal(await run(res), 'invalid-media');
});

test('media probe stops at the prefix when Range is ignored and never follows redirects', async () => {
  let packets = 0;
  const res = new Readable({
    highWaterMark: 1,
    read() { packets++; this.push(frame); },
  });
  Object.assign(res, { statusCode: 200, headers: { 'content-type': 'audio/mpeg', 'content-length': '4200000' } });
  assert.equal(await run(res), 'ok');
  assert.ok(packets <= 2);
  for (const status of [301, 302, 401, 403, 451]) assert.equal(await run(fixture(frame, { status })), 'blocked');
  assert.equal(await run(fixture(frame, { status: 429 })), 'rate-limit');
  assert.equal(await run(fixture(frame, { status: 503 })), 'network');
});

test('media probe blocks restricted URLs before transport and classifies DNS and socket failures', async () => {
  let calls = 0;
  for (const s of ['https://localhost/path', 'https://127.0.0.1/media', 'http://media.example.org/path',
    'https://media.example.org/path?user=fixture', 'https://media.example.org/path?token=fixture']) {
    const outcome = await probeMedia(new URL(s), 180000, signal, { open: async () => { calls++; } });
    assert.equal(outcome, 'blocked');
  }
  assert.equal(calls, 0);
  const denied = { open: async () => { throw Object.assign(new Error(), { code: 'ERR_RESTRICTED_ADDRESS' }); } };
  assert.equal(await probeMedia(url, 180000, signal, denied), 'blocked');
  assert.equal(await probeMedia(url, 180000, signal, { open: async () => { throw new Error(); } }), 'network');
  assert.equal(await probeMedia(url, 180000, AbortSignal.abort(), denied), 'cancelled');
});

test('media probe destroys unfinished streams on cancellation and timeout', async () => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    for (const mode of ['timeout', 'cancelled']) {
      const controller = new AbortController();
      const body = Object.assign(new PassThrough(), { headers: {}, statusCode: 200 });
      const pending = probeMedia(url, 180000, controller.signal, {
        timeoutMs: mode === 'timeout' ? 25 : 500, open: async () => body,
      });
      if (mode === 'cancelled') setImmediate(() => controller.abort());
      assert.equal(await pending, mode);
      assert.ok(body.destroyed);
    }
  } finally {
    clearTimeout(keepAlive);
  }
});
