const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { LxPlugins } = require('../.test-build/main/lx-plugins.js');
const { PluginError } = require('../.test-build/main/plugins.js');

const song = { source: 'netease', id: '123', title: 'Test', artist: 'Artist', album: '', durationMs: 180000 };
const media = 'https://audio.example.org/track.mp3';
const content = '/**\n * @name Test source\n * @version 1.0.0\n */\n';
const nextVersion = content.replace('1.0.0', '2.0.0');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'musicop-lx-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'installed');
  const file = join(root, 'test.js');
  const revoked = [];
  const runtime = { run: t.mock.fn(async (_script, _signal, track) => track ? media : 'ready') };
  const create = () => new LxPlugins(directory, runtime, id => revoked.push(id));
  const plugins = create();
  async function install(script = content, confirm = async () => true) {
    await writeFile(file, script);
    return plugins.install(file, confirm);
  }
  async function reload() {
    const restored = create();
    await restored.load();
    return restored;
  }
  return { plugins, runtime, revoked, directory, install, reload };
}

test('LX import validates UTF-8, size and metadata before prompting and never runs a cancelled script', async t => {
  const { plugins, install, runtime, reload } = await fixture(t);
  const confirm = t.mock.fn(async () => false);
  for (const invalid of ['', '/* @version 1 */', content.replace('1.0.0', 'bad version'),
    content.replace('Test', 'Test\u202e'), content + '\0', Buffer.concat([Buffer.from(content), Buffer.of(0xff)]),
    content + ' '.repeat(2 * 1024 * 1024)]) {
    await assert.rejects(install(invalid, confirm), PluginError);
  }
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(await install(content, confirm), null);
  assert.equal(confirm.mock.callCount(), 1);
  assert.deepEqual(plugins.list(), []);
  assert.deepEqual((await reload()).list(), []);
  assert.equal(runtime.run.mock.callCount(), 0);
});

test('LX stores only public metadata in the list and persists enable, disable and removal across restarts', async t => {
  const { plugins, install, reload, runtime, revoked } = await fixture(t);
  const info = await install();
  assert.match(info.id, /^lx:[a-f0-9]{32}$/);
  assert.deepEqual(plugins.list(), [{ id: info.id, type: 'lx', name: 'Test source', version: '1.0.0', trackCount: 0, enabled: true }]);
  assert.equal(runtime.run.mock.calls[0].arguments[2], undefined);
  assert.equal(await plugins.setEnabled(info.id, 'false'), false);
  assert.equal(await plugins.setEnabled('unknown', true), false);
  assert.equal(await plugins.setEnabled(info.id, false), true);
  assert.deepEqual(revoked, [info.id]);
  const disabled = await reload();
  assert.equal(disabled.available(), false);
  assert.equal(disabled.list()[0].enabled, false);
  assert.equal(await disabled.resolve(song, new AbortController().signal), undefined);
  assert.equal(await disabled.setEnabled(info.id, true), true);
  const enabled = await reload();
  assert.equal(enabled.available(), true);
  assert.equal(runtime.run.mock.callCount(), 1);
  const result = await enabled.resolve(song, new AbortController().signal);
  assert.equal(result.url.href, media);
  assert.equal(result.pluginId, info.id);
  assert.equal(result.providerName, 'Test source · LX');
  assert.equal(await enabled.uninstall(info.id), true);
  assert.equal(await enabled.uninstall(info.id), false);
  assert.deepEqual((await reload()).list(), []);
});

test('LX rejected replacement leaves the original source intact and ignores unrelated damaged entries', async t => {
  const { plugins, install, reload, runtime, revoked, directory } = await fixture(t);
  const original = await install();
  runtime.run.mock.mockImplementationOnce(async () => { throw new Error('initialization failed'); });
  await assert.rejects(install(nextVersion, async (next, previous) => {
    assert.deepEqual(previous, original);
    assert.equal(next.id, original.id);
    assert.equal(next.version, '2.0.0');
    return true;
  }), /musicUrl/);
  assert.deepEqual(revoked, []);
  assert.deepEqual(plugins.list(), [original]);
  await writeFile(join(directory, 'lx-' + '0'.repeat(32) + '.json'), '{');
  await writeFile(join(directory, 'lx-' + '1'.repeat(32) + '.json'),
    JSON.stringify({ format: 1, source: content.replace('Test', 'Unexpected'), enabled: true }));
  const restored = await reload();
  assert.deepEqual(restored.list(), [original]);
  assert.equal((await restored.resolve(song, new AbortController().signal)).url.href, media);
});

for (const change of ['disable', 'uninstall', 'replace', 'abort']) {
  test('LX discards a late result after ' + change, async t => {
    const { plugins, install, runtime, revoked } = await fixture(t);
    const { id } = await install();
    const caller = new AbortController();
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    runtime.run.mock.mockImplementationOnce(async (_script, signal) => {
      started.resolve(signal);
      return late.promise;
    });
    const resolving = plugins.resolve(song, caller.signal);
    const signal = await started.promise;
    assert.equal(signal.aborted, false);
    if (change === 'disable') await plugins.setEnabled(id, false);
    if (change === 'uninstall') await plugins.uninstall(id);
    if (change === 'replace') assert.equal((await install(nextVersion)).id, id);
    if (change === 'abort') caller.abort();
    assert.equal(signal.aborted, true);
    assert.deepEqual(revoked, change === 'abort' ? [] : [id]);
    late.resolve(media);
    assert.equal(await resolving, undefined);
  });
}

test('LX skips invalid tracks, rejects restricted media URLs and falls through to the next source', async t => {
  const { plugins, install, runtime } = await fixture(t);
  const signal = new AbortController().signal;
  await install();
  for (const patch of [{ source: 'plugin' }, { id: 'test' }, { durationMs: 0 }]) {
    assert.equal(await plugins.resolve({ ...song, ...patch }, signal), undefined);
  }
  assert.equal(await plugins.resolve(song, AbortSignal.abort()), undefined);
  assert.equal(runtime.run.mock.callCount(), 1);
  for (const address of ['http://example.org/audio', 'https://localhost/audio', 'https://127.0.0.1/audio',
    'https://host.local/audio', 'https://example.org:8443/audio', 'file:///private/audio']) {
    runtime.run.mock.mockImplementationOnce(async () => address);
    assert.equal(await plugins.resolve(song, signal), undefined);
  }
  const backup = await install(content.replace('Test', 'Backup'));
  runtime.run.mock.mockImplementationOnce(async () => { throw new Error('source unavailable'); });
  assert.equal((await plugins.resolve(song, signal)).pluginId, backup.id);
});
