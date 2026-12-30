import assert from 'node:assert/strict';
import { playerWindow } from './player-window-handle.mjs';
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
    appearance: { playerDisplay: 'cover', inlineLyrics: true, desktopOffsetMs: 100,
      refined: { 'lyric-blur': true, 'lyric-fade': true, 'lyric-zoom': true, 'lyric-animation-timing': 'lazy' } },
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
      translated: '[00:01]一段会在窄窗口里折行的译文，用来验证上方歌词换行后当前句的位置。',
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
  await page.locator('#show-now').click();
  await page.locator('#now-settings').click();
  await page.locator('#player-settings-dialog [data-setting="exclusive-modes"] button[value="all"]').click();
  await page.keyboard.press('Escape');
  await page.locator('#lyrics-scroll .active').waitFor();
  await seek(6.22);
  await page.waitForFunction(() => document.querySelector('#lyrics-scroll .active .lyric-original')?.textContent === '丁');
  const attack = await page.evaluate(async () => {
    const audio = document.querySelector('#audio');
    const box = document.querySelector('#lyrics-scroll');
    const next = box.querySelector('.active').nextElementSibling;
    const anchor = () => {
      const b = box.getBoundingClientRect(), r = next.getBoundingClientRect();
      return r.top + r.height / 2 - b.top - b.height / 2;
    };
    const start = performance.now();
    let advanced = false;
    await audio.play();
    while (performance.now() - start < 2500) {
      await new Promise(requestAnimationFrame);
      if (audio.currentTime < 6.999 && next.classList.contains('active')) throw Error('Early word');
      if (audio.currentTime < 7 && Math.abs(anchor()) < 20) advanced = true;
      if (next.querySelector('.timed-active .singing')) {
        const style = getComputedStyle(next);
        return { advanced, dy: Math.abs(anchor()), opacity: Number(style.opacity), filter: style.filter,
          reduced: matchMedia('(prefers-reduced-motion: reduce)').matches };
      }
    }
    throw Error('Missed the next word');
  });
  await page.evaluate(() => document.querySelector('#audio').pause());
  assert.ok(attack.advanced || attack.reduced, 'move in the gap, without highlighting early');
  assert.ok(attack.dy < 4 && attack.opacity === 1 && ['none', 'blur(0px)'].includes(attack.filter), JSON.stringify(attack));
  const win = await playerWindow(app);
  const resize = async (width, height) => {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(width => Math.abs(innerWidth - width) < 8, width);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  };
  const centerError = () => page.locator('#lyrics-scroll').evaluate(box => {
    const view = box.getBoundingClientRect(), line = box.querySelector('.active').getBoundingClientRect();
    return Math.abs(line.top + line.height / 2 - view.top - view.height / 2);
  });
  await resize(820, 560);
  assert.ok(await centerError() < 4, 'narrow paused player must follow reflow');
  await resize(1280, 800);
  assert.ok(await centerError() < 4, 'widening must keep the paused line centered');
  assert.equal(await page.locator('#lyrics-scroll .active .singing').textContent(), 'Light ');
  await page.locator('#lyrics-scroll').evaluate(el => {
    el.dispatchEvent(new WheelEvent('wheel'));
    el.scrollTop = 0;
  });
  await resize(900, 600);
  assert.equal(await page.locator('#lyrics-scroll').evaluate(el => el.scrollTop), 0);
  await win.dispose();
  await seek(12.5);
  await page.waitForFunction(() => document.querySelector('#lyrics-scroll .active .lyric-original')?.textContent === '无声');
  assert.equal(await page.locator('#lyrics-scroll').evaluate(el => el.scrollTop), 0);
  assert.deepEqual(errors, []);
  console.log('Expanded player reached the anchor at word onset, followed reflow and preserved manual scroll.');
  console.log('Immediate word onset, held vowels, untimed spaces, separate CJK glyphs and backward seeking passed.');
  console.log('Cover and desktop line changes, independent offset, paused seeks and resume passed without timeupdate.');
} finally {
  if (app) await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 2 });
}
