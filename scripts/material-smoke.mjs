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
    args: [...(exe ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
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
  await click('#search-results [data-song-id="' + id + '"] .track-select');
  await page.waitForFunction(name => {
    const cover = document.querySelector('#player-cover');
    const audio = document.querySelector('#audio');
    return cover.complete && cover.naturalWidth > 0 && cover.getAttribute('src').endsWith('demo-' + name + '.webp') &&
      !audio.paused && audio.currentTime > .2;
  }, id);
  await click('#play-toggle');
  await page.waitForFunction(() => document.querySelector('#audio').paused);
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
  await floating.evaluate(input => input.click());
  assert.equal(await floating.isChecked(), !original);
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('my-floating')), !original);
  await escape(panel);
  await click('#show-now');
  await page.locator('#now-settings').waitFor();
  await click('#close-now');
  await exit();

  await launch('material');
  await waitColor('#bf54f7');
  assert.equal(await page.locator('html').getAttribute('data-scheme'), 'custom');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('my-floating')), !original);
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
