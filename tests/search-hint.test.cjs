const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { NeteaseProvider } = require('../.test-build/main/netease.js');

async function getHint(data) {
  const client = {
    async search_default(params) {
      assert.deepEqual(params, { randomCNIP: false });
      return { status: 200, body: { code: 200, data } };
    },
  };
  return new NeteaseProvider(path.join(tmpdir(), randomUUID(), 'unused'), () => client).searchHint();
}

test('search recommendation keeps the display label separate from the actual search', async () => {
  assert.deepEqual(await getHint({ realkeyword: '  光  ', showKeyword: ' 光\n现场 ', other: 'ignore' }),
    { display: '光 现场', query: '光' });
  assert.deepEqual(await getHint({ realkeyword: 'Song', showKeyword: 'x'.repeat(101) }),
    { display: 'Song', query: 'Song' });
});

test('invalid recommendations cannot submit empty or oversized queries', async () => {
  for (const realkeyword of [' ', 'x'.repeat(101), null, 123, {}]) {
    assert.equal(await getHint({ realkeyword, showKeyword: 'not a query' }), undefined);
  }
});
