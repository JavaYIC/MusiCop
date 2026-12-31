import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-stage-'));
const errors = [];
let app;
async function launch() {
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--lang=zh-CN', '--mute-audio',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.name));
  page.on('console', e => {
    if (e.type() === 'error') {
      const reason = e.text().match(/net::ERR_[A-Z_]+|CORS|Content Security Policy|TypeError|RangeError|ReferenceError|SyntaxError/);
      errors.push(reason?.[0] ?? 'renderer error');
    }
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true' ||
    document.querySelector('.startup-error'), null, { timeout: 15000 });
  assert.equal(await page.locator('.startup-error').count(), 0);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(1280, 900);
  });
  await page.locator('#play-samples').click();
  await page.waitForFunction(() => document.getElementById('audio').currentTime > .06);
  await page.locator('#play-toggle').click();
  await page.locator('#show-now').click();
  await page.locator('#lyrics-scroll .active').waitFor();
  const regions = await page.evaluate(() => {
    const region = selector => getComputedStyle(document.querySelector(selector)).webkitAppRegion;
    return ['.titlebar', '#window-close', '#close-now', '#lyrics-scroll .active'].map(region);
  });
  assert.deepEqual(regions, ['drag', 'no-drag', 'no-drag', 'none'],
    'Clipped lyrics must not subtract native drag regions from the title bar');
  return page;
}

