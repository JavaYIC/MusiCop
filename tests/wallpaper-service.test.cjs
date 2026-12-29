const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { test } = require('node:test');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { WallpaperService } = require('../.test-build/main/wallpaper-service.js');
const { settingsFrom, editSettings } = require('../.test-build/main/wallpaper-settings.js');

const id = n => String(n).repeat(24);
const blue = [{ hex: '#3278CF', weight: 1 }];
const red = [{ hex: '#D94B27', weight: 1 }];
const screen = n => ({
  id: id(n), primary: n === 1, x: 1920 * (n - 1), y: 0, width: 1920, height: 1080,
  current: 'D:\\originals\\' + n + '.jpg', available: true, outcome: '',
});
const windows = { skip: process.platform !== 'win32' };
async function until(check) {
  for (let n = 0; n < 120; n++) {
    if (check()) return;
    await delay(25);
  }
  assert.fail('Wallpaper did not reach the expected state');
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'musicop-wall-test-'));
  const screens = [screen(1), screen(2), screen(3)];
  const writes = [];
  const host = {
    async desktop(changes = []) {
      for (const request of changes) {
        const display = screens.find(m => m.id === request.id);
        assert.equal(display.current, request.expected);
        display.current = request.file;
        writes.push(request.file);
      }
      return { blocked: '', screens: structuredClone(screens) };
    },
    async samples(files) {
      return files.map(file => ({ width: 1920, height: 1080,
        colors: path.basename(file).includes('blue') ? blue : red }));
    },
  };
  const service = new WallpaperService(root, host, () => {});
  t.after(async () => {
    await service.close();
    const real = await fs.realpath(root);
    if (path.dirname(real) === await fs.realpath(tmpdir()) && /^musicop-wall-test-\w{6}$/.test(path.basename(real))) {
      await fs.rm(real, { recursive: true, force: true });
    }
  });
  await fs.writeFile(path.join(root, 'blue.jpg'), 'blue');
  await fs.writeFile(path.join(root, 'red.jpg'), 'red');
  const act = (action, value, id) => service.command({ action, value, id });
  const start = async () => {
    await act('enable', true);
    await service.command({ action: 'choose' }, root);
    await until(() => service.view().phase === 'paused' && service.view().done === 2);
  };
  return { service, act, host, root, writes, screens, start };
}

test('settings reject renderer paths, unknown targets and forged monitor keys', () => {
  const defaults = settingsFrom(undefined);
  assert.equal(defaults.enabled, false);
  assert.throws(() => editSettings(defaults, { action: 'choose', folder: 'D:\\private' }));
  assert.throws(() => editSettings(defaults, { action: 'enable', value: 1 }));
  assert.throws(() => editSettings(defaults, { action: 'select', id: '__proto__', value: true }));
  assert.throws(() => settingsFrom({ ...defaults, target: 'broadcast' }));
  assert.throws(() => settingsFrom({ ...defaults, folder: '\\\\server\\folder' }));
  assert.equal(editSettings(defaults, { action: 'choose' }, 'D:\\walls').folder, 'D:\\walls');
});

test('preselecting, pausing, bad palettes, out-of-order messages and rapid skips cannot apply stale art', windows, async t => {
  const { service, root, writes, start } = await fixture(t);
  await start();
  service.frame({ sequence: 1, playing: false, colors: red });
  service.frame({ sequence: 2, playing: true, colors: red });
  service.frame({ sequence: 3, playing: true, colors: blue, next: red });
  service.frame({ sequence: 2, playing: true, colors: red });
  service.frame({ sequence: 4, playing: true, colors: [{ hex: '#ffffff', weight: 0 }] });
  await until(() => service.view().prepared);
  assert.deepEqual(writes, [path.join(root, 'blue.jpg')]);
  service.frame({ sequence: 5, playing: false, colors: red });
  service.frame({ sequence: 6, playing: true, colors: [] });
  await delay(320);
  assert.equal(writes.length, 1);
  service.frame({ sequence: 7, playing: true, colors: red });
  await until(() => writes.length === 2);
  assert.equal(writes[1], path.join(root, 'red.jpg'));
  assert.equal(JSON.stringify(service.view()).includes('originals'), false);
});

