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
  if (expected === 'Long fixture') return;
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

async function seek(page, seconds) {
  await page.locator('#seek').evaluate((slider, seconds) => {
    slider.value = String(seconds);
    slider.dispatchEvent(new Event('input'));
  }, seconds);
  await page.waitForFunction(t => {
    const audio = document.querySelector('#audio');
    return !audio.seeking && Math.abs(audio.currentTime - t) < 0.15;
  }, seconds);
}

async function resume(page, seconds) {
  const time = await page.locator('#seek').evaluate(input => Number(input.value));
  assert.ok(Math.abs(time - seconds) < 0.11, 'Restored slider: ' + time);
  await page.evaluate(() => {
    const audio = document.querySelector('#audio');
    window.startedAt = undefined;
    audio.addEventListener('playing', () => { window.startedAt = audio.currentTime; }, { once: true });
  });
  await page.locator('#play-toggle').click();
  await page.waitForFunction(() => window.startedAt !== undefined);
  const actual = await page.evaluate(() => window.startedAt);
  assert.ok(Math.abs(actual - seconds) < 0.25, 'First playing event: ' + actual);
  await page.waitForFunction(t => document.querySelector('#audio').currentTime > t + 0.2, seconds);
  console.log('Saved', seconds, 'resumed', actual);
}

// Only the isolated test process receives this synthetic, byte-seekable WAV.
async function longTrack(page) {
  const size = 180 * 8000;
  const wav = Buffer.alloc(44 + size, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(size + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  await page.route('https://fixture.invalid/long.wav', route => {
    const range = route.request().headers().range;
    const start = Number(range?.match(/^bytes=(\d+)-/)?.[1] ?? 0);
    return route.fulfill({
      status: range ? 206 : 200, contentType: 'audio/wav', body: wav.subarray(start),
      headers: { 'Accept-Ranges': 'bytes', ...(range ? {
        'Content-Range': 'bytes ' + start + '-' + (wav.length - 1) + '/' + wav.length,
      } : {}) },
    });
  });
  await app.evaluate(({ app }) => {
    const local = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = local('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.stream = async () => 'https://fixture.invalid/long.wav';
    provider.lyrics = async () => ({ primary: '[00:00]Long fixture', translated: '' });
  });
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
  await seek(page, 12.3);
  await close();
  const history = (await readState()).library.recent;
  page = await open('街角留灯');
  await page.locator('#show-queue').click();
  assert.deepEqual(await page.locator('#queue-results .track-row').evaluateAll(
    rows => rows.map(row => row.dataset.songId)), ['morning', 'shore', 'lantern']);
  assert.equal(await page.locator('#queue-results .playing').getAttribute('data-queue-index'), '2');
  await page.locator('#close-queue').click();
  await resume(page, 12.3);
  await close();
  const snapshot = (await readState()).library.lastSelection;
  assert.ok(snapshot.positionMs > 12400 && snapshot.positionMs < 16500);
  page = await open('街角留灯');
  await resume(page, snapshot.positionMs / 1000);
  await page.locator('#play-toggle').click();
  await page.locator('#show-queue').click();
  for (let i = 0; i < 3; ++i) await page.locator('#queue-results .row-remove').first().click();
  await page.locator('#queue-message').waitFor();
  await check(page, '街角留灯');
  await page.locator('#close-queue').click();
  await close();
  assert.deepEqual((await readState()).library.recent.map(r => r.song.id), history.map(r => r.song.id));
  page = await open('街角留灯');
  await page.locator('#show-queue').click();
  await page.locator('#queue-message').waitFor();
  await page.locator('#close-queue').click();
  await play(page, '#play-toggle');
  // Closing immediately after the final selection must flush even if playback hasn't begun.
  await page.locator('#search-results [data-song-id="shore"] .track-select').click();
  await close();
  page = await open('潮线');
  await close();
  const data = await readState();
  const track = { song: { source: 'netease', id: '91234', title: 'Long fixture', artist: 'QA',
    album: 'QA', durationMs: 180000 }, fromAccount: false };
  const other = data.library.lastSelection.queue[0];
  data.library.lastSelection = { ...track, queue: [track, other, track], index: 2, positionMs: 0 };
  await writeFile(file, JSON.stringify(data));
  page = await open('Long fixture');
  await longTrack(page);
  await play(page, '#play-toggle');
  await seek(page, 137.4);
  await page.locator('#show-queue').click();
  await page.locator('#queue-results .row-remove').nth(1).click();
  await close();
  page = await open('Long fixture');
  await longTrack(page);
  assert.equal(await page.locator('#current-time').textContent(), '2:17');
  await page.locator('#show-queue').click();
  assert.equal(await page.locator('#queue-results .track-row').count(), 2);
  assert.equal(await page.locator('#queue-results .playing').getAttribute('data-queue-index'), '1');
  await page.locator('#close-queue').click();
  await resume(page, 137.4);
  await close();
  console.log('Fresh selection, legacy history, pause, live exit, resume, queue removal and immediate exit passed.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-selection-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
