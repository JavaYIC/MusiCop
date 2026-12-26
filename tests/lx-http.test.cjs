const { test } = require('node:test');
const assert = require('node:assert/strict');
const { anonymousUrl, lxQuery } = require('../.test-build/main/lx-http.js');
const { searchCatalog } = require('../.test-build/shared/kuwo-direct.js');

test('LX accepts only public HTTPS syntax and rejects account-bearing requests', () => {
  for (const url of [
    'file:///app/player', 'http://example.org/music', 'https://127.0.0.1/', 'https://a.internal/',
    'https://name@example.org/', 'https://example.org:444/', 'https://example.org/?User_ID=12',
    'https://example.org/?auth=private', 'https://example.org/?session-id=x',
  ]) assert.equal(anonymousUrl(url), undefined);
  assert.equal(anonymousUrl('https://example.org/music?id=12').hostname, 'example.org');
});

test('LX maps only anonymous first-page catalog queries onto the built-in route', () => {
  const url = 'https://search.kuwo.cn/r.s?ft=music&all=Example&client=foo';
  assert.equal(lxQuery(url).href, searchCatalog('Example').href);
  for (const invalid of ['&pn=1', '&uid=1', '&user=guest']) assert.equal(lxQuery(url + invalid), undefined);
  assert.equal(lxQuery(url.replace('music', 'artist')), undefined);
  assert.equal(lxQuery(url.replace('search.', 'different.')).hostname, 'different.kuwo.cn');
});