test('each display gets its own library, deselection and disabling restore only managed backgrounds', windows, async t => {
  const { service, root, screens, writes, start, act } = await fixture(t);
  await start();
  await act('target', 'all');
  const alt = path.join(root, 'second');
  await fs.mkdir(alt);
  await fs.writeFile(path.join(alt, 'other.jpg'), 'portrait');
  await service.command({ action: 'choose', id: id(2) }, alt);
  await until(() => service.view().done === 3);
  service.frame({ sequence: 1, playing: true, colors: blue });
  await until(() => writes.length === 3);
  assert.equal(screens[1].current, path.join(alt, 'other.jpg'));
  await act('select', true, id(1));
  await act('target', 'selected');
  assert.equal(screens[1].current, screen(2).current);
  assert.equal(screens[2].current, screen(3).current);
  screens[0].current = 'D:\\manual.jpg';
  await act('shuffle');
  assert.equal(service.view().screens[0].state, 'protected');
  await act('resume', undefined, id(1));
  assert.equal(service.view().screens[0].state, 'managed');
  await act('enable', false);
  assert.equal(screens[0].current, 'D:\\manual.jpg');
  assert.equal(service.view().phase, 'off');
  await assert.rejects(act('select', true, id(9)));
});

test('an unplugged display is restored on reconnect, even if the plugin was disabled', windows, async t => {
  const { service, screens, writes, start, act } = await fixture(t);
  await start();
  await act('target', 'all');
  service.frame({ sequence: 1, playing: true, colors: blue });
  await until(() => writes.length === 3);
  const unplugged = screens.pop();
  await act('enable', false);
  assert.notEqual(unplugged.current, screen(3).current);
  screens.push(unplugged);
  service.displaysChanged();
  await until(() => unplugged.current === screen(3).current);
  assert.equal(writes.length, 6);
});

test('a pause while reading the OS cancels the pending write, a blocked desktop is left alone', windows, async t => {
  const { service, start, host, writes, act } = await fixture(t);
  await start();
  const original = host.desktop;
  let release;
  host.desktop = async changes => {
    if (!changes) await new Promise(done => { release = done; });
    return original(changes);
  };
  service.frame({ sequence: 1, playing: true, colors: blue });
  await until(() => !!release);
  service.frame({ sequence: 2, playing: false, colors: blue });
  release();
  await act('status');
  host.desktop = async changes => ({ ...await original(changes), blocked: 'slideshow' });
  service.frame({ sequence: 3, playing: true, colors: blue });
  await until(() => service.view().blocked === 'dynamic');
  assert.deepEqual(writes, []);
});

test('exit restore is opt-in, independent of the disable preference and survives a restart', windows, async t => {
  const { service, host, root, start, act, screens, writes } = await fixture(t);
  await start();
  await act('restore', false);
  service.frame({ sequence: 1, playing: true, colors: blue });
  await until(() => writes.length === 1);
  await service.close();
  assert.equal(screens[0].current, path.join(root, 'blue.jpg'));
  const reopened = new WallpaperService(root, host, () => {});
  assert.equal((await reopened.command({ action: 'status' })).enabled, true);
  await reopened.command({ action: 'restoreExit', value: true });
  await reopened.close();
  assert.equal(screens[0].current, screen(1).current);
});

test('a manual override survives unplugging, exit restore, startup and the next song', windows, async t => {
  const { service, host, root, start, act, screens, writes } = await fixture(t);
  await start();
  await act('target', 'all');
  await act('restoreExit', true);
  service.frame({ sequence: 1, playing: true, colors: blue });
  await until(() => writes.length === 3);
  screens[2].current = 'D:\\manual.jpg';
  await act('shuffle');
  const removed = screens.pop();
  await act('match', 'dominant');
  screens[1].current = 'D:\\second.jpg';
  await service.close();
  assert.equal(screens[0].current, screen(1).current);
  screens.push(removed);
  const reopened = new WallpaperService(root, host, () => {});
  const view = await reopened.command({ action: 'status' });
  assert.deepEqual(view.screens.map(m => m.state), ['idle', 'protected', 'protected']);
  reopened.frame({ sequence: 1, playing: true, colors: red });
  await until(() => screens[0].current === path.join(root, 'red.jpg'));
  assert.equal(screens[1].current, 'D:\\second.jpg');
  assert.equal(screens[2].current, 'D:\\manual.jpg');
  await reopened.close();
});

test('a malformed restore journal blocks writes without replacing the journal', windows, async t => {
  const { service, host, root, writes } = await fixture(t);
  await service.close();
  const file = path.join(root, 'cover-wallpaper-restore.json');
  await fs.writeFile(file, '{');
  const reopened = new WallpaperService(root, host, () => {});
  assert.equal((await reopened.command({ action: 'status' })).blocked, 'storage');
  await assert.rejects(reopened.command({ action: 'enable', value: true }));
  await reopened.close();
  assert.equal(await fs.readFile(file, 'utf8'), '{');
  assert.deepEqual(writes, []);
});
