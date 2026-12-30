const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { Readable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { PodcastQueue } = require('../.test-build/main/podcast-queue.js');
const { PodcastError } = require('../.test-build/main/podcast-grant.js');
const { paths } = require('../.test-build/main/podcast-files.js');

const episode = { id: '77', programId: '88', radioId: '99', title: 'First: episode', artist: 'Host',
  album: 'Show', source: 'podcast', durationMs: 13061 };
const another = { ...episode, id: '78', programId: '89' };
const third = { ...episode, id: '79', programId: '90' };
const frame = Buffer.alloc(417);
frame.writeUInt32BE(0xfffb9000);
const bytes = Buffer.concat(Array(500).fill(frame));
const checksum = data => createHash('md5').update(data).digest('hex');
const grant = async item => ({ episode: item, bytes: bytes.length, digest: checksum(bytes),
  url: new URL('https://m7.music.126.net/a/x.mp3?vuutv=' + 'A'.repeat(24)) });

function audio(data, start = 0, overrides = {}) {
  const source = Readable.from(Buffer.isBuffer(data) ? [data] : data);
  return Object.assign(source, { statusCode: start ? 206 : 200, headers: {
    'content-type': 'audio/mpeg', 'content-length': String(bytes.length - start),
    ...(start && { 'content-range': 'bytes ' + start + '-' + (bytes.length - 1) + '/' + bytes.length }),
    ...overrides,
  } });
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'musicop-podcast-'));
  const root = await fs.realpath(dir);
  const profile = path.join(root, 'profile');
  await fs.mkdir(profile);
  const index = path.join(profile, 'podcast-downloads.json');
  const host = { choose: async () => root, reveal: () => {}, open: async () => {} };
  const updates = [];
  const queues = [];
  function launch(load = grant, read = async () => audio(bytes), emit = () => {}) {
    const q = new PodcastQueue(profile, load, update => { updates.push(update); emit(update); }, read);
    queues.push(q);
    return q;
  }
  t.after(async () => {
    for (const q of queues) while (q.busy) await delay(10);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const act = (q, type, id = episode.id) => q.act({ type, id }, host);
  const add = (q, ...episodes) => q.act({ type: 'add', episodes: episodes.length ? episodes : [episode] }, host);
  const idle = async q => {
    for (let i = 0; i < 300; i++) {
      if (!q.busy) return (await act(q, 'list')).items;
      await delay(10);
    }
    assert.fail('Download did not settle');
  };
  return { root, profile, index, host, updates, launch, act, add, idle, file: paths({ root, episode }).file };
}

test('batch coalesces duplicates, creates one album folder and two distinct same-title files, then serves a local seek after restart', async t => {
  const { launch, add, act, idle, file, root, index, updates } = await fixture(t);
  let active = 0, peak = 0;
  const q = launch(async item => { peak = Math.max(peak, ++active); await delay(5); active--; return grant(item); });
  await add(q, episode, another, episode);
  assert.deepEqual((await idle(q)).map(x => x.status), ['completed', 'completed']);
  assert.equal(peak, 1);
  assert.equal((await add(q)).items.length, 2);
  assert.deepEqual(await fs.readFile(file), bytes);
  assert.equal(path.basename(path.dirname(file)), 'Show [99]');
  assert.equal((await fs.readdir(path.dirname(file))).length, 2);
  const manifest = await fs.readFile(index, 'utf8');
  assert.doesNotMatch(manifest, /vuutv|\.mp3\?/);
  assert.equal(JSON.stringify([await act(q, 'list'), updates]).includes(root.replaceAll('\\', '\\\\')), false);
  const offline = launch(() => assert.fail('Unexpected network'), () => assert.fail('Unexpected network'));
  const address = await offline.stream(episode.id);
  const id = address.split('/').at(-1);
  assert.match(address, /^app:\/\/player\/podcast-audio\/[a-f0-9-]{36}$/);
  const resp = await offline.response(id, new Request(address, { headers: { range: 'bytes=144-699' } }));
  assert.equal(resp.status, 206);
  assert.deepEqual(Buffer.from(await resp.arrayBuffer()), bytes.subarray(144, 700));
  assert.equal((await offline.response(id, new Request(address + '?x'))).status, 404);
  assert.equal((await offline.response(id, new Request(address, { method: 'POST' }))).status, 404);
  await fs.writeFile(file, 'different');
  assert.equal(await offline.stream(episode.id), undefined);
  assert.equal((await act(offline, 'list')).items[0].problem, 'missing');
  await act(offline, 'forget');
  assert.equal(await fs.readFile(file, 'utf8'), 'different');
});

for (const full of [true, false]) test('pause preserves bytes and resumes with new grant, response ' + (full ? '200' : '206'), async t => {
  const { launch, host, act, add, idle, file, index } = await fixture(t);
  let pause, first, grants = 0;
  const lookup = item => { grants++; return grant(item); };
  const q = launch(lookup, async (_url, { signal }) => audio((async function* () {
    yield bytes.subarray(0, 24777);
    await delay(2500, undefined, { signal });
  })()), update => {
    if (update.state.received > 0 && !pause) pause = act(q, 'pause');
  });
  await add(q);
  first = (await idle(q))[0];
  await pause;
  assert.equal(first.status, 'paused');
  assert.equal(first.received, 24777);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  const config = JSON.parse(await fs.readFile(index, 'utf8'));
  config.jobs[0].status = 'downloading'; // Interrupted write during a previous session.
  await fs.writeFile(index, JSON.stringify(config));
  const next = launch(lookup, async (_url, { range }) => {
    assert.equal(range, 'bytes=24777-');
    return full ? audio(bytes) : audio(bytes.subarray(24777), 24777);
  });
  host.choose = () => assert.fail('The chosen folder should be remembered');
  assert.equal((await act(next, 'list')).items[0].status, 'paused');
  await act(next, 'resume');
  assert.equal((await idle(next))[0].status, 'completed');
  assert.equal(grants, 2);
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('failed short transfer can be retried, and cancel only discards the identified partial file', async t => {
  const { launch, act, add, idle, file } = await fixture(t);
  let tries = 0;
  const q = launch(grant, async (_url, { range }) => {
    if (++tries !== 2) return audio(bytes.subarray(0, 500));
    assert.equal(range, 'bytes=500-');
    return audio(bytes.subarray(500), 500);
  });
  await add(q);
  assert.equal((await idle(q))[0].problem, 'network');
  await act(q, 'retry');
  assert.equal((await idle(q))[0].status, 'completed');
  await add(q, another);
  await idle(q);
  await act(q, 'cancel', another.id);
  assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('refuses a different length, invalid digest, HTML, a foreign range and a valid but short MP3', async t => {
  const { launch, add, idle, act, file } = await fixture(t);
  let current;
  const q = launch(async item => ({ ...await grant(item), ...current[0] }), async () => current[1]());
  for (current of [
    [{}, () => audio(bytes, 0, { 'content-length': '777' })],
    [{ digest: 'a'.repeat(32) }, () => audio(bytes)],
    [{}, () => audio(bytes, 0, { 'content-type': 'text/html' })],
    [{}, () => audio(bytes.subarray(1), 1)],
    [{ episode: { ...episode, durationMs: 99000 } }, () => audio(bytes)],
    [{ digest: checksum(Buffer.alloc(bytes.length)) }, () => audio(Buffer.alloc(bytes.length))],
  ]) {
    await add(q);
    assert.equal((await idle(q))[0].problem, 'integrity');
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    await act(q, 'cancel');
  }
});

test('refuses a conflicting name or linked folder and keeps pre-existing files unmodified', async t => {
  const { launch, add, idle, act, file, root } = await fixture(t);
  const q = launch(grant, () => assert.fail('Should not fetch'));
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, 'mine');
  await add(q);
  assert.equal((await idle(q))[0].problem, 'conflict');
  await act(q, 'cancel');
  assert.equal(await fs.readFile(file, 'utf8'), 'mine');
  const unsafe = { ...another, album: '../CON\\path:/?', title: 'NUL.mp3' };
  const dest = paths({ root, episode: unsafe });
  assert.equal(path.dirname(dest.root), root);
  assert.match(path.basename(dest.file), /^_NUL/);
  await fs.symlink(path.dirname(file), dest.root, 'junction');
  await add(q, unsafe);
  assert.equal((await idle(q))[0].problem, 'unsafe');
  assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
});

test('suspending a batch stops SDK wait immediately and restores every unfinished task paused', async t => {
  const { launch, add, act, idle } = await fixture(t);
  const q = launch(() => new Promise(() => {}));
  await add(q, episode, another);
  await q.suspend();
  assert.equal(q.busy, false);
  const restored = launch();
  assert.deepEqual((await act(restored, 'list')).items.map(x => x.status), ['paused', 'paused']);
  await act(restored, 'resume', another.id);
  assert.deepEqual((await idle(restored)).map(x => x.status), ['paused', 'completed']);
});

for (const [reason, limit] of [['busy', 1], ['network', 2], ['unsafe', 1]]) {
  test('stops batch on ' + reason + ' without automatic retry', async t => {
    const { launch, add, idle } = await fixture(t);
    let attempts = 0;
    const q = launch(async () => { attempts++; throw new PodcastError(reason); });
    await add(q, episode, another, third);
    const rows = await idle(q);
    assert.equal(attempts, limit);
    assert.equal(rows.at(-1).status, 'paused');
    assert.equal(rows[0].problem, reason);
  });
}

test('cancelled native chooser, oversized batches and forged metadata create no download', async t => {
  const { launch, add, host, index } = await fixture(t);
  const q = launch();
  host.choose = async () => undefined;
  assert.equal((await add(q)).cancelled, true);
  await assert.rejects(add(q, ...Array(101).fill(episode)));
  await assert.rejects(add(q, { ...episode, source: 'netease' }));
  await assert.rejects(add(q, { ...episode, radioId: '../no' }));
  await assert.rejects(fs.stat(index), { code: 'ENOENT' });
});

test('pause all and resume all handle both active and waiting episodes without duplicates', async t => {
  const { launch, add, act, idle } = await fixture(t);
  let stopped = true;
  const queue = launch(item => stopped ? new Promise(() => {}) : grant(item));
  await add(queue, episode, another);
  assert.deepEqual((await act(queue, 'pauseAll')).items.map(row => row.status), ['paused', 'paused']);
  stopped = false;
  await act(queue, 'resumeAll');
  assert.deepEqual((await idle(queue)).map(row => row.status), ['completed', 'completed']);
});

test('an invalid persisted partial filename cannot remove a file, even after a restart', async t => {
  const { launch, add, idle, act, index, file } = await fixture(t);
  const q = launch(grant, async () => audio(bytes.subarray(0, 512)));
  await add(q);
  await idle(q);
  const raw = JSON.parse(await fs.readFile(index, 'utf8'));
  raw.jobs[0].part.nonce = '../../file';
  await fs.writeFile(index, JSON.stringify(raw));
  await fs.writeFile(file, 'untouched');
  await assert.rejects(act(launch(), 'cancel'), { problem: 'storage' });
  assert.equal(await fs.readFile(file, 'utf8'), 'untouched');
});
