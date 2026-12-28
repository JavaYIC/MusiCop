import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(s => s.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-shell-'));
let app;
try {
  app = await _electron.launch({
    executablePath: exe,
    args: [...(exe ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.setDefaultTimeout(15000);
  const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await ready();
  const cdp = await page.context().newCDPSession(page);
  const resize = async (width, height) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  const click = selector => page.locator(selector).click();

  // Only replace the providers in this disposable process. The bridge,
  // search history, keyboard shortcuts and application UI run normally.
  await app.evaluate(({ app }) => {
    const req = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = req('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.searchHint = async () => ({ display: '试试这首歌 · 推荐', query: 'Search fixture' });
    provider.search = async query => [{ source: 'netease', id: '401', title: query, artist: 'QA', album: '', durationMs: 120000 }];
  });
  await page.reload();
  await ready();
  await page.waitForFunction(() => document.querySelector('#search-input').placeholder === '试试这首歌 · 推荐');
  assert.equal(await page.locator('#search-shortcut, .search kbd').count(), 0);
  const input = page.locator('#search-input');
  await page.keyboard.press('Control+k');
  assert.ok(await input.evaluate(el => document.activeElement === el));
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'Search fixture');
  assert.deepEqual(await page.evaluate(async () => (await window.music.uiState()).library.searchHistory), []);
  await input.press('Enter');
  await page.locator('#search-results .track-title').filter({ hasText: 'Search fixture' }).waitFor();
  await page.waitForFunction(async () => (await window.music.uiState()).library.searchHistory[0] === 'Search fixture');
  await click('#show-sample');
  await page.waitForFunction(() => document.querySelector('#search-input').value === '');
  await click('#app-settings');
  await page.locator('#appearance-settings-dialog .appearance-tab').filter({ hasText: '皮肤' }).click();
  await click('#skin-material');
  await click('#skin-configure');
  await page.locator('#material-dialog[open]').waitFor();
  await click('button[data-scheme="dynamic-default-dark"]');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  for (const [width, height] of [[820, 560], [1039, 643], [1405, 875]]) {
    await resize(width, height);
    const layout = await page.evaluate(() => {
      const $ = sel => document.querySelector(sel);
      const centers = [...document.querySelectorAll('.title-tools button, .window-controls button')]
        .map(el => el.getBoundingClientRect()).filter(box => box.width && box.height).map(box => box.y + box.height / 2);
      const color = sel => getComputedStyle($(sel)).backgroundColor;
      const bounds = sel => $(sel).getBoundingClientRect();
      const middle = ['play-mode', 'previous-track', 'play-toggle', 'next-track', 'desktop-lyrics-toggle']
        .map(id => bounds('#' + id)).map(b => b.x + b.width / 2);
      const controls = ['show-now', 'player-title', 'main-favorite', 'main-add-playlist', 'play-mode',
        'previous-track', 'play-toggle', 'next-track', 'desktop-lyrics-toggle', 'current-time',
        'duration', 'mute', 'refresh-stream', 'download-track', 'show-queue']
        .map(id => bounds('#' + id)).filter(b => b.width > 0);
      const icons = [...document.querySelectorAll('.sidebar .nav-icon, #new-playlist')]
        .map(icon => getComputedStyle(icon, '::before'));
      const active = $('.sidebar [aria-current="page"]');
      return {
        middle, ordered: controls.every((b, i) => !i || b.x + 1 >= controls[i - 1].right),
        seekTop: bounds('#seek').y + bounds('#seek').height / 2 - bounds('.player').y,
        timeline: bounds('#current-time').width > 0, timeAndPlay: bounds('#play-toggle').y + 18,
        width: innerWidth, spread: Math.max(...centers) - Math.min(...centers), y: centers[0],
        brandMatches: getComputedStyle($('.brand-name')).color === color('#play-toggle'),
        sideMatches: color('.sidebar') === color('.app-shell'),
        activeMatches: getComputedStyle(active).backgroundColor !== color('#play-toggle') &&
          getComputedStyle(active).color === getComputedStyle(active.querySelector('.nav-icon'), '::before').backgroundColor,
        icons: icons.every(icon => icon.maskImage !== 'none') && new Set(icons.map(icon => icon.maskImage)).size,
        iconSize: getComputedStyle($('#nav-search .nav-icon'), '::before').width,
        addSize: bounds('#new-playlist').width,
        radius: getComputedStyle(active).borderRadius,
        inset: bounds('#nav-search').left - bounds('.sidebar').left,
        navCenter: bounds('#nav-search').top + bounds('#nav-search').height / 2,
        rowWidth: active.getBoundingClientRect().width,
        rowHeight: active.getBoundingClientRect().height,
      };
    });
    assert.ok(layout.spread <= 1 && layout.brandMatches && layout.sideMatches, JSON.stringify(layout));
    assert.ok(layout.activeMatches, JSON.stringify(layout));
    assert.equal(layout.icons, 6);
    assert.equal(layout.iconSize, '21px');
    assert.equal(layout.addSize, 26);
    assert.ok(parseFloat(layout.radius) >= layout.rowHeight / 2, 'Selected navigation has fully rounded ends');
    assert.ok(layout.inset >= 5 && layout.inset <= 13, JSON.stringify(layout));
    assert.ok(Math.abs(layout.rowHeight - layout.rowWidth * 36 / 182) < .05, JSON.stringify(layout));
    assert.ok(layout.ordered && Math.abs(layout.seekTop) < 4, JSON.stringify(layout));
    assert.ok(Math.abs(layout.middle[2] - width / 2) < 1);
    assert.equal(layout.timeline, width > 1000);
    if (width === 1039) {
      assert.equal(layout.navCenter, 92);
      assert.equal(layout.rowWidth, 182);
      assert.equal(layout.rowHeight, 36);
      assert.equal(layout.y, 32);
      console.log('Title and sidebar:', JSON.stringify(layout));
    }
  }
  await cdp.detach();
  await click('#search-results [data-song-id="morning"] .track-select');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > .1);
  await click('#play-toggle');
  await page.locator('#seek').evaluate(slider => {
    slider.value = '8.5';
    slider.dispatchEvent(new Event('input'));
  });
  for (const playing of [false, true]) {
    if (playing) await click('#play-toggle');
    await page.waitForFunction(playing => {
      const a = document.querySelector('#audio');
      return !a.seeking && a.paused !== playing && a.currentTime >= 8.49;
    }, playing);
    const before = await page.locator('#audio').evaluate(a => {
      a.addEventListener('loadedmetadata', () => { a.dataset.refreshed = 'yes'; }, { once: true });
      delete a.dataset.refreshed;
      return a.currentTime;
    });
    await click('#refresh-stream');
    await page.waitForFunction(({ before, playing }) => {
      const a = document.querySelector('#audio');
      return a.dataset.refreshed === 'yes' && !a.seeking && a.paused !== playing &&
        Math.abs(a.currentTime - before) < (playing ? 1 : .05);
    }, { before, playing });
  }
  await click('#play-toggle');
  await click('#show-now');
  assert.ok(await page.locator('#refresh-stream').isHidden());
  assert.equal(await page.locator('.player-actions #download-track').count(), 1);
  await click('#close-now');
  assert.equal(await page.locator('.player-options #download-track').count(), 1);
  console.log('Footer order, centered transport, full-width seek and paused/playing refresh passed.');
  await app.evaluate(({ app }) => {
    const req = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    req('./dist/main/netease.js').NeteaseProvider.prototype.searchHint = async () => { throw new Error('Offline'); };
  });
  await page.reload();
  await ready();
  await page.waitForFunction(() => !document.querySelector('#search-input').required);
  const sample = await input.getAttribute('placeholder');
  assert.ok((await page.locator('#search-results .track-title').allTextContents()).includes(sample));
  assert.deepEqual(errors, []);
  console.log('Recommendation, offline fallback, two-step search, history, shortcut, brand and alignment passed.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-shell-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