async function checkPanel(page) {
  const panel = page.locator('#player-settings-dialog');
  const click = sel => page.locator(sel).click();
  await click('#now-settings');
  await panel.waitFor();
  const size = await panel.evaluate(node => {
    const { right, top, width, height } = node.getBoundingClientRect();
    const button = document.getElementById('now-settings').getBoundingClientRect();
    return [innerWidth - right, top - button.bottom, width, height];
  });
  assert.deepEqual(size, [30, 8, 376, 500]);
  assert.deepEqual(await panel.locator('nav button').allTextContents(), ['外观', '封面', '背景', '歌词', '字体', '杂项', '实验', '关于']);
  const seen = new Set();
  const collect = async () => {
    for (const key of await panel.locator('[data-setting]').evaluateAll(items => items.map(n => n.dataset.setting))) seen.add(key);
  };
  const pick = async (id, value) => {
    const target = panel.locator('[data-setting="' + id + '"] ' + (value ? 'button[value="' + value + '"]' : 'input'));
    await target.click();
    if (value) assert.equal(await target.getAttribute('aria-pressed'), 'true', id);
    await collect();
  };
  const style = (s, key) => page.locator(s).evaluate((el, key) => getComputedStyle(el)[key], key);
  await collect();
  assert.equal(seen.size, 40);
  await pick('exclusive-modes', 'lyric-only');
  await pick('center-lyric');
  assert.equal(await style('.lyric-line.active', 'textAlign'), 'center');
  assert.ok(await page.locator('#stage-mini-info').isVisible());
  await pick('exclusive-modes', 'song-info-only');
  assert.ok(await page.locator('.stage-lyrics').isHidden());
  assert.ok(await page.locator('.now-titlebar #stage-fullscreen').isVisible());
  await pick('exclusive-modes', 'all');
  assert.ok(await page.locator('.lyric-actions #stage-fullscreen').isVisible());
  await pick('text-glow');
  await pick('text-shadow');
  assert.equal(await page.locator('#rnp-text-glow').isChecked(), false);
  await pick('text-glow');
  assert.equal(await page.locator('#rnp-text-shadow').isChecked(), false);
  await pick('color-scheme', 'dark');
  assert.equal(await page.locator('html').getAttribute('data-player-theme'), 'dark');
  await pick('color-scheme', 'auto');
  await pick('rectangle-cover');
  assert.equal(await style('#now-artwork', 'borderRadius'), '50%');
  await pick('horizontal-align', 'left');
  await pick('vertical-align', 'bottom');
  assert.equal(await style('.now-info', 'textAlign'), 'left');
  assert.equal(await style('.stage-song', 'alignSelf'), 'end');
  await pick('horizontal-align', 'center');
  await pick('vertical-align', 'middle');
  assert.equal(await style('.stage-song', 'alignSelf'), 'center');
  await pick('rectangle-cover');
  await pick('partial-bg');
  assert.equal(await style('#stage-backdrop', 'borderRadius'), '16px');
  const area = await page.locator('#stage-backdrop').boundingBox();
  assert.deepEqual([area.x, area.y, area.width], [30, 60, 1220]);
  await pick('partial-bg');
  await pick('lyric-rotate');
  await pick('lyric-rotate');
  await pick('custom-font');
  await page.locator('.rnp-font-preset').nth(4).getByRole('button', { name: '应用 微软雅黑' }).click();
  assert.match(await style('.lyric-line.active', 'fontFamily'), /Microsoft YaHei UI/);
  await page.locator('#rnp-font-family').fill('Arial');
  await page.locator('#rnp-font-family').press('Enter');
  assert.match(await style('#now-title', 'fontFamily'), /Arial/);
  await pick('background-type', 'gradient');
  assert.match(await style('.stage-color-field', 'backgroundImage'), /gradient/);
  await pick('background-type', 'solid');
  assert.equal(await style('.stage-color-field', 'backgroundImage'), 'none');
  await pick('background-type', 'none');
  assert.ok(await page.locator('#rnp-bg-dim-for-none-bg-mask').isVisible());
  await pick('background-type', 'blur');
  assert.equal(await style('.stage-color-field', 'filter').then(s => s.includes('90px')), true);
  await pick('background-type', 'fluid');
  assert.ok(await page.locator('#stage-fluid').isVisible());
  assert.equal(seen.size, 51);
  await page.locator('#rnp-fluid-max-framerate').press('Home');
  assert.equal(await page.locator('#rnp-fluid-max-framerate').inputValue(), '0');
  await page.evaluate(() => {
    const ctx = document.getElementById('stage-fluid').getContext('2d');
    const paint = ctx.clearRect.bind(ctx);
    window.draws = 0;
    window.paintTimes = [];
    ctx.clearRect = (...args) => { window.draws++; window.paintTimes.push(performance.now()); paint(...args); };
  });
  const count = () => page.evaluate(() => window.draws);
  const play = () => page.evaluate(() => document.querySelector('#audio').play());
  assert.equal(await count(), 0);
  await play();
  await page.waitForFunction(() => window.draws >= 6);
  const times = await page.evaluate(() => window.paintTimes.slice(0, 6));
  const elapsed = Math.round(times[5] - times[0]);
  assert.ok(elapsed >= 970, '5 fps cap, five frames took ' + elapsed + ' ms');
  await pick('static-fluid');
  const frozen = await count();
  await page.waitForTimeout(410);
  assert.equal(await count(), frozen);
  await pick('static-fluid');
  await page.evaluate(() => document.querySelector('#audio').pause());
  await page.waitForFunction(() => !document.documentElement.classList.contains('background-running'));
  const stopped = await count();
  await page.waitForTimeout(410);
  assert.equal(await count(), stopped);
  await click('.rnp-nav button[data-tab="about"]');
  await page.waitForFunction(() => document.querySelector('.rnp-nav [aria-current]')?.dataset.tab === 'about' &&
    document.getElementById('rnp-section-about').getBoundingClientRect().top <
      document.getElementById('player-settings-dialog').getBoundingClientRect().top + 50);
  await panel.getByRole('button', { name: '查看', exact: true }).click();
  assert.equal(await panel.locator('article').count(), 17);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('html').getAttribute('data-presentation'), 'now');
  console.log(`51 settings, 8 groups, conditional controls, alignment, font fallback, all backgrounds passed. Fluid: 5 draws in ${elapsed} ms at 5 fps, static and paused zero.`);
}

