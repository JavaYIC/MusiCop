import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { clickControl } from './playlist-actions.mjs';
import { accessibilityAudit } from './accessibility.mjs';

const audit = await accessibilityAudit();
const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-sheet-'));
const state = path.join(profile, 'ui-state.json');
const title = '流动的声音和很长的歌单标题一起在这个测试里遇见';
const liked = Array.from({ length: 6 }, (_, n) => ({
  addedAt: n === 5 ? 0 : 1760000000000 + n * 86400000,
  song: {
    id: String(n + 50), source: 'netease', title: n === 4 ? '长歌名'.repeat(20) : '单曲 ' + n, artist: '歌手 ' + n,
    album: '唱片 ' + n, durationMs: 24000, cover: 'https://p1.music.126.net/sheet/' + n + '.jpg',
    ...(n === 0 && { artistId: '31', alias: 'demo alternate', catalogueQuality: 'SQ' }),
  },
}));
const initial = {
  appearance: {
    language: 'zh-CN', skin: 'material', theme: 'dark',
    material: { scheme: 'custom', light: false, background: '#272b2d', surface: '#2e3133',
      linkSecondary: false, secondary: '#b6c9d8', primary: '#82cfff', floating: true },
  },
  favoriteModes: { guest: 'local' },
  library: { liked, lists: [{ id: 'fixture', name: title, entries: liked.slice(0, 5) }, { id: 'empty', name: '空歌单', entries: [] }] },
};
let app;
const errors = [];
try {
  await writeFile(state, JSON.stringify(initial));
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.name + ': ' + error.message.slice(0, 80)));
  await page.route('https://p1.music.126.net/sheet/**', route => route.fulfill({
    contentType: 'image/webp', path: path.join(project, 'dist/renderer/demo-shore.webp'),
  }));
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const planner = load('./dist/shared/playback-planner.js').PlaybackPlanner.prototype;
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const { demoAudioPath } = load('./dist/shared/demo.js');
    planner.play = async () => ({ ok: true, url: 'app://player/' + demoAudioPath('morning') });
    planner.prepareNext = () => {};
    provider.lyrics = async () => ({ primary: '', translated: '' });
    provider.homePlaylists = provider.homeNewSongs = provider.homeDaily = provider.homeFM = async () => [];
    provider.searchHint = async () => undefined;
  });
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const size = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html')) || BrowserWindow.getAllWindows()[0];
      win.setContentSize(w, h);
    }, [w, h]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
    await frame();
  };
  const click = selector => clickControl(page, selector);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await size(1290, 800);
  await click('#nav-collection');
  await page.locator('#collection-results .track-row').nth(5).waitFor();
  await page.mouse.move(0, 0);
  await frame();
  const geometry = () => page.evaluate(() => {
    const rows = {};
    for (const selector of ['.library','#collection-view','.playlist-page:has(#collection-title)','#collection-art','#collection-art img',
      '#collection-title','.sheet-name p','#collection-meta','#play-collection','#collection-shuffle','#collection-download',
      '#collection-more-actions','.playlist-filter:has(#collection-filter)','#collection-filter','#collection-headers','.header-number',
      '.header-title','.header-album','.header-date','.header-duration','#collection-results','.track-row','.track-select',
      '.track-number','.track-art','.track-text','.track-title','.track-subtitle','.sheet-artist','.sheet-quality',
      '.track-album','.track-date','.track-duration','.row-favorite','.add-queue','.row-options']) {
      const el = [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
      if (!el) continue;
      const { x, y, width, height } = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      rows[selector] = {
        x, y, width, height, font: parseFloat(css.fontSize), weight: css.fontWeight, radius: css.borderRadius,
        color: css.color, bg: css.backgroundColor, overflow: el.scrollWidth - el.clientWidth, icon: getComputedStyle(el, '::before').width,
      };
    }
    return { rows, skin: document.documentElement.dataset.skin, theme: document.documentElement.dataset.theme };
  });
  const layout = await geometry();
  await audit.run(page, 'collection', errors);
  const rows = layout.rows;
  const near = (actual, target, delta = 3) => assert.ok(Math.abs(actual - target) <= delta, actual + ' vs ' + target);
  assert.equal(layout.theme, 'dark');
  assert.equal(layout.skin, 'material');
  assert.equal(await page.locator('#collection-title').innerText(), '我的收藏');
  assert.match(await page.locator('#collection-meta').innerText(), /6 首歌曲，2 分 24 秒/);
  await page.waitForFunction(() => [...document.querySelectorAll('#collection-art img')].filter(img => img.naturalWidth).length === 4);
  // 1290 x 800 desktop. Allow for variation in the native sidebar width and fractional scaling.
  for (const [selector, x, y, w, h] of [
    ['#collection-art', 242, 102, 239, 239], ['#play-collection', 242, 365, 56, 56],
    ['.playlist-filter:has(#collection-filter)', 1052, 378, 200, 30], ['#collection-headers', 242, 439, 1010, 40],
    ['#collection-art img', 242, 102, 119.5, 119.5], ['.track-art', 308, 499, 40, 40],
  ]) {
    const row = rows[selector];
    near(row.x, x); near(row.y, y); near(row.width, w); near(row.height, h);
  }
  for (const [selector, x] of [['#collection-title', 501], ['.track-title', 360], ['.track-album', 703], ['.track-date', 952]]) {
    near(rows[selector].x, x);
  }
  for (const [selector, x] of [['#collection-shuffle', 347], ['#collection-download', 421], ['#collection-more-actions', 492], ['.row-favorite', 1150]]) {
    near(rows[selector].x + rows[selector].width / 2, x);
  }
  near(rows['#collection-title'].font, 80.36, 1);
  near(rows['#collection-results'].y, 483);
  assert.equal(rows['#collection-results'].radius, '20px');
  assert.equal(rows['.track-row'].height, 56);
  assert.equal(rows['.track-title'].font, 15);
  assert.equal(rows['.track-subtitle'].font, 14);
  assert.equal(rows['#collection-title'].color, 'rgb(182, 201, 216)');
  assert.equal(rows['#play-collection'].bg, 'rgb(130, 207, 255)');
  const rgb = value => value.match(/[0-9.]+/g).slice(0, 3).map(c => Math.round(Number(c) * (value.startsWith('color(srgb') ? 255 : 1)));
  assert.deepEqual(rgb(rows['.library'].bg), [42, 45, 47]);
  rgb(rows['#collection-results'].bg).forEach((value, i) => near(value, [59, 62, 63][i], 1));
  for (const [a, b] of [['.header-title', '.track-art'], ['.header-album', '.track-album'],
    ['.header-date', '.track-date'], ['.header-duration', '.track-duration']]) near(rows[a].x, rows[b].x, 0.25);
  const songRows = page.locator('#collection-results .track-row');
  const order = () => songRows.evaluateAll(items => items.map(el => Number(el.dataset.songId)));
  assert.equal(await songRows.first().locator('.sheet-quality').innerText(), 'SQ');
  assert.equal(await songRows.first().locator('.sheet-artist').innerText(), '歌手 0');
  assert.equal(await songRows.last().locator('.track-date').innerText(), '—');
  assert.equal(await songRows.locator('.row-favorite[data-heart="saved"]').count(), 6);
  await songRows.nth(1).hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#collection-results .track-row:nth-child(2) .row-options')).opacity === '1');
  await page.mouse.move(0, 0);
  const trigger = page.locator('#collection-more-actions');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await page.locator('#collection-options button:focus').waitFor();
  await audit.run(page, 'collection-menu', errors);
  await page.keyboard.press('End');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'favorite-configure');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'collection-more-actions');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  await click('#collection-headers .header-date');
  assert.deepEqual(await order(), [54, 53, 52, 51, 50, 55]);
  await click('#collection-headers .header-date');
  assert.deepEqual(await order(), [50, 51, 52, 53, 54, 55]);
  await click('#collection-headers .header-date');
  assert.equal(await page.locator('#collection-headers .header-date').getAttribute('data-order'), 'original');
  console.log('Desktop geometry, four-cover mosaic, dark palette, artist and quality labels, keyboard actions and date sorting passed.');

  const filter = page.locator('#collection-filter');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  assert.equal(await filter.evaluate(el => document.activeElement === el), true);
  for (const [term, ids] of [['Alternate', [50]], ['歌手 3', [53]], ['唱片 4', [54]], ['不存在', []]]) {
    await filter.fill(term);
    assert.deepEqual(await order(), ids);
    assert.equal(await page.locator('#play-collection').isDisabled(), !ids.length);
  }
  await click('.sheet-clear');
  assert.equal(await filter.inputValue(), '');
  await click('#collection-download');
  await songRows.first().locator('.track-select').click();
  assert.equal(await songRows.locator('.checked').count(), 1);
  assert.equal(await page.locator('.sheet-batch input').evaluate(el => el.indeterminate), true);
  await click('.sheet-batch input');
  assert.equal(await songRows.locator('.checked').count(), 6);
  await audit.run(page, 'collection-selection', errors);
  await click('.sheet-batch .text-button');
  await click('#collection-download-all');
  assert.equal(await songRows.locator('.checked').count(), 6);
  await click('#collection-download');
  assert.equal(await page.locator('.sheet-batch').count(), 0);
  assert.equal(await page.locator('#audio').evaluate(el => el.paused), true);
  await filter.fill('唱片 3');
  await click('#play-collection');
  await page.waitForFunction(() => !document.querySelector('#audio').paused && document.querySelector('#audio').currentTime > 0);
  assert.deepEqual(await order(), [53]);
  await click('#play-toggle');
  await click('.sheet-clear');
  await click('#collection-locate');
  assert.equal(await page.locator('#collection-results .playing .track-select').evaluate(el => el === document.activeElement), true);
  await click('#collection-shuffle');
  await page.waitForFunction(() => document.querySelector('#play-mode').dataset.mode === 'shuffle' && !document.querySelector('#audio').paused);
  await click('#play-toggle');
  await click('#show-queue');
  await page.locator('#queue-dialog[open]').waitFor();
  assert.equal(await page.locator('#queue-results .track-row').count(), 6);
  await page.keyboard.press('Escape');
  console.log('In-list filtering, batch selection without playback, filtered play, locating, shuffle and six-song queue passed.');

  await songRows.nth(2).locator('.track-title').click({ button: 'right' });
  const menu = page.locator('#track-menu');
  const item = command => menu.locator('[data-command="' + command + '"]');
  const sub = page.locator('#track-destinations');
  await item('queue').waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event('scroll')));
  await frame();
  assert.ok(await menu.isVisible(), 'A deferred scroll notification must not dismiss a stationary menu');
  assert.equal(await menu.locator('strong').textContent(), '单曲 2');
  assert.equal(await menu.locator('.track-popover-head small').textContent(), '歌手 2');
  assert.equal(await item('favorite').getAttribute('data-heart'), 'saved');
  assert.equal(await item('favorite').locator('small').textContent(), '本机');
  assert.ok(await item('cloud').isDisabled());
  assert.equal(await item('remove').count(), 0);
  assert.ok(await menu.locator('button').evaluateAll(items =>
    items.length === 10 && items.every(el => el.offsetHeight === 36 && getComputedStyle(el, '::before').maskImage !== 'none')));
  await item('local').focus();
  await page.keyboard.press('ArrowRight');
  await sub.locator('[data-command="create"]:focus').waitFor();
  assert.ok(await sub.locator('[data-command="added"]').isDisabled());
  await audit.run(page, 'song-menu-and-submenu', errors);
  await page.keyboard.press('ArrowLeft');
  assert.ok(await item('local').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.ok(await songRows.nth(2).locator('.row-options').evaluate(el => el === document.activeElement));
  await click('#collection-download');
  await songRows.nth(3).locator('.track-select').click();
  await songRows.nth(1).locator('.track-select').click();
  const position = () => page.evaluate(() => {
    const audio = document.querySelector('#audio');
    return [document.querySelector('#player-title').textContent, audio.paused, audio.currentTime];
  });
  const before = await position();
  assert.ok(before[0] && before[1]);
  await click('#collection-queue');
  assert.deepEqual(await position(), before);
  await click('#show-queue');
  await page.locator('#queue-dialog[open]').waitFor();
  const queue = await page.locator('#queue-results .track-row').evaluateAll(items => items.map(el => el.dataset.songId));
  assert.equal(queue.length, 8);
  assert.deepEqual(queue.slice(-2), ['51', '53']);
  await page.keyboard.press('Escape');
  await click('#collection-copy');
  await click('#action-body .action-choice');
  await page.locator('#new-list-name').fill('来自收藏');
  await page.locator('#new-list-name').press('Enter');
  await page.locator('#sidebar-local-playlists button').nth(2).waitFor();
  await click('#collection-download');
  await filter.fill('单曲 2');
  await click('#collection-copy');
  await page.locator('#action-body .action-choice[title="来自收藏"]').click();
  await page.locator('#sidebar-local-playlists [data-count="3"]').waitFor();
  assert.deepEqual(await position(), before);
  console.log('Row options, menu icons, selected queue append and copying to local playlists kept playback intact.');

  await page.locator('#sidebar-local-playlists button').first().click();
  await page.locator('#playlist-title[data-long]').waitFor();
  assert.equal(await page.locator('#playlist-title').textContent(), title);
  for (const [w, h] of [[820, 560], [990, 700], [1290, 800], [1920, 1080]]) {
    await size(w, h);
    const measurements = await page.locator('#playlist-detail').evaluate(el => {
      const box = q => el.querySelector(q).getBoundingClientRect();
      return {
        overflow: el.scrollWidth - el.clientWidth, row: box('.track-row').height, controls: box('.playlist-filter').right <= innerWidth,
        date: box('.track-date').width, title: box('.track-title').width, heart: box('.row-favorite').right, time: box('.track-duration').left,
      };
    });
    assert.ok(measurements.overflow < 2 && measurements.controls && measurements.title > 0);
    assert.ok(measurements.heart <= measurements.time && measurements.row === 56);
    assert.equal(measurements.date > 0, w > 820);
    const row = page.locator('#playlist-tracks .track-row').last();
    await row.scrollIntoViewIfNeeded();
    await row.click({ button: 'right', position: { x: (await row.boundingBox()).width - 9, y: 24 } });
    await item('remove').waitFor();
    await item('local').hover();
    await sub.waitFor();
    const sizes = await page.evaluate(() => [...document.querySelectorAll('.track-popover')].map(el => {
      const box = el.getBoundingClientRect();
      return [box.x, box.y, innerWidth - box.right, innerHeight - box.bottom, el.scrollWidth - el.clientWidth];
    }));
    assert.ok(sizes.length === 2 && sizes.every(rect => rect.slice(0, 4).every(side => side >= 5) && rect[4] < 2));
    assert.ok(sizes[1][0] < sizes[0][0], 'The flyout near the right edge must open left');
    await page.mouse.click(4, 4);
    await menu.waitFor({ state: 'detached' });
  }
  await page.locator('#sidebar-local-playlists button').nth(1).click();
  await page.locator('#playlist-detail-message:visible').waitFor();
  for (const id of ['play-playlist', 'playlist-shuffle', 'playlist-download', 'playlist-filter']) {
    assert.ok(await page.locator('#' + id).isDisabled());
  }
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 0);
  await audit.run(page, 'empty-playlist', errors);
  audit.report();
  await page.locator('#sidebar-local-playlists button').nth(2).click();
  await page.locator('#playlist-tracks .track-row').nth(2).waitFor();
  assert.deepEqual(await page.locator('#playlist-tracks .track-row').evaluateAll(items => items.map(el => el.dataset.songId)), ['51', '53', '52']);
  const saved = JSON.parse(await readFile(state, 'utf8'));
  assert.deepEqual(saved.library.liked.map(entry => entry.song.id), liked.map(entry => entry.song.id));
  assert.equal(saved.library.lists.length, 3);
  console.log('Long titles, empty local playlists, unchanged favorites and responsive layouts passed.');

  const action = async (id, name) => {
    await page.locator('#playlist-tracks .track-row[data-song-id="' + id + '"] .track-title').click({ button: 'right' });
    await item(name).click();
    if (name !== 'local') await menu.waitFor({ state: 'detached' });
  };
  await action(51, 'play');
  await page.waitForFunction(() => document.querySelector('#now-title').textContent === '单曲 1' && !document.querySelector('#audio').paused);
  await click('#play-toggle');
  await click('#play-mode');
  assert.equal(await page.locator('#play-mode').getAttribute('data-mode'), 'repeat');
  const held = await position();
  await action(52, 'next');
  await action(52, 'next');
  assert.deepEqual(await position(), held);
  await click('#show-queue');
  await page.locator('#queue-results .track-row').nth(2).waitFor();
  assert.deepEqual(await page.locator('#queue-results .track-row').evaluateAll(rows => rows.map(el => el.dataset.songId)), ['51','52','53']);
  await page.keyboard.press('Escape');
  await click('#next-track');
  await page.waitForFunction(() => document.querySelector('#now-title').textContent === '单曲 2' && !document.querySelector('#audio').paused);
  await click('#play-toggle');
  assert.equal(await page.locator('#play-mode').getAttribute('data-mode'), 'repeat');
  const paused = await position();
  await action(53, 'local');
  await sub.locator('[data-command="list"][title="空歌单"]').click();
  await page.locator('#sidebar-local-playlists [data-count="1"]').waitFor();
  await action(53, 'local');
  assert.ok(await sub.locator('[title="空歌单"]').isDisabled());
  await sub.locator('[data-command="create"]').click();
  await page.locator('#new-list-name').fill('从右键菜单创建');
  await page.locator('#new-list-name').press('Enter');
  await page.locator('#sidebar-local-playlists button').nth(3).waitFor();
  await action(51, 'dislike');
  await page.locator('#playlist-tracks [data-song-id="51"] .track-title').click({ button: 'right' });
  assert.equal(await item('dislike').getAttribute('aria-checked'), 'true');
  await item('dislike').click();
  assert.deepEqual(await position(), paused);
  console.log('PASS play next under repeat, no duplicates or interruption, direct local add, dedup, create-with-song and undo dislike.');

  // Keep all filesystem writes inside this test profile and stub the external
  // audio provider and local alignment engine. Check the real menu and IPC.
  const lrc = path.join(profile, 'test.lrc');
  await app.evaluate(({ app, dialog }, lrc) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const remote = load('./dist/main/remote-audio.js').RemoteAudio.prototype;
    const engine = load('./dist/main/lyric-generation.js').LyricGeneration.prototype;
    const events = globalThis.sheetEvents = [];
    remote.downloadPlaylist = async (_win, ids) => {
      events.push(['download', ...ids]);
      return { total: 1, saved: 0, skipped: 1, failed: 0, stopped: false };
    };
    provider.lyrics = async id => ({ primary: '[00:00.00]Fixture ' + id, translated: '' });
    dialog.showSaveDialog = async (_win, options) => {
      events.push(['save', options.defaultPath]);
      return { filePath: lrc, canceled: false };
    };
    dialog.showOpenDialog = async (_win, { properties }) => {
      events.push(['picker', ...properties]);
      return { filePaths: [], canceled: true };
    };
    engine.status = () => ({ configured: true, libraryConfigured: false, state: 'idle' });
    engine.configure = async () => engine.status();
    engine.lookup = async () => undefined;
    engine.start = async (input, file) => {
      events.push(['align', input.id, input.primary, file === undefined]);
      if (input.id === '51') {
        engine.status = () => ({ configured: true, libraryConfigured: false, state: 'failed',
          error: 'audio', source: input.source, id: input.id });
      }
      return engine.status();
    };
  }, lrc);
  await action(51, 'audio');
  await page.locator('.sheet-batch').waitFor({ state: 'detached' });
  await action(53, 'lyrics');
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('已保存 LRC'));
  assert.equal(await readFile(lrc, 'utf8'), '[00:00.00]Fixture 53');
  await action(51, 'lyrics');
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('无法保存歌词'));
  assert.equal(await readFile(lrc, 'utf8'), '[00:00.00]Fixture 53');
  await action(53, 'generate');
  const events = await app.evaluate(async () => {
    for (let i = 0; i < 50 && globalThis.sheetEvents.length < 4; i++) await new Promise(done => setTimeout(done, 40));
    return globalThis.sheetEvents;
  });
  assert.deepEqual(events, [['download','51'], ['save','单曲 3 - 歌手 3.lrc'], ['save','单曲 1 - 歌手 1.lrc'],
    ['align','53','[00:00.00]Fixture 53',true]]);
  await action(51, 'generate');
  const chooseAudio = page.locator('#notice button');
  await chooseAudio.waitFor({ state: 'visible' });
  assert.equal(await chooseAudio.innerText(), '手动选择音频');
  assert.deepEqual(await app.evaluate(() => globalThis.sheetEvents.slice(4)), [
    ['align','51','[00:00.00]Fixture 51',true],
  ]);
  await chooseAudio.click();
  assert.deepEqual(await app.evaluate(() => globalThis.sheetEvents.slice(5)), [['picker','openFile']]);
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.lyrics = async id => ({ primary: '[00:00.00]Fixture ' + id, translated: '',
      yrc: '[0,900](0,450,0)Fixture (450,450,0)' + id });
  });
  await action(53, 'generate');
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('已有可用的逐字歌词'));
  assert.equal(await app.evaluate(() => globalThis.sheetEvents.length), 6);
  assert.deepEqual(await position(), paused);
  console.log('PASS single track download permission route, LRC export without overwrite, alignment targeting another song, playback unchanged.');
  assert.deepEqual(errors, []);
} finally {
  if (app) await app.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
