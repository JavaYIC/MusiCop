import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-selection-'));
const file = path.join(profile, 'ui-state.json');
const readState = async () => JSON.parse(await readFile(file, 'utf8'));
let app;

async function open(expected) {
  app = await _electron.launch({
    executablePath: exe,
    timeout: 12000,
    args: [...(exe ? [] : [root]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await check(page, expected);
  return page;
}

async function check(page, expected) {
  for (const id of ['now-title', 'player-title']) assert.equal(await page.locator('#' + id).textContent(), expected);
  assert.equal(await page.locator('html').getAttribute('data-has-track'), 'true');
  assert.ok(await page.locator('#play-toggle').isEnabled());
  assert.ok(await page.locator('#audio').evaluate(a => a.paused && !a.getAttribute('src')));
  for (const id of ['now-cover', 'player-cover']) {
    await page.waitForFunction(id => document.getElementById(id).naturalWidth > 0, id);
  }
}

async function close() {
  const closed = app.waitForEvent('close', { timeout: 10000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  app = undefined;
}

async function play(page, selector) {
  await page.locator(selector).click();
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0.1);
  await page.locator('#play-toggle').click();
}

try {
  let page = await open('晨间来信');
  await play(page, '#search-results [data-song-id="shore"] .track-select');
  await close();
  const legacy = await readState();
  assert.equal(legacy.library.lastSelection.song.id, 'shore');
  delete legacy.library.lastSelection;
  await writeFile(file, JSON.stringify(legacy));
  page = await open('潮线');
  await play(page, '#play-toggle');
  await play(page, '#search-results [data-song-id="lantern"] .track-select');
  await close();
  const history = (await readState()).library.recent;
  page = await open('街角留灯');
  await page.locator('#show-queue').click();
  await page.locator('#queue-results .row-remove').click();
  await page.locator('#queue-message').waitFor();
  await check(page, '街角留灯');
  await page.locator('#close-queue').click();
  await close();
  assert.deepEqual((await readState()).library.recent, history);
  page = await open('街角留灯');
  await play(page, '#play-toggle');
  // Closing immediately after the final selection must flush even if playback hasn't begun.
  await page.locator('#search-results [data-song-id="shore"] .track-select').click();
  await close();
  page = await open('潮线');
  await close();
  console.log('Five launches passed: fresh selection, legacy history, pause, queue removal, playback and immediate exit.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-selection-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
