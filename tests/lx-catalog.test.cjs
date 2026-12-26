const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LxCatalog, isLxCatalogQuery } = require('../.test-build/main/lx-catalog.js');
const { isKuwoRequest } = require('../.test-build/shared/kuwo-direct.js');

const signal = new AbortController().signal;
const song = { id: '111', source: 'netease', title: 'A & B', album: 'Album', artist: 'Ann / Jo', durationMs: 123450 };
const kw = { MUSICRID: 'MUSIC_222', SONGNAME: 'A &amp; B', ARTIST: 'Ann&Jo', ALBUM: 'Album', ALBUMID: '345', DURATION: '123' };
const tx = {
  id: 333, mid: '00abc123QWE000', title: 'A & B', singer: [{ name: 'Ann' }, { name: 'Jo' }],
  album: { name: 'Album', id: 456 }, interval: 123,
};
const kuwo = (...rows) => ({ status: 200, data: { abslist: rows } });
const qq = (...rows) => ({ status: 200, data: { code: 0, search: { code: 0, data: { body: { song: { list: rows } } } } } });

test('LX matches only the original recording and returns platform-specific public metadata', async () => {
  const urls = [];
  const catalog = new LxCatalog(async url => {
    urls.push(url);
    return isKuwoRequest(url)
      ? kuwo({ ...kw, MUSICRID: 'MUSIC_333', SONGNAME: 'A & B (Live)' }, { ...kw, url: 'private' })
      : qq({ ...tx, mid: '00wrongQWE0000', subtitle: 'Remix' }, { ...tx, extra: 'unused' });
  });
  assert.deepEqual(await catalog.find('kw', song, signal), {
    source: 'kw', songmid: '222', name: 'A & B', singer: 'Ann&Jo', albumName: 'Album', durationMs: 123000,
    songId: '222', albumId: '345',
  });
  assert.deepEqual(await catalog.find('tx', song, signal), {
    source: 'tx', songmid: tx.mid, name: 'A & B', singer: 'Ann / Jo', albumName: 'Album', durationMs: 123000,
    songId: '333', albumId: '456',
  });
  assert.ok(isKuwoRequest(urls[0]));
  assert.equal(urls[0].hostname, 'search.kuwo.cn');
  assert.ok(isLxCatalogQuery(urls[1]));
  assert.equal(isLxCatalogQuery(urls[0]), false);
  assert.equal(isLxCatalogQuery(new URL(urls[1].href + '&extra=1')), false);
  for (const change of [
    u => { u.hostname = 'wrong.example.org'; }, u => { u.hash = 'data'; }, u => { u.port = '9443'; },
    u => { u.username = 'test'; }, u => { u.protocol = 'http:'; },
    u => { u.searchParams.set('data', '{'); },
    u => { u.searchParams.set('data', u.searchParams.get('data').replace('page_num":1', 'page_num":2')); },
    u => { u.searchParams.set('data', u.searchParams.get('data').replace('DoSearchForQQMusicDesktop', 'other')); },
  ]) {
    const url = new URL(urls[1]);
    change(url);
    assert.equal(isLxCatalogQuery(url), false);
  }
});

test('LX never guesses missing IDs, mismatched versions, artist, album, or duration', async () => {
  const catalog = new LxCatalog(async url => isKuwoRequest(url) ? kuwo(
    null, { ...kw, MUSICRID: '111' }, { ...kw, MUSICRID: 'MUSIC_1/2' }, { ...kw, DURATION: '126' },
    { ...kw, ALBUM: 'Other' }, { ...kw, ARTIST: 'Ann' }, { ...kw, SONGNAME: 'A & B (cover)' },
  ) : qq(
    null, { ...tx, id: 0 }, { ...tx, mid: '../' }, { ...tx, mid: undefined }, { ...tx, interval: '123s' },
    { ...tx, album: null }, { ...tx, name: 'A & B (Live)' }, { ...tx, subtitle: '现场版' },
    { ...tx, singer: [{ name: 'Ann' }, null] }, { ...tx, singer: [{ name: 'Jo' }, { name: 'Ann' }] },
  ));
  assert.equal(await catalog.find('kw', song, signal), undefined);
  assert.equal(await catalog.find('tx', song, signal), undefined);
});

test('LX mapping cache is scoped to platform and recording, expires, and supports invalidation', async () => {
  let calls = 0, now = 0;
  const catalog = new LxCatalog(async url => {
    calls++;
    return isKuwoRequest(url) ? kuwo(kw) : qq(tx);
  }, () => now);
  const hit = await catalog.find('kw', song, signal);
  hit.songmid = 'mutated';
  assert.equal((await catalog.find('kw', song, signal)).songmid, '222');
  assert.equal(calls, 1);
  assert.equal(await catalog.find('kw', { ...song, album: 'Other' }, signal), undefined);
  assert.equal((await catalog.find('tx', song, signal)).songmid, tx.mid);
  assert.equal(calls, 3);
  catalog.invalidate('kw', song);
  await catalog.find('kw', song, signal);
  await catalog.find('tx', song, signal);
  assert.equal(calls, 4);
  now += 30 * 60_000;
  await catalog.find('kw', song, signal);
  assert.equal(calls, 5);
});

test('LX bounds stored mappings and rejects incomplete or cancelled lookups before network access', async () => {
  let calls = 0;
  const catalog = new LxCatalog(async () => { calls++; return kuwo(kw); });
  assert.equal(await catalog.find('kw', song, AbortSignal.abort()), undefined);
  for (const change of [{ id: 'bad' }, { source: 'demo' }, { album: '' }, { title: 'bad\nterm' }, { durationMs: 0 }]) {
    assert.equal(await catalog.find('kw', { ...song, ...change }, signal), undefined);
  }
  assert.equal(calls, 0);
  for (let i = 1; i <= 301; i++) await catalog.find('kw', { ...song, id: String(i) }, signal);
  await catalog.find('kw', { ...song, id: '301' }, signal);
  assert.equal(calls, 301);
  await catalog.find('kw', { ...song, id: '1' }, signal);
  assert.equal(calls, 302);
});

test('late LX responses cannot repopulate an invalidated or cancelled mapping', async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController();
    const late = Promise.withResolvers();
    let calls = 0;
    const catalog = new LxCatalog(async () => { calls++; return late.promise; });
    const result = catalog.find('kw', song, controller.signal);
    if (abort) controller.abort();
    else catalog.invalidate('kw', song);
    late.resolve(kuwo(kw));
    assert.equal(await result, undefined);
    assert.ok(await catalog.find('kw', song, signal));
    assert.equal(calls, 2);
  }
});

test('a rejected QQ search cools down immediately for five minutes without disabling Kuwo', async () => {
  let calls = 0, now = 0;
  const catalog = new LxCatalog(async url => {
    calls++;
    if (isKuwoRequest(url)) return kuwo(kw);
    return now === 0 ? { status: 200, data: { code: 0, search: { code: 2001 } } } : qq(tx);
  }, () => now);
  for (let i = 1; i <= 4; i++) assert.equal(await catalog.find('tx', song, signal), undefined);
  assert.equal(calls, 1);
  assert.ok(await catalog.find('kw', song, signal));
  now += 299_999;
  assert.equal(await catalog.find('tx', song, signal), undefined);
  assert.equal(calls, 2);
  now++;
  assert.ok(await catalog.find('tx', song, signal));
  assert.equal(calls, 3);
});
