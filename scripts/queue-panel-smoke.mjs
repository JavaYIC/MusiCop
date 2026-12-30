import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-queue-'));
const file = path.join(profile, 'ui-state.json');
const errors = [];
let app, page;
const panel = '#queue-dialog';
const current = '#queue-results .playing';
const click = selector => page.locator(selector).click();

async function launch() {
  app = await _electron.launch({
    executablePath: exe,
    timeout: 15000,
    args: [...(exe ? [] : [root]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  page.on('pageerror', error => errors.push(error.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
}

async function exit() {
  const closed = app.waitForEvent('close', { timeout: 10000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  app = undefined;
}

async function checkMotion() {
  // Sample the actual compositor animation at deterministic times, including frame zero.
  const motion = await page.evaluate(async () => {
    const dialog = document.querySelector('#queue-dialog');
    document.querySelector('#show-queue').click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    const slide = dialog.getAnimations().find(a => a.effect.getKeyframes().some(k => k.transform));
    const duration = slide.effect.getTiming().duration;
    slide.pause();
    const left = [0, .25, .5, 1].map(fraction => {
      slide.currentTime = duration * fraction;
      return dialog.getBoundingClientRect().left;
    });
    slide.finish();
    return { duration, left, backdrop: getComputedStyle(dialog, '::backdrop').backgroundColor };
  });
  assert.equal(motion.duration, 400);
  assert.equal(motion.backdrop, 'rgba(0, 0, 0, 0)');
  assert.ok(motion.left[0] >= 1290 && motion.left.every((x, i, a) => !i || x < a[i - 1]), JSON.stringify(motion));
  assert.equal(motion.left.at(-1), 940);
  console.log('Opening x coordinates', motion.left.map(Math.round), 'in', motion.duration, 'ms');
}

async function layout(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  const result = await page.evaluate(() => {
    const rect = s => document.querySelector(s).getBoundingClientRect();
    const dialog = rect('#queue-dialog'), row = rect('#queue-results .track-row');
    const cover = rect('#queue-results .track-art'), button = rect('#queue-results .queue-toggle');
    const list = rect('#queue-results');
    const clear = rect('#clear-queue'), close = rect('#close-queue');
    return {
      panel: [dialog.x, dialog.y, dialog.width, dialog.height],
      row: [list.top - dialog.top, row.height, cover.width, cover.height, cover.x - dialog.x, button.width],
      header: [clear.width, clear.height, close.width, close.height],
      clipped: [...document.querySelectorAll('#queue-results .track-row')].some(el => el.scrollWidth > el.clientWidth + 1),
      top: rect('#queue-dialog .dialog-header').top - dialog.top,
      fill: getComputedStyle(document.querySelector('#queue-dialog')).backgroundColor,
    };
  });
  assert.deepEqual(result.panel.map(Math.round), [width - 350, Math.round(height * .15), 350, Math.round(height * .7)]);
  assert.deepEqual(result.row, [50, 56, 40, 40, 9, 32]);
  assert.deepEqual(result.header, [32, 32, 32, 32]);
  assert.ok(!result.clipped && result.top === 1);
  return result.fill;
}

async function closed() {
  await page.locator(panel).waitFor({ state: 'hidden' });
  await page.locator('#show-queue[aria-expanded="false"]').waitFor();
  assert.ok(await page.locator('#show-queue').evaluate(el => document.activeElement === el));
}

try {
  const entry = id => ({ song: { id, source: 'demo', artist: 'MusiCop', title: id, album: '', durationMs: 24000 }, fromAccount: false });
  const queue = Array.from({ length: 245 }, (_, i) => entry(['morning', 'shore', 'lantern'][i % 3]));
  const long = { ...queue[170].song, source: 'netease', id: '99123', title: 'Title'.repeat(42), artist: 'Artist'.repeat(32) };
  queue[170] = { song: long, fromAccount: false };
  await writeFile(file, JSON.stringify({
    appearance: { skin: 'material', material: { scheme: 'dynamic-default-dark', floating: true } },
    library: { lastSelection: { ...queue[171], queue, index: 171, positionMs: 6000 } },
  }));
  await launch();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1290, 800));
  await page.waitForFunction(() => innerWidth === 1290 && innerHeight === 800);
  await checkMotion();
  assert.equal(await layout(1290, 800), 'rgb(0, 0, 0)');
  assert.equal(await page.locator(current).count(), 1);
  assert.equal(await page.getAttribute(current, 'data-queue-index'), '171');
  assert.ok(await page.locator(current).evaluate(el => {
    const item = el.getBoundingClientRect(), list = el.parentElement.getBoundingClientRect();
    return Math.abs(item.top + item.height / 2 - list.top - list.height / 2) < 2;
  }), 'Centered on the correct repeat of the selected track');
  assert.ok(await page.locator('#queue-results .track-row').count() <= 100);
  for (const size of [[820, 560], [1920, 1080], [1290, 800]]) await layout(...size);
  await page.mouse.move(10, 100);
  const remove = page.locator(current + ' .row-remove');
  assert.equal(await remove.evaluate(el => getComputedStyle(el).opacity), '0');
  await page.locator(current).hover();
  assert.equal(await remove.evaluate(el => getComputedStyle(el).opacity), '1');
  await click(current + ' .row-favorite');
  await page.locator(current + ' .row-favorite[data-heart="saved"]').waitFor();
  assert.equal(await page.getAttribute(current + ' .row-favorite', 'aria-pressed'), 'true');
  await click(current + ' .queue-toggle');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 6.1);
  await page.locator(current + ' .queue-toggle[data-playing="true"]').waitFor();
  await click(current + ' .queue-toggle');
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  await click('#queue-results [data-queue-index="172"] .queue-toggle');
  await page.locator(current + '[data-queue-index="172"] .queue-toggle[data-playing="true"]').waitFor();
  await click('#queue-results [data-queue-index="171"] .row-remove');
  assert.equal(await page.getAttribute(current, 'data-queue-index'), '171');
  assert.equal(await page.getAttribute(current, 'data-song-id'), 'shore');
  await page.mouse.click(12, 200);
  const retracts = await page.locator(panel).evaluate(el =>
    el.getAnimations().some(a => a.effect.getKeyframes().at(-1).transform?.includes('translateX')));
  assert.ok(retracts, 'Clicking outside slides the queue back to the right');
  await closed();
  console.log('Right edge, 350 x 560 panel, 56px rows, long queue, playback, favorites, removal and backdrop passed.');

  await click('#show-queue');
  await page.keyboard.press('Escape');
  await closed();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('#show-queue');
  assert.equal(await page.locator(panel).evaluate(el => el.getAnimations().length), 0);
  await click('#clear-queue');
  await click('#queue-confirm [value="cancel"]');
  assert.equal(await page.locator(current).count(), 1);
  await click('#clear-queue');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator(current).count(), 1);
  await click('#clear-queue');
  await click('#queue-confirm [value="clear"]');
  await page.locator('#queue-message').waitFor();
  assert.ok(await page.locator('#clear-queue').isDisabled());
  assert.ok(await page.locator('#audio').evaluate(el => el.paused && !el.getAttribute('src')));
  assert.equal(await page.innerText('#player-title'), '潮线');
  await click('#close-queue');
  await closed();
  await exit();
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.library.lastSelection.queue.length, 0);
  assert.equal(saved.library.liked.length, 1);
  await launch();
  await click('#show-queue');
  await page.locator('#queue-message').waitFor();
  assert.equal(await page.innerText('#player-title'), '潮线');
  assert.deepEqual(errors, []);
  console.log('Escape, reduced motion, cancel, clear, empty state, retained selection and restart passed.');
} finally {
  if (app) await exit();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-queue-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
