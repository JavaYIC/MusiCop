const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  artistQuery, normalizeIsrc, rankedRecordings, recordingId, verifyRecording,
} = require('../.test-build/shared/kuwo-catalog.js');
const { LxCatalog } = require('../.test-build/main/lx-catalog.js');

const song = { source: 'netease', id: '11', title: 'North', artist: 'Singer', album: 'North', durationMs: 200600 };
const item = { rid: 'MUSIC_19', song: 'North', singer: 'Singer', album: 'North', time: '200' };
const album = { ...item, rid: 'MUSIC_20', album: 'Collection A' };
const code = 'GB-A1Z-23-00051';

test('alternate catalogue search uses the lead credit only and stays within the provider query limits', () => {
  assert.equal(artistQuery({ ...song, artist: 'First / Second' }), 'North First');
  assert.equal(artistQuery({ ...song, artist: '  ' }), undefined);
  assert.equal(artistQuery({ ...song, artist: 'First\nSecond' }), undefined);
  assert.equal(artistQuery({ ...song, title: 'N'.repeat(200) }), undefined);
});
const other = 'GB-A1Z-23-00052';

test('ISRC syntax normalizes compact and display forms but not malformed identifiers', () => {
  for (const value of [code, 'gba1z2300051', 'ISRC GB-A1Z-23-00051', ' isrc gba1z2300051 ']) {
    assert.equal(normalizeIsrc(value), 'GBA1Z2300051');
  }
  for (const value of ['X1-A1Z-23-00051', 'GB-A1-23-00051', 'GB-A1Z-23-0005', 'GB-A1Z-2X-00051',
    'GB-A1Z-23-0005C', 'GB/A1Z/23/00051', 'GBA1Z2300051x', '', undefined, null, 123456]) {
    assert.equal(normalizeIsrc(value), undefined);
  }
});

test('matching identifiers rank first without bypassing title, version, explicitness or timing', () => {
  const target = { ...song, album: 'Another release', isrc: code };
  const same = { ...album, ISRC: 'gba1z2300051' };
  const exact = { ...item, album: target.album };
  const candidates = rankedRecordings(target, [null, exact, same, { ...exact, isrc: other }]);
  assert.deepEqual(candidates.map(r => [r.index, r.basis]), [[2, 'isrc'], [1, 'album']]);
  assert.equal(recordingId(target, { ...exact, isrc: other }), undefined);
  for (const change of [
    { time: 203 }, { singer: 'Guest' }, { song: 'North (Live)' }, { song: 'North - Live 电影主题曲' },
    { album: 'Another release (Explicit)' }, { album: 'Live' }, { explicit: true }, { rid: 'bad' },
    { album: 'Remastered Edition' }, { ISRC: 'malformed' },
  ]) assert.deepEqual(rankedRecordings(target, [{ ...same, ...change }]), []);
});

test('a unique single to album match works both ways but cannot override a precise match', () => {
  assert.equal(recordingId(song, album), undefined);
  assert.deepEqual(rankedRecordings(song, [album, item]).map(r => r.index), [1]);
  assert.deepEqual(rankedRecordings(song, [null, album, album]).map(r => [r.index, r.basis]), [[1, 'single']]);
  assert.equal(rankedRecordings({ ...song, album: album.album }, [item])[0].basis, 'single');
  assert.deepEqual(rankedRecordings(song, [album, { ...album, rid: 'MUSIC_21' }]), []);
  assert.deepEqual(rankedRecordings({ ...song, album: 'Another' }, [item, album]), []);
  for (const change of [
    { time: 199 }, { singer: 'Sínger' }, { song: 'North (Cover)' }, { album: 'North - Remix' },
    { album: 'North (Explicit)' }, { album: '现场专辑' }, { album: '' }, { time: '200.0' },
  ]) assert.deepEqual(rankedRecordings(song, [{ ...album, ...change }]), []);
});

test('detail responses must prove the selected recording again, including identifier conflicts', () => {
  const [match] = rankedRecordings(song, [{ ...album, isrc: code }]);
  assert.equal(verifyRecording(song, { ...album, id: 20 }, match), true);
  for (const change of [{ isrc: other }, { rid: 'MUSIC_30' }, { id: 30 }, { album: 'Another' },
    { time: 11 }, { singer: 'Guest' }, { song: 'North (Remix)' }]) {
    assert.equal(verifyRecording(song, { ...album, ...change }, match), false);
  }
});

