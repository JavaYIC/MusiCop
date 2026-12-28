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
    const data = { mode: 'guest', privateCalls: 0 };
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
      if (data.mode === 'offline') throw new Error('Offline fixture');
      const plays = [8462, 3684915, 127865320, 0, -1, undefined, 10000, 1000000000, 100000000];
      return Array.from({ length: 18 }, (_, i) => ({
        source: 'netease', id: String(61000 + i), name: 'List ' + (i + 1) + ' 长歌单名称'.repeat(12),
        cover: './demo-morning.webp', creator: 'Creator', trackCount: 3,
        ...(plays[i] === undefined ? {} : { playCount: plays[i] }),
      }));
    };
    provider.playlistTracks = async id => songs(54000, 'List track ' + id, 3);
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const click = selector => page.locator(selector).first().click();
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
        text: badge.textContent.trim(), title: badge.title,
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
        inside: boxes.every(box => box.left >= library.left - 1 && box.right <= library.right + 1),
      };
    });
    assert.ok(layout.visible && layout.inside && layout.overflow <= 1 && layout.count > 0, JSON.stringify(layout));
    if (width === 1290) assert.equal(layout.count, 6);
    const counts = await checkCounts(['8462', '368.4万', '1.2亿', null, null, null]);
    assert.match(counts[1].title, /3,684,915/);
  }
  const first = page.locator(cards).first();
  const before = await first.innerText();
  await click('#coast-rotate');
  await page.waitForFunction(before => document.querySelector('.coast-card').innerText !== before, before);
  await checkCounts(['1万', '10亿', '1亿', null, null, null]);
  const name = (await first.innerText()).match(/List \d+/)?.[0];
  assert.ok(name);
  await first.locator('.coast-open').click();
  await heading('#playlist-title', name);
  await heading('#playlist-tracks .track-title', 'List track');
  await heading('#playlist-back', '返回首页');
  await click('#playlist-back');
  await heading(title, '新歌推荐');
  await first.hover();
  await first.locator('.coast-start').click();
  await playing('List track');
  await click('#play-toggle');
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
  await checkCounts(['8.4K', '3.6M', '127.8M', null, null, null]);
  await click('#coast-rotate');
  await first.filter({ hasText: 'List 7 ' }).waitFor();
  await checkCounts(['10K', '1B', '100M', null, null, null]);
  await cdp.detach();
  assert.deepEqual(errors, []);
  console.log('Offline fallback, language switch and responsive playlist play counts passed.');
} finally {
  if (app) await app.close();
  if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-home-\w{6}$/.test(path.basename(profile))) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 });
  }
}
