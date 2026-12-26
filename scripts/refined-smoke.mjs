import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-stage-'));
const errors = [];
let app;
async function launch() {
  app = await _electron.launch({
    args: [project, '--user-data-dir=' + profile, '--lang=zh-CN', '--mute-audio'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.name));
  page.on('console', e => { if (e.type() === 'error') errors.push('renderer error'); });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(1280, 900);
  });
  await page.locator('#play-samples').click();
  await page.waitForFunction(() => document.getElementById('audio').currentTime > .06);
  await page.locator('#play-toggle').click();
  await page.locator('#show-now').click();
  await page.locator('#lyrics-scroll .active').waitFor();
  return page;
}

async function checkPanel(page) {
  const panel = page.locator('#player-settings-dialog');
  const click = sel => page.locator(sel).click();
  await click('#now-settings');
  await panel.waitFor();
  const size = await panel.evaluate(node => {
    const { right, top, width, height } = node.getBoundingClientRect();
    return [innerWidth - right, top, width, height];
  });
  assert.deepEqual(size, [30, 100, 376, 500]);
  assert.deepEqual(await panel.locator('nav button').allTextContents(), ['外观', '封面', '背景', '歌词', '字体', '杂项', '实验', '关于']);
  const seen = new Set();
  const collect = async () => {
    for (const key of await panel.locator('[data-setting]').evaluateAll(items => items.map(n => n.dataset.setting))) seen.add(key);
  };
  const pick = async (id, value) => {
    const target = panel.locator('[data-setting="' + id + '"] ' + (value ? 'button[value="' + value + '"]' : 'input'));
    await target.click();
    if (value) assert.equal(await target.getAttribute('aria-pressed'), 'true', id);
    await collect();
  };
  const style = (s, key) => page.locator(s).evaluate((el, key) => getComputedStyle(el)[key], key);
  await collect();
  assert.equal(seen.size, 40);
  await pick('exclusive-modes', 'lyric-only');
  await pick('center-lyric');
  assert.equal(await style('.lyric-line.active', 'textAlign'), 'center');
  assert.ok(await page.locator('#stage-mini-info').isVisible());
  await pick('exclusive-modes', 'song-info-only');
  assert.ok(await page.locator('.stage-lyrics').isHidden());
  await pick('exclusive-modes', 'all');
  await pick('text-glow');
  await pick('text-shadow');
  assert.equal(await page.locator('#rnp-text-glow').isChecked(), false);
  await pick('text-glow');
  assert.equal(await page.locator('#rnp-text-shadow').isChecked(), false);
  await pick('color-scheme', 'dark');
  assert.equal(await page.locator('html').getAttribute('data-player-theme'), 'dark');
  await pick('color-scheme', 'auto');
  await pick('rectangle-cover');
  assert.equal(await style('#now-artwork', 'borderRadius'), '50%');
  await pick('horizontal-align', 'center');
  await pick('vertical-align', 'middle');
  assert.equal(await style('.stage-song', 'alignSelf'), 'center');
  await pick('rectangle-cover');
  await pick('partial-bg');
  assert.equal(await style('#stage-backdrop', 'borderRadius'), '18px');
  await pick('partial-bg');
  await pick('lyric-rotate');
  await pick('lyric-rotate');
  await pick('custom-font');
  await page.locator('.rnp-font-preset').nth(4).getByRole('button', { name: '应用 微软雅黑' }).click();
  assert.match(await style('.lyric-line.active', 'fontFamily'), /Microsoft YaHei UI/);
  await page.locator('#rnp-font-family').fill('Arial');
  await page.locator('#rnp-font-family').press('Enter');
  assert.match(await style('#now-title', 'fontFamily'), /Arial/);
  await pick('background-type', 'gradient');
  assert.match(await style('.stage-color-field', 'backgroundImage'), /gradient/);
  await pick('background-type', 'solid');
  assert.equal(await style('.stage-color-field', 'backgroundImage'), 'none');
  await pick('background-type', 'none');
  assert.ok(await page.locator('#rnp-bg-dim-for-none-bg-mask').isVisible());
  await pick('background-type', 'blur');
  assert.equal(await style('.stage-color-field', 'filter').then(s => s.includes('90px')), true);
  await pick('background-type', 'fluid');
  assert.ok(await page.locator('#stage-fluid').isVisible());
  assert.equal(seen.size, 51);
  await page.locator('#rnp-fluid-max-framerate').press('Home');
  assert.equal(await page.locator('#rnp-fluid-max-framerate').inputValue(), '0');
  await page.evaluate(() => {
    const ctx = document.getElementById('stage-fluid').getContext('2d');
    const paint = ctx.clearRect.bind(ctx);
    window.draws = 0;
    window.paintTimes = [];
    ctx.clearRect = (...args) => { window.draws++; window.paintTimes.push(performance.now()); paint(...args); };
  });
  const count = () => page.evaluate(() => window.draws);
  const play = () => page.evaluate(() => document.querySelector('#audio').play());
  assert.equal(await count(), 0);
  await play();
  await page.waitForFunction(() => window.draws >= 6);
  const times = await page.evaluate(() => window.paintTimes.slice(0, 6));
  const elapsed = Math.round(times[5] - times[0]);
  assert.ok(elapsed >= 970, '5 fps cap, five frames took ' + elapsed + ' ms');
  await pick('static-fluid');
  const frozen = await count();
  await page.waitForTimeout(410);
  assert.equal(await count(), frozen);
  await pick('static-fluid');
  await page.evaluate(() => document.querySelector('#audio').pause());
  await page.waitForFunction(() => !document.documentElement.classList.contains('background-running'));
  const stopped = await count();
  await page.waitForTimeout(410);
  assert.equal(await count(), stopped);
  await click('.rnp-nav button[data-tab="about"]');
  await page.waitForFunction(() => document.querySelector('.rnp-nav [aria-current]')?.dataset.tab === 'about' &&
    document.getElementById('rnp-section-about').getBoundingClientRect().top < 150);
  await panel.getByRole('button', { name: '查看', exact: true }).click();
  assert.equal(await panel.locator('article').count(), 17);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('html').getAttribute('data-presentation'), 'now');
  console.log(`51 settings, 8 groups, conditional controls, alignment, font fallback, all backgrounds passed. Fluid: 5 draws in ${elapsed} ms at 5 fps, static and paused zero.`);
}

try {
  const page = await launch();
  await checkPanel(page);
  await app.close();
  app = undefined;
  const after = await launch();
  await after.locator('#now-settings').click();
  assert.equal(await after.locator('#rnp-custom-font').isChecked(), true);
  assert.equal(await after.locator('#rnp-fluid-max-framerate').inputValue(), '0');
  assert.equal(await after.locator('#rnp-presentation-mode').isChecked(), false);
  assert.deepEqual(errors, []);
  console.log('Fresh Electron process restored preferences with no renderer errors.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-stage-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
