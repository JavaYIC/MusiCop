import { clickControl, exposePlaylistAction } from './playlist-actions.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(value => value.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-home-'));
let app;
try {
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);

  // All fixture state is confined to this process. Keep the real preload,
  // IPC validation, renderer, playback queue and local audio decoder in use.
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const planner = load('./dist/shared/playback-planner.js').PlaybackPlanner.prototype;
    const { demoAudioPath } = load('./dist/shared/demo.js');
    planner.play = async () => ({ ok: true, url: 'app://player/' + demoAudioPath('morning') });
    planner.prepareNext = () => {};
    const song = (id, title) => ({
      source: 'netease', id: String(id), title, artist: 'Artist', album: 'Album',
      durationMs: 24000, cover: './demo-shore.webp',
    });
    const songs = (offset, tag, length) => Array.from({ length }, (_, i) => song(offset + i, tag + ' ' + (i + 1)));
    const data = { mode: 'guest', privateCalls: 0, playlistCalls: 0, previews: [] };
    provider.fixture = data;
    provider.account = async () => data.mode === 'signedIn' ? { id: '711', name: 'Account fixture' } : null;
    provider.logout = async () => { data.mode = 'guest'; };
    provider.searchHint = async () => ({ display: 'Search', query: 'Search' });
    provider.search = async query => [song(70001, query)];
    provider.lyrics = async () => ({ primary: '[00:00.00]Fixture', translated: '' });
    provider.homeDaily = async () => {
      data.privateCalls++;
      return songs(51000, 'Private daily', 8);
    };
    provider.homeFM = async () => {
      data.privateCalls++;
      return songs(52000, 'Private radio', 4);
    };
    provider.homeNewSongs = async () => data.mode === 'offline' ? [] : songs(53000, 'News', 12);
    provider.homePlaylists = async () => {
      // The initial renderer can still be issuing its first three reads
      // while reload() starts. Count requests for the new shelf only.
      data.releasePreview?.();
      data.releasePreview = undefined;
      data.previews.length = 0;
      if (data.mode === 'offline') throw new Error('Offline fixture');
      const plays = [8462, 3684915, 127865320, 0, -1, undefined, 10000, 1000000000, 100000000];
      return Array.from({ length: 24 }, (_, i) => ({
        source: 'netease', id: String(61000 + i), name: 'List ' + (i + 1) + ' 长歌单名称'.repeat(12),
        cover: i % 2 ? './demo-shore.webp' : './demo-morning.webp', creator: 'Creator', trackCount: 8,
        ...(plays[i] === undefined ? {} : { playCount: plays[i] }),
      }));
    };
    provider.playlists = async () => [{ source: 'netease', id: '913', name: 'Catalog fixture', trackCount: 3 }];
    provider.playlistTracks = async (id, mode) => {
      if (mode === 'preview') {
        data.previews.push(id);
        if (id === '61001' && !data.released) await new Promise(resolve => { data.releasePreview = resolve; });
      } else data.playlistCalls++;
      const length = id === '913' ? 3 : mode === 'preview' ? 5 : 8;
      return songs(54000 + Number(id) * 10, 'List track ' + id, length)
        .map((track, i) => ({
          ...track, artist: 'Artist ' + id + ' / ' + (i + 1),
          cover: id === '913' ? undefined : i === 0 && id === '61000' ? './demo-lantern.webp' : track.cover,
        }));
    };
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const click = selector => clickControl(page, selector);
  const title = '.coast-hero h1';
  const station = '.coast-fm-label';
  const cards = '#coast-home .coast-card:visible';
  async function checkCounts(expected) {
    const readings = await page.locator(cards).evaluateAll(elements => elements.map(card => {
      const badge = card.querySelector('.coast-count');
      if (!badge || !badge.getClientRects().length) return null;
      const box = badge.getBoundingClientRect();
      const art = card.querySelector('.coast-art').getBoundingClientRect();
      const play = card.querySelector('.coast-start').getBoundingClientRect();
      const icon = badge.querySelector('.coast-icon.headphones');
      return {
        text: badge.textContent.trim(), label: badge.getAttribute('aria-label'),
        white: getComputedStyle(badge).color === 'rgb(255, 255, 255)',
        headphones: Boolean(icon?.clientWidth && getComputedStyle(icon).maskImage !== 'none'),
        inside: box.width > 0 && box.height > 0 && box.left >= art.left - 1 && box.right <= art.right + 1 &&
          box.top >= art.top - 1 && box.bottom <= art.top + art.height / 2 && box.bottom <= play.top,
      };
    }));
    assert.ok(readings.length >= 3);
    assert.deepEqual(readings.map(item => item?.text ?? null), expected.slice(0, readings.length));
    for (const item of readings.filter(Boolean)) {
      assert.ok(item.inside && item.headphones && item.white, JSON.stringify(item));
    }
    return readings;
  }
  const heading = (selector, text) => page.locator(selector).filter({ hasText: text }).first().waitFor();
  const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  const fixture = mode => app.evaluate(({ app }, mode) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const data = load('./dist/main/netease.js').NeteaseProvider.prototype.fixture;
    if (mode) data.mode = mode;
    return data.privateCalls;
  }, mode);
  async function reload(mode) {
    await fixture(mode);
    await page.reload();
    await ready();
  }
  async function playing(prefix) {
    await page.waitForFunction(prefix => {
      const audio = document.querySelector('#audio');
      return document.querySelector('#player-title').textContent.startsWith(prefix) &&
        !audio.paused && audio.currentTime > .05;
    }, prefix);
  }
  await ready();
  await reload('guest');
  await heading(title, '新歌推荐');
  await heading(station, '推荐电台');
  await page.locator(cards).first().waitFor();
  assert.ok(await page.locator('.coast-hero').evaluate(async element => {
    const source = getComputedStyle(element).backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
    if (!source) return false;
    const image = new Image();
    image.src = source;
    await image.decode();
    return image.naturalWidth > 0 && image.naturalHeight > 0;
  }), 'Bundled coast illustration decodes under the desktop content policy');
  assert.equal(await fixture(), 0, 'Do not request the personal daily list or FM for a guest');

  const cdp = await page.context().newCDPSession(page);
  for (const [width, height] of [[820, 560], [1039, 643], [1440, 900], [1290, 800]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await page.evaluate(() => {
      const root = document.querySelector('#coast-home');
      const library = document.querySelector('.library').getBoundingClientRect();
      const boxes = [...root.querySelectorAll('.coast-card')].map(el => el.getBoundingClientRect()).filter(box => box.width);
      const controls = ['#coast-play', '#coast-list', '#coast-fm-play', '#coast-fm-next'];
      const visible = controls.every(selector => {
        const box = root.querySelector(selector).getBoundingClientRect();
        return box.width > 0 && box.left >= library.left - 1 && box.right <= library.right + 1 &&
          box.top >= library.top - 1 && box.bottom <= library.bottom + 1;
      });
      return {
        width: innerWidth, visible, overflow: root.scrollWidth - root.clientWidth, count: boxes.length,
        rows: new Set(boxes.map(box => box.top)).size,
        columns: new Set(boxes.map(box => box.left)).size,
        inside: boxes.every(box => box.left >= library.left - 1 && box.right <= library.right + 1),
      };
    });
    assert.ok(layout.visible && layout.inside && layout.overflow <= 1 && layout.count > 0, JSON.stringify(layout));
    assert.equal(layout.rows, 2, JSON.stringify(layout));
    assert.equal(layout.count, 2 * layout.columns);
    if (width === 1290) assert.equal(layout.count, 12);
    const counts = await checkCounts(['8462', '368.4万', '1.2亿', null, null, null, '1万', '10亿', '1亿', null, null, null]);
    assert.match(counts[1].label, /3,684,915/);
  }
  const first = page.locator(cards).first();
  const preview = page.locator('.playlist-preview[role="tooltip"]');
  const previewCalls = () => app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return load('./dist/main/netease.js').NeteaseProvider.prototype.fixture.previews;
  });
  const expectedIds = Array.from({ length: 12 }, (_, i) => String(61000 + i));
  assert.deepEqual((await previewCalls()).sort(), expectedIds, 'Both rows start loading before hover');
  const anchorStyles = anchor => anchor.evaluate(el => {
    const nodes = [el, ...el.querySelectorAll('.coast-open, b, small, img, .track-title, .nav-icon')];
    return nodes.map(node => {
      const { backgroundColor, border, boxShadow, color, filter, transform } = getComputedStyle(node);
      return { backgroundColor, border, boxShadow, color, filter, transform };
    });
  });
  async function hoverPlaylist(anchor) {
    const before = await anchorStyles(anchor);
    await anchor.hover();
    await preview.waitFor({ timeout: 3000 });
    assert.equal(await page.locator('.hover-highlight').count(), 0, 'No pointer-following decoration');
    assert.deepEqual(await anchorStyles(anchor), before, 'Opening a preview should not restyle the playlist');
  }
  const leadColors = () => preview.locator('.preview-track').first().evaluate(row => ({
    background: getComputedStyle(row).backgroundImage,
    rank: getComputedStyle(row.querySelector('.preview-index')).color,
  }));
  async function checkTracks(id, count = 5) {
    const rows = preview.locator('.preview-tracks .preview-track');
    await rows.nth(count - 1).locator('.preview-title').filter({ hasText: `List track ${id} ${count}` }).waitFor();
    assert.equal(await preview.locator('.preview-caption, .preview-name, .preview-count, .preview-mark').count(), 0);
    const album = rows.first().locator('.preview-album');
    assert.equal(await preview.locator('.preview-album').count(), 1);
    assert.equal(await preview.locator('img').count(), id === '913' ? 0 : 1);
    if (id === '913') {
      assert.notEqual(await album.evaluate(el => getComputedStyle(el, '::before').maskImage), 'none');
      const before = await leadColors();
      await preview.evaluate(el => el.style.setProperty('--appearance-accent', '#00ab74'));
      const after = await leadColors();
      assert.notEqual(before.background, after.background, 'Missing artwork follows the app theme');
      assert.notEqual(before.rank, after.rank);
      await preview.evaluate(el => el.style.removeProperty('--appearance-accent'));
    } else {
      const image = album.locator('img');
      assert.equal(await image.getAttribute('src'), id === '61000' ? './demo-lantern.webp' : './demo-shore.webp');
      await image.evaluate(el => el.decode());
      await page.waitForFunction(() => document.querySelector('.preview-tracks')?.style.getPropertyValue('--album-color'));
    }
    assert.deepEqual(await rows.locator('.preview-index').allTextContents(),
      Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, '0')));
    assert.deepEqual(await rows.locator('.preview-title').allTextContents(),
      Array.from({ length: count }, (_, i) => `List track ${id} ${i + 1}`));
    assert.deepEqual(await rows.locator('.preview-artist').allTextContents(),
      Array.from({ length: count }, (_, i) => `Artist ${id} / ${i + 1}`));
    const [lead, ...others] = await rows.evaluateAll(items => items.map(row => {
      const title = getComputedStyle(row.querySelector('.preview-title'));
      return {
        size: parseFloat(title.fontSize), weight: Number(title.fontWeight), color: title.color,
        indexColor: getComputedStyle(row.querySelector('.preview-index')).color,
      };
    }));
    for (const row of others) {
      assert.ok(lead.size > row.size && lead.weight > row.weight, 'Only the first title should be larger and bolder');
      assert.notEqual(lead.indexColor, row.indexColor, 'The first track number should stand out');
      assert.deepEqual(row, others[0], 'The remaining tracks should share one style');
    }
    assert.ok(await preview.evaluate(el => {
      const box = el.getBoundingClientRect();
      const tracks = [...el.querySelectorAll('.preview-track')];
      return tracks.every((row, i) => {
        const rect = selector => row.querySelector(selector).getBoundingClientRect();
        const index = rect('.preview-index');
        const title = rect('.preview-title');
        const artist = rect('.preview-artist');
        if (i === 0) {
          const art = rect('.preview-album');
          const rank = getComputedStyle(row.querySelector('.preview-index'));
          if (art.width !== 48 || art.height !== 48 || art.right > title.left || title.right > index.left ||
              rank.fontStyle !== 'italic' || rank.fontSize !== '30px' ||
              !getComputedStyle(row).backgroundImage.includes('linear-gradient')) return false;
        } else if (index.right > title.left || (i > 1 && !parseFloat(getComputedStyle(row).borderTopWidth))) return false;
        return title.bottom <= artist.top &&
          Math.abs(title.left - artist.left) < 1 && [index, title, artist].every(r =>
            r.width > 0 && r.height > 0 && r.left >= box.left && r.right <= box.right &&
            r.top >= box.top && r.bottom <= box.bottom);
      });
    }), 'Only the first row has album art and a right-aligned rank. Keep both lines inside each row');
  }
  async function checkPreview(card, id) {
    await checkTracks(id);
    const box = await preview.evaluate(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom, width: innerWidth, height: innerHeight, pointer: getComputedStyle(el).pointerEvents };
    });
    assert.equal(box.pointer, 'none');
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= box.width && box.bottom <= box.height, JSON.stringify(box));
    const anchor = await card.boundingBox();
    assert.ok(box.left >= anchor.x + anchor.width || box.right <= anchor.x, 'Place the preview beside the card');
  }
  await page.mouse.move(1, 1);
  await first.dispatchEvent('pointerenter', { pointerType: 'touch' });
  await page.waitForTimeout(220);
  assert.equal(await preview.count(), 0, 'Touch cannot start a hover');
  await first.evaluate(card => {
    card.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    card.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
  });
  await page.waitForTimeout(220);
  assert.equal(await preview.count(), 0, 'Passing over a card must cancel the pending preview');
  await first.evaluate(card => {
    card.addEventListener('pointerenter', () => {
      performance.mark('coast-enter');
      const observer = new MutationObserver(() => {
        if (document.querySelectorAll('#playlist-preview .preview-track').length !== 5) return;
        performance.mark('coast-tracks-ready');
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, { once: true });
  });
  const playButton = first.locator('.coast-start');
  assert.equal(await playButton.evaluate(el => getComputedStyle(el).opacity), '0');
  await hoverPlaylist(first);
  assert.equal(await playButton.evaluate(el => getComputedStyle(el).opacity), '1');
  const delay = await page.evaluate(() => performance.measure('coast-preview', 'coast-enter', 'coast-tracks-ready').duration);
  assert.ok(delay < 150, 'Warm preview delayed ' + delay + 'ms');
  console.log('Warm preview rendered five tracks in ' + Math.round(delay) + ' ms');
  await checkPreview(first, '61000');
  const firstColors = await leadColors();
  assert.match(await first.locator('.coast-count').getAttribute('aria-label'), /8,462 次播放/);
  assert.doesNotMatch(await preview.innerText(), /次播放|8 首|Creator|长歌单名称/);
  // Hold the second response until the pointer has already landed on the last card.
  const second = page.locator(cards).nth(1);
  await second.hover();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await preview.count(), 0, 'Never flash an empty loading panel on a cold hover');
  const last = page.locator(cards).last();
  await last.hover();
  await checkPreview(last, '61011');
  const lastColors = await leadColors();
  assert.notEqual(firstColors.background, lastColors.background, 'Different lead covers should tint the gradient');
  assert.notEqual(firstColors.rank, lastColors.rank, 'The rank should follow the lead cover');
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const fixture = load('./dist/main/netease.js').NeteaseProvider.prototype.fixture;
    fixture.released = true;
    fixture.releasePreview();
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkPreview(last, '61011');
  assert.deepEqual(await leadColors(), lastColors, 'A late response must not recolor another preview');
  await page.locator('.library').evaluate(el => { el.scrollTop += el.scrollTop > 0 ? -20 : 20; });
  await preview.waitFor({ state: 'hidden' });
  await page.mouse.move(1, 1);
  await page.locator('#coast-rotate').focus();
  await page.keyboard.press('Tab');
  await checkPreview(first, '61000');
  await page.keyboard.press('Tab');
  assert.equal(await first.locator('.coast-start:focus').getAttribute('aria-describedby'), 'playlist-preview');
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'hidden' });
  assert.ok(await first.locator('.coast-start').evaluate(el => el === document.activeElement));
  assert.equal(await first.locator('[aria-describedby]').count(), 0);
  const requests = await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { playlistCalls, previews } = load('./dist/main/netease.js').NeteaseProvider.prototype.fixture;
    return { playlistCalls, previews };
  });
  assert.equal(requests.playlistCalls, 0, 'Hover never requests the full playlist');
  assert.deepEqual(requests.previews.sort(), expectedIds, 'One request per visible playlist, including a pending hover');
  assert.ok(await page.locator('#audio').evaluate(audio => audio.paused));
  console.log('Two rows, first five tracks, late responses, prefetch, edge placement, scroll and keyboard preview passed.');

  const before = await first.innerText();
  await click('#coast-rotate');
  await page.waitForFunction(before => document.querySelector('.coast-card').innerText !== before, before);
  await checkCounts(Array(12).fill(null));
  const name = (await first.innerText()).match(/List \d+/)?.[0];
  assert.ok(name);
  await first.hover();
  await checkPreview(first, '61012');
  await first.locator('.coast-open').click();
  await heading('#playlist-title', name);
  await preview.waitFor({ state: 'hidden' });
  await heading('#playlist-tracks .track-title', 'List track');
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 8, 'Details must not reuse a partial preview');
  await exposePlaylistAction(page, '#playlist-back');
  await heading('#playlist-back', '返回首页');
  await click('#playlist-back');
  await heading(title, '新歌推荐');
  await second.hover();
  await checkPreview(second, '61013');
  await second.locator('.coast-start').click();
  await playing('List track 61013 1');
  await preview.waitFor({ state: 'hidden' });
  await click('#play-toggle');
  await click('#show-queue');
  assert.equal(await page.locator('#queue-results .track-row').count(), 8, 'Starting a previewed list must queue every track');
  await click('#close-queue');
  await click('#coast-play');
  await playing('News');
  await click('#play-toggle');
  await click('#show-queue');
  assert.equal(await page.locator('#queue-results .track-row').count(), 12);
  await click('#close-queue');
  await click('#coast-list');
  await page.locator('#coast-tracks').waitFor();
  await page.locator('#coast-track-rows .track-select').nth(1).click();
  await playing('News 2');
  await click('#play-toggle');
  await click('#coast-list');
  await page.locator('#coast-tracks').waitFor({ state: 'hidden' });
  console.log('Guest layout, playlist rotation, details, playback and queue passed.');

  const input = page.locator('#search-input');
  await input.fill('Search fixture');
  await input.press('Enter');
  await heading('#search-results .track-title', 'Search fixture');
  assert.ok(await page.locator('#coast-home').isHidden());
  await click('#nav-back');
  await heading(title, '新歌推荐');
  await reload('signedIn');
  await heading(title, '每日推荐');
  await heading(station, '私人 FM');
  await click('#coast-play');
  await playing('Private daily');
  await click('#play-toggle');
  await click('#coast-fm-swap');
  assert.ok(await page.locator('#audio').evaluate(audio => audio.paused));
  await click('#coast-fm-play');
  await playing('Private radio');
  const previous = await page.locator('#player-title').innerText();
  await click('#coast-fm-next');
  await page.waitForFunction(previous => document.querySelector('#player-title').innerText !== previous, previous);
  await playing('Private radio');
  await click('#play-toggle');
  await click('#account-button');
  await click('#sign-out');
  await heading(title, '新歌推荐');
  await heading(station, '推荐电台');
  assert.doesNotMatch(await page.locator('#coast-home').innerText(), /Private daily|Private radio/);
  assert.doesNotMatch(await page.locator('#player-title').innerText(), /Private radio/);
  console.log('Search navigation, daily picks, FM swap/next and sign-out passed.');

  await reload('offline');
  await heading(title, '离线样曲');
  await heading(station, '离线电台');
  await click('#coast-play');
  await playing('晨间来信');
  await click('#play-toggle');
  await click('#app-settings');
  await page.locator('#appearance-settings-dialog').getByText('English', { exact: true }).click();
  await page.keyboard.press('Escape');
  await page.locator('html[lang="en"]').waitFor();
  await heading(title, 'Offline samples');
  await heading(station, 'Offline radio');
  await reload('guest');
  await first.waitFor();
  await checkCounts(['8.4K', '3.6M', '127.8M', null, null, null, '10K', '1B', '100M', null, null, null]);
  await click('#coast-rotate');
  await first.filter({ hasText: 'List 13 ' }).waitFor();
  await checkCounts(Array(12).fill(null));
  await click('#nav-playlists');
  const entry = page.locator('.playlist-select').filter({ hasText: 'Catalog fixture' });
  await hoverPlaylist(entry);
  await checkTracks('913', 3);
  assert.doesNotMatch(await preview.innerText(), /Catalog fixture|3 tracks/);
  await entry.click();
  await preview.waitFor({ state: 'hidden' });
  await heading('#playlist-tracks .track-title', 'List track');
  await click('#playlist-pin');
  await hoverPlaylist(page.locator('#sidebar-pinned-playlists button').first());
  await checkTracks('913', 3);
  assert.doesNotMatch(await preview.innerText(), /Catalog fixture/);
  await click('#new-playlist');
  await page.locator('#new-list-name').fill('Empty local list');
  await page.locator('#new-list-name').press('Enter');
  const local = page.locator('#sidebar-local-playlists button').first();
  await hoverPlaylist(local);
  assert.equal(await preview.locator('.preview-message').innerText(), 'This playlist has no tracks yet.');
  assert.equal(await preview.locator('.preview-track').count(), 0);
  await page.mouse.down();
  await preview.waitFor({ state: 'hidden' });
  await page.mouse.up();
  await click('#new-playlist');
  await page.locator('#new-list-name').fill('Another list');
  await page.locator('#new-list-name').press('Enter');
  const localButtons = page.locator('#sidebar-local-playlists button');
  await localButtons.nth(1).waitFor();
  const order = await localButtons.allTextContents();
  await localButtons.nth(1).hover();
  await preview.waitFor();
  await localButtons.nth(1).dragTo(local, { targetPosition: { x: 12, y: 5 } });
  assert.deepEqual(await localButtons.allTextContents(), order.toReversed());
  console.log('Catalog, pinned and empty local previews, pointer dismissal and drag sorting passed.');
  await cdp.detach();
  assert.deepEqual(errors, []);
  console.log('Offline fallback, language switch and responsive playlist play counts passed.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-home-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
