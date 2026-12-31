const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { LyricGeneration, validGenerationInput } = require('../.test-build/main/lyric-generation.js');
const sofa = require('../.test-build/main/lyric-generation/sofa.js');
const recording = require('../.test-build/main/lyric-generation/recording.js');
const { generationLines } = require('../.test-build/main/lyric-generation/japanese.js');
const { readYrc } = require('../.test-build/shared/timed-lyrics.js');

const song = {
  source: 'netease', id: '155', title: '测试', artist: '歌手', durationMs: 5000, primary: '[00:01.00]测试',
};
const output = {
  timelineValidation: { overlapsAfter: 0, allLinesRetained: true, allWordsRetained: true },
  lines: [{ text: '测试', words: [
    { text: '测', start: 1100, end: 1500 }, { text: '试', start: 1600, end: 2000 },
  ] }],
};

async function setup(t) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'musicop-gen-'));
  const engine = path.join(profile, 'engine');
  const library = path.join(profile, 'music');
  const audio = path.join(library, '155.mp3');
  const generation = new LyricGeneration(profile);
  t.after(async () => {
    generation.dispose();
    await fs.rm(profile, { recursive: true, force: true });
  });
  for (const file of ['musio_pipeline.py', 'pipeline/separate.py',
    process.platform === 'win32' ? 'runtime/python.exe' : 'runtime/bin/python3']) {
    await fs.mkdir(path.dirname(path.join(engine, file)), { recursive: true });
    await fs.writeFile(path.join(engine, file), '');
  }
  await fs.mkdir(library);
  await fs.writeFile(audio, 'fixture');
  t.mock.method(recording, 'checkAlignmentTags', async () => true);
  t.mock.method(sofa, 'matchesDuration', async (_engine, _file, expected) => expected === song.durationMs);
  t.mock.method(sofa, 'runSofa', async () => output);
  return { profile, engine, library, audio, generation };
}

async function finished(generation) {
  for (let i = 0; i < 200 && generation.status().state === 'running'; i++) await delay(10);
  return generation.status();
}

test('an explicit request can import verified word cues without reading unrelated files or starting SOFA', async t => {
  const { profile, generation, engine } = await setup(t);
  const root = path.join(profile, 'SOFA');
  await fs.rename(engine, root);
  await generation.configure(root);
  const dir = path.join(profile, 'data', 'ai-lyrics', 'results');
  await fs.mkdir(dir, { recursive: true });
  const alias = 'song:netease:155';
  const file = path.join(dir, createHash('sha256').update(alias).digest('hex') + '.json');
  const data = {
    revision: 'musio-ai-lyrics-v1', aliases: [alias],
    lyric: { hasWordByWord: true, aiGenerated: { engine: 'TIFA' }, lrcArray: [
      { text: '测试', words: [{ text: '测', startTime: 1100, duration: 400 }, { text: '试', startTime: 1500, duration: 500 }] },
    ] },
  };
  for (const bad of [
    d => d.aliases = ['song:netease:156'], d => d.revision = 'unknown', d => d.lyric.hasWordByWord = false,
    d => d.lyric.lrcArray[0].text = '不符', d => d.lyric.lrcArray[0].words[1].startTime = 100,
    d => d.lyric.lrcArray[0].words[1].duration = 99999, d => d.lyric.lrcArray[0].words[1].text = '\n',
  ]) {
    const changed = structuredClone(data);
    bad(changed);
    await fs.writeFile(file, JSON.stringify(changed));
    await generation.start(song);
    assert.equal((await finished(generation)).error, 'audio');
  }
  const original = JSON.stringify(data);
  await fs.writeFile(file, original);
  assert.equal(await generation.lookup(song.source, song.id, song.primary), undefined);
  for (const other of [{ source: 'plugin' }, { primary: '[00:01.00]不同' },
    { primary: '[00:01.00]测试\n[00:02]另一段\n[00:03]又一段' }]) {
    await generation.start({ ...song, ...other });
    assert.equal((await finished(generation)).error, 'audio');
  }
  await generation.start(song);
  assert.equal((await finished(generation)).method, 'import');
  assert.equal(sofa.runSofa.mock.callCount(), 0);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  await fs.unlink(file);
  assert.equal(await generation.lookup(song.source, song.id, song.primary), '[1100,900](1100,400,0)测(1500,500,0)试');
});

