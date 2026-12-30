import assert from 'node:assert/strict';
import { withPlayerWindow } from './player-window-handle.mjs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-bar-'));
const shell = '#inline-lyric .mc-bar-surface';
const current = shell + ' .is-current';
const dialog = '#appearance-settings-dialog';
const errors = [];
let app, page;
const click = selector => page.locator(selector).click();
const field = key => page.locator(dialog + ' #lyric-bar-' + key);

async function launch() {
  app = await _electron.launch({
    executablePath: exe,
    args: [...(exe ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN', '--enable-logging=stderr'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile }, timeout: 30000,
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  assert.ok(await page.locator('#audio').evaluate(a => a.paused && !a.getAttribute('src')));
  // Feed only the isolated player's first built-in track. Audio, IPC,
  // animation, layout, persistence and every user control stay real.
  await app.evaluate(({ app }) => {
    const req = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const demo = req('./dist/shared/demo.js');
    const original = demo.demoLyrics;
    const long = '海の向こうまで響く'.repeat(8);
    demo.demoLyrics = id => id !== 'morning' ? original(id) : {
      primary: '[00:02]朝の光\n[00:07]風の音\n[00:10]' + long + '\n[00:20]夜の空',
      translated: '[00:02]清晨的光\n[00:07]风的声音\n[00:10]越过大海\n[00:20]夜空',
      pronunciation: '[00:02]asa no hikari\n[00:07]kaze no oto',
      yrc: '[2000,5000](2000,2000,0)朝(4000,3000,0)の光\n' +
        '[7000,3000](7000,3000,0)風の音\n[10000,4000](10000,4000,0)' + long,
    };
  });
}

async function restart() {
  const closed = app.waitForEvent('close', { timeout: 15000 });
  await withPlayerWindow(app, win => win.close());
  await closed;
  app = undefined;
  await launch();
}

async function playAndPause() {
  await click('#search-results [data-song-id="morning"] .track-select');
  await page.waitForFunction(() => {
    const a = document.querySelector('#audio');
    return a.duration === 24 && !a.paused && a.currentTime > .15;
  });
  await click('#play-toggle');
  await page.waitForFunction(() => document.querySelector('#audio').paused);
}

async function seek(seconds) {
  await page.locator('#seek').evaluate((input, value) => {
    input.value = String(value);
    input.dispatchEvent(new Event('input'));
  }, seconds);
  await page.waitForFunction(value => {
    const audio = document.querySelector('#audio');
    return audio.paused && !audio.seeking && Math.abs(audio.currentTime - value) < .06;
  }, seconds);
}

async function progress(index, value) {
  await page.waitForFunction(([selector, i, n]) => {
    const node = document.querySelectorAll(selector + ' .mc-bar-char')[i];
    return node && Math.abs(Number(node.dataset.progress) - n) < .01;
  }, [current, index, value]);
}

async function configure(edit) {
  await click('#app-settings');
  await page.locator(dialog + ' .appearance-tab').filter({ hasText: '悬浮歌词栏' }).click();
  await field('enabled').waitFor();
  assert.equal(await page.locator(dialog + ' .bar-section [data-setting]').count(), 49);
  await page.locator(dialog + ' details.bar-group').evaluateAll(groups => {
    for (const group of groups) group.open = true;
  });
  await edit();
  await page.keyboard.press('Escape');
  await page.locator(dialog + '[open]').waitFor({ state: 'hidden' });
}

async function toggle(key, enabled) {
  const box = field(key);
  assert.ok(await box.isEnabled(), key);
  if (await box.isChecked() !== enabled) await box.evaluate(input => input.click());
  assert.equal(await box.isChecked(), enabled, key);
}

async function number(key, value) {
  const input = field(key);
  assert.ok(await input.isEnabled(), key);
  await input.fill(String(value));
  await input.press('Tab');
  assert.equal(await input.inputValue(), String(value));
}

async function checkBounds(docked, interactive) {
  const box = await page.locator(shell).evaluate(async surface => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(surface.getAnimations().filter(a => a.transitionProperty === 'width').map(a => a.finished.catch(() => {})));
    const bar = surface.getBoundingClientRect();
    const player = document.querySelector('.player').getBoundingClientRect();
    const hit = document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2);
    return {
      left: bar.left, right: bar.right, top: bar.top, gap: player.top - bar.bottom,
      width: bar.width, height: bar.height, viewport: innerWidth,
      hit: !!hit && surface.contains(hit),
    };
  });
  assert.ok(box.left >= -1 && box.right <= box.viewport + 1 && box.top >= 0 && box.gap >= -1, JSON.stringify(box));
  assert.equal(box.hit, interactive, 'Mouse passthrough');
  if (docked) assert.ok(Math.abs(box.gap) <= 2, JSON.stringify(box));
  else assert.ok(box.left > box.viewport / 2 && box.gap >= 5, JSON.stringify(box));
  return box;
}

try {
  await launch();
  await playAndPause();
  await seek(.5);
  await page.locator(shell + ' .mc-bar-dots').waitFor();
  await seek(3);
  await progress(0, .5);
  const text = page.locator(current + ' .mc-bar-original');
  const translation = page.locator(current + ' .mc-bar-translation');
  const reading = page.locator(current + ' .mc-bar-pronunciation');
  assert.equal(await text.textContent(), '朝の光');
  assert.equal(await translation.textContent(), '清晨的光');
  assert.equal(await reading.count(), 0);
  for (const row of [text, translation]) {
    assert.equal(await row.evaluate(el => getComputedStyle(el).fontSize), '20px');
  }
  const original = await checkBounds(false, false);
  assert.ok(Math.abs(original.height - 72) <= 1, JSON.stringify(original));
  await configure(async () => {
    const box = page.locator(dialog + ' .appearance-dialog-content');
    assert.ok(await box.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'Settings overflow');
    await field('backgroundMode').selectOption('cover');
    await field('blur').fill('9');
    await field('backgroundOpacity').fill('0.5');
    for (const x of ['left', 'center', 'right']) {
      await field('positionX').selectOption(x);
      for (const y of ['bottom', 'top', 'center']) {
        await field('positionY').selectOption(y);
        const placed = await page.locator(shell).evaluate((el, [x, y]) => {
          const host = el.parentElement.getBoundingClientRect();
          const bar = el.getBoundingClientRect();
          const offset = (d, mode) => mode === 'center' ? d / 2 : ['right', 'bottom'].includes(mode) ? d : 0;
          return Math.abs(bar.x - host.x - offset(host.width - bar.width, x)) < 1 &&
            Math.abs(bar.y - host.y - offset(host.height - bar.height, y)) < 1;
        }, [x, y]);
        assert.ok(placed, x + '-' + y);
      }
    }
    await field('positionY').selectOption('bottom');
  });
  await page.waitForFunction(sel => {
    const style = getComputedStyle(document.querySelector(sel));
    return style.backdropFilter === 'blur(9px)' && style.backgroundColor.endsWith(', 0.5)');
  }, shell);
  console.log('Verified 49 settings, nine anchors, 50% background opacity, 9px blur, 20px type and 72px bilingual height.');
  await seek(4.6);
  await progress(0, 1);
  await progress(1, .4);
  await seek(3);
  await progress(0, .5);
  await progress(1, 0);
  await click('#play-toggle');
  await page.waitForFunction(selector => Number(document.querySelector(selector + ' .mc-bar-char')?.dataset.progress) > .55, current);
  await click('#play-toggle');
  await seek(3);
  await click('#show-now');
  await page.locator(shell).waitFor({ state: 'hidden' });
  await click('#close-now');
  await progress(0, .5);
  console.log('Bilingual layout, waiting indicator, timed playback, paused seeks and page switching passed.');

  await configure(async () => {
    await toggle('showRomaji', true);
    await toggle('showTranslation', false);
    await toggle('wordAnimation', false);
    await toggle('surroundingLines', true);
  });
  await seek(8);
  await reading.waitFor();
  assert.equal(await reading.textContent(), 'kaze no oto');
  assert.equal(await translation.count(), 0);
  assert.equal(await text.textContent(), '風の音');
  assert.equal(await text.locator('.mc-bar-char').count(), 0);
  assert.equal(await page.locator(shell + ' .mc-bar-line').count(), 3);
  await configure(() => toggle('enabled', false));
  await page.locator(shell).waitFor({ state: 'hidden' });

  await configure(async () => {
    await toggle('enabled', true);
    await toggle('surroundingLines', false);
    await toggle('showTranslation', true);
    await toggle('wordAnimation', true);
    await toggle('adaptiveWidth', false);
    await number('fixedWidth', 260);
    await number('fontSize', 22);
    await toggle('dockCentered', true);
    await toggle('mouseThrough', false);
    await toggle('frosted', true);
  });
  await seek(13.2);
  await page.waitForFunction(selector => {
    const line = document.querySelector(selector + ' .mc-bar-original');
    return line?.scrollLeft > 0 && line.scrollWidth > line.clientWidth;
  }, current);
  assert.equal(await translation.textContent(), '越过大海');
  assert.equal(await page.locator(shell).getAttribute('data-frosted'), 'true');
  const changed = await checkBounds(true, true);
  assert.ok(Math.abs(changed.width - 260) <= 1, JSON.stringify(changed));
  await seek(15);
  await page.locator(shell + ' .mc-bar-dots').waitFor();
  await seek(21);
  await page.waitForFunction(sel => document.querySelector(sel + ' .mc-bar-original')?.textContent === '夜の空', current);
  assert.equal(await text.locator('.mc-bar-char').count(), 0);
  assert.equal(await translation.textContent(), '夜空');
  console.log('Settings toggles, adjacent lines, pronunciation, docked glass, hit testing, panning and LRC fallback passed.');

  await restart();
  const saved = await page.evaluate(async () => (await window.music.uiState()).appearance.lyricBar);
  assert.ok(saved.frosted && saved.showRomaji && saved.dockCentered && !saved.mouseThrough);
  assert.equal(saved.fixedWidth, 260);
  assert.equal(saved.fontSize, 22);
  assert.equal(saved.alternateAppearance.backgroundMode, 'cover');
  assert.equal(saved.alternateAppearance.backgroundOpacity, .5);
  assert.equal(saved.alternateAppearance.blur, 9);
  // Startup uses the unmodified demo lyrics at the restored position. No
  // stream should be prepared until the user explicitly starts playback.
  await page.locator(current + ' .mc-bar-original').waitFor();
  assert.ok(await page.locator('#audio').evaluate(a => a.paused && !a.getAttribute('src')));
  await playAndPause();
  await seek(3);
  await progress(0, .5);
  assert.equal(await page.locator(current + ' .mc-bar-pronunciation').textContent(), 'asa no hikari');
  assert.equal(await page.locator(current + ' .mc-bar-translation').textContent(), '清晨的光');
  await checkBounds(true, true);
  assert.deepEqual(errors, []);
  console.log('Floating lyrics preferences and rendering survived a full restart.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-bar-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
