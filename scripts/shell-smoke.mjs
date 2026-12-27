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
      return {
        width: innerWidth, spread: Math.max(...centers) - Math.min(...centers), y: centers[0],
        brandMatches: getComputedStyle($('.brand-name')).color === color('#play-toggle'),
        sideMatches: color('.sidebar') === color('.app-shell'),
        active: color('.nav-button.active'), sidebar: color('.sidebar'),
        navTop: $('.nav-button.active').getBoundingClientRect().top,
      };
    });
    assert.ok(layout.spread <= 1 && layout.brandMatches && layout.sideMatches, JSON.stringify(layout));
    if (width === 1039) {
      assert.equal(layout.navTop, 78);
      assert.equal(layout.y, 32);
      console.log('Title and sidebar:', JSON.stringify(layout));
    }
  }
  await cdp.detach();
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
