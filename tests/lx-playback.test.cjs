const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveLx, lxQuality, lxPlatforms } = require('../.test-build/main/lx-playback.js');

const song = {
  source: 'netease', id: '123', title: 'Example', artist: 'A', album: 'B', durationMs: 181900,
  cover: 'private cover', localExtra: 'private',
};
const answer = 'https://media.example.org/sample.mp3';
const mapped = { songmid: 'ABCDEF12345678', name: song.title, singer: song.artist, albumName: song.album,
  durationMs: 182000, source: 'tx', songId: '246', albumId: '369' };
const offers = { wy: ['flac', '320k', '128k'], kw: ['320k'], tx: ['Hi-Res'] };

test('LX selects only advertised platforms and maps aliases without changing spelling', () => {
  assert.equal(lxQuality(['SQ', 'Hi-Res']), 'SQ');
  assert.equal(lxQuality(['not-music', '320Kbps']), '320Kbps');
  assert.equal(lxQuality(['hires', 'flac24bit']), 'flac24bit');
  assert.equal(lxQuality(['unsupported']), undefined);
  assert.equal(lxQuality(['standard', '128k']), '128k');
  assert.deepEqual(lxPlatforms({ tx: ['hq'], wy: [], kg: ['128k'] }), [{ source: 'tx', type: 'hq' }]);
});

test('LX stops on a valid original URL and shares only public fields, with whole seconds', async () => {
  const requests = [];
  const result = await resolveLx(song, offers, new AbortController().signal,
    { find: async () => assert.fail('unnecessary search') }, async request => {
      requests.push(request);
      return answer;
    });
  assert.equal(result, answer);
  assert.deepEqual(requests, [{ action: 'musicUrl', source: 'wy', info: { type: '128k', musicInfo: {
    source: 'wy', songmid: '123', name: 'Example', singer: 'A', album: 'B', albumName: 'B',
    interval: '03:01', duration: 181, durationMs: 181900,
  } } }]);
});

test('LX rejects a restricted URL, skips a missing match and passes only the matched platform ID', async () => {
  const searches = [], plays = [];
  const result = await resolveLx(song, offers, new AbortController().signal, {
    async find(source) {
      searches.push(source);
      return source === 'tx' ? mapped : undefined;
    },
  }, async play => {
    plays.push(play);
    if (play.source === 'wy') return answer + '?user=test';
    return answer;
  });
  assert.equal(result, answer);
  assert.deepEqual(searches, ['kw', 'tx']);
  assert.deepEqual(plays.map(p => p.source), ['wy', 'tx']);
  assert.equal(plays[1].info.type, 'Hi-Res');
  assert.equal(plays[1].info.musicInfo.songmid, mapped.songmid);
  assert.equal(plays[1].info.musicInfo.songId, mapped.songId);
  assert.equal(plays[1].info.musicInfo.albumId, mapped.albumId);
});

test('LX never invokes a wrong-platform match or an unsupported platform', async () => {
  const searches = [];
  const result = await resolveLx(song, { kw: ['128k'] }, new AbortController().signal, {
    async find(source) { searches.push(source); return mapped; },
  }, async () => assert.fail('mismatched platform'));
  assert.equal(result, undefined);
  assert.deepEqual(searches, ['kw']);
});

test('cancellation during a platform query or handler prevents late results and further work', async () => {
  for (const stage of ['search', 'play']) {
    const controller = new AbortController();
    const plays = [], searches = [];
    const result = await resolveLx(song, offers, controller.signal, {
      async find(source) { searches.push(source); controller.abort(); return { ...mapped, source }; },
    }, async play => {
      plays.push(play.source);
      if (stage === 'play') { controller.abort(); return answer; }
      throw new Error('miss');
    });
    assert.equal(result, undefined);
    assert.deepEqual(plays, ['wy']);
    assert.deepEqual(searches, stage === 'search' ? ['kw'] : []);
  }
});
