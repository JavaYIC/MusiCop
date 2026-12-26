const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { LyricGeneration, validGenerationInput } = require('../.test-build/main/lyric-generation.js');
const sofa = require('../.test-build/main/lyric-generation/sofa.js');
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
  t.mock.method(sofa, 'matchesDuration', async (_engine, _file, expected) => expected === song.durationMs);
  t.mock.method(sofa, 'runSofa', async () => output);
  return { profile, engine, library, audio, generation };
}

async function finished(generation) {
  for (let i = 0; i < 200 && generation.status().state === 'running'; i++) await delay(10);
  return generation.status();
}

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
