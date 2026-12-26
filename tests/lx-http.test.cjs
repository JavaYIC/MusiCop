const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const transport = require('../.test-build/main/public-https.js');
const { anonymousUrl, lxQuery, lxRequest, withLxParams } = require('../.test-build/main/lx-http.js');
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

test('LX merges simple GET parameters, replacing stale values and keeping repeated entries', () => {
  const input = 'https://example.org/song?q=old&q=older&n=1&lang=zh';
  assert.equal(withLxParams(input), input);
  const output = withLxParams(input, { q: '日 & 月', n: 0, t: [false, 'a+b'], skip: null });
  assert.deepEqual([...new URL(output).searchParams], [
    ['q', '日 & 月'], ['n', '0'], ['lang', 'zh'], ['t', 'false'], ['t', 'a+b'],
  ]);
  assert.equal(lxQuery(withLxParams('https://search.kuwo.cn/r.s', {
    ft: 'music', all: 'Track', pn: 0, client: 'old',
  })).href, searchCatalog('Track').href);
});

test('LX rejects identity fields before and after merging, even when repeated or encoded', () => {
  const input = 'https://example.org/';
  for (const query of ['?user=0&user=1', '?%55ser%5Fid=1', '?%2575ser=1', '?user%5B%5D=1', '?auth=1']) {
    assert.equal(withLxParams(input + query, { user: 0, auth: 0 }), undefined);
  }
  for (const options of [
    { user: [0, 123] }, { 'User-ID': 1 }, { '%75ser': 1 }, { 'param[account]': 1 },
    { 'access_token': 1 }, { 'Cookie': 1 }, { 'session.Id': 1 },
  ]) assert.equal(withLxParams(input, options), undefined);
});

test('LX ignores missing params but rejects non-plain, overlong or unsafe GET input', () => {
  const input = 'https://example.org/';
  assert.equal(withLxParams(input, null), input);
  for (const params of [
    1, true, 'q=text', [], new Date(), new URL(input), { q: { name: 'no' } }, { q: [1, []] },
    { q: NaN }, { q: Infinity }, { q: 1n }, { q: Symbol() }, { q: 'a\nb' }, { q: '月'.repeat(500) },
    { q: Array(65).fill(1) }, { get q() { throw Error('invalid getter'); } },
  ]) assert.equal(withLxParams(input, params), undefined);
});

function fixture(statusCode, headers, ...chunks) {
  return Object.assign(Readable.from(chunks.map(v => Buffer.from(v))), { statusCode, headers });
}

test('LX keeps bounded error bodies and non-sensitive headers without following redirects', async t => {
  const signal = new AbortController().signal;
  const open = t.mock.method(transport, 'openPublicHttps', async () => fixture(302, {
    'content-type': 'text/plain', 'set-cookie': ['private'], location: 'https://elsewhere.example.org',
  }, 'moved'));
  assert.deepEqual(await lxRequest('https://redirect.example.org/', signal), {
    statusCode: 302, body: 'moved', headers: { 'content-type': 'text/plain' },
  });
  assert.equal(open.mock.callCount(), 1);
  open.mock.mockImplementation(async () => fixture(429, {
    'content-type': 'application/json', 'retry-after': '60', 'x-extra': 'ignored',
  }, '{"message":', '"slow down"}'));
  const origin = 'https://busy.example.org/';
  assert.deepEqual(await lxRequest(origin, signal), {
    statusCode: 429, body: '{"message":"slow down"}', headers: { 'content-type': 'application/json', 'retry-after': '60' },
  });
  assert.equal(await lxRequest(origin, signal), undefined);
  assert.equal(open.mock.callCount(), 2);
});

test('LX applies the same content limits to successful and failed requests', async t => {
  const signal = new AbortController().signal;
  const open = t.mock.method(transport, 'openPublicHttps', () => assert.fail('Unexpected network'));
  for (const [index, reply] of [
    fixture(200, { 'content-length': '262145' }, 'too long'),
    fixture(400, {}, Buffer.alloc(256 * 1024), 'x'),
    fixture(403, { 'content-type': 'audio/mpeg' }, 'not text'),
  ].entries()) {
    open.mock.mockImplementationOnce(async () => reply);
    assert.equal(await lxRequest('https://size' + index + '.example.org/', signal), undefined);
    assert.equal(reply.destroyed, true);
  }
  assert.equal(open.mock.callCount(), 3);
});
