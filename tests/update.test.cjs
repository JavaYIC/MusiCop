const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { updateSession } = require('../.test-build/main/update-session.js');

const available = version => ({ isUpdateAvailable: true, updateInfo: { version } });
function scenario(t, ready = async () => true) {
  const history = [];
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates: t.mock.fn(async () => available('1.2.3')),
    downloadUpdate: t.mock.fn(async () => ['test-package']),
    quitAndInstall: t.mock.fn(),
  });
  const session = updateSession(updater, state => history.push(state), ready);
  return { session, updater, history };
}

test('only a successful save permits restart, repeated clicks share one install', async t => {
  const gate = Promise.withResolvers();
  let saved = false;
  const { session, updater, history } = scenario(t, async () => {
    await gate.promise;
    return saved;
  });
  assert.equal((await session.install()).kind, 'unavailable');
  await Promise.all([session.check(), session.check()]);
  assert.equal(updater.checkForUpdates.mock.callCount(), 1);
  const pending = session.install();
  assert.equal(pending, session.install());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updater.downloadUpdate.mock.callCount(), 1);
  for (const percent of [33.5, Number.NaN, -5, 24, 99, 101]) updater.emit('download-progress', { percent });
  assert.deepEqual(history.filter(state => state.kind === 'downloading').map(state => state.percent), [0, 33, 99]);
  assert.equal(updater.quitAndInstall.mock.callCount(), 0);
  gate.resolve();
  assert.match((await pending).message, /保存/);
  assert.equal(updater.quitAndInstall.mock.callCount(), 0);
  saved = true;
  assert.equal((await session.install()).percent, 100);
  assert.equal(updater.quitAndInstall.mock.callCount(), 1);
  assert.deepEqual(updater.quitAndInstall.mock.calls[0].arguments, [true, true]);
  updater.emit('download-progress', { percent: 7 });
  assert.equal(session.status().percent, 100);
});

test('a newer release found during a click needs a new confirmation', async t => {
  const { session, updater } = scenario(t);
  await session.check();
  const next = Promise.withResolvers();
  updater.checkForUpdates.mock.mockImplementation(() => next.promise);
  const check = session.check();
  const install = session.install();
  next.resolve(available('1.2.4'));
  await check;
  assert.deepEqual(await install, { kind: 'available', version: '1.2.4' });
  assert.equal(updater.downloadUpdate.mock.callCount(), 0);
  assert.equal(updater.quitAndInstall.mock.callCount(), 0);
});

test('offline checks, empty downloads and late updater errors stay retryable', async t => {
  const { session, updater } = scenario(t);
  await session.check();
  updater.checkForUpdates.mock.mockImplementationOnce(() => { throw new Error('offline'); });
  await session.check();
  assert.equal(session.status().kind, 'available');
  for (const download of [
    async () => [],
    async () => { throw new Error('network'); },
    async () => { updater.emit('error', new Error('verification')); return ['bad']; },
  ]) {
    updater.downloadUpdate.mock.mockImplementationOnce(download);
    assert.equal((await session.install()).kind, 'error');
    assert.equal(updater.quitAndInstall.mock.callCount(), 0);
  }
  updater.quitAndInstall.mock.mockImplementationOnce(() => { throw new Error('restart failed'); });
  assert.equal((await session.install()).kind, 'error');
  assert.equal((await session.install()).percent, 100);
  assert.equal(updater.quitAndInstall.mock.callCount(), 2);
});

test('restart cannot interrupt an active song download and succeeds after completion', async t => {
  let active = true;
  const { session, updater } = scenario(t, async () => active ? 'download-active' : true);
  await session.check();
  const blocked = await session.install();
  assert.equal(blocked.kind, 'error');
  assert.match(blocked.message, /歌曲下载/);
  assert.equal(updater.quitAndInstall.mock.callCount(), 0);
  active = false;
  assert.equal((await session.install()).percent, 100);
  assert.equal(updater.quitAndInstall.mock.callCount(), 1);
});
