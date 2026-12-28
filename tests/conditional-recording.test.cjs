const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { audioCandidate, confirmAudioRow, rankedRecordings } = require('../.test-build/shared/recording.js');
const { BackupSources } = require('../.test-build/shared/backup-sources.js');
const { NeteaseProvider, catalogMp3Bytes } = require('../.test-build/main/netease.js');

const song = { id: '11', source: 'netease', artist: 'Band', title: 'Song', album: '4', durationMs: 200600 };
const row = { song: song.title, singer: song.artist, album: '4 (Explicit)', rid: 'MUSIC_34', time: '200' };
const detail = { ...row, id: 34, url: 'https://kw-er.kuwo.cn/song.mp3' };

test('bilingual labels only reach independent audio verification with full original title and album', () => {
  const target = { ...song, title: '비밀', album: 'Album', artist: '歌手' };
  const hit = { ...row, song: '비밀 (Secret)', album: 'Album', singer: '歌手 (Artist)' };
  assert.deepEqual(rankedRecordings(target, [hit]), []);
  const candidate = audioCandidate(target, [hit]);
  assert.ok(candidate);
  assert.equal(confirmAudioRow(target, { ...hit, id: 34 }, candidate), true);
  assert.equal(confirmAudioRow(target, { ...hit, song: '비밀 (Another)' }, candidate), false);
  for (const change of [{ song: '비밀 (Remix)' }, { song: '비밀 (Sped Up)' }, { song: '비밀 (Piano)' },
    { song: '비밀 (English)' }, { song: '비밀 (Secret 2)' }, { song: '비밀 (Cover)' },
    { singer: '另一人' }, { album: 'Another' }, { time: 203 }, { preview: true }]) {
    assert.equal(audioCandidate(target, [{ ...hit, ...change }]), undefined);
  }
  const jp = { ...target, title: 'どうしよっかな (Where Do We Go)' };
  assert.ok(audioCandidate(jp, [{ ...hit, song: 'どうしよっかな' }]));
  assert.ok(audioCandidate(jp, [{ ...hit, song: jp.title + '-《物語》TV动画片头曲2' }]));
  assert.equal(audioCandidate(jp, [{ ...hit, song: jp.title + '-《物語》TV动画片头曲2 (Live)' }]), undefined);
});

test('album-only advisory and filtered single are conditional candidates, never ordinary advisory matches', () => {
  assert.deepEqual(rankedRecordings(song, [row]), []);
  const match = audioCandidate(song, [row]);
  assert.ok(match);
  assert.equal(confirmAudioRow(song, detail, match), true);
  assert.equal(confirmAudioRow(song, { ...detail, album: '4' }, match), false);
  assert.equal(audioCandidate(song, [row, { ...row, rid: 'MUSIC_35' }]), undefined);
  for (const change of [
    { explicit: true }, { EXPLICIT: '1' }, { explicit: false, EXPLICIT: 1 }, { album: '4 (Clean)' },
    { song: 'Song (Explicit)' }, { song: 'Song (Live)' }, { singer: 'Other' }, { time: '30' },
    { album: '5 (Explicit)' }, { album: '4 (Live) (Explicit)' }, { preview: true }, { freeTrialInfo: {} },
  ]) {
    assert.equal(audioCandidate(song, [{ ...row, ...change }]), undefined);
    assert.equal(confirmAudioRow(song, { ...detail, ...change }, match), false);
  }
  assert.equal(confirmAudioRow(song, { ...detail, id: 35 }, match), false);
  const single = { ...song, album: song.title }, other = { ...row, album: 'Different' };
  assert.ok(audioCandidate(single, [other]));
  assert.equal(audioCandidate(single, [other, { ...other, rid: 'MUSIC_36' }]), undefined);
  assert.equal(audioCandidate({ ...song, isrc: 'CNABC2700001' }, [{ ...row, isrc: 'CNABC2700002' }]), undefined);
});

