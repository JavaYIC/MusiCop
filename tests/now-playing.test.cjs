const { test } = require('node:test');
const assert = require('node:assert/strict');
const { alternateTitle, publicComments, lyricCredits, projectLinks, stageLink } = require('../.test-build/shared/now-playing.js');
const { NeteaseProvider } = require('../.test-build/main/netease.js');
const { MobileNetease } = require('../.test-build/mobile/netease.js');
const { normalizeLibrary } = require('../.test-build/shared/ui-state.js');

test('alternate titles survive local storage but never replace the lookup title', () => {
  const row = { name: 'Blue', tns: ['蓝色', 'Blue'], alia: ['蓝色', '现场版'], alias: [null, 42] };
  assert.deepEqual(alternateTitle(row), { alias: '蓝色 / 现场版' });
  const song = { id: '4', title: row.name, source: 'netease', ...alternateTitle(row) };
  const stored = normalizeLibrary({ recent: [{ song, addedAt: 1 }] }).recent[0].song;
  assert.equal(stored.alias, song.alias);
  assert.equal(stored.title, 'Blue');
  assert.deepEqual(alternateTitle({}), {});
});

test('credits combine roles by artist and keep only public display fields', () => {
  const person = { artistName: 'A', artistId: '8' };
  const data = {
    roles: ['编曲', '作词', '作词'].map(roleName => ({ roleName, artistMetaList: [person] })),
    lyricUser: { nickname: 'B', id: '3' }, transUser: { nickname: 'B' },
  };
  assert.deepEqual(lyricCredits(data), { credits: [
    { name: 'A', role: '编曲 / 作词' }, { name: 'B', role: '歌词 / 翻译' },
  ] });
  assert.deepEqual(lyricCredits({ roles: [null, 42] }), {});
});

const comment = { user: { nickname: 'A', id: 1 }, content: '听见了', likedCount: 3, extra: 'ignored' };
test('one bounded public comment list across desktop and mobile, no requests for invalid IDs', async () => {
  const data = { code: 200, hotComments: [comment], comments: [comment, null] };
  const requests = [];
  const client = { async comment_music(params) { requests.push(params); return { status: 200, body: data }; } };
  const desktop = new NeteaseProvider('unused.bin', () => client);
  const mobile = new MobileNetease({ async request(params) { requests.push(params); return { status: 200, data }; } }, false);
  for (const provider of [desktop, mobile]) {
    await assert.rejects(provider.songComments('3/../4'));
    assert.deepEqual(await provider.songComments('123'), [{ author: 'A', body: '听见了', likes: 3 }]);
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(Object.keys(requests[0]).sort(), ['id', 'limit', 'offset', 'randomCNIP']);
  assert.equal(requests[1].authenticated, false);
  assert.equal(new URL(requests[1].url).pathname, '/api/v1/resource/comments/R_SO_4_123');
  const many = publicComments({ comments: Array.from({ length: 60 }, (_, i) => ({ content: i + 'a'.repeat(1200) })) });
  assert.equal(many.length, 20);
  assert.equal(many[0].body.length, 1000);
});

test('only named project pages and public HTTPS cover images can leave the app', () => {
  for (const k of Object.keys(projectLinks)) assert.equal(stageLink(k, 'ignored'), projectLinks[k]);
  for (const kind of ['constructor', '__proto__', 'other', ['project'], undefined]) assert.equal(stageLink(kind), undefined);
  const image = 'https://p2.music.126.net/ab-c_d/1234.jpg';
  assert.equal(stageLink('cover', image + '?param=200y200#x'), image);
  for (const url of ['file:///c:/image.jpg', image.replace('https:', 'http:'), image.replace('.net/', '.net.example/'),
    image.replace('.net/', '.net:123/'), image.replace('p2.', 'user@p2.'), image.replace('.jpg', '.exe'), image + '%0A']) {
    assert.equal(stageLink('cover', url), undefined);
  }
});