test('one-click alignment uses authorized local, then cache, without keeping a temporary copy', async t => {
  const { profile, engine, audio } = await setup(t);
  let hit = true, reads = 0, requests = 0, copy;
  const generation = new LyricGeneration(profile, {
    song: async () => ({ ...song, album: 'Studio' }),
    local: async () => hit ? { file: audio } : undefined,
    cached() { reads++; return { extension: '.mp3', bytes: Buffer.from('cache') }; },
    official: async () => { requests++; }, alternate: async () => { requests++; },
  });
  await generation.configure(engine);
  await generation.start(song);
  assert.equal((await finished(generation)).method, 'local');
  assert.equal(reads, 0);
  hit = false;
  sofa.runSofa.mock.mockImplementation(async (_engine, _song, file) => {
    copy = file;
    assert.equal(await fs.readFile(file, 'utf8'), 'cache');
    return output;
  });
  await generation.start({ ...song, primary: '[00:01.01]测试' });
  assert.equal((await finished(generation)).method, 'cache');
  await assert.rejects(fs.stat(copy), { code: 'ENOENT' });
  assert.equal(await fs.readFile(audio, 'utf8'), 'fixture');
  assert.equal(requests, 0);
});

test('cancelling a cached generation waits for cleanup and does not write a result', async t => {
  const { profile, engine } = await setup(t);
  let copy;
  const generation = new LyricGeneration(profile, {
    song: async () => song, local: async () => undefined, cached: () => ({ extension: '.mp3', bytes: Buffer.from('audio') }),
  });
  await generation.configure(engine);
  sofa.runSofa.mock.mockImplementation(async (_engine, _song, file, signal) => {
    copy = file;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return output;
  });
  await generation.start(song);
  for (let i = 0; !copy && i < 100; i++) await delay(10);
  assert.ok(copy);
  await generation.cancelAndWait();
  assert.equal(generation.status().state, 'cancelled');
  await assert.rejects(fs.stat(copy), { code: 'ENOENT' });
  assert.equal(await generation.lookup(song.source, song.id, song.primary), undefined);
});

test('SOFA only accepts a configured runtime, timed lyrics and local audio', async t => {
  const { profile, generation, audio, engine } = await setup(t);
  assert.equal((await generation.start(song, audio)).error, 'runtime');
  assert.equal((await generation.configure(profile)).error, 'runtime');
  assert.equal((await generation.configure(engine)).configured, true);
  for (const bad of [{ primary: '无时间' }, { source: 'arbitrary' }, { title: '' }, { durationMs: NaN }]) {
    assert.equal(validGenerationInput({ ...song, ...bad }), false);
    assert.equal((await generation.start({ ...song, ...bad }, audio)).error, 'input');
  }
  for (const rejected of ['https://example.org/music.mp3', '../test.mp3', path.join(engine, 'musio_pipeline.py')]) {
    assert.equal(await sofa.validAudioFile(rejected), false);
  }
  await generation.start({ ...song, durationMs: 10_000 }, audio);
  assert.equal((await finished(generation)).error, 'audio');
  assert.equal(sofa.runSofa.mock.callCount(), 0);
});

test('Auto-alignment requires exactly one local filename and a matching duration', async t => {
  const { generation, library, engine, audio, profile } = await setup(t);
  await generation.configure(engine);
  assert.equal(await generation.findLocal(song), undefined);
  assert.equal((await generation.configureLibrary(library)).libraryConfigured, true);
  const restored = new LyricGeneration(profile);
  assert.equal((await fs.realpath(await restored.findLocal(song))), await fs.realpath(audio));
  assert.equal(await restored.findLocal({ ...song, source: 'plugin' }), undefined);
  assert.equal(await restored.findLocal({ ...song, durationMs: 10_000 }), undefined);
  const named = path.join(library, '歌手 - 测试.FLAC');
  await fs.writeFile(named, 'test');
  assert.equal(await restored.findLocal(song), undefined);
  await fs.unlink(audio);
  assert.equal(await fs.realpath(await restored.findLocal(song)), await fs.realpath(named));
  const byTitle = path.join(library, '测试.wav');
  await fs.rename(named, byTitle);
  assert.equal(await fs.realpath(await restored.findLocal(song)), await fs.realpath(byTitle));
  await fs.writeFile(path.join(profile, 'outside.mp3'), 'not in library');
  assert.equal(await restored.findLocal({ ...song, title: '../outside' }), undefined);
});