async function checkStageButtons(page) {
  const win = await app.browserWindow(page);
  for (const [w, h] of [[820, 560], [1040, 644], [1280, 900]]) {
    await win.evaluate((window, size) => window.setContentSize(...size), [w, h]);
    await page.waitForFunction(width => Math.abs(innerWidth - width) < 8, w);
    const result = await page.evaluate(() => {
      const ids = ['main-favorite', 'main-add-playlist', 'download-track', 'play-mode', 'previous-track',
        'play-toggle', 'next-track', 'desktop-lyrics-toggle', 'current-time', 'duration', 'mute', 'show-queue'];
      const boxes = ids.map(id => document.getElementById(id).getBoundingClientRect());
      const x = i => boxes[i].left + boxes[i].width / 2;
      const y = i => boxes[i].top + boxes[i].height / 2;
      const track = document.querySelector('#seek').getBoundingClientRect();
      const current = document.querySelector('#current-time'), duration = document.querySelector('#duration');
      const times = [current.textContent, duration.textContent];
      current.textContent = '10:12:34';
      duration.textContent = '-12:59:59';
      const longTime = current.getBoundingClientRect().left > boxes[7].right &&
        Math.abs(document.querySelector('#play-toggle').getBoundingClientRect().x - boxes[5].x) < 1;
      [current.textContent, duration.textContent] = times;
      const caption = ['close-now', 'now-mini', 'window-minimize', 'window-maximize', 'window-close', 'now-settings'];
      const top = caption.map(id => {
        const button = document.getElementById(id);
        const r = button.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        return { x, y, hit: document.elementFromPoint(x, y) === button && r.width >= 39 && r.height >= 39 };
      });
      const update = document.querySelector('#app-update');
      const hidden = update.hidden;
      update.hidden = false;
      const notice = update.getBoundingClientRect();
      const stable = caption.every((id, i) => document.elementFromPoint(top[i].x, top[i].y)?.id === id);
      update.hidden = hidden;
      return {
        captionOrder: caption.every((_, i) => i < 2 || i === 5 || Math.abs(top[i].x - top[i - 1].x - 52) < 1),
        captionAlignment: top.slice(0, 5).every(b => Math.abs(b.y - top[0].y) < 1) &&
          Math.abs(top[0].x + top[4].x - innerWidth) < 1 && Math.abs(top[4].x - top[5].x) < 1 &&
          Math.abs(top[5].y - top[4].y - 56) < 1,
        captionTargets: top.every(b => b.hit),
        update: stable && notice.left > top[0].x + 20 && notice.right < top[1].x - 20,
        longTime,
        separated: boxes.every((b, i) => b.width > 0 && b.left >= 0 && b.right <= innerWidth &&
          (i === 0 || b.left >= boxes[i - 1].right - .5)),
        centered: Math.abs(x(5) - innerWidth / 2) <= 5 && Math.abs(x(0) + x(11) - innerWidth) < 1,
        aligned: boxes.every((_, i) => Math.abs(y(i) - y(5)) <= 1),
        spacing: [x(1) - x(0), x(2) - x(1), x(11) - x(10)].every(d => Math.abs(d - 42) < 1),
        seek: Math.abs(track.bottom - innerHeight) <= 1 && track.width >= innerWidth - 1 && track.top > boxes[5].bottom,
        hits: ids.every((id, i) => document.elementFromPoint(x(i), y(i))?.id === id),
        plain: getComputedStyle(document.querySelector('#play-toggle')).backgroundColor === 'rgba(0, 0, 0, 0)',
      };
    });
    for (const [key, passed] of Object.entries(result)) assert.ok(passed, key + ' at ' + w);
  }
  await win.dispose();
  console.log('Player caption and transport alignment, update notice, long times and hit targets passed at three sizes.');
}

async function lyricAction(page, name) {
  await page.locator('#lyrics-scroll .lyric-line.active').click({ button: 'right' });
  const item = page.locator('#stage-menu').getByRole('menuitem', { name, exact: true });
  assert.ok(await item.evaluate(node => getComputedStyle(node, '::before').webkitMaskImage !== 'none'));
  await item.click();
  assert.ok(await page.locator('#stage-menu').isHidden());
}

