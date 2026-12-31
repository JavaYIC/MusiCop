import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(value => value.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-fm-'));
const errors = [];
let app, page;

async function start() {
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio',
      '--lang=zh-CN', '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  // Only the service responses are replaced. Exercise IPC, media playback,
  // save/restore and the actual renderer, including in the packaged build.
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const api = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const planner = load('./dist/shared/playback-planner.js').PlaybackPlanner.prototype;
    const { demoAudioPath } = load('./dist/shared/demo.js');
    planner.play = async () => ({ ok: true, url: 'app://player/' + demoAudioPath('morning') });
    planner.prepareNext = () => {};
    const track = n => ({
      source: 'netease', id: String(81000 + n), title: 'Track ' + n, artist: 'Artist',
      album: 'Album', durationMs: 24000, cover: './demo-shore.webp',
    });
    api.account = async () => ({ id: '711', name: 'FM fixture' });
    api.lyrics = async () => ({ primary: '[00:00.00]Fixture', translated: '' });
    api.homeDaily = async () => [track(10)];
    api.homeNewSongs = async () => [track(11)];
    api.homePlaylists = api.playlists = async () => [];
    api.searchHint = async () => ({ display: 'Search', query: 'Search' });
    api.search = async () => [track(12)];
    api.pendingFM = [];
    api.homeFM = async () => {
      if (!api.holdFM) return [1, 2, 3].map(track);
      const batch = await new Promise((resolve, reject) => api.pendingFM.push(ids =>
        ids === null ? reject(new Error('Offline fixture')) : resolve(ids)));
      return batch.map(track);
    };
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await page.reload();
  await page.locator('.coast-fm-label').filter({ hasText: '私人 FM' }).waitFor();
}

const batch = ids => app.evaluate(({ app }, ids) => {
  const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
  const api = load('./dist/main/netease.js').NeteaseProvider.prototype;
  api.holdFM = true;
  const count = api.pendingFM.length;
  if (ids !== undefined) api.pendingFM.splice(0).forEach(resolve => resolve(ids));
  return count;
}, ids);
const click = selector => page.locator(selector).first().click();
const mode = () => page.locator('#play-mode').getAttribute('data-mode');
const playing = n => page.waitForFunction(title => {
  const audio = document.querySelector('#audio');
  return document.querySelector('#player-title').textContent === title && !audio.paused && audio.currentTime > .05;
}, 'Track ' + n);
async function search() {
  await page.fill('#search-input', 'Other');
  await page.press('#search-input', 'Enter');
  await page.locator('#search-results .track-select').first().waitFor();
}
async function checkQueue(ids) {
  await click('#show-queue');
  const rows = page.locator('#queue-results .track-row');
  assert.deepEqual(await rows.evaluateAll(items => items.map(el => el.dataset.songId)), ids.map(n => String(81000 + n)));
  await click('#close-queue');
}

async function closeWindow() {
  const closed = process.platform === 'darwin' ? page.waitForEvent('close') : app.waitForEvent('close', { timeout: 15000 });
  await (await app.browserWindow(page)).evaluate(win => win.close());
  await closed;
  if (process.platform === 'darwin') await app.close();
  app = undefined;
}

try {
  await start();
  await click('#play-mode');
  await click('#play-mode');
  assert.equal(await mode(), 'repeat');
  await batch();
  await click('#coast-fm-play');
  await playing(1);
  assert.equal(await mode(), 'fm');
  assert.match(await page.getAttribute('#play-mode', 'aria-label'), /FM/);
  assert.ok(await page.evaluate(() => {
    const icon = getComputedStyle(document.querySelector('#play-mode'), '::before');
    const radio = getComputedStyle(document.querySelector('.coast-icon.radio'));
    return parseFloat(icon.width) > 0 && icon.maskImage !== 'none' && icon.maskImage === radio.maskImage;
  }), 'The bottom bar and the FM card both use the broadcast icon');
  await search();
  // A real ended event must override the underlying repeat-one setting.
  await page.locator('#audio').evaluate(audio => { audio.currentTime = audio.duration - .25; });
  await playing(2);
  assert.equal(await batch(), 1, 'Prefetch while another track is still queued');
  await click('#next-track');
  await playing(3);
  await click('#next-track');
  assert.equal(await batch([2, 3, 4, 4, 5, 6, 7]), 1, 'Boundary navigation shares the inflight batch');
  await playing(4);
  await click('#nav-back');
  await page.locator('.coast-caption b').filter({ hasText: 'Track 4' }).waitFor();
  await checkQueue([1, 2, 3, 4, 5, 6, 7]);
  await click('#play-toggle');
  await page.locator('#audio').evaluate(audio => new Promise(resolve => {
    audio.addEventListener('seeked', () => resolve(), { once: true });
    audio.currentTime = 6;
  }));
  await closeWindow();
  console.log('FM mode, natural advance, off-home prefetch, shared next and deduplication passed.');

  await start();
  await page.locator('#play-mode[data-mode="fm"]').waitFor();
  assert.equal(await page.innerText('#player-title'), 'Track 4');
  assert.ok(await page.locator('#audio').evaluate(audio => audio.paused));
  assert.ok(Math.abs(Number(await page.inputValue('#seek')) - 6) < .2);
  await checkQueue([1, 2, 3, 4, 5, 6, 7]);
  await click('#play-toggle');
  await playing(4);
  assert.ok(await page.locator('#audio').evaluate(audio => audio.currentTime >= 5.9));
  await click('#coast-fm-next');
  await playing(5);
  await click('#play-mode');
  assert.equal(await mode(), 'repeat');
  await playing(5);
  console.log('Process restart, paused selection, resume position, FM card next and explicit exit passed.');

  await click('#coast-play');
  await playing(10);
  assert.equal(await mode(), 'repeat', 'Account daily picks are not a personal FM session');
  await batch();
  await click('#coast-fm-play');
  await playing(1);
  assert.equal(await batch([3, 2, 1]), 1, 'A duplicate-only batch must not replace the queue');
  await click('#next-track');
  await playing(2);
  await click('#next-track');
  await playing(3);
  await checkQueue([1, 2, 3]);
  await click('#next-track');
  await page.locator('#next-track[aria-busy="true"]').waitFor();
  assert.equal(await batch(null), 1, 'An empty prefetch permits a boundary retry');
  await page.locator('#next-track[aria-busy="false"]').waitFor();
  assert.equal(await mode(), 'fm');
  await playing(3);
  await click('#next-track');
  await page.locator('#next-track[aria-busy="true"]').waitFor();
  await search();
  await click('#search-results .track-select');
  await playing(12);
  assert.equal(await mode(), 'repeat');
  assert.equal(await batch([8, 9]), 1);
  await checkQueue([12]);
  await playing(12);
  assert.equal(await mode(), 'repeat');
  assert.deepEqual(errors, []);
  console.log('Duplicate batch, network error, retry, normal mode and ignoring late FM responses passed.');

  await click('#nav-back');
  await click('#play-mode');
  await click('#play-mode');
  assert.equal(await mode(), 'shuffle');
  await click('#coast-fm-play');
  await playing(1);
  await click('#next-track');
  await playing(2);
  await click('#next-track');
  await playing(3);
  await page.locator('#audio').evaluate(audio => { audio.currentTime = audio.duration - .25; });
  await page.locator('#next-track[aria-busy="true"]').waitFor();
  assert.equal(await batch([3, 4, 5, 6, 7]), 1);
  await playing(4);
  await checkQueue([1, 2, 3, 4, 5, 6, 7]);
  await click('#play-mode');
  assert.equal(await mode(), 'shuffle');
  await closeWindow();
  await start();
  await page.locator('#player-title').filter({ hasText: 'Track 4' }).waitFor();
  assert.equal(await mode(), 'shuffle', 'An account queue remains ordinary after explicitly leaving FM');
  await checkQueue([1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(errors, []);
  console.log('Natural batch boundary, shuffle override and restarting after exit passed.');
  await closeWindow();
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-fm-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
