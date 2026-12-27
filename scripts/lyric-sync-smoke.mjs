import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// Real audio, animation frames and desktop IPC. Suppress timeupdate in this
// isolated window to deterministically catch a dependency on its low cadence.
const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-sync-'));
const errors = [];
let app;
try {
  await writeFile(path.join(profile, 'ui-state.json'), JSON.stringify({
    appearance: { playerDisplay: 'cover', inlineLyrics: true, desktopOffsetMs: 100 },
  }));
  app = await _electron.launch({
    executablePath, timeout: 30000,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await app.evaluate(({ app }) => {
    const req = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const demo = req('./dist/shared/demo.js');
    const original = demo.demoLyrics;
    demo.demoLyrics = id => id === 'morning' ? {
      primary: '[00:00]甲\n[00:01]乙\n[00:02.50]丙\n[00:04]丁\n[00:07]Light me\n[00:12]无声',
      translated: '',
      yrc: '[0,1000](0,1000,0)甲\n[1000,1500](1000,1500,0)乙\n' +
        '[2500,1500](2500,1500,0)丙\n[4000,2000](4000,2000,0)丁\n' +
        '[7000,5000](7000,3000,0)Light (10000,2000,0)me\n[12000,2000](12000,2000,0)无声',
    } : original(id);
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  const desktopReady = app.waitForEvent('window');
  await page.locator('#desktop-lyrics-toggle').click();
  const desktop = await desktopReady;
  desktop.on('pageerror', e => errors.push(e.name));
  await desktop.locator('#line').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    document.querySelector('#audio').addEventListener('timeupdate', e => e.stopImmediatePropagation(), true);
  });
  await page.locator('#search-results [data-song-id="morning"] .track-select').click();
  await page.locator('#show-now').click();
  const seek = t => page.locator('#audio').evaluate((a, s) => { a.currentTime = s; }, t);
  const check = async (local, remote) => {
    await page.waitForFunction(text => document.querySelector('#cover-lyric:not([hidden]) .timed-word')?.textContent === text,
      local, { timeout: 1500 });
    await desktop.waitForFunction(text => document.querySelector('#line .timed-word')?.textContent === text,
      remote, { timeout: 1500 });
  };
  await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 1.3);
  await check('乙', '乙');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 2.8);
  await check('丙', '丙');
  await page.evaluate(() => document.querySelector('#audio').pause());
  await seek(1.04);
  await check('乙', '甲');
  await seek(0.87);
  await check('甲', '甲');
  await page.evaluate(() => document.querySelector('#audio').play());
  await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 1.35);
  await check('乙', '乙');
  await page.evaluate(() => document.querySelector('#audio').pause());
  await seek(4.2);
  await check('丁', '丁');
  await page.locator('#close-now').click();
  const active = '#inline-lyric .is-current .mc-bar-char.is-voiced';
  const expectWord = async (seconds, text) => {
    await seek(seconds);
    await page.waitForFunction(([selector, expected]) => {
      const units = [...document.querySelectorAll(selector)];
      return units.map(el => el.textContent).join('') === expected &&
        units.every(el => Number(getComputedStyle(el.firstElementChild).opacity) > .75);
    }, [active, text], { timeout: 1500 });
  };
  await expectWord(7.01, 'Light');
  assert.equal(await page.locator('#lyrics-scroll .active .singing.vocal-unit').textContent(), 'Light ');
  await expectWord(9.91, 'Light');
  assert.equal(await page.locator('#inline-lyric .is-current .is-active').textContent(), 't');
  await expectWord(10.01, 'me');
  await expectWord(12.1, '无');
  await expectWord(13.1, '声');
  await expectWord(7.01, 'Light');
  assert.deepEqual(errors, []);
  console.log('Immediate word onset, held vowels, untimed spaces, separate CJK glyphs and backward seeking passed.');
  console.log('Cover and desktop line changes, independent offset, paused seeks and resume passed without timeupdate.');
} finally {
  if (app) await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 2 });
}
