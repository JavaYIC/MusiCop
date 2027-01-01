const test = require('node:test');
const assert = require('node:assert/strict');
const { appendFile, link, mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { LocalRecordings } = require('../.test-build/main/local-recordings.js');
const { LocalMusic } = require('../.test-build/main/local-music.js');
const { checkAlignmentTags } = require('../.test-build/main/lyric-generation/recording.js');

const song = { id: '123', source: 'netease', title: 'Sample', artist: 'Singer', album: 'Record', durationMs: 4000 };
const signal = new AbortController().signal;

function chunk(name, data) {
  const header = Buffer.alloc(8);
  header.write(name);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

// A tagged mono PCM recording, generated locally without downloading media.
function wav({ title = 'Sample', artist = 'Singer', album = 'Record', seconds = 4, value = 0, isrc } = {}) {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(8000, 4);
  fmt.writeUInt32LE(16000, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);
  const info = Buffer.concat([Buffer.from('INFO'), chunk('INAM', Buffer.from(title + '\0')),
    chunk('IPRD', Buffer.from(album + '\0'))]);
  // RIFF INFO is Latin-1. Use a short ID3v2.4 UTF-8 artist frame for Unicode credits.
  function frame(name, data) {
    return Buffer.concat([Buffer.from(name), Buffer.from([0, 0, 0, data.length, 0, 0]), data]);
  }
  const frames = [frame('TPE1', Buffer.from('\x03' + artist))];
  if (isrc) frames.push(frame('TSRC', Buffer.from('\0' + isrc)));
  const tags = Buffer.concat(frames);
  assert.ok(tags.length < 128);
  const id3 = chunk('id3 ', Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, tags.length]), tags]));
  return chunk('RIFF', Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt),
    chunk('LIST', info), id3, chunk('data', Buffer.alloc(seconds * 16000, value))]));
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'musicop-local-recordings-'));
  const library = new LocalRecordings(() => dir);
  t.after(async () => {
    library.clear();
    await rm(dir, { recursive: true, force: true });
  });
  return { library, dir };
}

test('alignment reuses only the authorized library, exact recording, and revocable file identity', async t => {
  const { dir } = await fixture(t);
  const root = path.join(dir, 'music');
  const lib = new LocalMusic(dir);
  await mkdir(root);
  const track = path.join(root, 'arbitrary.wav');
  await writeFile(track, wav({ isrc: 'US1232401234' }));
  await writeFile(path.join(root, 'Sample.wav'), wav({ title: 'Sample (Unplugged)' }));
  await writeFile(path.join(root, 'preview.wav'), wav({ seconds: 1 }));
  assert.equal(await lib.alignmentRecording(song, signal), undefined);
  const catalog = await lib.update({ add: [root] });
  assert.equal(catalog.tracks.length, 3);
  const target = { ...song, isrc: 'US1232401234' };
  assert.equal(await checkAlignmentTags(track, target), true);
  assert.equal(await checkAlignmentTags(path.join(root, 'preview.wav'), target), false);
  assert.equal(await checkAlignmentTags(path.join(root, 'Sample.wav'), target), false);
  assert.equal(await lib.alignmentRecording({ ...target, isrc: 'US1232401235' }, signal), undefined);
  assert.equal(await lib.alignmentRecording({ ...song, album: 'Other' }, signal), undefined);
  assert.equal(await lib.alignmentRecording({ ...song, title: 'Sample (Live)' }, signal), undefined);
  const found = await lib.alignmentRecording(target, signal);
  // macOS may expose the temporary directory through /var -> /private/var.
  const canonicalTrack = await realpath(track);
  assert.equal(found.file, canonicalTrack);
  const local = catalog.tracks.find(t => t.song.title === 'Sample' && t.song.durationMs === 4000).song;
  assert.equal((await lib.alignmentRecording(await lib.alignmentSong(local.id), signal)).file, canonicalTrack);
  await appendFile(track, 'changed');
  assert.equal(await lib.alignmentRecording(target, signal), undefined);
  await lib.update({ remove: catalog.folders[0].id });
  assert.equal(found.revoked.aborted, true);
  assert.equal(await lib.alignmentSong(local.id), undefined);
});

