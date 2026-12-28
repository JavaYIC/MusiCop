const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KuwoProvider } = require('../.test-build/shared/kuwo.js');

const track = { source: 'netease', id: '1365924378', title: 'Pretender', artist: 'Official髭男dism',
  album: 'Pretender', durationMs: 326440 };
const row = { song: track.title, singer: track.artist, album: track.album, time: 326, rid: 'MUSIC_69409795' };
const detail = { ...row, id: 69409795, url: 'https://kw-er.kuwo.cn/sample.mp3' };
const ok = data => ({ status: 200, data: { code: 1, data } });
const missing = { status: 200, data: { code: -2 } };
const page = ok([{ ...row, song: 'Pretender (Live)', time: 347 }, row,
  { ...row, song: 'Pretender (Instrumental)' }]);
const desktop = (request, cache, quality = 3) => new KuwoProvider(request, cache, true, true,
  { preferArtist: true, canVerifyAudio: true, quality });

test('a missing tier recovers the same verified recording and remembers only the working tier, never the URL', async () => {
  for (const preferred of [3, 2]) {
    const other = preferred === 3 ? 2 : 3;
    let saved;
    const cache = { async read() { return saved; }, async write(data) { saved = JSON.parse(JSON.stringify(data)); } };
    const calls = [];
    const request = async url => {
      const n = Number(url.searchParams.get('n')), br = Number(url.searchParams.get('br'));
      calls.push([n, br]);
      assert.equal(url.searchParams.get('msg'), track.title + ' ' + track.artist);
      if (!n) return page;
      return n === 2 && br === other ? ok(detail) : missing;
    };
    assert.equal((await desktop(request, cache, preferred).resolve(track)).href, detail.url);
    assert.deepEqual(calls, [[0, 0], [1, preferred], [2, preferred], [2, other]]);
    assert.equal(saved.entries[0].quality, other);
    assert.equal(JSON.stringify(saved).includes('https:'), false);
    calls.length = 0;
    assert.equal((await desktop(request, cache, preferred).resolve(track)).href, detail.url);
    assert.deepEqual(calls, [[2, other]]);
    delete saved.entries[0].quality;
    calls.length = 0;
    assert.equal((await desktop(request, cache, preferred).resolve(track)).href, detail.url);
    assert.deepEqual(calls, [[2, preferred], [2, other]]);
  }
});

test('a different tier cannot change the recording, select an excerpt or use an unapproved host', async () => {
  for (const changes of [{ rid: 'MUSIC_99' }, { id: 13 }, { singer: 'Another artist' },
    { song: 'Pretender (Acoustic Ver)' }, { song: 'Pretender (Instrumental)' }, { time: 30 },
    { preview: true }, { freeTrialInfo: {} }, { url: 'https://example.org/track.mp3' }]) {
    const request = async url => !url.searchParams.has('n') ? page
      : url.searchParams.get('br') === '3' ? missing : ok({ ...detail, ...changes });
    assert.equal(await desktop(request).resolve(track), undefined, JSON.stringify(changes));
  }
});

test('normal streams, refusals, throttling, outages and cancellation never trigger a quality switch', async () => {
  for (const response of [ok(detail), ok({ ...detail, preview: true }), ok({ ...detail, time: 11 }),
    { status: 401 }, { status: 403 }, { status: 429 }, { status: 503, data: { code: -2 } }, 'cancel']) {
    const stop = new AbortController();
    const tiers = [];
    const request = async url => {
      if (!url.searchParams.has('n')) return ok([row]);
      tiers.push(url.searchParams.get('br'));
      if (response === 'cancel') { stop.abort(); return missing; }
      return response;
    };
    const result = desktop(request).resolve(track, stop.signal);
    if (response.status >= 400) await assert.rejects(result, { status: response.status });
    else assert.equal((await result)?.href, response.data?.data === detail ? detail.url : undefined);
    assert.deepEqual(tiers, ['3']);
  }
});