async function checkControls(page) {
  const click = sel => page.locator(sel).click();
  const panel = page.locator('#player-settings-dialog');
  const root = page.locator('html');
  const cap = () => page.locator('#duration').textContent();
  const waitMode = (name, value) => page.waitForFunction(([name, value]) =>
    document.documentElement.dataset[name] === value, [name, value]);
  const gear = async () => { await click('#now-settings'); await panel.waitFor(); };
  const escape = () => page.keyboard.press('Escape');
  assert.doesNotMatch(await cap(), /^-/);
  await click('#duration');
  assert.match(await cap(), /^-/);
  await page.keyboard.press('Enter');
  assert.doesNotMatch(await cap(), /^-/);
  const nativeBounds = () => app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const content = win.getContentBounds();
    const display = screen.getDisplayMatching(content).bounds;
    return { content, display, reported: win.isFullScreen() };
  });
  const before = await nativeBounds();
  await click('#stage-fullscreen');
  await waitMode('stageFullscreen', 'true');
  const full = await nativeBounds();
  if (process.platform === 'win32') {
    // Check native content edges including the taskbar instead of relying on
    // the thick-frame-specific Electron flag.
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(full.content[key] - full.display[key]) <= 2, JSON.stringify(full));
    }
  } else assert.ok(full.reported);
  await gear();
  assert.equal((await panel.boundingBox()).y, 70);
  await escape();
  await escape();
  await waitMode('stageFullscreen', 'false');
  if (process.platform === 'win32') assert.deepEqual((await nativeBounds()).content, before.content);
  assert.equal(await root.getAttribute('data-presentation'), 'now');
  await gear();
  assert.ok(await page.locator('#rnp-bottom-progressbar').isChecked());
  await click('#rnp-bottom-progressbar');
  assert.equal(await root.evaluate(el => el.classList.contains('pin-progress')), false);
  await click('#rnp-bottom-progressbar');
  await click('#rnp-hide-entire-bottombar-when-idle');
  await escape();
  const seek = await page.locator('#seek').boundingBox();
  assert.equal(Math.round(seek.y + seek.height), await page.evaluate(() => innerHeight));
  assert.ok(seek.y > (await page.locator('.transport').boundingBox()).y);
  // A native mouse move after leaving fullscreen can dismiss the preview between Playwright calls.
  // Inspect its visible text during the actual pointer event, after the seek handler has run.
  const preview = page.locator('#stage-seek-preview');
  const hover = async () => {
    await page.locator('#seek').evaluate(el => {
      const tip = document.getElementById('stage-seek-preview');
      window.hoveredPreview = null;
      el.addEventListener('pointermove', () => {
        window.hoveredPreview = tip.checkVisibility() ? tip.textContent : '';
      }, { once: true });
    });
    await page.mouse.move(seek.x + seek.width * .35, seek.y + 8);
    return page.evaluate(() => window.hoveredPreview);
  };
  assert.match(await hover(), /^\d+:\d\d\s+·\s+\S/);
  await page.mouse.move(20, 250);
  await preview.waitFor({ state: 'hidden' });
  await gear();
  await click('#rnp-enable-progressbar-preview');
  await escape();
  assert.equal(await hover(), '');
  assert.ok(await preview.isHidden());
  await click('#play-toggle');
  await page.mouse.move(20, 250);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.player')).opacity === '0');
  await page.mouse.move(150, 230);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.player')).opacity === '1');
  await gear();
  await click('#rnp-always-show-bottombar');
  await escape();
  await page.mouse.move(14, 290);
  await page.waitForFunction(() => document.documentElement.classList.contains('stage-idle'));
  assert.equal(await page.locator('.player').evaluate(el => getComputedStyle(el).opacity), '1');
  await click('#play-toggle');
  await gear();
  await click('#rnp-presentation-mode');
  await escape();
  await waitMode('presenting', 'true');
  await escape();
  await waitMode('presenting', 'false');
  assert.equal(await page.locator('#lyric-copy-mode:visible, #word-timing-indicator:visible').count(), 0);
  await lyricAction(page, '进入复制模式');
  await click('#lyric-select-all');
  assert.ok(await page.evaluate(() => !!getSelection()?.toString().trim()));
  await escape();
  assert.ok(await page.locator('#lyric-select-all').isHidden());
  await lyricAction(page, '进入复制模式');
  await lyricAction(page, '退出复制模式');
  assert.equal(await page.locator('#lyrics-scroll.copy-mode').count(), 0);
  await gear();
  await click('#rnp-presentation-mode');
  await escape();
  await click('#close-now');
  await waitMode('presenting', 'false');
  await click('#show-now');
  console.log('Native full screen, Escape, total/remaining time, hover preview, idle controls, presentation reset and copy mode passed.');
}