test('Verified SOFA results are reused only for the same track, source and LRC', async t => {
  const { profile, generation, engine, audio } = await setup(t);
  await generation.configure(engine);
  assert.equal((await generation.start(song, audio)).state, 'running');
  assert.equal((await generation.start(song, audio)).error, 'busy');
  assert.equal((await finished(generation)).state, 'completed');
  const restored = new LyricGeneration(profile);
  const yrc = await restored.lookup(song.source, song.id, song.primary);
  assert.equal(readYrc(yrc)[0].words[1].startTime, 1600);
  assert.equal(await restored.lookup('plugin', song.id, song.primary), undefined);
  assert.equal(await restored.lookup(song.source, '156', song.primary), undefined);
  assert.equal(await restored.lookup(song.source, song.id, song.primary + '变更'), undefined);
  for (const invalid of [{ ...output, timelineValidation: {} },
    { ...output, lines: [{ text: '错', words: [{ text: '错', start: 1100, end: 1500 }] }] }]) {
    sofa.runSofa.mock.mockImplementation(async () => invalid);
    await restored.start(song, audio);
    assert.equal((await finished(restored)).error, 'result');
    assert.equal(await restored.lookup(song.source, song.id, song.primary), yrc);
  }
  assert.equal(await fs.readFile(audio, 'utf8'), 'fixture');
});

function japaneseOutput() {
  const phonemes = ['t', 'a', 'ch', 'i', 'a', 'g', 'a', 'r', 'u'];
  const points = [1100, 1170, 1260, 1380, 1540, 1670, 1750, 2120, 2150, 2270];
  const word = {
    text: '立ち上がる', language: 'ja', moraCount: 5, start: 1100, end: 2270, phonemes,
    phones: phonemes.map((phone, i) => ({ phone, start: points[i], end: points[i + 1] })),
  };
  return { ...output, language: 'ja', qualityValidation: { passed: true },
    lines: [{ text: word.text, words: [word] }] };
}

test('a generated Japanese cache preserves measured kana onsets instead of using uniform spacing', async t => {
  const { generation, engine, audio } = await setup(t);
  await generation.configure(engine);
  sofa.runSofa.mock.mockImplementation(async () => japaneseOutput());
  const track = { ...song, primary: '[00:01.00]立ち上がる' };
  await generation.start(track, audio);
  assert.equal((await finished(generation)).state, 'completed');
  const yrc = await generation.lookup(track.source, track.id, track.primary);
  const [line] = readYrc(yrc);
  assert.deepEqual(line.words.map(w => w.text), [...'立ち上がる']);
  assert.deepEqual(line.words.map(w => w.startTime), [1100, 1260, 1540, 1670, 2120]);
  assert.deepEqual(line.words.map(w => w.duration), [160, 280, 130, 450, 150]);
});

test('missing, overlapping or foreign phone detail never alters the verified word interval', async () => {
  for (const change of [
    word => delete word.phones,
    word => word.phones[1].start--,
    word => word.phones[2].end = word.phones[2].start,
    word => word.phones.at(-1).end++,
    word => word.phones[0].phone = 'k',
    word => word.moraCount++,
    word => word.phonemeLanguage = 'en',
  ]) {
    const raw = japaneseOutput();
    change(raw.lines[0].words[0]);
    const [line] = await generationLines(raw, new AbortController().signal);
    assert.deepEqual(line.words, [{ text: '立ち上がる', startTime: 1100, duration: 1170 }]);
  }
});

test('Japanese refinement refuses unverified data and respects cancellation', async () => {
  const raw = japaneseOutput();
  raw.qualityValidation.passed = false;
  await assert.rejects(generationLines(raw, new AbortController().signal), /Unverified/);
  const controller = new AbortController();
  const result = generationLines(japaneseOutput(), controller.signal);
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
});

test('Cancelling a generation suppresses progress and late completion', async t => {
  const { generation, engine, audio } = await setup(t);
  await generation.configure(engine);
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  sofa.runSofa.mock.mockImplementation(async (_engine, _input, _audio, signal, phase) => {
    phase('separation');
    entered.resolve(signal);
    await released.promise;
    phase('alignment');
    return output;
  });
  await generation.start(song, audio);
  const signal = await entered.promise;
  assert.equal(generation.status().phase, 'separation');
  assert.equal(generation.cancel().state, 'cancelled');
  assert.equal(generation.busy, true);
  assert.equal(signal.aborted, true);
  released.resolve();
  await generation.cancelAndWait();
  assert.equal(generation.busy, false);
  assert.equal(generation.status().state, 'cancelled');
  assert.equal(generation.status().phase, undefined);
  assert.equal(await generation.lookup(song.source, song.id, song.primary), undefined);
});
