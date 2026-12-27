const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BackupSources } = require('../.test-build/shared/backup-sources.js');

const song = { source: 'netease', id: '123', title: 'Track', artist: 'Artist', album: 'Album', durationMs: 180000 };
const denied = { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: 'unavailable' };
function emptyCatalog(url) {
  if (url.hostname === 'oiapi.net') return { status: 200, data: { code: 1, data: { items: [] } } };
  if (url.hostname === 'search.kuwo.cn') return { status: 200, data: { abslist: [] } };
  throw new Error('Unexpected provider');
}

test('concurrent selections with equivalent song objects share the lookup and its diagnostics', async () => {
  let requests = 0;
  const chain = new BackupSources({
    async request(url) {
      if (url.hostname !== 'music-api.gdstudio.xyz') return emptyCatalog(url);
      requests++;
      return { status: 200, data: {} };
    },
    async fish() { requests++; },
    async inspect() { return 'ok'; },
  });
  const [first, second] = await Promise.all([chain.start(song, denied), chain.start({ ...song }, denied)]);
  assert.equal(requests, 2);
  assert.deepEqual(first.diagnostics, [
    { source: 'gd', issue: 'no-audio' }, { source: 'fish', issue: 'no-audio' },
    { source: 'kuwo', issue: 'no-match' }, { source: 'kuwoDirect', issue: 'no-match' },
  ]);
  assert.deepEqual(second, first);
});

test('backup retry retains specific misses and records a failed winner only once', async () => {
  const chain = new BackupSources({
    lx: {
      available: () => true,
      async resolve(_, signal, report) { report('identity'); report('identity'); },
    },
    async request(url) {
      if (url.hostname === 'music-api.gdstudio.xyz') {
        return { status: 200, data: { url: 'https://m701.music.126.net/song.mp3', br: 128, size: 2880000 } };
      }
      return emptyCatalog(url);
    },
    async fish() { return new URL('https://media.example.org/fish.mp3'); },
    async inspect(url) { return url.hostname === 'm701.music.126.net' ? 'short-media' : 'ok'; },
  });
  const winner = await chain.start(song, denied);
  assert.equal(winner.media.backupSource, 'fish');
  assert.equal(winner.diagnostics, undefined);
  const failure = await chain.retry(song.id, winner.media.backupAttempts);
  assert.deepEqual(failure, { ...denied, diagnostics: [
    { source: 'lx', issue: 'identity' }, { source: 'gd', issue: 'short-media' },
    { source: 'fish', issue: 'invalid-media' }, { source: 'kuwo', issue: 'no-match' },
    { source: 'kuwoDirect', issue: 'no-match' },
  ] });
});

test('a blocked or rate-limited provider reports cooldown on a new song without another request', async () => {
  let requests = 0;
  const chain = new BackupSources({
    async request(url) {
      if (url.hostname !== 'music-api.gdstudio.xyz') return emptyCatalog(url);
      requests++;
      return { status: 403, data: {} };
    },
    async fish() { requests++; throw Object.assign(new Error('private'), { status: 429 }); },
    async inspect() { return 'ok'; },
  }, () => 0);
  const first = await chain.start(song, denied);
  const second = await chain.start({ ...song, id: '124' }, denied);
  assert.deepEqual(first.diagnostics.slice(0, 2), [
    { source: 'gd', issue: 'blocked' }, { source: 'fish', issue: 'rate-limit' },
  ]);
  assert.deepEqual(second.diagnostics.slice(0, 2), [
    { source: 'gd', issue: 'cooldown' }, { source: 'fish', issue: 'cooldown' },
  ]);
  assert.equal(requests, 2);
});

test('a matching OIAPI row with a preview marker cannot win, even with an audio URL', async () => {
  const { KuwoProvider } = require('../.test-build/shared/kuwo.js');
  const row = { rid:'MUSIC_42', song:'Track', singer:'Artist', album:'Album', time:180 };
  for (const flag of ['preview', 'freeTrialInfo']) {
    const issues = [];
    const provider = new KuwoProvider(async url => ({
      status:200, data:{code:1, data: url.searchParams.has('n')
        ? { ...row, [flag]:true, url:'https://kw-er.kuwo.cn/track.mp3' } : {items:[row]} },
    }));
    assert.equal(await provider.resolve(song, undefined, issue => issues.push(issue)), undefined);
    assert.deepEqual(issues, ['short-media']);
  }
});
