import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { _electron } from 'playwright-core';

const { values } = parseArgs({ options: { exe: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('node scripts/ci-macos-smoke.mjs [--exe=release/mac-universal/MusiCop.app/Contents/MacOS/MusiCop]');
  process.exit(0);
}

assert.equal(process.platform, 'darwin', 'The packaged macOS smoke test must run on macOS.');
const defaultExecutable = fileURLToPath(new URL('../release/mac-universal/MusiCop.app/Contents/MacOS/MusiCop', import.meta.url));
const executablePath = values.exe ? path.resolve(values.exe) : defaultExecutable;
await access(executablePath, constants.X_OK);

const profile = await mkdtemp(path.join(tmpdir(), 'musicop-macos-smoke-'));
let electron;

async function seekSample(page, seconds) {
  const seek = page.locator('#seek');
  const box = await seek.boundingBox();
  assert.ok(box && box.width > 16, 'The seek slider must be visible.');
  await seek.click({ position: { x: 8 + (box.width - 16) * seconds / 24, y: box.height / 2 } });
  await page.waitForFunction(seconds => {
    const audio = document.querySelector('#audio');
    return !audio.seeking && Math.abs(audio.currentTime - seconds) <= 0.5;
  }, seconds);
}

try {
  electron = await _electron.launch({
    executablePath,
    args: [`--user-data-dir=${profile}`, '--mute-audio', '--use-mock-keychain'],
    // The portable flag skips background release checks in this isolated offline run.
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
    timeout: 60000,
  });
  const page = await electron.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await electron.context().route(/^https?:\/\//, route => route.abort());

  const appInfo = await electron.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    profile: app.getPath('userData'),
    arch: process.arch,
  }));
  assert.equal(appInfo.packaged, true);
  assert.equal(appInfo.arch, process.arch, 'The packaged executable should run in the runner’s native architecture.');
  assert.equal(await realpath(appInfo.profile), await realpath(profile));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  assert.equal(await page.title(), 'MusiCop');
  await page.waitForFunction(() => document.querySelector('#title-home .brand-mark path')?.getTotalLength() > 0);
  console.log(`Packaged macOS window started (${appInfo.arch}).`);

  const settings = page.locator('#appearance-settings-dialog');
  await page.locator('#app-settings').click();
  for (const [language, label, searchLabel] of [
    ['zh-CN', '简体中文', '歌曲、歌手或专辑'],
    ['en', 'English', 'Song, artist, or album'],
  ]) {
    await settings.getByRole('button', { name: label, exact: true }).click();
    await page.waitForFunction(({ language, searchLabel }) =>
      document.documentElement.lang === language && document.querySelector('#search-input')?.placeholder &&
      document.querySelector('label[for="search-input"]').textContent === searchLabel,
    { language, searchLabel });
  }
  await page.waitForFunction(async () => (await window.music.uiState()).appearance.language === 'en');
  await settings.locator('.appearance-close').click();
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true' && document.documentElement.lang === 'en');
  console.log('Chinese and English language switching passed.');

  await page.locator('#search-results [data-source="demo"][data-song-id="morning"] .track-select').click();
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return audio.currentSrc === 'app://player/demo/morning.wav' && audio.duration === 24 &&
      audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !audio.paused && audio.currentTime > 0.2;
  });
  await page.locator('#play-toggle').click();
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  await page.locator('#show-now').click();
  const lyric = page.locator('#lyrics-scroll .lyric-line.active');
  await seekSample(page, 1);
  await lyric.filter({ hasText: '信箱' }).waitFor();
  await seekSample(page, 7);
  assert.match(await lyric.innerText(), /纸页/);
  await page.locator('#close-now').click();
  console.log('Offline sample audio, pause, seek and synchronized lyrics passed.');

  await page.locator('#nav-playlists').click();
  await page.locator('#playlist-results .playlist-select').getByText('Offline samples', { exact: true }).click();
  await page.locator('#playlist-tracks .track-select').first().waitFor();
  assert.equal(await page.locator('#playlist-title').innerText(), 'Offline samples');
  assert.equal(await page.locator('#playlist-tracks .track-select').count(), 3);
  assert.deepEqual(errors, []);
  console.log('Packaged macOS offline playlist passed.');
} finally {
  try { await electron?.close(); }
  finally { await rm(profile, { recursive: true, force: true }); }
}
