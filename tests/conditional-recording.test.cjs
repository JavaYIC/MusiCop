const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { mp3Candidate, confirmMp3Row, rankedRecordings } = require('../.test-build/shared/recording.js');
const { BackupSources } = require('../.test-build/shared/backup-sources.js');
const { NeteaseProvider, catalogMp3Bytes } = require('../.test-build/main/netease.js');

const song = { id: '11', source: 'netease', artist: 'Band', title: 'Song', album: '4', durationMs: 200600 };
const row = { song: song.title, singer: song.artist, album: '4 (Explicit)', rid: 'MUSIC_34', time: '200' };
const detail = { ...row, id: 34, url: 'https://kw-er.kuwo.cn/song.mp3' };

test('album-only advisory and filtered single are conditional candidates, never ordinary advisory matches', () => {
  assert.deepEqual(rankedRecordings(song, [row]), []);
  const match = mp3Candidate(song, [row]);
  assert.ok(match);
  assert.equal(confirmMp3Row(song, detail, match), true);
  assert.equal(confirmMp3Row(song, { ...detail, album: '4' }, match), false);
  assert.equal(mp3Candidate(song, [row, { ...row, rid: 'MUSIC_35' }]), undefined);
  for (const change of [
    { explicit: true }, { EXPLICIT: '1' }, { explicit: false, EXPLICIT: 1 }, { album: '4 (Clean)' },
    { song: 'Song (Explicit)' }, { song: 'Song (Live)' }, { singer: 'Other' }, { time: '30' },
    { album: '5 (Explicit)' }, { album: '4 (Live) (Explicit)' }, { preview: true }, { freeTrialInfo: {} },
  ]) {
    assert.equal(mp3Candidate(song, [{ ...row, ...change }]), undefined);
    assert.equal(confirmMp3Row(song, { ...detail, ...change }, match), false);
  }
  assert.equal(confirmMp3Row(song, { ...detail, id: 35 }, match), false);
  const single = { ...song, album: song.title }, other = { ...row, album: 'Different' };
  assert.ok(mp3Candidate(single, [other]));
  assert.equal(mp3Candidate(single, [other, { ...other, rid: 'MUSIC_36' }]), undefined);
  assert.equal(mp3Candidate({ ...song, isrc: 'CNABC2700001' }, [{ ...row, isrc: 'CNABC2700002' }]), undefined);
});

test('a verified desktop stream is mandatory for conditional hits and no rank is persisted', async () => {
  let calls = 0, writes = 0;
  const create = verifyMp3 => new BackupSources({
    parallelCatalog: true, verifyMp3, fish: async () => undefined,
    cache: { read: async () => undefined, write: async () => { writes++; } },
    inspect: async () => { throw new Error('ordinary check cannot authorize it'); },
    request: async url => {
      if (url.hostname !== 'oiapi.net') return { status: 200, data: {} };
      const data = url.searchParams.get('msg') === song.title ? [{}] : url.searchParams.has('n') ? detail : [row];
      return { status: 200, data: { code: 1, data } };
    },
  });
  for (const check of [undefined, async () => 'ok', async () => 'invalid-media', async () => 'cancelled']) {
    assert.equal(await create(check).resolve(song), undefined);
  }
  const prepared = new URL('app://player/stream/' + randomUUID());
  const chain = create(async (url, signal, input) => {
    calls++;
    assert.equal(url.href, detail.url);
    assert.equal(input, song);
    assert.equal(signal.aborted, false);
    return prepared;
  });
  for (let i = 0; i < 2; i++) assert.equal((await chain.resolve(song)).url, prepared.href);
  assert.equal(calls, 2);
  assert.equal(writes, 0);
});

test('the independent MP3 byte count survives trusted metadata copies only', async () => {
  const api = new NeteaseProvider(join(tmpdir(), randomUUID(), 'missing'), () => ({
    async song_detail({ ids }) {
      const high = { br: ids === '11' ? 320000 : 128000, size: 8026950 };
      return { status: 200, body: { code: 200, songs: [{ id: +ids, name: 'Song', ar: [{ name: 'Band' }],
        al: { name: '4' }, dt: 200600, h: high }] } };
    },
  }));
  assert.equal(catalogMp3Bytes(await api.song('11')), 8026950);
  const cached = await api.song('11');
  assert.equal(catalogMp3Bytes({ ...cached }), 8026950);
  assert.equal(catalogMp3Bytes(structuredClone(cached)), undefined);
  assert.equal(catalogMp3Bytes(JSON.parse(JSON.stringify(cached))), undefined);
  assert.equal(catalogMp3Bytes(await api.song('12')), undefined);
});
