import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

if (process.platform !== 'win32') process.exit(0);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-tray-'));
const exe = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
let app;
try {
  app = await _electron.launch({
    executablePath: exe,
    args: [...(exe ? [] : [path.resolve(fileURLToPath(new URL('../', import.meta.url)))]),
      '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true', null, { polling: 100 });
  await app.evaluate(({ app, BrowserWindow, Tray }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { DesktopWindows } = load('./dist/main/desktop-windows.js');
    const update = DesktopWindows.prototype.updateTrayMenu;
    const attach = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function(menu) {
      globalThis.testMenu = menu;
      return attach.call(this, menu);
    };
    DesktopWindows.prototype.updateTrayMenu = function() {
      globalThis.testDesktop = this;
      this.trayMenuKey = '';
      return update.call(this);
    };
    try {
      BrowserWindow.getAllWindows()[0].emit('unmaximize');
    } finally {
      DesktopWindows.prototype.updateTrayMenu = update;
    }
    globalThis.initialTray = globalThis.testDesktop.tray;
    globalThis.testDesktop.setLanguage('zh-CN');
  });
  const invoke = label => app.evaluate((_, text) => {
    const item = globalThis.testMenu.items.find(i => i.label === text);
    if (!item) throw new Error('Missing tray command ' + text);
    item.click();
  }, label);
  const visible = () => app.evaluate(() => globalThis.testDesktop.primary.isVisible());
  await invoke('收起到托盘');
  assert.equal(await visible(), false);
  await app.evaluate(() => globalThis.initialTray.emit('click'));
  await invoke('播放 / 暂停');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0.2, null, { polling: 100 });
  await page.evaluate(() => document.querySelector('#window-close').click());
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 1.5, null, { polling: 100 });
  assert.equal(await visible(), false);
  await invoke('播放 / 暂停');
  await page.waitForFunction(() => document.querySelector('#audio').paused, null, { polling: 100 });
  assert.equal(await visible(), false);
  await app.evaluate(() => globalThis.initialTray.emit('click'));
  assert.equal(await visible(), true);
  await invoke('迷你播放器');
  const hidden = app.evaluate(() => new Promise(resolve => {
    globalThis.testDesktop.primary.once('hide', () => resolve(true));
    setTimeout(() => resolve(false), 3000);
  }));
  await page.evaluate(() => document.querySelector('#mini-close').click());
  assert.equal(await hidden, true);
  assert.equal(await visible(), false);
  await invoke('显示主窗口');
  assert.equal(await visible(), true);
  assert.equal(await app.evaluate(() => {
    const desktop = globalThis.testDesktop;
    desktop.setLanguage('en');
    return !desktop.mode && desktop.tray === globalThis.initialTray && !desktop.tray.isDestroyed();
  }), true);
  const closed = app.waitForEvent('close', { timeout: 12000 });
  await invoke('Quit MusiCop');
  await closed;
  app = undefined;
  console.log('Persistent tray, hidden playback, restore, mini, language and quit passed.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