test('localized names and complete artist credits require the same detail credit and independent audio proof', () => {
  for (const [target, labels] of [
    [{ ...song, album: 'First' }, { album: 'Collection' }],
    [{ ...song, album: 'Song' }, { song: 'Song-《剧名》日剧主题曲', album: 'アルバム' }],
    [song, { song: '노래 제목 (Song)' }],
    [song, { song: 'Song-《剧名》TV动画第1集-第12集、第22集片尾曲' }],
    [{ ...song, artist: '歌手甲' }, { singer: '歌手甲 (Artist)' }],
    [{ ...song, artist: '甲 / 乙 / 丙' }, { singer: '甲&丙&乙' }],
  ]) {
    const entry = { ...row, album: target.album, ...labels };
    const candidate = audioCandidate(target, [entry]);
    assert.ok(candidate, JSON.stringify(labels));
    assert.equal(confirmAudioRow(target, { ...entry, id: 34 }, candidate), true);
    for (const change of [{ id: 35 }, { singer: 'Unknown' }, { time: '202' }, { preview: true },
      { explicit: true }, { album: 'Live' }, { song: 'Song (Remix)' }, { album: 'Another Collection' }]) {
      assert.equal(confirmAudioRow(target, { ...entry, ...change }, candidate), false);
    }
    assert.equal(audioCandidate(target, [entry, { ...entry, rid: 'MUSIC_99' }]), undefined);
  }
  const group = { ...song, artist: '甲 / 乙 / 丙' };
  for (const singer of ['甲', '甲&乙&乙', '乙&甲', '甲&乙&丙&丁']) {
    assert.equal(audioCandidate(group, [{ ...row, singer }]), undefined);
  }
  for (const name of ['노래 (Song) (Live)', '노래 (Songs)', 'Song-《曲名》电影翻唱片尾曲', 'Song (Explicit)']) {
    assert.equal(audioCandidate(song, [{ ...row, song: name }]), undefined);
  }
});

test('numbered soundtrack ranges and bilingual guests need exact credits and independent proof', () => {
  const target = { ...song, artist: 'Artist / 歌手', title: 'Song (feat. Guest)' };
  const hit = { ...row, singer: 'Artist&Guest', album: target.album };
  assert.deepEqual(rankedRecordings(target, [hit]), []);
  assert.ok(audioCandidate(target, [hit]));
  for (const change of [{ singer: 'Artist&Guest&Another' }, { singer: 'Artist&Another' },
    { singer: 'Other&Guest' }, { singer: 'Guest' }, { album: 'Other' }, { song: 'Song (Live)' }]) {
    assert.equal(audioCandidate(target, [{ ...hit, ...change }]), undefined);
  }
  assert.equal(audioCandidate({ ...target, title: 'Song' }, [hit]), undefined);
  assert.equal(audioCandidate({ ...target, artist: 'Artist / Another' }, [hit]), undefined);
  const show = { ...row, album: song.album, song: 'Song-《动画》TV动画第274-297集片头曲' };
  assert.ok(audioCandidate(song, [show]));
  assert.equal(audioCandidate(song, [{ ...show, song: show.song + ' (现场)' }]), undefined);
});

