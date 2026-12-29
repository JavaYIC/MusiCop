import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executable = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-lyrics-'));
const errors = [];
let app;
async function start() {
  app = await _electron.launch({
    executablePath: executable,
    args: [...(executable ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--enable-logging=stderr'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
    timeout: 30000,
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  // Only this process substitutes a NetEase-style YRC response for one local
  // track. All audio, IPC, storage, plugin controls and lyric views stay real.
  await app.evaluate(({ app }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const demo = requireApp('./dist/shared/demo.js');
    const original = demo.demoLyrics;
    demo.demoLyrics = id => id === 'morning' ? {
      primary: '[00:00]僕は君と歌う\n[00:12]空が青い',
      translated: '[00:00]我和你歌唱\n[00:12]天空湛蓝',
      pronunciation: '[00:00]boku wa kimi to utau',
      yrc: '[0,12000](0,2000,0)僕(2000,1000,0)は(3000,2200,0)君(5200,1800,0)と(7000,5000,0)歌う',
    } : original(id);
  });
  return page;
}

async function checkSwitches(page, timed, study) {
  assert.equal(await page.locator('#timed-lyrics-switch').getAttribute('aria-checked'), String(timed));
  assert.equal(await page.locator('#word-lyrics-switch').getAttribute('aria-checked'), String(study));
}

async function halfSung(page, selector) {
  await page.waitForFunction(selector => {
    const word = document.querySelector(selector + ' .timed-word');
    return word?.textContent === '僕' && Math.abs(parseFloat(word.style.getPropertyValue('--word-progress')) - 50) < 1;
  }, selector);
}

async function checkLyrics(page, timed, study) {
  await checkSwitches(page, timed, study);
  const fromLibrary = await page.locator('html').getAttribute('data-presentation') === 'library';
  if (fromLibrary) {
    assert.ok(await page.locator('.now-playing').isHidden());
    await page.locator('#show-now').click();
  }
  const active = page.locator('#lyrics-scroll .lyric-line.active');
  if (study) {
    const first = active.locator('[data-study-word="僕"]');
    await first.waitFor();
    assert.equal(await first.locator('.study-reading').textContent(), 'boku');
    assert.equal(await first.locator('.study-gloss').textContent(), '我');
    assert.equal(await active.locator('.study-glyph').evaluateAll(chars => chars.map(c => c.textContent).join('')), '僕は君と歌う');
  } else {
    assert.equal(await active.locator('.study-block').count(), 0);
    assert.equal(await active.locator('.lyric-original').textContent(), '僕は君と歌う');
  }
  assert.equal(await active.locator('.lyric-translation').textContent(), '我和你歌唱');
  assert.equal(await page.locator('#study-toggle').isVisible(), study);
  assert.equal(await page.locator('#word-timing-indicator:visible, #lyric-copy-mode:visible').count(), 0);
  await active.click({ button: 'right' });
  const menu = page.locator('#stage-menu');
  assert.ok(await menu.getByRole('menuitem', { name: '进入复制模式' }).isVisible());
  assert.equal(await menu.getByRole('menuitem', { name: '关闭逐字高亮' }).isVisible(), timed);
  await page.keyboard.press('Escape');
  assert.ok(await menu.isHidden());
  assert.equal(await page.locator('#inline-lyric .is-current .mc-bar-original').textContent(), '僕は君と歌う');
  assert.equal(await page.locator('#inline-lyric .is-current .mc-bar-translation').textContent(), '我和你歌唱');
  if (timed) {
    await halfSung(page, '#lyrics-scroll .lyric-line.active');
    await page.waitForFunction(() => Math.abs(Number(document.querySelector(
      '#inline-lyric .is-current .mc-bar-char')?.dataset.progress) - .5) < .011);
  } else {
    assert.equal(await page.locator('#lyrics-scroll .timed-word, #inline-lyric .mc-bar-char').count(), 0);
  }
  if (fromLibrary) await page.locator('#close-now').click();
}

async function seek(page, time) {
  await page.locator('#seek').evaluate((slider, value) => {
    slider.value = String(value);
    slider.dispatchEvent(new Event('input'));
  }, time);
  await page.waitForFunction(value => Math.abs(document.querySelector('#audio').currentTime - value) < .05, time);
}

async function checkStudyRail(page) {
  const layers = page.locator('.study-rail .icon-button:visible');
  const visible = await layers.evaluateAll(buttons => buttons.map(b => b.id));
  assert.deepEqual(visible, ['study-toggle', 'study-readings', 'study-glosses', 'lyric-translation-toggle']);
  const layout = await layers.evaluateAll(buttons => {
    const rects = buttons.map(button => button.getBoundingClientRect());
    const rail = document.querySelector('.study-rail').getBoundingClientRect();
    const panel = document.querySelector('#lyrics-panel').getBoundingClientRect();
    const book = getComputedStyle(buttons[0], '::before');
    return {
      size: [rail.width, rail.height],
      positioned: Math.abs(rail.top + rail.height / 2 - innerHeight * .55) < 1,
      iconOnly: !buttons[0].textContent && book.maskImage !== 'none' &&
        book.width === '15px' && book.height === '15px' && buttons[0].title === '学习模式' &&
        buttons[0].getAttribute('aria-label') === '学习模式',
      compact: buttons.every(button => {
        const style = getComputedStyle(button);
        // Chromium snaps the transparent border to device pixels under fractional scaling.
        return style.backgroundClip === 'padding-box' && button.clientWidth === button.clientHeight &&
          Math.abs(button.clientWidth - 30) <= 1;
      }),
      clear: panel.right <= rail.left && rail.right <= innerWidth &&
        document.querySelector('#now-settings').getBoundingClientRect().bottom < rail.top &&
        rail.bottom < document.querySelector('.player').getBoundingClientRect().top,
      aligned: rects.every((r, i) => r.width === 34 && r.height === 34 &&
        Math.abs(r.left + r.width / 2 - rail.left - rail.width / 2) < 1 &&
        (!i || rects[i - 1].bottom <= r.top) &&
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === buttons[i]),
      labelled: buttons.every(button => button.title && button.getAttribute('aria-label')),
    };
  });
  assert.deepEqual(layout, {
    size: [40, 148], positioned: true, iconOnly: true, compact: true, clear: true, aligned: true, labelled: true,
  });
  const translation = page.locator('#lyrics-scroll .active .lyric-translation');
  const toggle = id => page.locator('#' + id).click();
  await toggle('lyric-translation-toggle');
  assert.ok(await translation.isHidden());
  await toggle('study-glosses');
  await toggle('study-toggle');
  assert.ok(await page.locator('#study-glosses').isDisabled());
  assert.ok(await page.locator('#study-glosses').isHidden());
  assert.ok(await page.locator('#study-readings').isHidden());
  assert.ok(await page.locator('#lyric-pronunciation-toggle').isVisible());
  assert.equal(await page.locator('.study-rail').evaluate(el => el.offsetHeight), 114);
  assert.ok(await translation.isHidden());
  await toggle('lyric-translation-toggle');
  assert.ok(await translation.isVisible());
  await page.locator('#study-toggle').press('Space');
  await page.locator('#lyrics-scroll .active .study-reading').first().waitFor();
  assert.equal(await page.locator('#study-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.study-rail').evaluate(el => el.offsetHeight), 148);
  assert.equal(await page.locator('#study-glosses').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#lyrics-scroll .active .study-gloss:visible').count(), 0);
  await toggle('study-glosses');
  await page.locator('#lyrics-scroll .active .study-gloss').first().waitFor();
}

async function checkStudyLayers(page) {
  const line = page.locator('#lyrics-scroll .lyric-line.active');
  await line.click({ modifiers: ['Shift'] });
  await page.waitForFunction(() => document.querySelector('.lyric-line.looping') && !document.querySelector('#audio').paused);
  await page.locator('#play-toggle').click();
  await seek(page, 1);
  await halfSung(page, '#lyrics-scroll .lyric-line.active');
  const glyph = await line.locator('.singing').elementHandle();
  const word = line.locator('[data-study-word="僕"]');
  for (const [id, name] of [['study-readings', 'reading'], ['study-glosses', 'gloss']]) {
    for (const enabled of [false, true]) {
      const control = page.locator('#' + id);
      await control.click();
      assert.equal(await control.getAttribute('aria-pressed'), String(enabled));
      assert.equal(await word.locator('.study-' + name).isVisible(), enabled);
      // Waiting for a new annotation would miss the short plain-lyric flash.
      // The exact highlighted node and loop must survive every switch.
      assert.ok(await glyph.evaluate(node => node.isConnected && node.matches(
        '.lyric-line.active.looping .is-studying .study-glyph .singing') &&
        Math.abs(parseFloat(node.style.getPropertyValue('--word-progress')) - 50) < 1));
      assert.ok(await line.locator('.lyric-pronunciation').isHidden());
    }
  }
  await glyph.dispose();
  await line.click();
  await page.waitForFunction(() => !document.querySelector('#audio').paused);
  await page.locator('#play-toggle').click();
  await seek(page, 1);
}

try {
  const page = await start();
  await page.locator('#search-results [data-song-id="morning"] .track-select').click();
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return !audio.paused && audio.currentTime > .25 && audio.duration === 24;
  });
  await page.locator('#play-toggle').click();
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  await page.locator('#nav-plugins').click();
  await checkSwitches(page, true, true);
  await seek(page, 1);
  await page.locator('#show-now').click();
  assert.ok(await page.locator('#study-glosses').isDisabled());
  await page.locator('#study-toggle').click();
  await checkLyrics(page, true, true);
  await checkStudyRail(page);
  const word = page.locator('#lyrics-scroll .lyric-line.active [data-study-word="僕"]');
  const distance = await word.evaluate(block => {
    const center = selector => {
      const box = block.querySelector(selector).getBoundingClientRect();
      return box.x + box.width / 2;
    };
    return Math.abs(center('.study-reading') - center('.study-glyph'));
  });
  assert.ok(distance <= 1, 'Reading is not centered over its glyph');
  await word.hover();
  // A layout change can deliver the scroll notification after pointerover.
  await page.locator('#lyrics-scroll').dispatchEvent('scroll');
  await page.keyboard.down('Shift');
  await page.locator('#study-tooltip').waitFor();
  assert.match(await page.locator('#study-tooltip').textContent(), /ぼく.*boku\n我/);
  await page.keyboard.up('Shift');
  await page.locator('#study-tooltip').waitFor({ state: 'detached' });
  await checkStudyLayers(page);
  console.log('Reading and gloss switches preserve the highlighted glyph and active line loop');
  await page.locator('#close-now').click();
  const desktopReady = app.waitForEvent('window', { timeout: 12000 });
  await page.locator('#desktop-lyrics-toggle').click();
  const desktop = await desktopReady;
  desktop.setDefaultTimeout(10000);
  desktop.on('pageerror', error => errors.push(error.message));
  await halfSung(desktop, '#line');
  assert.equal(await desktop.locator('#line').textContent(), '僕は君と歌う');

  // The final YRC tag covers both characters. A seek in either direction
  // must leave just one active character, including inside study annotations.
  for (const [time, glyph] of [[8, '歌'], [10, 'う'], [8, '歌']]) {
    await seek(page, time);
    for (const [window, selector] of [[page, '#lyrics-scroll .active'], [desktop, '#line']]) {
      await window.waitForFunction(([root, expected]) => {
        const singing = document.querySelectorAll(root + ' .singing');
        return singing.length === 1 && singing[0].textContent === expected;
      }, [selector, glyph]);
    }
  }
  await seek(page, 1);

  await page.locator('#timed-lyrics-switch').click();
  await checkLyrics(page, false, true);
  await desktop.waitForFunction(() => document.querySelector('#line').textContent === '僕は君と歌う' &&
    !document.querySelector('#line .timed-word'));
  await page.locator('#word-lyrics-switch').click();
  await checkLyrics(page, false, false);
  await page.locator('#timed-lyrics-switch').click();
  await checkLyrics(page, true, false);
  await halfSung(desktop, '#line');
  await page.locator('#word-lyrics-switch').click();
  await checkLyrics(page, true, true);
  await seek(page, 14);
  await page.waitForFunction(() => document.querySelector('#inline-lyric .is-current .mc-bar-original')?.textContent === '空が青い');
  assert.equal(await page.locator('.lyric-line.active .timed-word, #inline-lyric .mc-bar-char').count(), 0);
  await desktop.waitForFunction(() => document.querySelector('#line').textContent === '空が青い' &&
    !document.querySelector('#line .timed-word'));
  await page.locator('#desktop-lyrics-toggle').click();
  console.log('Four plugin combinations, study annotations, Shift lookup, inline and desktop timing, LRC fallback passed');
  await page.locator('#timed-lyrics-switch').click();
  await page.locator('#word-lyrics-switch').click();
  await page.waitForFunction(async () => {
    const { appearance } = await window.music.uiState();
    return appearance.timedLyrics === false && appearance.wordLyrics === false && appearance.studyMode;
  });
  await app.close();
  app = undefined;
  const again = await start();
  await again.locator('#nav-plugins').click();
  await checkSwitches(again, false, false);
  assert.equal(await again.evaluate(async () => (await window.music.uiState()).appearance.studyMode), true);
  assert.deepEqual(errors, []);
  console.log('Both plugin switches and learning mode persisted across a full Electron restart');
  // Exercise native directory selection and IPC in a private profile. The test
  // files below are empty placeholders, never launched as executables.
  const engine = path.join(profile, 'test-runtime');
  const library = path.join(profile, 'test-library');
  for (const name of ['pipeline/separate.py', 'musio_pipeline.py',
    process.platform === 'win32' ? 'runtime/python.exe' : 'runtime/bin/python3']) {
    await mkdir(path.dirname(path.join(engine, name)), { recursive: true });
    await writeFile(path.join(engine, name), '');
  }
  await mkdir(library);
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: !paths.length, filePaths: paths.splice(0, 1) });
  }, [engine, library]);
  await again.locator('#timed-lyrics-switch').click();
  await again.locator('#sofa-settings summary').click();
  assert.equal(await again.locator('#sofa-auto').isDisabled(), true);
  await again.locator('#sofa-select').click();
  await again.locator('#sofa-library').click();
  await again.locator('#sofa-auto').click();
  await again.waitForFunction(async () => (await window.music.uiState()).appearance.automaticLyrics === true);
  const status = await again.evaluate(() => window.music.lyricGeneration({ type: 'status' }));
  assert.ok(status.configured && status.libraryConfigured && status.state === 'idle');
  const invalid = await again.evaluate(() => window.music.lyricGeneration({ type: 'manual', input: null }));
  assert.equal(invalid.error, 'input');
  assert.deepEqual(errors, []);
  console.log('SOFA isolated runtime and library preferences, opt-in and input validation passed');
} finally {
  if (app) await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 2 });
}