test('local recordings serve only an opaque grant, with playback and seek support', async t => {
  const { library, dir } = await fixture(t);
  const data = wav();
  const file = path.join(dir, 'Sample - Singer.wav');
  await writeFile(file, data);
  const url = await library.resolve(song, signal);
  assert.match(url, /^app:\/\/player\/local-recording\/[0-9a-f-]{36}$/);
  const id = url.split('/').pop();
  const request = range => library.response(id, new Request(url, { headers: range ? { range } : {} }));
  const full = await request();
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), data);
  for (const [range, start, end] of [['bytes=4-12', 4, 12], ['bytes=-12', data.length - 12, data.length - 1],
    ['bytes=100-', 100, data.length - 1]]) {
    const response = await request(range);
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + data.length);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(start, end + 1));
  }
  for (const range of ['bytes=10-9', 'bytes=0-4,6-9', 'bytes=-0', 'bytes=' + data.length + '-']) {
    assert.equal((await request(range)).status, 416);
  }
  assert.equal((await library.response(id, new Request(url + '?invalid'))).status, 404);
  await appendFile(file, 'changed');
  assert.equal((await request()).status, 404);
});

test('local recordings verify tags, duration and version even when the filename matches', async t => {
  const { library, dir } = await fixture(t);
  const file = path.join(dir, 'Sample.wav');
  for (const change of [{ title: 'Sample (Live)' }, { title: 'Other' }, { artist: 'Cover' },
    { album: 'Remastered' }, { seconds: 1 }, { seconds: 5 }]) {
    await writeFile(file, wav(change));
    assert.equal(await library.resolve(song, signal), undefined);
  }
  await writeFile(file, 'invalid');
  assert.equal(await library.resolve(song, signal), undefined);
  await writeFile(file, wav());
  assert.equal(await library.resolve(song, AbortSignal.abort()), undefined);
  const url = await library.resolve(song, signal);
  assert.ok(url);
  library.clear();
  assert.equal((await library.response(url.split('/').pop(), new Request(url))).status, 404);
});

test('multi-artist filenames and tags accept the Windows list separator without dropping credits', async t => {
  const { library, dir } = await fixture(t);
  const track = { ...song, artist: 'First / Second / Third', isrc: 'USAAA2600001' };
  const artist = 'First、Second、Third';
  const file = path.join(dir, 'Sample - ' + artist + '.wav');
  for (const tag of [artist, track.artist]) {
    await writeFile(file, wav({ artist: tag }));
    assert.ok(await library.resolve(track, signal));
  }
  for (const change of [{ artist: 'First、Second' }, { artist: 'Second、First、Third' },
    { artist: 'First & Second & Third' }, { album: 'Other' }, { title: 'Sample (Live)' },
    { seconds: 1 }, { isrc: 'USAAA2600002' }]) {
    await writeFile(file, wav({ artist, ...change }));
    assert.equal(await library.resolve(track, signal), undefined);
  }
  await writeFile(path.join(dir, artist + ' - Sample (1).wav'), wav({ artist }));
  assert.ok(await library.resolve(track, signal));
});

test('a slash inside an artist name is not a list separator', async t => {
  const { library, dir } = await fixture(t);
  const file = path.join(dir, 'Sample.wav');
  await writeFile(file, wav({ artist: 'AC、DC' }));
  assert.equal(await library.resolve({ ...song, artist: 'AC/DC' }, signal), undefined);
  await writeFile(file, wav({ artist: 'AC/DC' }));
  assert.ok(await library.resolve({ ...song, artist: 'AC/DC' }, signal));
});

