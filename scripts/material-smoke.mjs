import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-material-'));
const errors = [];
let app;
let page;
const panel = '#material-dialog';
const settings = '#appearance-settings-dialog';
const click = selector => page.locator(selector).click();
const skin = name => page.locator('html[data-skin="' + name + '"]').waitFor();
const scheme = id => click(panel + ' button[data-scheme="' + id + '"]');
const primary = () => page.evaluate(() => getComputedStyle(document.documentElement)
  .getPropertyValue('--my-primary').trim().toLowerCase());
const logoFill = () => page.locator('.brand-mark circle').evaluate(circle => getComputedStyle(circle).fill);
const waitColor = expected => page.waitForFunction(value => getComputedStyle(document.documentElement)
  .getPropertyValue('--my-primary').trim().toLowerCase() === value, expected);
const changed = before => page.waitForFunction(previous => {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--my-primary').trim().toLowerCase();
  return value && value !== previous;
}, before);

async function launch(expected) {
  app = await _electron.launch({
    executablePath: exe, timeout: 15000,
    args: [...(exe ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  // Keep the cover and playback fixtures independent of online recommendations.
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.account = async () => null;
    provider.homeNewSongs = provider.homePlaylists = provider.playlists = async () => [];
    provider.searchHint = async () => ({ display: 'Search', query: 'Search' });
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.name));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await skin(expected);
  assert.ok(await page.locator('#audio').evaluate(audio => audio.paused && !audio.getAttribute('src')));
}

async function exit() {
  const closed = app.waitForEvent('close', { timeout: 10000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  app = undefined;
}

async function openPalette() {
  if (!await page.locator(panel + '[open]').isVisible()) await click('#material-palette');
  await page.locator(panel + '[open]').waitFor();
}

async function escape(selector) {
  if (!await page.locator(selector + '[open]').isVisible()) return;
  await page.keyboard.press('Escape');
  await page.locator(selector + '[open]').waitFor({ state: 'hidden' });
}

async function skinSettings() {
  if (!await page.locator(settings + '[open]').isVisible()) await click('#app-settings');
  await page.locator(settings + ' .appearance-tab').filter({ hasText: '皮肤' }).click();
}

async function inputHex(selector, value) {
  const input = page.locator(selector);
  await input.fill(value);
  await input.press('Tab');
  assert.equal((await input.inputValue()).toLowerCase(), value);
}

async function playSample(id) {
  if (!await page.locator('#coast-track-rows').isVisible()) await click('#coast-list');
  await click('#coast-track-rows [data-song-id="' + id + '"] .track-select');
  await page.waitForFunction(name => {
    const cover = document.querySelector('#player-cover');
    const audio = document.querySelector('#audio');
    return cover.complete && cover.naturalWidth > 0 && cover.getAttribute('src').endsWith('demo-' + name + '.webp') &&
      !audio.paused && audio.currentTime > .2;
  }, id);
  await click('#play-toggle');
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  // Compare the resting button color, not the hover tint left by the pause click.
  await page.mouse.move(1, 1);
}

async function checkFloatingBar() {
  await page.locator('.player').evaluate(async el => {
    const transitions = el.getAnimations().filter(animation => animation instanceof CSSTransition);
    await Promise.all(transitions.map(animation => animation.finished));
  });
  const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
  const cdp = await page.context().newCDPSession(page);
  for (const [width, height] of [[820, 560], [960, 640], [1000, 700], [1001, 700], [1100, 700], [1101, 700],
    [1280, 800], [1321, 800], [1323, 795], [1920, 1080], [2560, 1440], [3440, 1392]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await page.waitForFunction(w => innerWidth === w, width);
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const bar = rect('.player'), rail = rect('#seek'), play = rect('#play-toggle');
      const transport = rect('.transport');
      const player = document.querySelector('.player');
      const style = getComputedStyle(player);
      const sweep = getComputedStyle(player, '::before');
      const title = document.querySelector('#player-title');
      const originalTitle = title.textContent;
      title.textContent = originalTitle.repeat(80);
      const leadingGap = transport.left - rect('.player-leading').right;
      title.textContent = originalTitle;
      const lyrics = document.querySelector('#inline-lyric');
      const docked = lyrics.classList.contains('bar-docked');
      lyrics.classList.add('bar-docked');
      const lyricEdges = [getComputedStyle(lyrics).left, getComputedStyle(lyrics).right];
      lyrics.classList.toggle('bar-docked', docked);
      return {
        inset: [bar.left, innerWidth - bar.right, innerHeight - bar.bottom],
        height: bar.height, lyricEdges,
        radius: style.borderRadius, sweepRadius: sweep.borderRadius, shadow: style.boxShadow, border: style.borderTopWidth,
        gradient: style.backgroundImage, played: sweep.backgroundImage,
        mask: sweep.maskImage, events: sweep.pointerEvents,
        distinct: style.backgroundColor !== getComputedStyle(document.querySelector('.app-shell')).backgroundColor,
        controls: getComputedStyle(document.querySelector('.transport')).backgroundColor,
        play: [play.width, play.height],
        cover: [rect('.mini-cover').width, rect('.mini-cover').height,
          getComputedStyle(document.querySelector('.mini-cover')).borderRadius],
        gaps: [leadingGap, rect('.timeline').left - transport.right],
        rail: [rail.left - bar.left, bar.right - rail.right, rail.top - bar.top, rail.height],
        topSeek: [rail.left + 1, innerWidth / 2, rail.right - 1].every(x =>
          document.elementFromPoint(x, bar.top + 1)?.id === 'seek'),
        bottomSeek: document.elementFromPoint(innerWidth / 2, bar.bottom - 1)?.id === 'seek',
        centered: Math.abs(play.left + play.width / 2 - innerWidth / 2) < 1,
        gap: bar.top - rect('.library').bottom,
      };
    });
    assert.deepEqual(layout.inset, [16, 16, 16], 'Floating player insets at ' + width);
    assert.deepEqual(layout.lyricEdges, ['28px', '28px']);
    assert.equal(layout.height, 72);
    assert.equal(layout.radius, '18px');
    assert.equal(layout.sweepRadius, layout.radius);
    assert.equal(layout.border, '0px');
    assert.match(layout.shadow, /0px 14px 20px -9px/);
    assert.match(layout.gradient, /linear-gradient\(112deg/);
    assert.match(layout.played, /linear-gradient\(115deg/);
    assert.match(layout.mask, /linear-gradient\(90deg/);
    assert.equal(layout.events, 'none');
    assert.equal(layout.controls, 'rgba(0, 0, 0, 0)');
    assert.deepEqual(layout.play, width <= 820 ? [37, 37] : [39, 39]);
    assert.deepEqual(layout.cover, [47, 47, '50%']);
    assert.deepEqual(layout.rail, [12, 12, -6, 14]);
    assert.ok(layout.topSeek && !layout.bottomSeek, 'Top seek hit area at ' + width);
    assert.ok(layout.gaps.every(gap => gap >= 6), JSON.stringify(layout));
    assert.ok(layout.centered && layout.distinct && layout.gap >= 20, JSON.stringify(layout));
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await cdp.detach();
  // Electron can acknowledge the override before it lays out the native window again.
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, viewport);
  const rail = await page.locator('#seek').boundingBox();
  const x = ratio => rail.x + 6 + (rail.width - 12) * ratio;
  await page.mouse.move(x(.07), rail.y + 7);
  for (const ratio of [.25, .75, .5]) {
    await page.mouse.down();
    await page.mouse.move(x(ratio), rail.y + 7, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(target => {
      const audio = document.querySelector('#audio');
      return audio.paused && !audio.seeking && Math.abs(audio.currentTime - audio.duration * target) < .2;
    }, ratio);
    const sweep = await page.locator('.player').evaluate(el => ({
      progress: parseFloat(getComputedStyle(el.querySelector('#seek')).getPropertyValue('--fill')),
      mask: getComputedStyle(el, '::before').maskImage,
    }));
    const stops = [...sweep.mask.matchAll(/(-?[\d.]+)%/g)].map(match => Number(match[1]));
    assert.equal(stops.length, 3, sweep.mask);
    assert.ok(Math.abs(stops[1] - sweep.progress) < .01 && Math.abs(sweep.progress - ratio * 100) < 1);
  }
  await openPalette();
  assert.equal(await page.locator(panel).evaluate(el => el.style.getPropertyValue('--my-progress')),
    await page.locator('.player').evaluate(el => el.style.getPropertyValue('--fill')));
  await escape(panel);
  console.log('Floating bar geometry, top seek, forward and backward dragging and gradient tracking passed.');
}

async function checkCoverGradient() {
  const bar = page.locator('.player');
  const read = () => bar.evaluate(el => {
    const style = getComputedStyle(el);
    return {
      gradient: style.backgroundImage, color: style.color,
      played: getComputedStyle(el, '::before').backgroundImage,
      accent: style.getPropertyValue('--bar-accent'),
    };
  });
  await openPalette();
  await scheme('dynamic-default-auto');
  await page.locator('#my-floating').check();
  await escape(panel);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.locator('html[data-theme="dark"]').waitFor();
  const morning = await primary();
  const warm = await read();
  assert.match(warm.gradient, /linear-gradient\(112deg/);
  assert.equal(await bar.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await playSample('shore');
  await changed(morning);
  const shore = await read();
  assert.notEqual(shore.gradient, warm.gradient);
  assert.notEqual(shore.played, warm.played);
  assert.notEqual(shore.accent, warm.accent);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('html[data-theme="light"]').waitFor();
  const day = await read();
  assert.notEqual(day.gradient, shore.gradient);
  assert.notEqual(day.played, shore.played);
  assert.notEqual(day.color, shore.color);
  await page.emulateMedia({ colorScheme: 'dark' });
  await playSample('morning');
  await waitColor(morning);
  assert.deepEqual(await read(), warm);
  // A fixed blue app theme must neither recolor the bar nor stop artwork updates.
  await openPalette();
  await scheme('dark-blue');
  await waitColor('#bde6fb');
  await escape(panel);
  assert.deepEqual(await read(), warm);
  await playSample('shore');
  assert.deepEqual(await read(), shore);
  await playSample('morning');
  assert.deepEqual(await read(), warm);
  assert.equal(await primary(), '#bde6fb');
  await openPalette();
  await scheme('dynamic-default-auto');
  await waitColor(morning);
  console.log('Fixed blue theme preserved both cover gradients across track changes.');
  await openPalette();
  await page.locator('#my-transparent').check();
  assert.equal(await bar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.notEqual((await read()).gradient, warm.gradient);
  await page.locator('#my-transparent').uncheck();
  assert.deepEqual(await read(), warm);
  await page.locator('#my-floating').uncheck();
  assert.equal((await read()).gradient, 'none');
  assert.equal((await read()).played, 'none');
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  console.log('Floating cover gradient follows artwork, light/dark and reduced motion, and switches off cleanly.');
}

async function measurePalette() {
  const cdp = await page.context().newCDPSession(page);
  for (const [width, height] of [[820, 560], [1920, 1080], [1280, 800]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    await openPalette();
    const issues = await page.locator(panel).evaluate(async dialog => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const issues = [];
      const box = dialog.getBoundingClientRect();
      if (box.left < -1 || box.top < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1) {
        issues.push('dialog bounds');
      }
      if (dialog.scrollWidth > dialog.clientWidth + 1) issues.push('horizontal scroll');
      let right = 0;
      for (const item of document.querySelectorAll('.titlebar .search, .title-tools > button, .title-tools .appearance-anchor, .window-controls')) {
        const rect = item.getBoundingClientRect();
        if (!rect.width) continue;
        if (rect.left < right - 1 || rect.right > innerWidth + 1) issues.push('toolbar overlap at ' + item.id);
        right = rect.right;
      }
      const palette = document.querySelector('#material-palette');
      if (!palette.getBoundingClientRect().width) issues.push('missing toolbar palette');
      for (const tile of dialog.querySelectorAll('button[data-scheme]')) {
        const rect = tile.getBoundingClientRect();
        if (rect.width && (rect.left < box.left - 1 || rect.right > box.right + 1)) issues.push(tile.dataset.scheme);
      }
      return issues;
    });
    assert.deepEqual(issues, [], 'Palette layout at ' + width + 'px: ' + issues.join(', '));
    await escape(panel);
  }
  await cdp.detach();
  await openPalette();
  const box = await page.locator(panel).boundingBox();
  assert.ok(box.x > 2 || box.y > 2, 'No backdrop around palette');
  await page.mouse.click(1, 1);
  await page.locator(panel + '[open]').waitFor({ state: 'hidden' });
}

async function verifyPreviews() {
  const results = await page.locator(panel).evaluate(async dialog => {
    const failures = [];
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const palette = getComputedStyle(document.querySelector('#material-palette'), '::before');
    if (palette.maskImage === 'none' || !parseFloat(palette.width)) failures.push('toolbar icon');
    const reference = document.createElement('span');
    reference.style.cssText = 'position:absolute;visibility:hidden;color:color-mix(in srgb, var(--my-ink) 92%, var(--my-contrast))';
    document.body.append(reference);
    for (const button of dialog.querySelectorAll('button[data-scheme]')) {
      button.click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const id = button.dataset.scheme;
      const preview = button.querySelectorAll('.my-mini')[id.endsWith('-auto') && dark ? 1 : 0];
      const shell = getComputedStyle(document.querySelector('.app-shell'));
      const sidebar = getComputedStyle(document.querySelector('.sidebar'));
      const play = getComputedStyle(document.querySelector('#play-toggle'));
      const active = document.querySelector('.sidebar [aria-current="page"]');
      const row = getComputedStyle(active);
      reference.style.backgroundColor = 'color-mix(in srgb, ' + play.backgroundColor + ' 12%, transparent)';
      const expected = getComputedStyle(reference);
      const previewStyle = getComputedStyle(preview);
      if (button.getAttribute('aria-pressed') !== 'true' || document.documentElement.dataset.scheme !== id ||
          shell.backgroundColor !== previewStyle.backgroundColor ||
          sidebar.backgroundColor !== previewStyle.backgroundColor ||
          sidebar.backgroundColor !== getComputedStyle(preview.querySelector('.my-mini-side')).backgroundColor ||
          row.backgroundColor !== expected.backgroundColor || row.color !== expected.color ||
          getComputedStyle(active.querySelector('.nav-icon'), '::before').backgroundColor !== row.color ||
          getComputedStyle(preview.querySelector('.my-mini-side'), '::after').backgroundColor !== row.backgroundColor ||
          getComputedStyle(document.querySelector('.brand-name')).color !== play.backgroundColor ||
          getComputedStyle(document.querySelector('.brand-mark circle')).fill !== play.backgroundColor ||
          getComputedStyle(document.querySelector('.brand-mark path')).fill !== play.color ||
          play.backgroundColor !== getComputedStyle(preview.querySelector('.my-mini-bottom i')).backgroundColor) {
        failures.push(id);
      }
    }
    reference.remove();
    return failures;
  });
  assert.deepEqual(results, [], 'Preview mismatch: ' + results.join(', '));
}

try {
  await launch('default');
  await click('#app-settings');
  await inputHex(settings + ' .appearance-hex-input', '#266582');
  await skinSettings();
  await click('#skin-material');
  await skin('material');
  await escape(panel);
  await skinSettings();
  await click('#skin-configure');
  await page.locator(panel + '[open]').waitFor();
  const ids = await page.locator(panel + ' button[data-scheme]').evaluateAll(nodes => nodes.map(n => n.dataset.scheme));
  assert.equal(ids.length, 58);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.filter(id => id.startsWith('dynamic-')).length, 18);
  assert.ok(ids.includes('custom'));
  assert.equal(await page.locator(panel + ' button[data-scheme] .my-preview').count(), 58);
  await verifyPreviews();
  await escape(panel);
  await escape(settings);
  await measurePalette();

  await openPalette();
  await scheme('dark-blue');
  await waitColor('#bde6fb');
  await openPalette();
  await scheme('light-green');
  await waitColor('#2ae18e');
  await openPalette();
  await scheme('dynamic-default-auto');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('html[data-theme="light"]').waitFor();
  const light = await primary();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('html[data-theme="dark"]').waitFor();
  await changed(light);
  await page.emulateMedia({ colorScheme: 'light' });
  await waitColor(light);
  console.log('Material You: 58 schemes, responsive palette, Escape, backdrop, presets and automatic light/dark passed.');

  await openPalette();
  await scheme('dynamic-vibrant-dark');
  await openPalette();
  await page.locator('#my-source').selectOption('custom');
  await inputHex('#my-seed-hex', '#d83268');
  const customSeed = await primary();
  await inputHex('#my-seed-hex', '#2a82dc');
  await changed(customSeed);
  await page.locator('#my-source').selectOption('cover');
  await escape(panel);
  await playSample('morning');
  const morning = await primary();
  const morningLogo = await logoFill();
  assert.ok(morning);
  await playSample('shore');
  await changed(morning);
  assert.notEqual(await logoFill(), morningLogo);
  await playSample('morning');
  await waitColor(morning);
  assert.equal(await logoFill(), morningLogo);
  console.log('Custom seed and dynamic cover color changes across offline samples passed.');
  await checkCoverGradient();

  await openPalette();
  await scheme('custom');
  await openPalette();
  await inputHex('#my-primary-hex', '#bf54f7');
  await waitColor('#bf54f7');
  const primaryField = page.locator('#my-primary-hex');
  await primaryField.fill('#zzzzzz');
  await primaryField.press('Tab');
  assert.equal((await primaryField.inputValue()).toLowerCase(), '#bf54f7');
  const red = page.locator('.my-color-row:has(#my-primary-hex) input[type="number"]').first();
  await red.fill('160');
  await red.press('Enter');
  await waitColor('#a054f7');
  await inputHex('#my-primary-hex', '#bf54f7');
  await waitColor('#bf54f7');
  const hideLogo = page.locator('#my-hideLogo');
  await hideLogo.check();
  assert.ok(await page.locator('.brand-mark').isHidden());
  assert.ok(await page.locator('.brand-name').isVisible());
  await hideLogo.uncheck();
  assert.ok(await page.locator('.brand-mark').isVisible());
  assert.equal(await logoFill(), 'rgb(191, 84, 247)');
  const floating = page.locator('#my-floating');
  const original = await floating.isChecked();
  assert.equal(original, false);
  await floating.evaluate(input => input.click());
  assert.equal(await floating.isChecked(), !original);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('my-floating')), !original);
  await escape(panel);
  await checkFloatingBar();
  await click('#show-now');
  await page.locator('#now-settings').waitFor();
  assert.equal(await page.locator('.player').evaluate(el => getComputedStyle(el).marginBottom), '0px');
  assert.doesNotMatch(await page.locator('.player').evaluate(el => getComputedStyle(el, '::before').backgroundImage), /115deg/);
  await click('#close-now');
  await click('#window-mini');
  await page.locator('#mini-restore').waitFor();
  assert.equal(await page.locator('.player').evaluate(el => getComputedStyle(el).marginBottom), '0px');
  assert.doesNotMatch(await page.locator('.player').evaluate(el => getComputedStyle(el, '::before').backgroundImage), /115deg/);
  await click('#mini-restore');
  await page.locator('html[data-window-mode="normal"]').waitFor();
  await exit();

  await launch('material');
  await waitColor('#bf54f7');
  assert.equal(await page.locator('html').getAttribute('data-scheme'), 'custom');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('my-floating')), !original);
  assert.equal(await page.locator('.player').evaluate(el => getComputedStyle(el).marginBottom), '16px');
  await openPalette();
  assert.equal(await page.locator('#my-floating').isChecked(), !original);
  assert.equal((await page.locator('#my-primary-hex').inputValue()).toLowerCase(), '#bf54f7');
  await click('#my-default');
  await skin('default');
  assert.equal(await primary(), '');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('my-floating')), false);
  await escape(panel);
  const checkAccent = async () => assert.equal(await page.evaluate(() =>
    document.documentElement.style.getPropertyValue('--appearance-accent')), '#266582');
  await checkAccent();
  await skinSettings();
  await click('#skin-material');
  await skin('material');
  await escape(panel);
  await skinSettings();
  await click('#skin-default');
  await skin('default');
  await escape(settings);
  await exit();
  await launch('default');
  await checkAccent();
  assert.deepEqual(errors, []);
  console.log('Custom color, floating player, restart, player page and restoration of the default skin passed.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-material-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
