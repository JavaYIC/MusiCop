import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sampleMiniEdges } from './mini-edge-samples.mjs';
import { playerWindow } from './player-window-handle.mjs';
import { reservePalettePort } from './palette-test-port.mjs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(s => s.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-hud-'));
const file = path.join(profile, 'ui-state.json');
const blocker = createServer();
let app, page, hud, mainWin, hudWin, port;
const click = selector => page.locator(selector).click();
const toggle = '#palette-hud-toggle';
const errors = [];
const read = async () => JSON.parse(await readFile(file, 'utf8'));
const getCodes = () => hud.locator('#cards code').allTextContents();
const box = win => win.evaluate(w => w.getBounds());
const cursor = point => app.evaluate((_, p) => { globalThis.testPoint = p; }, point);
const copies = () => app.evaluate(() => globalThis.copies);
const sendColors = list => page.evaluate(input => window.music.publishPalette(input, true), list);

async function waitFor(check, name) {
  for (let i=0; i<100; i++) {
    if (await check()) return;
    await delay(50);
  }
  throw Error('Timed out: ' + name);
}

async function launch() {
  assert.notEqual((await read()).paletteBridge, true, 'Never start an isolated fixture on the live port');
  app = await _electron.launch({
    executablePath: exe, timeout: 30000,
    args: [...(exe ? [] : [root]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  await app.evaluate(({app, clipboard, screen}, [folder, testPort]) => {
    if (app.getPath('userData') !== folder || !testPort || testPort === 38461) throw Error('Not isolated');
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.account = async () => null;
    provider.homeNewSongs = provider.homePlaylists = provider.playlists = async () => [];
    provider.searchHint = async () => ({ display: 'Search', query: 'Search' });
    const service = load('./dist/main/palette-service.js').PaletteService.prototype;
    const start = service.start;
    service.start = function () { this.port = testPort; return start.call(this); };
    // No real system cursor movement or clipboard reads/writes.
    globalThis.copies = [];
    const sink = value => { globalThis.copies.push(value); };
    clipboard.writeText = sink;
    if (clipboard.writeText !== sink) throw Error('Clipboard mock unavailable');
    globalThis.testPoint = { x:10, y:10 };
    screen.getCursorScreenPoint = () => globalThis.testPoint;
  }, [profile, port]);
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  mainWin = await playerWindow(app);
  await click('#nav-plugins');
  await page.locator(toggle + ':enabled').waitFor();
}

async function findHud() {
  await waitFor(() => (hud = app.windows().find(w => w.url() === 'app://player/palette-hud.html')), 'palette window');
  hud.setDefaultTimeout(9000);
  hud.on('pageerror', error => errors.push(error.name));
  hudWin = await app.browserWindow(hud);
  await hud.locator('#cards button').first().waitFor();
  await waitFor(() => hudWin.evaluate(w => w.isVisible()), 'color cards visible');
}

async function stop(application = false) {
  const closed = app.waitForEvent('close', { timeout: 15000 });
  if (application) await app.evaluate(({ app, BrowserWindow }) => {
    const strip = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/palette-hud.html'));
    if (!strip) throw Error('Missing active palette at quit');
    // Guarantee an auxiliary-first shutdown even on systems with a different native window order.
    app.once('before-quit', () => {
      if (!strip.isDestroyed()) strip.close();
    });
    app.quit();
  });
  else await mainWin.evaluate(win => win.close());
  await closed;
  app = undefined;
}

async function layout(width) {
  const detail = await hud.locator('#cards').evaluate(el => {
    const nums = [...el.querySelectorAll('strong')];
    const labels = [...el.querySelectorAll('strong,code')];
    return {
      count: nums.length, width: innerWidth, height: innerHeight,
      sum: nums.reduce((s, node) => s + parseFloat(node.textContent), 0),
      overflow: Math.max(...labels.map(label => {
        const box = label.getBoundingClientRect();
        const button = label.parentElement.getBoundingClientRect();
        return Math.max(button.left-box.left, box.right-button.right, button.top-box.top, box.bottom-button.bottom);
      })),
    };
  });
  assert.ok(detail.count >= 1 && detail.count <= 5 && detail.overflow < .1 &&
    Math.abs(detail.sum-100)<.01 && (!width || detail.width === width), JSON.stringify(detail));
  return detail;
}

async function dragTo(destination) {
  const from = await box(hudWin);
  await cursor({ x: from.x + 20, y: from.y + 30 });
  await hud.mouse.move(20, 30);
  await hud.mouse.down();
  await delay(55);
  await cursor({ x: destination.x + Math.round(370 * 20 / from.width), y: destination.y + 30 });
  await hud.mouse.move(48, 47, { steps: 3 });
  await hud.mouse.up();
  await delay(150);
}

// Electron's rounded DIP bounds cannot establish whether a non-client frame
// is still visible or whether two native edges meet on a fractional-DPI screen.
async function checkWindowsDock(displays, original) {
  const probe = path.join(profile, 'MiniFrameProbe.exe');
  const options = { windowsHide: true, timeout: 10000 };
  execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
    '/nologo', '/platform:x64', '/main:MiniFrameProbe', '/out:' + probe,
    path.join(root, 'scripts', 'MiniFrame.cs'), path.join(root, 'scripts', 'MiniFrameProbe.cs'),
  ], options);
  const id = win => win.evaluate(w => String(w.getNativeWindowHandle().readUInt32LE()));
  const handles = [await id(mainWin), await id(hudWin)];
  const check = side => execFileSync(probe, [...handles, side], options);
  const command = value => page.evaluate(cmd => window.music.desktopCommand(cmd), value);
  const move = async point => {
    const before = await box(mainWin);
    await cursor({ x:before.x+30, y:before.y+12 });
    await command('cover-move');
    await cursor({ x:point.x+30, y:point.y+12 });
    await command('cover-drag');
    await command('cover-release');
  };
  for (const { area, scale } of displays) {
    for (let step = 0; step < 4; step++) {
      await move({ x:area.x+126+step, y:area.y+148+step });
      check('above');
      const [width, height] = await mainWin.evaluate(w => w.getContentSize());
      assert.ok(Math.abs(width-original.width) <= 1 && Math.abs(height-original.height) <= 1,
        'Repeated dragging changed the mini size at scale ' + scale);
    }
    if (process.argv.includes('--sample-edges')) await sampleMiniEdges(app, mainWin, probe, scale);
    await move({ x:area.x+102, y:area.y+3 });
    check('below');
  }
  await move(original);
  check('above');
  console.log('Physical client clip, no size drift, both seamless edges passed on', displays.length, 'displays.');
  return async () => {
    handles[0] = await id(mainWin);
    check('normal');
  };
}

try {
  const queue = ['morning','shore','lantern'].map(id => ({
    song: { id, source: 'demo', title: id, artist: 'MusiCop', album: '', durationMs: 24000 }, fromAccount: false,
  }));
  await writeFile(file, JSON.stringify({
    appearance: { coverTone:'off', skin:'default', theme:'dark', language:'zh-CN' },
    library: { lastSelection: { ...queue[0], queue, index:0, positionMs:3200 } },
  }));
  port = await reservePalettePort(blocker);
  await launch();
  assert.equal(await page.getAttribute(toggle, 'aria-checked'), 'false');
  assert.equal(app.windows().filter(win => win.url().endsWith('palette-hud.html')).length, 0);
  await click(toggle);
  await findHud();
  const first = await getCodes();
  assert.equal(first.length, 5);
  assert.equal((await read()).paletteHud, true);
  assert.equal((await read()).paletteBridge, undefined);
  assert.equal(await page.evaluate(() => window.music.paletteBridge('status')), 'off');
  assert.equal(await hud.evaluate(() => typeof window.music), 'undefined');
  assert.equal(await hud.evaluate(() => typeof window.require), 'undefined');
  assert.ok(await hudWin.evaluate(w => w.isAlwaysOnTop() && !w.isResizable()));
  console.log('Standalone paused palette', await layout());
  await hud.locator('#cards button').first().click();
  await hud.locator('.feedback').waitFor();
  assert.deepEqual(await copies(), [first[0]]);
  assert.equal(await hud.evaluate(() => window.paletteHud.copy('untrusted')), false);
  await hud.locator('.feedback').waitFor({state:'detached'});
  assert.equal(await page.evaluate(() => document.getElementById('audio').paused), true);
  await mainWin.evaluate(win => win.minimize());
  await waitFor(() => mainWin.evaluate(win => win.isMinimized()), 'main window minimizes');
  assert.ok(await hudWin.evaluate(win => win.isVisible()));
  await mainWin.evaluate(win => win.restore());
  await waitFor(() => mainWin.evaluate(win => !win.isMinimized()), 'main window restores');
  for (const language of ['en', 'zh-CN']) {
    await page.evaluate(async lang => {
      const { appearance } = await window.music.uiState();
      await window.music.saveAppearance({ ...appearance, language:lang });
    }, language);
    await hud.waitForFunction(lang => document.documentElement.lang === lang, language);
    assert.equal((await hud.locator('button').first().getAttribute('aria-label')).startsWith(language === 'en' ? 'Copy' : '复制'), true);
  }
  await click('#palette-toggle');
  await page.locator('[data-plugin-id="cover-palette-bridge"][data-state=waiting]').waitFor();
  assert.deepEqual(await getCodes(), first);
  await new Promise(resolve => blocker.close(resolve));
  await page.locator('[data-plugin-id="cover-palette-bridge"][data-state=listening]').waitFor();
  const snapshot = async () => (await (await fetch('http://127.0.0.1:'+port+'/v1/palette',
    { signal: AbortSignal.timeout(3000) })).json()).colors.map(c => c.hex);
  assert.deepEqual(await snapshot(), first);
  await click('#next-track');
  await waitFor(async () => {
    const codes = await getCodes();
    return codes.length && codes[0] !== first[0];
  }, 'changed cover');
  await page.waitForFunction(() => !document.querySelector('audio').paused && document.querySelector('audio').currentTime > .2);
  await click('#play-toggle');
  const second = await getCodes();
  assert.deepEqual(await snapshot(), second);
  assert.deepEqual(await page.locator('#palette-swatches code').allTextContents(), second);
  assert.deepEqual(await page.locator('#palette-swatches small').allTextContents(), await hud.locator('strong').allTextContents());
  console.log('Playback and both switches, port conflict, preview, copy and identical v1 colors passed.');
  await click('#palette-toggle');
  await page.locator('[data-plugin-id="cover-palette-bridge"][data-state=off]').waitFor();
  await assert.rejects(snapshot());
  assert.deepEqual(await getCodes(), second);
  for (let count = 1; count<=5; count++) {
    const colors = ['#141414','#FFFFFF','#747474','#909090','#0066CC'].slice(0,count)
      .map(hex => ({ hex, weight: 1/count }));
    await sendColors(colors);
    await waitFor(async () => (await getCodes()).length === count, 'count ' + count);
    await layout();
    await hud.waitForFunction(width => innerWidth === width, Math.max(126, 20 + 70 * count));
    await layout(Math.max(126, 20 + 70 * count));
    assert.deepEqual(await getCodes(), colors.map(c=>c.hex));
  }
  await sendColors([{ hex:'#BADBAD', weight:0 }]);
  assert.equal((await getCodes()).length, 5);
  await sendColors([]);
  await waitFor(async () => !await hudWin.evaluate(w => w.isVisible()), 'hide empty');
  await sendColors(second.map(hex => ({ hex, weight:1/second.length })));
  await findHud();
  assert.deepEqual(await getCodes(), second);
  console.log('1 to 5 cards, missing art, malformed color rejection and reappearance passed.');
  const area = await mainWin.evaluate(w => {
    const b = w.getBounds();
    return { x:b.x, y:b.y };
  });
  const firstArea = await app.evaluate(({ screen }, point) => screen.getDisplayNearestPoint(point).workArea, area);
  const displays = await app.evaluate(({ screen }) => screen.getAllDisplays().map(d => ({
    area:d.workArea, scale:d.scaleFactor,
  })));
  for (const { area, scale } of displays) {
    const target = { x:area.x + 116, y:area.y + 161 };
    await dragTo(target);
    const bounds = await box(hudWin);
    assert.ok(Math.abs(bounds.x-target.x) <= 1 && Math.abs(bounds.y-target.y) <= 1, JSON.stringify({target,bounds}));
    await layout();
    await dragTo({ x:area.x + 6, y:area.y + 5 });
    const snapped = await box(hudWin);
    assert.ok(Math.abs(snapped.x-area.x)<=1 && Math.abs(snapped.y-area.y)<=1, JSON.stringify({area,snapped}));
    console.log('Real display placement and edge snap', area.width, area.height, 'scale', scale);
  }
  const free = { x:firstArea.x + 76, y:firstArea.y + 369 };
  await dragTo(free);
  const pos = await box(hudWin);
  assert.equal(pos.x, free.x);
  assert.equal(pos.y, free.y);
  assert.deepEqual(await copies(), [first[0]]);
  await click('#window-mini');
  await page.waitForFunction(() => document.querySelector('#mini-restore') && window.innerWidth < 800);
  mainWin = await playerWindow(app);
  const mini = {x:firstArea.x + 147, y:firstArea.y + 265, width:280, height: 120};
  await mainWin.evaluate((w,b) => w.setBounds(b), mini);
  await delay(180);
  await dragTo({x:mini.x, y:mini.y-88});
  const stuck = await box(hudWin);
  assert.equal(stuck.width, mini.width, JSON.stringify(stuck));
  assert.equal(stuck.x,mini.x);
  assert.equal(stuck.y + stuck.height, mini.y);
  assert.equal(await hud.locator('#strip').evaluate(s => getComputedStyle(s).borderBottomLeftRadius), '0px');
  await layout(280);
  const checkRestored = process.platform === 'win32' ? await checkWindowsDock(displays, mini) : undefined;
  const top = { ...mini, y:firstArea.y+5, x:mini.x+30, width:356 };
  await mainWin.evaluate((w,b) => w.setBounds(b), top);
  await waitFor(async () => {
    const b = await box(hudWin);
    return b.width === top.width && b.x === top.x && b.y === top.y + top.height;
  }, 'mini player dock and flip');
  assert.equal(await hud.locator('#strip').evaluate(s => getComputedStyle(s).borderTopLeftRadius), '0px');
  // A small adjustment inside the release threshold must not accidentally detach it.
  await dragTo({ x: top.x + 20, y: top.y + top.height + 24 });
  assert.equal((await box(hudWin)).x, top.x);
  await dragTo(free);
  assert.equal((await box(hudWin)).x, free.x);
  assert.equal((await box(hudWin)).width, pos.width);
  assert.equal(await hud.locator('#strip').evaluate(s => getComputedStyle(s).borderTopLeftRadius), '18px');
  await page.evaluate(() => window.music.desktopCommand('normal'));
  await page.waitForFunction(() => window.innerWidth >= 820);
  mainWin = await playerWindow(app);
  await checkRestored?.();
  assert.deepEqual(await copies(), [first[0]]);
  console.log('Drag without accidental copy, docking, narrow layout, automatic flip and detaching passed.');
  await app.evaluate(({app, BrowserWindow, dialog}) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const audio = load('./dist/main/remote-audio.js').RemoteAudio.prototype;
    const property = Object.getOwnPropertyDescriptor(audio, 'activeDownload');
    const show = dialog.showMessageBox;
    // A simulated transfer lets the real close guard cancel shutdown without prompting the user.
    Object.defineProperty(audio, 'activeDownload', { configurable: true, get: () => ({}) });
    dialog.showMessageBox = async () => {
      Object.defineProperty(audio, 'activeDownload', property);
      dialog.showMessageBox = show;
      globalThis.testQuitCancelled = true;
      return { response: 0 };
    };
    const strip = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/palette-hud.html'));
    app.once('before-quit', () => {
      if (!strip.isDestroyed()) strip.close();
    });
    app.quit();
  });
  await waitFor(() => hud.isClosed(), 'first strip closed before cancel');
  await waitFor(() => app.evaluate(() => globalThis.testQuitCancelled), 'cancel in download prompt');
  await findHud();
  assert.equal((await read()).paletteHud, true);
  assert.deepEqual(await getCodes(), second);
  console.log('Cancelling application quit restores colors after an auxiliary-first close.');
  await stop(true);
  assert.equal((await read()).paletteHud, true);
  assert.equal((await read()).paletteBridge, undefined);
  assert.equal((await read()).library.lastSelection.queue.length, 3);
  await launch();
  await findHud();
  assert.deepEqual(await getCodes(), second);
  assert.deepEqual(await box(hudWin), pos);
  await click('#window-mini');
  await page.waitForFunction(() => window.innerWidth < 800);
  mainWin = await playerWindow(app);
  const fromMini = await box(mainWin);
  await cursor({x:fromMini.x+25, y:fromMini.y+14});
  await page.evaluate(() => window.music.desktopCommand('cover-move'));
  await cursor({x:pos.x+28, y:pos.y-fromMini.height+15});
  await page.evaluate(() => window.music.desktopCommand('cover-drag'));
  await page.evaluate(() => window.music.desktopCommand('cover-release'));
  await waitFor(async () => {
    const m = await box(mainWin), h = await box(hudWin);
    return m.x === pos.x && m.x === h.x && m.width === h.width && m.y + m.height === h.y;
  }, 'reverse docking from mini player');
  await page.evaluate(() => window.music.desktopCommand('normal'));
  await page.waitForFunction(() => window.innerWidth >= 820);
  mainWin = await playerWindow(app);
  console.log('Minimized main, localized controls and reverse attachment passed.');
  await click('#palette-hud-reset');
  await waitFor(async () => (await box(hudWin)).x !== free.x, 'position reset');
  await click(toggle);
  await waitFor(() => hud.isClosed(), 'destroy when disabled');
  // The privacy switch hides the window immediately, ahead of the durable profile write.
  await page.locator(toggle + ':enabled[aria-checked=false]').waitFor();
  assert.equal((await read()).paletteHud, undefined);
  await click('#palette-toggle');
  await page.locator('[data-plugin-id="cover-palette-bridge"][data-state=listening]').waitFor();
  await waitFor(async () => (await snapshot()).length > 0, 'restart bridge alone');
  await click(toggle);
  await findHud();
  assert.deepEqual(await getCodes(),await snapshot());
  await hudWin.evaluate(w => w.close());
  await page.locator(toggle+'[aria-checked=false]').waitFor();
  assert.deepEqual(await snapshot(), second);
  await click('#palette-toggle');
  await stop();
  assert.equal((await read()).paletteHud, undefined);
  assert.deepEqual(errors, []);
  console.log('Cold restart, saved position, reset, opt out and live bridge after HUD closes passed.');
} finally {
  if (blocker.listening) blocker.close();
  if (app) await app.close().catch(() => {});
  const dir = await realpath(profile);
  if (path.dirname(dir) === await realpath(tmpdir()) && /^musicop-hud-\w{6}$/.test(path.basename(dir))) {
    await rm(dir, { recursive:true, force:true, maxRetries:2 });
  }
}