test('a normal filename wins over a numbered copy, with fallback to a verified duplicate', async t => {
  const { library, dir } = await fixture(t);
  const file = path.join(dir, 'Singer - Sample.wav');
  await writeFile(file, wav({ value: 1 }));
  await writeFile(path.join(dir, 'Sample - Singer (1).wav'), wav({ value: 2 }));
  async function lastByte() {
    const url = await library.resolve(song, signal);
    const response = await library.response(url.split('/').pop(), new Request(url, { headers: { range: 'bytes=-1' } }));
    return new Uint8Array(await response.arrayBuffer())[0];
  }
  assert.equal(await lastByte(), 1);
  await writeFile(file, wav({ seconds: 1 }));
  assert.equal(await lastByte(), 2);
});

test('local recordings reject conflicting ISRC even with the same tags and duration', async t => {
  const { library, dir } = await fixture(t);
  await writeFile(path.join(dir, 'Sample.wav'), wav({ isrc: 'USAAA2600001' }));
  assert.ok(await library.resolve({ ...song, isrc: 'US-AAA-26-00001' }, signal));
  assert.equal(await library.resolve({ ...song, isrc: 'USAAA2600002' }, signal), undefined);
});

test('the library ignores nested files, hard links and disabled directories', async t => {
  const { library, dir } = await fixture(t);
  const sub = path.join(dir, 'sub');
  await mkdir(sub);
  const file = path.join(sub, 'Sample.wav');
  await writeFile(file, wav());
  assert.equal(await library.resolve(song, signal), undefined);
  await link(file, path.join(dir, 'Sample.wav'));
  assert.equal(await library.resolve(song, signal), undefined);
  assert.equal(await new LocalRecordings(() => undefined).resolve(song, signal), undefined);
});

const { normalizeLibrary } = require('../.test-build/shared/ui-state.js');

test('desktop music library reads only authorized audio and same-stem LRC, with opaque persistent IDs', async t => {
  const { dir } = await fixture(t);
  const root = path.join(dir, 'songs');
  await mkdir(root);
  await mkdir(path.join(root, 'nested'));
  await writeFile(path.join(root, 'nested', 'Ignore.wav'), wav());
  await writeFile(path.join(root, 'First.wav'), wav());
  await writeFile(path.join(root, 'First.lrc'), '[00:01.32]Line');
  await writeFile(path.join(root, 'bad.wav'), 'not audio');
  await writeFile(path.join(root, 'movie.mp4'), wav());
  await writeFile(path.join(dir, 'sofa.json'), JSON.stringify({ library: root }));
  const library = new LocalMusic(dir);
  assert.equal((await library.catalog()).tracks.length, 0);
  await writeFile(path.join(dir, 'local-playback.json'), JSON.stringify({ version: 1, directory: root }));
  const result = await library.catalog(true);
  assert.equal(result.tracks.length, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.folders[0].inherited, true);
  const { song: track, format } = result.tracks[0];
  assert.equal(format, 'WAV');
  assert.equal(track.title, 'Sample');
  assert.equal(track.album, 'Record');
  assert.equal(track.durationMs, 4000);
  assert.equal(track.source, 'local');
  assert.match(track.id, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(result).includes(path.basename(dir)));
  assert.equal((await library.lyrics(track.id)).primary, '[00:01.32]Line');
  const stored = normalizeLibrary({ liked: [{ song: track }, { song: { ...track, id: 'fake' } }] });
  assert.equal(stored.liked.length, 1);
  const restarted = new LocalMusic(dir);
  const url = await restarted.stream(stored.liked[0].song.id);
  assert.match(url, /^app:\/\/player\/library-audio\/[a-f0-9-]{36}$/);
  const grant = url.split('/').pop();
  const res = await restarted.response(grant, new Request(url, { headers: { range: 'bytes=100-259' } }));
  assert.equal(res.status, 206);
  assert.equal((await res.arrayBuffer()).byteLength, 160);
  assert.equal((await restarted.response(grant, new Request(url + '?variant=1'))).status, 404);
  assert.equal((await restarted.response(grant, new Request(url, { method: 'POST' }))).status, 404);
  assert.equal((await restarted.response(grant, new Request(url, { headers: { range: 'bytes=1000000-' } }))).status, 416);
  await restarted.update({ remove: result.folders[0].id });
  assert.equal((await restarted.response(grant, new Request(url))).status, 404);
  assert.equal((await new LocalMusic(dir).catalog()).folders.length, 0);
  assert.equal((await restarted.update({ add: [root] })).tracks.length, 1);
});

