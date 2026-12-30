const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NeteaseProvider } = require('../.test-build/main/netease.js');
const { permittedDownload, publicEpisode } = require('../.test-build/main/podcast-grant.js');
const { isPodcastProxyAddress, isMediaProxyAddress } = require('../.test-build/main/media-proxy.js');
const key = { id: '678', radioId: '42', programId: '456' };
const radio = { id: 42, name: 'P', radioFeeType: 0 };
const song = { id: 678, duration: 162000, fee: 0 };
const program = { id: 456, name: 'E', radio, mainTrackId: 678, mainSong: song, programFeeType: 0 };
const url = 'https://m7.music.126.net/a/test.mp3?vuutv=' + 'x'.repeat(32);
const data = { id: 678, code: 200, url, type: 'mp3', fee: 0, size: 1223456, md5: 'a'.repeat(32) };
const ok = body => ({ status: 200, body: { code: 200, ...body } });
const error = code => e => e.problem === code;
test('podcast uses a new public program lookup and its explicit standard download grant, never stream or account', async () => {
  const calls = [];
  const provider = new NeteaseProvider('', () => ({
    dj_program_detail: async options => { calls.push(options); return ok({ program }); },
    song_download_url_v1: async options => { calls.push(options); return ok({ data }); },
  }));
  const result = await provider.podcastGrant(key, new AbortController().signal);
  assert.deepEqual(calls, [{ randomCNIP: false, id: '456' }, { randomCNIP: false, id: '678', level: 'standard' }]);
  assert.equal(result.episode.album, 'P');
  assert.equal(result.episode.title, 'E');
  assert.equal(result.url.href, url);
  assert.equal(result.bytes, data.size);
  await assert.rejects(provider.podcastGrant({ ...key, programId: '77&query' }, new AbortController().signal), error('changed'));
  assert.equal(calls.length, 2);
});
test('podcast refuses remaps, paid radio or episode, unknown fees, trials, blocked and ambiguous results', () => {
  for (const change of [{ id: 1 }, { mainTrackId: 0 }, { radio: { ...radio, id: 99 } },
    { mainSong: { ...song, id: '77' } }, { mainSong: { ...song, duration: 0 } }]) {
    assert.throws(() => publicEpisode(key, { ...program, ...change }), error('changed'));
  }
  for (const change of [{ programFeeType: 1, buyed: true }, { programFeeType: undefined }, { preview: true },
    { mainSong: { ...song, fee: 1 } }, { radio: { ...radio, radioFeeType: 1 } }, { mainSong: { ...song, freeTrialInfo: {} } }]) {
    assert.throws(() => publicEpisode(key, { ...program, ...change }), error('restricted'));
  }
  const ep = publicEpisode(key, program);
  for (const change of [{ code: 403 }, { code: 401 }, { freeTrialInfo: {} }, { fee: 1 }, { url: null }, { canDownload: false }]) {
    assert.throws(() => permittedDownload(ep, { ...data, ...change }), error('restricted'));
  }
  assert.throws(() => permittedDownload(ep, [data, data]), error('restricted'));
  assert.throws(() => permittedDownload(ep, { ...data, id: 555 }), error('changed'));
  for (const patch of [{ type: 'flac' }, { md5: '' }, { size: 2 ** 31 }]) {
    assert.throws(() => permittedDownload(ep, { ...data, ...patch }), error('unsupported'));
  }
});
test('download query is private to the podcast transport and does not extend general media access', () => {
  const ip = '198.18.0.4';
  assert.equal(isPodcastProxyAddress(ip, new URL(url)), true);
  assert.equal(isMediaProxyAddress(ip, new URL(url)), false);
  for (const denied of ['127.0.0.1', '192.168.0.9', '169.254.1.1', '10.0.0.1']) {
    assert.equal(isPodcastProxyAddress(denied, new URL(url)), false);
  }
  for (const invalid of [url + '&next=abc', url + '#abc', url.replace('m7.', 'test.'), url.replace('https:', 'http:'),
    url.replace('vuutv', 'other'), url.replace('.net/', '.net.example.com/'), url.replace('test.mp3', 'test.txt'),
    url.replace('.net/', '.net:8000/'), url.replace('/a/', '/a%2Fb/')]) {
    assert.equal(isPodcastProxyAddress(ip, new URL(invalid)), false);
  }
});
test('stopped, restricted and rate-limited lookups do not start a media request', async () => {
  let called = false;
  const controller = new AbortController();
  const api = { dj_program_detail: async () => ({ status: 406, body: { code: 406 } }),
    song_download_url_v1: async () => { called = true; } };
  const provider = new NeteaseProvider('', () => api);
  await assert.rejects(provider.podcastGrant(key, controller.signal), error('busy'));
  api.dj_program_detail = async () => ok({ program: { ...program, programFeeType: 1 } });
  await assert.rejects(provider.podcastGrant(key, controller.signal), error('restricted'));
  api.dj_program_detail = async () => { controller.abort(); return ok({ program }); };
  await assert.rejects(provider.podcastGrant(key, controller.signal), { name: 'AbortError' });
  assert.equal(called, false);
});