test('a named screen credit can identify a unique single in either direction', () => {
  for (const [target, row] of [
    [
      { ...song, title: '舍得', artist: '王唯旖', album: '哈NI，非WO陌属', durationMs: 262339 },
      { ...item, song: '舍得-《双世宠妃》网剧片尾曲', singer: '王唯旖', album: '舍得', time: '262' },
    ],
    [
      { ...song, title: '天赋', artist: '唐嫣 / 罗晋', album: '天赋', durationMs: 277524 },
      { ...item, song: '天赋-《锦绣未央》电视剧片尾曲', singer: '唐嫣&罗晋', album: '锦绣未央 电视剧原声带', time: 277 },
    ],
  ]) {
    const [match] = rankedRecordings(target, [row]);
    assert.equal(match.basis, 'single');
    assert.equal(recordingId(target, row), undefined);
    assert.ok(verifyRecording(target, { ...row, id: 19 }, match));
    assert.deepEqual(rankedRecordings(target, [row, { ...row, rid: 'MUSIC_21' }]), []);
    assert.deepEqual(rankedRecordings({ ...target, isrc: code }, [{ ...row, isrc: other }]), []);
    for (const patch of [
      { time: Number(row.time) - 1 }, { singer: '其他歌手' }, { explicit: true },
      { song: target.title + '-电视剧片尾曲' }, { song: target.title + '-《剧名》片尾曲' },
      { song: target.title + '-《剧名》电视剧翻唱片尾曲' }, { song: target.title + '-《现场》电影主题曲' },
      { song: target.title + '-《剧名》电视剧片尾曲 (Live)' }, { album: '演唱会' },
    ]) {
      assert.deepEqual(rankedRecordings(target, [{ ...row, ...patch }]), []);
      assert.equal(verifyRecording(target, { ...row, ...patch }, match), false);
    }
  }
});

test('artist-prefixed album labels must retain the complete edition and exact artist', () => {
  const target = { ...song, title: '遗失的心跳', artist: '萧亚轩', album: '我爱我 (心跳100影音庆功版)', durationMs: 216960 };
  const row = { ...item, song: target.title, singer: target.artist, album: '萧亚轩 (我爱我) 心跳100 (影音庆功版)', time: '216' };
  const [match] = rankedRecordings(target, [row]);
  assert.equal(match.basis, 'album');
  assert.ok(verifyRecording(target, { ...row, id: 19 }, match));
  assert.equal(recordingId({ ...target, isrc: code }, { ...row, isrc: other }), undefined);
  for (const patch of [
    { album: '我爱我 心跳100 (影音庆功版)' }, { album: '萧亚轩 (我爱我) 心跳100' },
    { album: '萧亚轩 (我爱我) 心跳101 (影音庆功版)' }, { album: '萧亚轩 (我爱我) 心跳100 (影音庆功版) Live' },
    { album: '萧亚轩 (我爱我) 心跳100 (影音庆功版' }, { album: '萧亚轩与嘉宾 (我爱我) 心跳100 (影音庆功版)' },
    { time: 218 }, { singer: '其他歌手' }, { song: target.title + '-《剧名》电视剧片尾曲' },
  ]) {
    assert.equal(recordingId(target, { ...row, ...patch }), undefined);
    assert.equal(verifyRecording(target, { ...row, ...patch }, match), false);
  }
});

test('a product theme with a separate language reference needs an exact album and original artist', () => {
  const target = { ...song, title: 'Always Online', artist: '林俊杰', album: 'JJ陆', durationMs: 225013 };
  const row = { ...item, song: 'Always Online-联想idea Pad S9/S10笔记本主题曲|《Cries In A Distance》国语版',
    singer: target.artist, album: target.album, time: '225' };
  const [match] = rankedRecordings(target, [row]);
  assert.equal(match.basis, 'album');
  assert.ok(verifyRecording(target, { ...row, id: 19 }, match));
  assert.equal(recordingId({ ...target, isrc: code }, { ...row, isrc: other }), undefined);
  for (const patch of [
    { time: 224 }, { album: target.title }, { singer: '其他歌手' }, { album: '林俊杰 (JJ陆)' },
    { song: 'Always Online-《Cries In A Distance》国语版' },
    { song: row.song.replace('笔记本主题曲', '宣传') }, { song: row.song.replace('Cries In A Distance', target.title) },
    { song: row.song.replace('Cries In A Distance', 'Cries In A Distance Remix') },
    ...['伴奏', '翻唱', '混音', '纯 音乐', 'Live', 'Cover'].map(label => ({ song: row.song.replace('联想', label + '联想') })),
  ]) {
    assert.equal(recordingId(target, { ...row, ...patch }), undefined);
    assert.equal(verifyRecording(target, { ...row, ...patch }, match), false);
  }
});

test('LX ranks the entire result page and scopes cached IDs by normalized target ISRC', async () => {
  let queries = 0;
  const catalog = new LxCatalog(async () => {
    queries++;
    const entry = { SONGNAME: song.title, ARTIST: song.artist, ALBUM: album.album, DURATION: '200' };
    return { status: 200, data: { abslist: [
      { ...entry, MUSICRID: 'MUSIC_31', ISRC: other }, { ...entry, MUSICRID: 'MUSIC_32', ISRC: code },
    ] } };
  });
  const find = isrc => catalog.find('kw', { ...song, isrc }, new AbortController().signal);
  assert.equal((await find(code)).songmid, '32');
  assert.equal((await find('gba1z2300051')).songmid, '32');
  assert.equal(queries, 1);
  assert.equal((await find(other)).songmid, '31');
  assert.equal(await find(undefined), undefined);
  assert.equal(queries, 3);
});
