const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveKuwoDirect, requestRecording, searchCatalog, isKuwoRequest } = require('../.test-build/shared/kuwo-direct.js');

const song = { id: '1365924378', source: 'netease', title: 'Pretender', artist: 'Official髭男dism',
  album: 'Pretender', durationMs: 326440 };
const row = { MUSICRID: 'MUSIC_69409795', SONGNAME: song.title, ARTIST: song.artist, ALBUM: song.album, DURATION: '326' };
const media = { rid: 69409795, duration: 326, url: 'http://car-lw.kuwo.cn/a.flac' };
const ok = data => ({ status: 200, data });
const search = ok({ abslist: [{ ...row, SONGNAME: 'Pretender (Live)' }, { ...row, ALBUM: 'Traveler' }, row] });

test('direct Kuwo verifies the recording, sends only public metadata and honors cancellation', async () => {
  const urls = [];
  const fetch = async url => {
    urls.push(url);
    return urls.length === 1 ? search : ok({ code: 200, data: media });
  };
  assert.equal((await resolveKuwoDirect(song, fetch)).href, 'https://car-lw.kuwo.cn/a.flac');
  assert.equal(urls.length, 2);
  assert.equal(urls[0].searchParams.get('all'), 'Pretender Official髭男dism');
  assert.equal(urls[1].searchParams.get('rid'), '69409795');
  assert.ok(urls.every(url => isKuwoRequest(url) && !url.href.includes(song.id)));
  const controller = new AbortController();
  let count = 0;
  assert.equal(await resolveKuwoDirect(song, async () => {
    count++; controller.abort(); return search;
  }, controller.signal), undefined);
  assert.equal(count, 1);
});

test('a short notice shared by unrelated recordings is not playable', async () => {
  for (const patch of [{ rid: 260839262, duration: 11 }, { duration: 11 }, { rid: 32 }, { duration: null }]) {
    await assert.rejects(resolveKuwoDirect(song, async url => url.hostname === 'search.kuwo.cn'
      ? search : ok({ code: 200, data: { ...media, ...patch } })), { status: 502 });
  }
  for (const patch of [{ preview: true }, { url: 'http://other-er.kuwo.cn/a.mp3' }, { freeTrialInfo: {} }]) {
    assert.equal(await resolveKuwoDirect(song, async url => url.hostname === 'search.kuwo.cn'
      ? search : ok({ code: 200, data: { ...media, ...patch } })), undefined);
  }
  await assert.rejects(resolveKuwoDirect(song, async () => ({ status: 429 })), { status: 429 });
  assert.equal(await resolveKuwoDirect(song, async () => ok({ abslist: [{ ...row, DURATION: '30' }] })), undefined);
});

test('direct Kuwo allows exactly the catalog and detail calls, with no extra parameters or hosts', () => {
  for (const u of [searchCatalog('Test'), requestRecording('1234')]) {
    assert.ok(isKuwoRequest(u));
    assert.equal(isKuwoRequest(new URL(u.href.replace('.cn/', '.cn.example/'))), false);
    u.searchParams.append('redirect', '1');
    assert.equal(isKuwoRequest(u), false);
  }
  for (const u of [searchCatalog(''), searchCatalog('x'.repeat(301)), requestRecording('-1'), requestRecording('12?')]) {
    assert.equal(isKuwoRequest(u), false);
  }
});