test('additional folders scan recursively, preserve physical files, skip hardlinks and invalidate modified recordings', async t => {
  const { dir } = await fixture(t);
  const root = path.join(dir, 'Library');
  const nested = path.join(root, 'Record');
  await mkdir(nested, { recursive: true });
  const file = path.join(nested, 'First.wav');
  await writeFile(file, wav());
  await writeFile(path.join(dir, 'Other.wav'), wav());
  await link(path.join(dir, 'Other.wav'), path.join(root, 'Link.wav'));
  const library = new LocalMusic(dir);
  await assert.rejects(library.update({ add: [path.parse(root).root] }));
  await assert.rejects(library.update({ add: [file] }));
  const first = await library.update({ add: [root, root] });
  assert.equal(first.folders.length, 1);
  assert.equal(first.tracks.length, 1);
  assert.equal((await new LocalMusic(dir).catalog()).tracks.length, 1);
  const id = first.tracks[0].song.id;
  assert.equal(await library.stream(file), undefined);
  assert.equal(await library.stream('0'.repeat(64)), undefined);
  const before = await library.stream(id);
  await writeFile(file, wav({ seconds: 2 }));
  assert.equal(await library.stream(id), undefined);
  assert.equal((await library.response(before.split('/').pop(), new Request(before))).status, 404);
  const refreshed = await library.catalog(true);
  assert.notEqual(refreshed.tracks[0].song.id, id);
  const removed = await library.update({ remove: first.folders[0].id });
  assert.equal(removed.tracks.length, 0);
  const { readFile } = require('node:fs/promises');
  assert.deepEqual(await readFile(file), wav({ seconds: 2 }));
  await writeFile(path.join(dir, 'music-folders.json'), '{corrupt');
  await assert.rejects(new LocalMusic(dir).update({ add: [root] }));
  assert.equal(await readFile(path.join(dir, 'music-folders.json'), 'utf8'), '{corrupt');
});

test('opaque filenames use indexed tags, refresh on replacement and revoke on clear', async t => {
  const { library, dir } = await fixture(t);
  const file = path.join(dir, '00071.wav');
  await writeFile(file, wav());
  await library.warm();
  assert.ok(await library.resolve(song, signal));
  await writeFile(file, wav({ title: 'Wrong' }));
  assert.equal(await library.resolve(song, signal), undefined);
  library.clear();
  await writeFile(path.join(dir, '00072.wav'), wav());
  assert.ok(await library.resolve(song, signal));
});

test('full credits accept semicolons and provider aliases but never missing credits', async t => {
  const { artistAliases } = require('../.test-build/main/recording-index.js');
  const { library, dir } = await fixture(t);
  await writeFile(path.join(dir, '01.wav'), wav({ artist: 'First; Segundo; AC/DC' }));
  const reference = { ...song, artist: 'First / Second / AC/DC' };
  assert.equal(await library.resolve(reference, signal), undefined);
  assert.ok(await library.resolve({ ...reference, [artistAliases]: [[], ['Segundo'], []] }, signal));
  assert.equal(await library.resolve({ ...reference, artist: 'First / Segundo' }, signal), undefined);
});

test('other albums and translated titles require an identical ISRC and unambiguous edition', async t => {
  const { library, dir } = await fixture(t);
  const isrc = 'USAAA2600001';
  await writeFile(path.join(dir, '01.wav'), wav({ title: 'Translation', album: 'Single', isrc }));
  const track = { ...song, alias: 'Other / Translation', isrc };
  assert.ok(await library.resolve(track, signal));
  for (const change of [{ isrc: undefined }, { isrc: 'USAAA2600002' }, { title: 'Sample (Live)' },
    { album: 'Acoustic' }, { alias: undefined }, { artist: 'Another' }]) {
    assert.equal(await library.resolve({ ...track, ...change }, signal), undefined);
  }
});