// Only this isolated process supplies synthetic song metadata. The playback
// stream is MusiCop's own sample. Never write to the system clipboard.
async function checkSongActions(page) {
  const click = sel => page.locator(sel).click();
  const key = '990000000001';
  const cover = 'https://p1.music.126.net/testfixture/123.jpg';
  // Exercise the compiled desktop provider without a real SDK session.
  const guest = await app.evaluate(async ({ app }) => {
    const req = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider } = req('./dist/main/netease.js');
    const comment = { user: { nickname: 'A', id: 1 }, content: '听见了', likedCount: 3 };
    const calls = [];
    const client = { async comment_music(params) {
      calls.push(Object.keys(params).sort());
      return { status: 200, body: { code: 200, hotComments: [comment], comments: [comment] } };
    } };
    const provider = new NeteaseProvider(app.getPath('userData') + '/unused.bin', () => client);
    const rejected = await provider.songComments('3/../4').then(() => false, () => true);
    return { calls, rejected, rows: await provider.songComments('123') };
  });
  assert.deepEqual(guest, { calls: [['id', 'limit', 'offset', 'randomCNIP']], rejected: true,
    rows: [{ author: 'A', body: '听见了', likes: 3 }] });
  await click('#close-now');
  await page.route(cover + '*', route => route.fulfill({
    path: path.join(project, 'dist/renderer/demo-morning.webp'), contentType: 'image/webp',
    headers: { 'access-control-allow-origin': '*' },
  }));
  const state = await app.evaluateHandle(({ app, ipcMain }, { key, cover }) => {
    const req = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider } = req('./dist/main/netease.js');
    const data = { comments: 0 };
    const fixture = {
      id: key, source: 'netease', title: 'Stage fixture', artist: 'Band', alias: '测试别名',
      album: 'Live', durationMs: 24000, cover,
    };
    NeteaseProvider.prototype.search = async () => [fixture];
    NeteaseProvider.prototype.song = async () => fixture;
    NeteaseProvider.prototype.lyrics = async () => ({
      primary: '[00:00]长音\n[00:04]第二句\n[00:08]第三句\n[00:12]第四句',
      yrc: '[0,4000](0,500,0)长(500,3400,0)音',
      translated: '[00:00]Long note', pronunciation: '[00:00]chang yin',
      credits: [{ role: '作词', name: '测试作者' }],
    });
    NeteaseProvider.prototype.songComments = async id => {
      if (id !== key) throw new Error('Unexpected comments request');
      data.comments++;
      return [{ author: '听众', body: '<b>演示文本</b>', likes: 5 }];
    };
    ipcMain.removeHandler('music:stream');
    ipcMain.handle('music:stream', (_event, source, id) => {
      if (source !== 'netease' || id !== key) return { ok: false, message: 'Unexpected fixture' };
      return { ok: true, value: { ok: true, url: 'app://player/demo/morning.wav' } };
    });
    return data;
  }, { key, cover });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
    document.execCommand = () => { throw new Error('Unexpected clipboard fallback'); };
  });
  await page.locator('#search-input').fill('Stage fixture');
  await page.locator('#search-input').press('Enter');
  await click('[data-song-id="' + key + '"] .track-select');
  await page.waitForFunction(() => !document.querySelector('#audio').paused && document.querySelector('#audio').currentTime > .1);
  await click('#play-toggle');
  await click('#show-now');
  await page.waitForFunction(() => document.querySelector('#now-cover').naturalWidth > 0);
  assert.ok(await page.locator('#download-track').isVisible());
  assert.ok(await page.locator('#download-track').isDisabled());
  assert.equal(await page.locator('#download-track').getAttribute('title'), '当前音源暂不可下载');
  assert.equal(await page.locator('#now-alias').textContent(), '测试别名');
  const caption = await page.locator('.now-info').evaluate(info => {
    const art = document.querySelector('#now-artwork').getBoundingClientRect();
    const lines = [...info.children].filter(line => line.getClientRects().length);
    return {
      lines: lines.map(line => line.id),
      centered: lines.every(line => {
        const box = line.getBoundingClientRect();
        return getComputedStyle(line).textAlign === 'center' &&
          Math.abs(box.x + box.width / 2 - art.x - art.width / 2) < 1;
      }),
      square: art.width === art.height && art.width < innerWidth * .15,
    };
  });
  assert.deepEqual(caption, { lines: ['now-title', 'now-alias', 'now-artist'], centered: true, square: true });
  assert.equal(await state.evaluate(obj => obj.comments), 0);
  await click('#now-comments');
  await page.locator('#stage-comments li').waitFor();
  assert.equal(await page.locator('#stage-comments li p').textContent(), '<b>演示文本</b>');
  assert.equal(await page.locator('#stage-comments li b').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await state.evaluate(obj => obj.comments), 1);
  await click('#now-settings');
  await click('#rnp-hide-comments');
  await click('#rnp-hide-song-alias-name');
  await page.locator('#rnp-album-size').press('End');
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#now-comments').isHidden());
  assert.ok(await page.locator('#now-alias').isHidden());
  assert.ok(await page.locator('#now-album').isVisible());
  assert.equal(await page.locator('#now-album').innerText(), 'Live');
  assert.equal(await page.locator('#now-cover').getAttribute('src'), cover + '?param=800y800');
  await click('#now-settings');
  await click('#rnp-hide-song-alias-name');
  await page.keyboard.press('Escape');
  const copy = async (sel, name, expected) => {
    await page.locator(sel).first().click({ button: 'right' });
    const item = page.locator('#stage-menu').getByRole('menuitem', { name, exact: true });
    assert.ok(await item.evaluate(node => getComputedStyle(node, '::before').webkitMaskImage !== 'none'));
    await item.click();
    assert.equal(await page.evaluate(() => window.copied), expected);
  };
  await copy('#now-title', '复制歌曲名', 'Stage fixture');
  await copy('#now-alias', '复制歌曲别名', '测试别名');
  await copy('#now-artwork', '复制图片地址', cover);
  await copy('.lyric-line', '复制该句歌词', '长音\nchang yin\nLong note');
  await click('#lyric-translation-toggle');
  await copy('.lyric-line', '复制该句歌词', '长音\nchang yin');
  await copy('.lyric-line', '复制翻译', 'Long note');
  await copy('.lyric-line', '复制罗马音', 'chang yin');
  await page.locator('#seek').evaluate(el => { el.value = '2.2'; el.dispatchEvent(new Event('input')); });
  await page.locator('.timed-active .long-note.singing').first().waitFor();
  await lyricAction(page, '关闭逐字高亮');
  assert.equal(await page.locator('#lyrics-scroll .timed-active').count(), 0);
  await lyricAction(page, '开启逐字高亮');
  await page.locator('.timed-active .long-note.singing').first().waitFor();
  assert.equal(await page.locator('#lyric-copy-mode:visible, #word-timing-indicator:visible').count(), 0);
  await click('#now-settings');
  await click('[data-setting="lyric-offset"] .rnp-offset button:last-child');
  await click('[data-setting="lyric-contributors-display"] [value="show"]');
  await page.keyboard.press('Escape');
  assert.match(await page.locator('.lyric-credits').textContent(), /测试作者/);
  await page.locator('.lyric-line').nth(1).click();
  await page.waitForFunction(() => Math.abs(document.querySelector('#audio').currentTime - 3.9) < .01);
  assert.ok(await page.locator('.lyric-line').nth(1).evaluate(el => el.classList.contains('active')));
  console.log('Local fixture: alias, safe cover menu, icons, clipboard mock, on-demand comments, long note, offsets, credits and three lyric layers passed.');
}

try {
  const page = await launch();
  await checkStageButtons(page);
  await checkPanel(page);
  await checkControls(page);
  assert.deepEqual(errors, []);
  await app.close();
  app = undefined;
  const after = await launch();
  await after.locator('#now-settings').click();
  assert.equal(await after.locator('#rnp-custom-font').isChecked(), true);
  assert.equal(await after.locator('#rnp-fluid-max-framerate').inputValue(), '0');
  assert.equal(await after.locator('#rnp-presentation-mode').isChecked(), false);
  assert.deepEqual(errors, []);
  console.log('Fresh Electron process restored preferences with no renderer errors.');
  await after.keyboard.press('Escape');
  // Keep the synthetic cover fixture within the process where it is routed locally.
  await checkSongActions(after);
  assert.deepEqual(errors, []);
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-stage-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
