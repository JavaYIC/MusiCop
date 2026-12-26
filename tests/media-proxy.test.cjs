const assert = require('node:assert/strict');
const { test } = require('node:test');
const dns = require('node:dns/promises');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { isMediaProxyAddress } = require('../.test-build/main/media-proxy.js');
const { openPublicHttps } = require('../.test-build/main/public-https.js');
const { anonymousUrl } = require('../.test-build/main/lx-http.js');

const cdn = new URL('https://car-er.kuwo.cn/audio/song.mp3');
const synthetic = '198.18.0.17';

test('media proxy allows only known HTTPS audio nodes on synthetic DNS', () => {
  for (const address of [synthetic, '198.19.254.23']) {
    for (const host of ['kw-er', 'car-er', 'car-lv', 'car-lw', 'other-lv', 'other-lw']) {
      for (const ext of ['mp3', 'm4a', 'flac', 'ogg']) {
        assert.equal(isMediaProxyAddress(address, new URL('https://' + host + '.kuwo.cn/a/b.' + ext)), true);
      }
    }
    for (const host of ['m1', 'm701', 'iot23']) {
      assert.equal(isMediaProxyAddress(address, new URL('https://' + host + '.music.126.net/a/song.mp3')), true);
    }
  }
  for (const address of [
    '198.17.255.254', '198.20.0.1', '127.0.0.1', '10.0.0.1', '172.16.0.1',
    '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '8.8.8.8',
  ]) assert.equal(isMediaProxyAddress(address, cdn), false);
});

test('media proxy rejects lookalike domains, non-media routes, ambiguous paths and credentials', () => {
  for (const address of [
    'https://car-er.kuwo.cn.example.org/song.mp3', 'https://sub.car-er.kuwo.cn/song.mp3',
    'https://car-aa.kuwo.cn/song.mp3', 'https://other-er.kuwo.cn/song.mp3',
    'https://search.kuwo.cn/song.mp3', 'https://localhost/song.mp3',
    'https://127.0.0.1/song.mp3', 'https://audio.example.org/song.mp3',
    'https://m1.music.126.net.example.org/song.mp3', 'https://m1234.music.126.net/song.mp3',
    'https://m1.music.126.net/song.mp3?extra=1', 'https://m1.music.126.net/song.flac',
    'https://car-er.kuwo.cn/lookup?format=.mp3', 'https://car-er.kuwo.cn/song.mp3.json',
    'https://car-er.kuwo.cn/song.mp3#part', 'https://car-er.kuwo.cn:8443/song.mp3',
    'https://fixture@car-er.kuwo.cn/song.mp3', 'http://car-er.kuwo.cn/song.mp3',
    ...['%00', '%2F', '%5c', '%0d', '%0a'].map(part => 'https://car-er.kuwo.cn/a' + part + 'song.mp3'),
  ]) assert.equal(isMediaProxyAddress(synthetic, new URL(address)), false, address);
  assert.equal(anonymousUrl(cdn.href + '?user=fixture'), undefined);
  assert.equal(anonymousUrl(cdn.href + '?session_id=fixture'), undefined);
});

test('the proxy exception requires media opt-in and cannot mask a second private DNS record', async t => {
  let records = [synthetic];
  t.mock.method(dns, 'lookup', async () => records.map(address => ({ address, family: 4 })));
  let connections = 0;
  t.mock.method(https, 'get', (url, options, callback) => {
    connections++;
    assert.equal(url.hostname, cdn.hostname);
    assert.equal(options.agent, false);
    assert.equal(options.headers.Range, 'bytes=0-8191');
    options.lookup(url.hostname, {}, (error, address, family) => {
      assert.equal(error, null);
      assert.equal(address, synthetic);
      assert.equal(family, 4);
    });
    const request = Object.assign(new EventEmitter(), { setTimeout() {} });
    queueMicrotask(() => {
      const response = new EventEmitter();
      callback(response);
      response.emit('close');
      request.emit('close');
    });
    return request;
  });
  const restricted = { code: 'ERR_RESTRICTED_ADDRESS' };
  await assert.rejects(openPublicHttps(cdn), restricted);
  await assert.rejects(openPublicHttps(cdn, { backup: true }), restricted);
  await assert.rejects(openPublicHttps(new URL('https://audio.example.org/song.mp3'), { media: true }), restricted);
  records = [synthetic, '192.168.1.1'];
  await assert.rejects(openPublicHttps(cdn, { media: true }), restricted);
  records = ['127.0.0.1'];
  await assert.rejects(openPublicHttps(cdn, { media: true }), restricted);
  assert.equal(connections, 0);
  records = [synthetic];
  await openPublicHttps(cdn, { media: true, range: 'bytes=0-8191' });
  assert.equal(connections, 1);
});
