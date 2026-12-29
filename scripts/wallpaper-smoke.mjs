// Windows fixture. Read the native desktop once, then replace the write boundary
// with three in-memory displays BEFORE selecting folders or enabling the plugin.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(s => s.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-walls-'));
const common = path.join(profile, 'landscape');
const portrait = path.join(profile, 'portrait');
const row = '[data-plugin-id=cover-wallpaper]';
const errors = [];
let app, page;
const click = selector => page.locator(selector + ':enabled').click();
const count = () => app.evaluate(() => globalThis.wallTest.writes.length);
const status = () => page.evaluate(() => window.music.wallpaper({ action: 'status' }));
const waitFor = async (selector, n) => page.waitForFunction(([selector, n]) =>
  document.querySelectorAll(selector).length === n, [selector, n], { polling: 60 });
const active = () => waitFor('.display[data-state=managed]', 3);

async function checkLayout() {
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const width of [820, 1321, 1920]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 1, mobile: false });
      await page.waitForFunction(w => innerWidth === w, width);
      const result = await page.locator(row).evaluate(section => {
        const extents = section.getBoundingClientRect();
        const controls = [...section.querySelectorAll('button, input')].map(b => b.getBoundingClientRect());
        const overlap = controls.some((a, i) => controls.slice(i + 1).some(b =>
          Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
          Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1));
        return {
          overflow: section.scrollWidth - section.clientWidth,
          inside: controls.every(b => b.left >= extents.left - 1 && b.right <= extents.right + 1),
          overlap, controls: controls.length,
        };
      });
      assert.ok(result.controls >= 14 && result.overflow <= 1 && result.inside && !result.overlap, JSON.stringify(result));
    }
    await cdp.send('Emulation.clearDeviceMetricsOverride');
  } finally { await cdp.detach(); }
}

