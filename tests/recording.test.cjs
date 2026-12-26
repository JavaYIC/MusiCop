const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeIsrc, rankedRecordings, recordingId, verifyRecording,
} = require('../.test-build/shared/kuwo-catalog.js');
const { LxCatalog } = require('../.test-build/main/lx-catalog.js');

const song = { source: 'netease', id: '11', title: 'North', artist: 'Singer', album: 'North', durationMs: 200600 };
const item = { rid: 'MUSIC_19', song: 'North', singer: 'Singer', album: 'North', time: '200' };
const album = { ...item, rid: 'MUSIC_20', album: 'Collection A' };
const code = 'GB-A1Z-23-00051';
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