test('a single may reorder all credited performers or repeat one guest, never drop or invent a performer', () => {
  const target = { ...song, album: 'Song', artist: 'Band / Guest' };
  for (const labels of [
    { singer: 'Guest&Band', album: 'Collection' },
    { singer: 'Band&Guest', album: 'Song (feat. Guest)', song: 'Song(feat. Guest)' },
    { singer: 'Band&Guest', album: 'Song', song: 'Song feat. Guest' },
  ]) {
    const hit = { ...row, ...labels };
    const match = audioCandidate(target, [hit]);
    assert.ok(match);
    assert.equal(confirmAudioRow(target, { ...hit, id: 34 }, match), true);
    assert.equal(confirmAudioRow(target, { ...hit, song: 'Song (feat. Other)' }, match), false);
    assert.equal(audioCandidate(target, [hit, { ...hit, rid: 'MUSIC_48' }]), undefined);
  }
  const duo = { ...row, album: 'Song', singer: 'Band&Guest' };
  for (const change of [{ singer: 'Band' }, { singer: 'Guest&Band&Other' },
    { song: 'Song(feat. Band)' }, { song: 'Song (feat. Guest Remix)' }, { song: 'Song (feat. Guest & Other)' },
    { song: 'Song (feat. Guest)', preview: true }, { singer: 'Guest&Band', album: 'Song (Live)' }]) {
    assert.equal(audioCandidate(target, [{ ...duo, ...change }]), undefined);
  }
  const other = { ...target, album: 'Collection' };
  assert.equal(audioCandidate(other, [{ ...duo, singer: 'Guest&Band', album: 'Another' }]), undefined);
  const alias = { ...row, album: song.album, singer: 'Band (밴드)' };
  assert.ok(audioCandidate(song, [alias]));
  assert.equal(audioCandidate(song, [{ ...alias, album: 'Another' }]), undefined);
  assert.equal(audioCandidate(song, [{ ...alias, singer: 'Another (밴드)' }]), undefined);
});

test('a verified desktop stream is mandatory for conditional hits and no rank is persisted', async () => {
  let calls = 0, writes = 0;
  const create = verifyAudio => new BackupSources({
    parallelCatalog: true, verifyAudio, fish: async () => undefined,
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

test('only the official artist ID and exact public translation can authorize a conditional credit', async () => {
  for (const mode of ['ok', 'untrusted', 'wrong-id', 'other', 'bad-detail', 'preview', 'ambiguous', 'invalid-media', 'abort']) {
    const calls = [], stop = new AbortController();
    const api = new NeteaseProvider(join(tmpdir(), randomUUID(), 'missing'), () => ({
      async song_detail() {
        return { status: 200, body: { code: 200, songs: [{ id: 11, name: 'Song', ar: [{ id: 22, name: 'Band' }],
          al: { name: '4' }, dt: 200600 }] } };
      },
      async artists(params) {
        calls.push(params);
        if (mode === 'abort') stop.abort();
        return { status: 200, body: { code: 200, artist: { id: mode === 'wrong-id' ? 23 : 22,
          name: 'Band', trans: mode === 'other' ? '가수' : '밴드' } } };
      },
    }));
    const hit = { ...row, singer: '밴드', album: '4', preview: mode === 'preview' };
    let checks = 0;
    const chain = new BackupSources({
      parallelFirst: true, parallelCatalog: true, fish: async () => undefined,
      confirmCredit: (track, names, signal) => api.confirmCredit(track, names, signal),
      inspect: async () => { throw Error('not an ordinary hit'); },
      verifyAudio: async () => { checks++; return mode === 'invalid-media' ? 'invalid-media' : new URL('app://player/ok'); },
      async request(url) {
        if (url.hostname !== 'oiapi.net') return { status: 200, data: {} };
        const list = mode === 'ambiguous' ? [hit, { ...hit, rid: 'MUSIC_56' }] : [hit];
        return { status: 200, data: { code: 1, data: url.searchParams.has('n') ?
          { ...detail, ...hit, singer: mode === 'bad-detail' ? '가수' : hit.singer } : list } };
      },
    });
    const track = await api.song('11');
    const result = await chain.resolve(mode === 'untrusted' ? structuredClone(track) : track, [], stop.signal);
    assert.equal(result?.url, mode === 'ok' ? 'app://player/ok' : undefined, mode);
    assert.equal(checks, ['ok', 'invalid-media'].includes(mode) ? 1 : 0);
    assert.deepEqual(calls, ['untrusted', 'ambiguous', 'preview'].includes(mode) ? [] : [{ randomCNIP: false, id: '22' }]);
  }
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
