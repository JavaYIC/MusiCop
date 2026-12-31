import { clickControl } from './playlist-actions.mjs';
import assert from 'node:assert/strict';
import { rm, mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { verifyResolver } from './resolver-smoke.mjs';
import { verifyDamagedProfiles } from './profile-smoke.mjs';
import { verifyMiniCorners, verifyMiniDisplays } from './mini-display-smoke.mjs';
import { accessibilityAudit } from './accessibility.mjs';

const auditPage = await accessibilityAudit();

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const capture = process.argv.find(arg => arg.startsWith('--screens='))?.slice(10);
const executablePath = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const sizes = [[820,560], [960,640], [1024,768], [1280,800], [1366,768], [1440,900], [1920,1080], [3440,1392]];
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-ui-'));
if (capture) await mkdir(capture, { recursive: true });
let app;
let closed = false;
try {
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN', '--enable-logging=stderr'],
  });
  const page = await app.firstWindow();
  const errors = [];
  const onError = error => errors.push(error.message);
  page.on('pageerror', onError);
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 180)); });
  page.setDefaultTimeout(9000);
  const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  const click = selector => clickControl(page, selector);
  const content = sel => page.locator(sel).first().innerText();
  const attr = (sel, name) => page.locator(sel).first().getAttribute(name);
  const key = name => page.keyboard.press(name);
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const pause = async () => {
    await page.waitForFunction(() => !document.querySelector('#audio').paused && document.querySelector('#audio').currentTime > 0.05);
    await click('#play-toggle');
    await page.waitForFunction(() => document.querySelector('#audio').paused);
  };
  const cdp = await page.context().newCDPSession(page);
  async function resize(width, height) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await frame();
    assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [width, height]);
  }
  async function inspect(label) {
    await frame();
    const { width, height, issues } = await page.evaluate(() => {
      const issues = [];
      const { presentation, windowMode } = document.documentElement.dataset;
      if (windowMode === 'normal') {
        const panel = document.querySelector('.now-playing');
        if (presentation === 'library') {
          const workspace = document.querySelector('.workspace').getBoundingClientRect();
          const library = document.querySelector('.library').getBoundingClientRect();
          if (panel.getClientRects().length) issues.push('unexpected now-playing sidebar');
          if (Math.abs(library.right - workspace.right) > 1 || Math.abs(library.left - workspace.left) > 1 ||
              Math.abs(library.height - workspace.height) > 1) issues.push('library does not fill workspace');
        } else if (presentation === 'now' && !panel.getClientRects().length) {
          issues.push('missing now-playing page');
        }
      }
      for (const node of document.querySelectorAll('.app-shell, .titlebar, .library, .view, .player, .playlist-actions, .track-list, .now-playing, .library-playback-status, .playback-status, dialog[open], .appearance-dialog-content')) {
        if (node.offsetWidth && node.scrollWidth > node.clientWidth + 2) issues.push((node.id || node.className) + ' width ' + node.scrollWidth + '/' + node.clientWidth);
      }
      const toolbar = document.querySelectorAll('.titlebar .search, #account-button, #material-palette, #app-theme, #app-settings, #window-mini, #app-update, .window-controls');
      let lastRight = 0;
      for (const item of toolbar) {
        const rect = item.getBoundingClientRect();
        if (!rect.width) continue;
        if (rect.left < lastRight - 1) issues.push('overlap at ' + (item.id || item.className));
        lastRight = rect.right;
      }
      const controls = document.querySelector('dialog[open]') ? 'dialog[open] button' :
        '.titlebar button, .player button, .view-header button, .playlist-actions button, .track-row button, .playback-actions button';
      for (const node of document.querySelectorAll(controls)) {
        const b = node.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        if (b.left < -1 || b.right > innerWidth + 1 || (node.closest('.player') && b.bottom > innerHeight + 1)) issues.push('control outside window: ' + (node.id || node.className));
        if (!node.textContent.trim() && !node.getAttribute('aria-label')) issues.push('unnamed control ' + node.id);
      }
      const toast = document.querySelector('#notice').getBoundingClientRect();
      for (const button of document.querySelectorAll('.playback-actions button')) {
        const rect = button.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const host = button.closest('.stage-song, .library-playback-status').getBoundingClientRect();
        if (rect.top < Math.max(0, host.top) - 1 || rect.bottom > Math.min(innerHeight, host.bottom) + 1) {
          issues.push('clipped playback action ' + button.id);
        }
        if (toast.width && rect.top < toast.bottom && rect.bottom > toast.top && rect.left < toast.right && rect.right > toast.left) {
          issues.push('notice overlaps playback action ' + button.id);
        }
      }
      return { width: innerWidth, height: innerHeight, issues: [...new Set(issues)] };
    });
    const name = 'desktop-' + width + 'x' + height + '-' + label;
    if (issues.length) { console.warn(name, issues); errors.push([name, issues]); }
    await auditPage.run(page, name, errors);
    if (capture) {
      await page.mouse.move(2, 2);
      await page.waitForTimeout(230);
      await page.screenshot({ path: path.join(capture, name + '.png') });
    }
  }
  await ready();
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  assert.match(await page.locator('#play-toggle').evaluate(node => getComputedStyle(node, '::before').maskImage), /data:image\/svg/);
  await page.waitForFunction(() => [...document.querySelectorAll('#search-results img')].filter(img => img.naturalWidth > 0).length === 3);

  await auditPage.run(page, 'startup', errors);
  await click('#window-maximize');
  await page.waitForFunction(() => document.documentElement.dataset.maximized === 'true');
  assert.equal(await attr('#window-maximize', 'aria-label'), '恢复窗口');
  await click('#window-maximize');
  await page.waitForFunction(() => document.documentElement.dataset.maximized === 'false');
  assert.equal(await attr('#window-maximize', 'aria-label'), '最大化');
  await click('#window-minimize');
  await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window.isMinimized()) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Minimize event missing')), 3500);
      window.once('minimize', () => { clearTimeout(timer); resolve(); });
    });
    window.restore();
  });
  await page.waitForFunction(() => !document.hidden);
  console.log('Native maximize, unmaximize, minimize and restore passed');

  // Use an isolated process and stub only NetEase provider responses. API validation,
  // navigation, Vue, media, disk storage and IPC all use the production paths.
  await app.evaluate(({ app }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider, NeteaseError, NeteasePlaybackError } = requireApp('./dist/main/netease.js');
    const { playbackMessages } = requireApp('./dist/shared/playback.js');
    let attempts = 0;
    NeteaseProvider.prototype.song = async () => undefined;
    NeteaseProvider.prototype.lyrics = async () => ({ primary: '[00:00.00]Fixture', translated: '' });
    NeteaseProvider.prototype.stream = async () => {
      const attempt = ++attempts;
      if (attempt === 1) throw new NeteasePlaybackError('LOGIN_REQUIRED_FOR_FULL_STREAM', playbackMessages.guestPreview);
      await new Promise(resolve => setTimeout(resolve, 300));
      if (attempt === 2) throw new NeteasePlaybackError('FULL_STREAM_UNAVAILABLE', playbackMessages.accountPreview);
      throw new NeteaseError('网易云服务暂时无法连接，请稍后重试。');
    };
    const song = (id, title) => ({ source: 'netease', id: String(id), title, artist: 'Artist', album: 'Album', durationMs: 209000 });
    let failures = 0;
    let lists = 0;
    NeteaseProvider.prototype.search = async query => {
      if (query === 'offline' && failures++ === 0) throw new Error('Offline');
      if (query === 'slow') await new Promise(resolve => setTimeout(resolve, 500));
      if (query === 'empty') return [];
      return [song(10001, query + ' · A long title '.repeat(12))];
    };
    NeteaseProvider.prototype.playlists = async () => [
      { source: 'netease', id: '905', name: 'Test · ' + '长歌单名称'.repeat(12), trackCount: 211 },
    ];
    NeteaseProvider.prototype.playlistTracks = async (id, mode) => {
      // Background hover previews must not consume the full playlist retry fixture.
      if (id === '905' && mode !== 'preview' && lists++ === 0) throw new Error('Offline');
      return Array.from({ length: mode === 'preview' ? 5 : 211 }, (_, i) => song(55000 + i, 'Track ' + (i + 1)));
    };
  });
  console.log('Renderer ready, covers and icon resources passed');
  await click('#play-samples');
  await pause();
  await click('#next-track');
  await pause();
  assert.equal(await content('#player-title'), '潮线');
  await click('#previous-track');
  await pause();
  assert.equal(await content('#player-title'), '晨间来信');
  await click('#search-results [data-song-id="lantern"] .track-select');
  await pause();
  await click('#search-results [data-song-id="shore"] .track-select');
  await pause();
  // A click can finish before the profile write. Hold only this fixture's first
  // favorite save so we verify both the pending and the durable state.
  const favoriteWrite = await app.evaluateHandle(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { UiStore } = load('./dist/main/ui-store.js');
    const save = UiStore.prototype.saveLibrary;
    const gate = Promise.withResolvers();
    UiStore.prototype.saveLibrary = async function (value) {
      if (value.liked.some(row => row.song.id === 'shore')) await gate.promise;
      return save.call(this, value);
    };
    return () => {
      UiStore.prototype.saveLibrary = save;
      gate.resolve();
    };
  });
  try {
    await click('#main-favorite');
    await page.locator('#main-favorite[data-heart="busy"]:disabled').waitFor();
    assert.equal(await attr('#main-favorite', 'aria-pressed'), 'mixed');
  } finally {
    await favoriteWrite.evaluate(release => release());
    await favoriteWrite.dispose();
  }
  await page.locator('#main-favorite[data-heart="saved"]:enabled').waitFor();
  assert.equal(await attr('#main-favorite', 'aria-pressed'), 'true');
  const afterFavorite = JSON.parse(await readFile(path.join(profile, 'ui-state.json'), 'utf8'));
  assert.deepEqual(afterFavorite.library.liked.map(row => row.song.id), ['shore']);
  console.log('Favorite stayed busy until persistence, then showed saved and matched the on-disk library');
  const mode = await attr('#play-mode', 'aria-label');
  await click('#play-mode');
  assert.notEqual(await attr('#play-mode', 'aria-label'), mode);
  await click('#play-mode');
  await click('#play-mode');
  assert.equal(await attr('#play-mode', 'aria-label'), mode);
  await page.hover('.volume-control');
  await page.locator('#volume').press('Home');
  await page.waitForFunction(() => document.querySelector('#audio').volume === 0);
  await click('#mute');
  await page.waitForFunction(() => document.querySelector('#audio').volume > 0 && !document.querySelector('#audio').muted);
  await page.mouse.move(2, 2);
  for (const size of sizes) { await resize(...size); await inspect('home'); }
  await resize(1280, 800);
  await click('#show-now');
  await page.locator('#lyrics-scroll .lyric-line.active').waitFor();
  await page.locator('#lyrics-scroll .lyric-line').first().focus();
  await key('ArrowDown');
  assert.equal(await page.locator('#lyrics-scroll .lyric-line').nth(1).evaluate(node => node === document.activeElement), true);
  await key('Enter');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 6);
  await pause();
  for (const size of sizes) { await resize(...size); await inspect('now'); }
  await resize(1280, 800);
  await click('#now-settings');
  await inspect('player-settings');
  await key('Escape');
  await key('Escape');
  assert.equal(await attr('html', 'data-presentation'), 'library');
  assert.ok(await page.locator('.now-playing').isHidden());
  assert.ok(await page.locator('#lyrics-panel').isHidden());
  await click('#show-queue');
  await page.locator('#queue-dialog').evaluate(el => Promise.all(el.getAnimations().map(slide => slide.finished)));
  await inspect('queue');
  await click('#queue-results .row-remove');
  assert.equal(await attr('#queue-results .playing', 'data-queue-index'), '0');
  assert.equal(await content('#player-title'), '潮线');
  await click('#queue-results .playing .row-remove');
  assert.equal(await content('#player-title'), '街角留灯');
  assert.equal(await page.locator('#audio').evaluate(a => a.paused), true);
  await click('#queue-results .row-remove');
  await page.locator('#queue-message').waitFor();
  assert.equal(await attr('html', 'data-has-track'), 'true');
  assert.equal(await content('#player-title'), '街角留灯');
  assert.equal(await content('#now-title'), '街角留灯');
  assert.ok(await page.locator('#play-toggle').isEnabled());
  assert.ok(await page.locator('#audio').evaluate(audio => audio.paused && !audio.getAttribute('src')));
  await key('Escape');
  await click('#nav-collection');
  await inspect('collection');
  assert.equal(await page.locator('#collection-results .track-row').count(), 1);
  await click('#collection-results .track-select');
  await pause();
  await click('#nav-recent');
  await inspect('history');
  assert.equal(await page.locator('#recent-results .track-row').count(), 3);
  console.log('Transport, lyric keyboard navigation, queue mutations, favorites and recents passed');

  await click('#main-add-playlist');
  await click('#action-body .action-choice');
  await page.locator('#new-list-name').waitFor();
  await inspect('new-list');
  await click('#action-back');
  await page.locator('#action-body .action-choice').first().waitFor();
  await key('Escape');
  await page.waitForFunction(() => document.activeElement.id === 'main-add-playlist');
  await click('#new-playlist');
  const name = page.locator('#new-list-name');
  await name.fill('   ');
  await name.press('Enter');
  assert.equal(await name.evaluate(el => el.validity.valid), false);
  await name.fill('允许重命名');
  await name.press('Enter');
  await page.locator('#playlist-detail').waitFor();
  await click('#playlist-pin');
  await click('#action-body .action-choice');
  await name.fill('本机歌单');
  await name.press('Enter');
  assert.equal(await content('#playlist-title'), '本机歌单');
  const local = page.locator('#sidebar-local-playlists button');
  assert.equal(await local.getAttribute('data-count'), '0');
  for (let i = 0; i < 2; i++) {
    await click('#main-add-playlist');
    await page.locator('#action-body').getByText('本机歌单', { exact: true }).click();
  }
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 1);
  assert.equal(await local.getAttribute('data-count'), '1');
  assert.equal(await local.evaluate(el => getComputedStyle(el, '::after').content), '"1"');
  assert.match(await local.getAttribute('aria-description'), /1 首/);
  await page.locator('#playlist-filter').fill('zzz');
  assert.ok(await page.locator('#play-playlist').isDisabled());
  await page.locator('#playlist-filter').fill('潮');
  await click('#playlist-locate');
  assert.ok(await page.locator('#playlist-tracks .playing .track-select').evaluate(el => el === document.activeElement));
  await click('#new-playlist');
  await name.fill('第二张');
  await name.press('Enter');
  const before = await local.allTextContents();
  const counts = () => local.evaluateAll(items => items.map(item => item.dataset.count));
  const focused = item => item.evaluate(el => document.activeElement === el);
  assert.deepEqual(await counts(), ['1', '0']);
  await local.first().press('Alt+ArrowDown');
  assert.deepEqual(await local.allTextContents(), before.toReversed());
  assert.deepEqual(await counts(), ['0', '1']);
  assert.ok(await focused(local.last()));
  await key('Alt+ArrowUp');
  assert.deepEqual(await local.allTextContents(), before);
  assert.deepEqual(await counts(), ['1', '0']);
  assert.ok(await focused(local.first()), 'Focus stays on the moved playlist across consecutive shortcuts');
  await page.locator('#sidebar-local-playlists').getByText('本机歌单').click();
  const selectedPlaylist = page.locator('.sidebar .sidebar-list-button[aria-current="page"]');
  const isPill = button => {
    const { width, height } = button.getBoundingClientRect();
    return width > 0 && Math.abs(height - width * 36 / 182) < .05 &&
      parseFloat(getComputedStyle(button).borderRadius) >= height / 2;
  };
  assert.ok(await selectedPlaylist.evaluate(isPill), 'Current local playlist has the selected pill shape');
  const decide = async (accept, track = false) => {
    if (track) {
      await click('#playlist-tracks .row-options');
      await click('#track-menu [data-command="remove"]');
    } else await click('#action-body .action-danger');
    await page.locator('#action-confirmation').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'action-cancel');
    if (accept) await click('#action-confirm');
    else {
      await inspect('confirm-removal');
      await key('Enter');
      await page.locator('#action-cancel').waitFor({ state: 'detached' });
      assert.equal(await attr('#action-dialog', 'open'), track ? null : '');
    }
  };
  await decide(false, true);
  await decide(true, true);
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 0);
  assert.deepEqual(await counts(), ['0', '0']);
  await click('#playlist-pin');
  await decide(false);
  await decide(true);
  await page.locator('#playlist-catalog').waitFor();
  await inspect('catalog');
  assert.equal(await local.count(), 1);
  await click('#nav-back');
  assert.equal(await content('#playlist-title'), '第二张');
  await click('#nav-forward');
  await page.locator('#playlist-catalog').waitFor();
  await page.locator('#playlist-results .playlist-select').filter({ hasText: 'Test' }).click();
  await click('#playlist-detail-retry');
  await page.locator('#playlist-tracks .track-row').first().waitFor();
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 100);
  await click('#playlist-tracks .load-tracks');
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 200);
  await click('#playlist-tracks .load-tracks');
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 211);
  await page.locator('#playlist-filter').fill('Track 211');
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 1);
  await click('#playlist-pin');
  assert.equal(await attr('#playlist-pin', 'aria-pressed'), 'true');
  const pinned = page.locator('#sidebar-pinned-playlists button');
  assert.equal(await pinned.getAttribute('data-count'), '211');
  await resize(820, 560);
  assert.ok(await pinned.evaluate(isPill), 'Current pinned playlist keeps the pill shape on a narrow sidebar');
  assert.ok(await pinned.evaluate(button => {
    const name = button.lastElementChild;
    const count = getComputedStyle(button, '::after');
    const icon = button.querySelector('.nav-icon');
    const localIcon = document.querySelector('#sidebar-local-playlists .nav-icon');
    return count.content === '"211"' && count.color === getComputedStyle(button).color &&
      getComputedStyle(icon, '::before').maskImage !== getComputedStyle(localIcon, '::before').maskImage &&
      name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis' &&
      button.scrollWidth <= button.clientWidth;
  }), 'Long saved playlist keeps its bookmark and readable count on a narrow sidebar');
  await page.locator('#playlist-filter').fill('');
  for (const size of sizes) { await resize(...size); await inspect('list'); }
  await resize(1280, 800);
  await click('#playlist-pin');
  assert.equal(await pinned.count(), 0);
  await click('#playlist-back');
  await page.locator('#playlist-catalog').waitFor();
  console.log('Playlist create, validation, rename, add, deduplication, reorder, remove, delete, history and 211-row paging passed');

  const input = page.locator('#search-input');
  const search = async query => {
    await key('Control+k');
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await input.fill(query);
    await input.press('Enter');
  };
  await search('    ');
  assert.equal(await input.evaluate(el => el.validity.valid), false);
  await search('empty');
  await page.locator('#search-message.empty-state').waitFor();
  await search('offline');
  await click('#search-retry');
  await page.locator('#search-results .track-select').waitFor();
  assert.match(await content('#search-results .track-title'), /^offline/);
  await search('slow');
  await search('fast');
  await page.locator('#search-results .track-select').filter({ hasText: 'fast' }).waitFor();
  await page.waitForTimeout(550);
  assert.match(await content('#search-results .track-title'), /^fast/);
  await key('Control+k');
  await input.fill('');
  await key('ArrowDown');
  await key('ArrowDown');
  assert.equal(await content('[role="option"][aria-selected="true"]'), 'slow');
  await key('Enter');
  await page.locator('#search-results .track-select').filter({ hasText: 'slow' }).waitFor();
  await key('Control+k');
  await input.fill('');
  await click('#search-history button');
  await key('ArrowDown');
  assert.equal(await attr('#search-input', 'aria-expanded'), 'false');
  await click('#show-sample');
  console.log('Search empty, retry, delayed responses, keyboard history and clear passed');

  await click('#nav-plugins');
  await page.locator('#plugins-message:not([hidden])').waitFor();
  await inspect('plugins');
  await verifyResolver({ app, page, project, profile, inspect });
  await click('#account-button');
  await inspect('account');
  await click('#close-account');
  await click('#nav-search');
  await click('#app-theme');
  await page.locator('.appearance-menu[data-open="true"]').waitFor();
  await key('Escape');
  assert.equal(await attr('#app-theme', 'aria-expanded'), 'false');
  await click('#app-settings');
  const dialog = page.locator('#appearance-settings-dialog');
  const tabs = dialog.locator('.appearance-tab');
  const hex = dialog.locator('.appearance-hex-input');
  const initial = await hex.inputValue();
  await hex.fill('invalid');
  await hex.press('Enter');
  assert.equal(await hex.inputValue(), initial);
  await hex.fill('#266582');
  await hex.press('Enter');
  assert.equal(await page.locator('html').evaluate(node => node.style.getPropertyValue('--appearance-accent')), '#266582');
  for (let i = 0; i < await tabs.count(); i++) {
    await tabs.nth(i).click();
    assert.equal(await tabs.nth(i).getAttribute('aria-pressed'), 'true');
    await inspect('settings-' + i);
  }
  await tabs.nth(1).click();
  const toggle = dialog.locator('.appearance-section:visible .appearance-switch').first();
  await toggle.click();
  assert.equal(await page.locator('[data-appearance-hidden]').count(), 1);
  await toggle.click();
  assert.equal(await page.locator('[data-appearance-hidden]').count(), 0);
  await tabs.first().click();
  await dialog.getByText('黑夜', { exact: true }).click();
  await key('Escape');
  await inspect('dark');
  await click('#app-settings');
  await dialog.getByText('English', { exact: true }).click();
  await key('Escape');
  await resize(820, 560);
  await inspect('english-dark');

  // Never call a real installer in UI tests. Exercise the subscribed update
  // events and the actual button against a controlled download and retry.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].webContents;
    const version = '1.0.2';
    let tries = 0;
    ipcMain.removeHandler('music:installUpdate');
    ipcMain.handle('music:installUpdate', async () => {
      tries++;
      view.send('music:update-status', { kind: 'downloading', version, percent: 36 });
      await new Promise(resolve => setTimeout(resolve, 400));
      const value = tries === 1 ? { kind: 'error', version, message: '更新失败，请重试。' } : { kind: 'unavailable' };
      view.send('music:update-status', value);
      return { ok: true, value };
    });
    view.send('music:update-status', { kind: 'available', version });
  });
  const update = page.locator('#app-update');
  await update.waitFor();
  assert.match(await update.innerText(), /restart/i);
  for (const [width, height] of [[820, 560], [900, 660], [1024, 768], [1100, 720]]) {
    await resize(width, height);
    await inspect('update');
    if (width === 820) {
      assert.equal(await content('label[for="search-input"]'), 'Song, artist, or album');
      assert.ok(await attr('#search-input', 'placeholder'));
    }
  }
  await resize(820, 560);
  await update.click();
  await page.locator('#app-update[data-update-state="downloading"]').waitFor();
  assert.ok(await update.isDisabled());
  assert.match(await update.innerText(), /36%/);
  await page.locator('#app-update[data-update-state="error"]:enabled').waitFor();
  assert.match(await content('#app-update-status'), /fail/i);
  await update.click();
  await update.waitFor({ state: 'hidden' });
  console.log('Update notification, progress, failure and retry UI passed with installer stub');
  await search('preview');
  await click('#search-results .track-select');
  await page.locator('#library-playback-login').waitFor();
  assert.match(await content('#library-playback-status-text'), /guests.*preview.*alternate/);
  assert.ok(await page.locator('#inline-lyric').isHidden());
  await inspect('guest-preview');
  await click('#show-now');
  await page.locator('#playback-retry').waitFor();
  await inspect('preview-now');
  // Invoking retry twice during the same pending request must not skip the next state.
  await page.locator('#playback-retry').evaluate(button => { button.click(); button.click(); });
  await page.locator('#playback-retry[aria-disabled="true"]').waitFor();
  assert.match(await content('#playback-status-text'), /Retrying/);
  await page.locator('#playback-retry[aria-disabled="false"]').waitFor();
  assert.match(await content('#playback-status-text'), /this account.*preview/);
  assert.ok(await page.locator('#playback-login').isHidden());
  await click('#close-now');
  await resize(1280, 800);
  await click('#app-settings');
  await dialog.getByText('简体中文', { exact: true }).click();
  await key('Escape');
  assert.match(await content('#library-playback-status-text'), /当前账号.*试听.*备用/);
  await inspect('account-preview');
  await click('#library-playback-retry');
  await page.locator('#library-playback-status-text').filter({ hasText: '暂时无法连接' }).waitFor();
  assert.ok(await page.locator('#library-playback-login').isHidden());
  await click('#show-sample');
  await click('#search-results [data-song-id="shore"] .track-select');
  await pause();
  assert.ok(await page.locator('#library-playback-status').isHidden());
  console.log('Bilingual preview notices, retry deduplication and network failure recovery passed');
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await cdp.detach();
  await frame();

  const newWindow = app.waitForEvent('window');
  await click('#desktop-lyrics-toggle');
  const lyrics = await newWindow;
  lyrics.on('pageerror', onError);
  lyrics.setDefaultTimeout(6000);
  await lyrics.locator('#line').waitFor();
  assert.equal(await attr('#desktop-lyrics-toggle', 'aria-pressed'), 'true');
  await lyrics.hover('.lyrics-widget');
  await auditPage.run(lyrics, 'desktop-lyrics', errors);
  for (const [id, expected] of [['plus', 0.1], ['reset', 0], ['minus', -0.1], ['reset', 0]]) {
    await lyrics.locator('#offset-' + id).click();
    await lyrics.waitForFunction(value => Number.parseFloat(document.querySelector('#offset').textContent.replace('−', '-')) === value, expected);
  }
  await lyrics.locator('#hide-lyrics').click();
  await page.waitForFunction(() => document.querySelector('#desktop-lyrics-toggle').getAttribute('aria-pressed') === 'false');
  console.log('Palette, settings, language, sidebar visibility and native lyrics window passed');

  const mini = async variant => {
    assert.equal(await attr('html', 'data-window-mode'), variant);
    await page.waitForFunction(target => innerWidth === target, { classic: 276, strip: 280, cover: 320, wide: 560 }[variant]);
    await page.hover('.player');
    await inspect(variant);
    await verifyMiniCorners(page);
  };
  await click('#window-mini');
  await mini('cover');
  assert.deepEqual(await page.locator('#show-now').evaluate(el => [el.offsetWidth, el.offsetHeight]), [300, 296]);
  await page.mouse.move(-10, -10);
  await page.waitForFunction(() => ['.mini-header', '.transport', '.timeline']
    .every(selector => getComputedStyle(document.querySelector(selector)).opacity === '0'));
  await page.mouse.move(25, 42);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.transport')).opacity === '1');
  await page.mouse.move(120, 13);
  await frame();
  const coverWindow = await app.browserWindow(page);
  assert.equal(await coverWindow.evaluate(win => win.isResizable()), true);
  assert.deepEqual(await page.evaluate(() => {
    const header = document.querySelector('.mini-header');
    return [
      getComputedStyle(header).webkitAppRegion,
      document.elementFromPoint(innerWidth - 5, innerHeight - 5)?.id,
      ...['.transport', '.volume-control', '#show-queue', '.timeline'].map(s => getComputedStyle(document.querySelector(s)).opacity),
    ];
  }), ['no-drag', 'mini-resize', '1', '1', '1', '1']);
  await verifyMiniDisplays(app, page, coverWindow);
  await coverWindow.evaluate(win => win.setSize(396, 423));
  await page.waitForFunction(() => innerWidth === 396 && innerHeight === 423);
  await page.locator('#show-now').click({ position: { x: 15, y: 15 } });
  await page.waitForFunction(() => innerWidth >= 820);
  assert.equal(await attr('html', 'data-presentation'), 'library');
  await click('#window-mini');
  await page.waitForFunction(() => innerWidth === 396 && innerHeight === 423);
  assert.deepEqual(await coverWindow.evaluate(win => win.getMinimumSize()), [280, 78]);
  for (const [width, height, layout] of [
    [480, 168, 'wide'], [480, 167, 'strip'], [479, 212, 'cover'],
    [590, 500, 'wide'], [589, 500, 'cover'], [479, 211, 'strip'], [625, 211, 'strip'],
    [280, 78, 'strip'], [610, 78, 'strip'],
  ]) {
    await coverWindow.evaluate((win, size) => win.setSize(...size), [width, height]);
    await page.waitForFunction(([w, h, expected]) => innerWidth === w && innerHeight === h &&
      document.documentElement.dataset.miniLayout === expected, [layout === 'strip' ? 280 : width, height, layout]);
    assert.deepEqual(await coverWindow.evaluate(win => win.getContentSize()), [layout === 'strip' ? 280 : width, height]);
    await inspect(layout);
  }
  assert.equal(await page.locator('#mini-resize').evaluate(el => getComputedStyle(el).cursor), 'ns-resize');
  const stripBounds = await coverWindow.evaluate(win => win.getBounds());
  await page.evaluate(() => {
    window.stripWidths = [];
    window.measureStrip = () => window.stripWidths.push(document.querySelector('.app-shell').clientWidth);
    window.addEventListener('resize', window.measureStrip);
  });
  await coverWindow.evaluate((win, b) => win.setBounds({ ...b, x: b.x - 80, width: b.width + 80 }), stripBounds);
  await frame();
  assert.deepEqual(await coverWindow.evaluate(win => win.getBounds()), stripBounds, 'pulling the left edge cannot move or widen the strip');
  const widths = await page.evaluate(() => {
    window.removeEventListener('resize', window.measureStrip);
    return window.stripWidths;
  });
  assert.ok(widths.every(width => width === 280), 'strip controls must not stretch for an intermediate frame');
  await verifyMiniDisplays(app, page, coverWindow);
  await page.mouse.move(-10, -10);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.player'), '::before').opacity === '0');
  await page.mouse.move(120, 10);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.mini-header')).opacity === '1' &&
    getComputedStyle(document.querySelector('.player'), '::before').opacity === '1');
  const glass = await page.evaluate(() => {
    const layer = getComputedStyle(document.querySelector('.player'), '::before');
    const header = getComputedStyle(document.querySelector('.mini-header'));
    return {
      mask: layer.maskImage, filter: layer.backdropFilter, interactive: layer.pointerEvents,
      headerMask: header.maskImage, headerFilter: header.backdropFilter,
    };
  });
  assert.match(glass.mask, /linear-gradient.*53%.*70%/);
  assert.match(glass.filter, /blur\(4px\)/);
  assert.equal(glass.interactive, 'none');
  assert.equal(glass.headerMask, 'none');
  assert.equal(glass.headerFilter, 'none');
  assert.deepEqual(await page.locator('#show-now').evaluate(el => [el.offsetWidth, el.offsetHeight]), [60, 60]);
  for (const id of ['play-toggle', 'previous-track', 'next-track', 'main-favorite', 'seek', 'mute', 'show-queue']) {
    assert.ok(await page.locator('#' + id).evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.width && r.height && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), id);
  }
  await click('#show-queue');
  await frame();
  await verifyMiniCorners(page);
  assert.ok(await page.locator('#close-queue').evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  }), 'queue back button fits at 280 × 78');
  await click('#close-queue');
  await verifyMiniCorners(page);
  await click('#mini-layout');
  await mini('cover');
  await click('#mini-restore');
  await page.waitForFunction(() => innerWidth >= 820);
  await click('#app-settings');
  await dialog.getByText('迷你播放器', { exact: true }).first().click();
  await dialog.getByText('经典', { exact: true }).click();
  await key('Escape');
  await click('#window-mini');
  await mini('classic');
  await click('#mini-restore');
  await page.waitForFunction(() => innerWidth >= 820);
  await click('#app-settings');
  await dialog.getByText('迷你播放器', { exact: true }).first().click();
  await dialog.getByText('自适应', { exact: true }).click();
  await key('Escape');
  await click('#window-mini');
  await mini('cover');
  for (const variant of ['wide', 'strip', 'cover', 'wide']) {
    await click('#mini-layout');
    await mini(variant);
  }
  await click('#show-now');
  await page.waitForFunction(() => innerWidth >= 820);
  assert.equal(await attr('html', 'data-presentation'), 'library');
  await click('#show-now');
  assert.equal(await attr('html', 'data-presentation'), 'now');
  await click('#now-mini');
  await mini('wide');
  await click('#mini-restore');
  await page.waitForFunction(() => innerWidth >= 820);
  await click('#close-now');
  await page.reload();
  await ready();
  assert.equal(await attr('html', 'data-theme'), 'dark');
  assert.equal(await local.count(), 1);
  await click('#nav-collection');
  assert.equal(await page.locator('#collection-results .track-row').count(), 1);
  console.log('Four mini modes, reload and layouts passed:', sizes.length, 'desktop sizes');

  // Simulate a disk failure without touching permissions or the user's files.
  await click('#nav-search');
  const keepOpen = await app.evaluateHandle(({ app, dialog }) => {
    const observed = Promise.withResolvers();
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { UiStore } = requireApp('./dist/main/ui-store.js');
    const save = UiStore.prototype.saveLibrary;
    UiStore.prototype.saveLibrary = async () => { throw new Error('Disk full'); };
    const prompt = dialog.showMessageBox;
    dialog.showMessageBox = async (_owner, options) => {
      observed.resolve([options.defaultId, options.cancelId]);
      UiStore.prototype.saveLibrary = save;
      dialog.showMessageBox = prompt;
      return { response: 0 };
    };
    return { observed: observed.promise };
  });
  await click('#search-results [data-song-id="shore"] .row-favorite');
  await page.locator('#storage-warning').waitFor();
  // Request a real exit. The Windows caption button only hides to tray.
  const primaryWindow = await app.browserWindow(page);
  await primaryWindow.evaluate(win => win.close());
  assert.deepEqual(await keepOpen.evaluate(({ observed }) => Promise.race([
    observed, new Promise(resolve => setTimeout(() => resolve('missing close warning'), 5000)),
  ])), [0, 0]);
  await keepOpen.dispose();
  await click('#retry-storage');
  await page.locator('#storage-warning').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#search-results .row-favorite[aria-pressed="true"]').count(), 0);
  const closing = process.platform === 'darwin' ? page.waitForEvent('close') : app.waitForEvent('close');
  await page.evaluate(() => {
    for (const favorite of document.querySelectorAll('#search-results .row-favorite')) favorite.click();
  });
  await primaryWindow.evaluate(win => win.close());
  await closing;
  closed = process.platform !== 'darwin';
  const persisted = JSON.parse(await readFile(path.join(profile, 'ui-state.json'), 'utf8'));
  assert.deepEqual(persisted.library.liked.map(entry => entry.song.id), ['lantern', 'shore', 'morning']);
  if (!closed) { await app.close(); closed = true; }
  await verifyDamagedProfiles({ root: profile, project, executablePath, audit: auditPage, errors });
  auditPage.report();
  assert.deepEqual(errors, []);
  console.log('Disk error, cancel close, retry and immediate exit after three writes passed');
} finally {
  try { if (!closed) await app?.close(); }
  finally { await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
}