try {
  const queue = ['morning', 'shore', 'lantern'].map(id => ({
    song: { id, source: 'demo', title: id, artist: 'MusiCop', album: '', durationMs: 24000 }, fromAccount: false,
  }));
  await mkdir(common);
  await mkdir(portrait);
  await writeFile(path.join(profile, 'ui-state.json'), JSON.stringify({
    appearance: { coverTone: 'off', skin: 'default', language: 'zh-CN' },
    library: { lastSelection: { ...queue[0], queue, index: 0, positionMs: 1800 } },
  }));
  app = await _electron.launch({
    executablePath: exe, timeout: 30000,
    args: [...(exe ? [] : [root]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  const realCount = await app.evaluate(async ({ app, dialog, nativeImage }, [folder, shared, tall]) => {
    if (app.getPath('userData') !== folder || process.platform !== 'win32') throw Error('Requires isolated Windows player');
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const host = load('./dist/main/wallpaper-native.js').nativeWallpapers;
    const fs = load('node:fs'), path = load('node:path');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.account = async () => null;
    provider.homeNewSongs = provider.homePlaylists = provider.playlists = async () => [];
    provider.searchHint = async () => ({ display: 'Search', query: 'Search' });
    const onboard = (await host.desktop()).screens.length;
    const screens = [[3440, 1440], [2160, 3840], [1920, 1080]].map(([width, height], n) => ({
      id: String(n + 1).repeat(24), width, height, x: n * 3500, y: 0, primary: !n,
      current: path.join(folder, 'original-' + n + '.jpg'), available: true, outcome: '',
    }));
    const data = globalThis.wallTest = { screens, writes: [], choice: shared, scans: 0 };
    host.desktop = async (changes = []) => {
      for (const change of changes) {
        const m = screens.find(item => item.id === change.id);
        if (m?.current !== change.expected || !change.file.startsWith(folder + path.sep)) throw Error('Unsafe fixture');
        m.current = change.file;
        data.writes.push(change.id);
      }
      return { screens: structuredClone(screens), blocked: '' };
    };
    const analyze = host.samples.bind(host);
    host.samples = (files, signal) => { data.scans += files.length; return analyze(files, signal); };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [data.choice] });
    for (const dir of [shared, tall]) {
      const [width, height] = dir === shared ? [160, 90] : [90, 160];
      for (const [n, color] of [[20, 40, 180], [200, 100, 40], [80, 150, 60], [240, 245, 248]].entries()) {
        const raw = Buffer.alloc(width * height * 4, Buffer.from([...color, 255]));
        fs.writeFileSync(path.join(dir, n + '.png'), nativeImage.createFromBitmap(raw, { width, height }).toPNG());
      }
    }
    return onboard;
  }, [profile, common, portrait]);
  assert.ok(realCount > 0);
  console.log('Read-only Windows helper check passed for', realCount, 'physical displays.');
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await click('#nav-plugins');
  assert.equal(await page.locator('#wallpaper-toggle:enabled').getAttribute('aria-checked'), 'false');
  await click('#wallpaper-toggle');
  await waitFor('.display', 3);
  await click('#wallpaper-choose');
  await page.waitForFunction(() => document.querySelector('#wallpaper-total')?.textContent.includes('4'));
  await click('[data-target=all]');
  await app.evaluate((_, dir) => { globalThis.wallTest.choice = dir; }, portrait);
  await click('.display:nth-child(2) .choose-screen');
  await page.waitForFunction(() => document.querySelector('#wallpaper-total')?.textContent.includes('8'));
  const ready = await status();
  assert.equal(ready.phase, 'paused');
  assert.equal(ready.screens[1].folder, portrait);
  assert.ok(ready.screens.every(m => m.count === 4));
  assert.equal(await count(), 0);
  await click('#wallpaper-refresh');
  await waitFor(row + '[data-state=paused]', 1);
  assert.equal(await app.evaluate(() => globalThis.wallTest.scans), 8);
  assert.equal(await page.getAttribute('#palette-toggle', 'aria-checked'), 'false');
  assert.equal(await page.getAttribute('#palette-hud-toggle', 'aria-checked'), 'false');
  console.log('Fresh profile off, isolated folders, native sampling, cache reuse and no changes while paused passed.');

  await click('#play-toggle');
  await active();
  await waitFor('#wallpaper-ready', 1);
  assert.equal(await count(), 3);
  assert.ok(await page.locator('#audio').evaluate(audio => !audio.paused && audio.currentTime > 0));
  const first = (await status()).screens.map(m => m.image);
  assert.notEqual(first[0], first[2]);
  assert.equal(await app.evaluate((_, dir) => globalThis.wallTest.screens[1].current.startsWith(dir), portrait), true);
  await click('#wallpaper-shuffle');
  await page.locator('#wallpaper-shuffle:enabled').waitFor();
  assert.notDeepEqual((await status()).screens.map(m => m.image), first);
  await click('[data-match=dominant]');
  await click('[data-match=palette]');
  await click('[data-target=selected]');
  await waitFor('.display[data-state=managed]', 0);
  await click('.display:nth-child(2) input');
  await waitFor('.display[data-state=managed]', 1);
  await checkLayout();
  await click('[data-target=all]');
  await active();
  await app.evaluate((_, f) => { globalThis.wallTest.screens[1].current = f; }, path.join(profile, 'manual.png'));
  await click('#next-track');
  await waitFor('.display[data-state=protected]', 1);
  assert.equal((await status()).screens[1].state, 'protected');
  await click('.resume');
  await active();
  await click('#play-toggle');
  await waitFor(row + '[data-state=paused]', 1);
  await click('#wallpaper-toggle');
  await page.locator('#wallpaper-toggle[aria-checked=false]:enabled').waitFor();
  assert.equal(await app.evaluate((_, f) => globalThis.wallTest.screens[1].current === f, path.join(profile, 'manual.png')), true);
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'cover-wallpaper-restore.json'), 'utf8')), {});
  console.log('Start, next set, variation, per-screen controls, manual override, resume and disable restore passed at 820/1321/1920.');
  await click('#wallpaper-toggle');
  await waitFor(row + '[data-state=paused]', 1);
  await click('#wallpaper-restore-exit');
  await page.locator('#wallpaper-restore-exit:checked:enabled').waitFor();
  await click('#play-toggle');
  await active();
  assert.equal(Object.keys(JSON.parse(await readFile(path.join(profile, 'cover-wallpaper-restore.json'), 'utf8'))).length, 3);
  const closed = app.waitForEvent('close', { timeout: 15000 });
  await app.evaluate(({ app }) => app.quit());
  await closed;
  app = undefined;
  const settings = JSON.parse(await readFile(path.join(profile, 'cover-wallpaper.json'), 'utf8'));
  assert.ok(settings.enabled && settings.restoreExit && settings.restore);
  assert.equal(settings.target, 'all');
  assert.equal(settings.monitors['2'.repeat(24)].folder, portrait);
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'cover-wallpaper-restore.json'), 'utf8')), {});
  assert.deepEqual(errors, []);
  console.log('Explicit application quit drained all three restore entries and preserved settings.');
} finally {
  if (app) await app.close().catch(() => {});
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-walls-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true });
  }
}
