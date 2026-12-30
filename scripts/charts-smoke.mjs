import { clickControl } from './playlist-actions.mjs';
import { withPlayerWindow } from './player-window-handle.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(value => value.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-charts-'));
let app;
try {
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  // Stub only upstream data and the audio URL. Exercise real IPC, the Vue list,
  // the queue, the local decoder, and both navigation paths in a disposable profile.
  await app.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const planner = load('./dist/shared/playback-planner.js').PlaybackPlanner.prototype;
    const { demoAudioPath } = load('./dist/shared/demo.js');
    const { musicCharts } = load('./dist/shared/charts.js');
    planner.play = async () => ({ ok: true, url: 'app://player/' + demoAudioPath('morning') });
    planner.prepareNext = () => {};
    provider.account = async () => null;
    provider.searchHint = async () => undefined;
    provider.homePlaylists = provider.homeNewSongs = provider.playlists = async () => [];
    provider.lyrics = async () => ({ primary: '[00:00.00]Fixture', translated: '' });
    const state = { requests: 0, reads: 0, offline: true };
    provider.chartFixture = state;
    const song = (id, n) => ({ id: String(Number(id) * 1000 + n), title: 'Track ' + id + '-' + n,
      artist: 'Artist', source: 'netease', durationMs: 24000, album: 'Album' });
    provider.charts = async () => {
      state.requests++;
      if (state.offline) throw new Error('Offline');
      return musicCharts(Array.from({ length: 66 }, (_, index) => ({
        id: index + 1, trackCount: 125, playCount: (index + 1) * 10000, updateFrequency: '每周五更新',
        name: ['飙升榜', '新歌榜', '原创榜', '热歌榜', '日本 Oricon 榜', 'Long title '.repeat(12)][index] ?? 'Chart ' + (index + 1),
        tracks: index < 4 ? [1, 2, 3].map(n => ({ first: song(index + 1, n).title, second: 'Artist' })) : [],
      })));
    };
    provider.playlistTracks = async id => {
      state.reads++;
      if (id === '3') await new Promise(resolve => { state.release = resolve; });
      const songs = Array.from({ length: 125 }, (_, index) => song(id, index + 1));
      if (id === '1') [songs[0], songs[1]] = [songs[1], songs[0]];
      if (id === '4') songs.shift();
      return songs;
    };
  });
  const fixture = action => app.evaluate(({ app }, operation) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const state = load('./dist/main/netease.js').NeteaseProvider.prototype.chartFixture;
    if (operation === 'offline' || operation === 'online') state.offline = operation === 'offline';
    if (operation === 'release') state.release();
    return { requests: state.requests, reads: state.reads };
  }, action);
  const page = await app.firstWindow();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const click = selector => clickControl(page, selector);
  const ready = () => page.locator('html[data-ready="true"]').waitFor();
  const card = id => '[data-chart-id="' + id + '"]';
  const first = card(1);
  const chart = '#charts-view ';
  const audio = title => page.waitForFunction(name =>
    document.querySelector('#player-title').textContent === name && !document.querySelector('#audio').paused &&
    document.querySelector('#audio').currentTime > 0, title);
  await ready();
  assert.equal((await fixture()).requests, 0);
  await click('#nav-charts');
  await page.locator('.chart-feedback').waitFor();
  await fixture('online');
  await click('.chart-feedback button');
  await page.locator(first).waitFor();
  assert.equal(await page.locator('.chart-card').count(), 66);
  assert.equal(await page.locator('.chart-leaders button').count(), 12);
  assert.equal((await fixture()).reads, 0);
  assert.equal(await page.locator(first + ' .coast-count').innerText(), '1万');
  for (const [width, height] of [[820, 560], [960, 640], [1040, 710], [1321, 794], [1920, 1080]]) {
    await withPlayerWindow(app, (win, size) => win.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    const geometry = await page.evaluate(() => {
      const clips = [...document.querySelectorAll('#charts-view, .charts-toolbar, .chart-card, .chart-leaders button')]
        .filter(item => item.scrollWidth > item.clientWidth + 1).length;
      const column = s => getComputedStyle(document.querySelector(s)).gridTemplateColumns.split(' ').length;
      const box = document.querySelector('.featured .chart-open').getBoundingClientRect();
      return { clips, columns: column('.featured .chart-grid'), square: Math.abs(box.height - box.width) <= 1,
        libraryWidth: document.querySelector('.library').clientWidth };
    });
    assert.equal(geometry.clips, 0, 'Overflow at ' + width);
    assert.ok(geometry.square);
    assert.equal(geometry.columns, geometry.libraryWidth > 735 ? 2 : 1, 'Feature columns at ' + width);
  }
  await click('.chart-order button:last-child');
  assert.equal(await page.locator('.chart-card').first().getAttribute('data-chart-id'), '66');
  await click('.chart-order button:first-child');
  const search = page.locator('#chart-search');
  await search.fill('oricon');
  assert.equal(await page.locator('.chart-card').count(), 1);
  await click(card(5) + ' .chart-open');
  await page.locator('#playlist-tracks .track-row').first().waitFor();
  assert.equal(await page.innerText('#playlist-back'), '返回排行榜');
  assert.equal(await page.getAttribute('#nav-charts', 'aria-current'), 'page');
  await page.fill('#playlist-filter', 'Track 5-73');
  assert.equal(await page.innerText('#playlist-tracks .track-digit'), '73');
  await click('#playlist-pin');
  await page.locator('#sidebar-pinned-playlists .nav-button').first().waitFor();
  await click('#playlist-back');
  assert.equal(await search.inputValue(), 'oricon');
  await search.fill('Missing value');
  await click('.chart-feedback button');
  await page.locator(card(53)).scrollIntoViewIfNeeded();
  const scroll = () => page.locator('.library').evaluate(el => el.scrollTop);
  const before = await scroll();
  assert.ok(before > 100);
  await click(card(53) + ' .chart-open');
  await click('#nav-back');
  assert.ok(Math.abs(await scroll() - before) < 3);
  assert.equal((await fixture()).requests, 2);
  await fixture('offline');
  await click('#chart-refresh');
  await page.locator('.chart-feedback').waitFor();
  assert.equal(await page.locator('.chart-card').count(), 66);
  await fixture('online');
  await click('.chart-feedback button');
  await page.locator('.chart-feedback').waitFor({ state: 'hidden' });
  console.log('Charts: 66 cards, filtering, order, rank, pin, scroll restore, cold retry and stale refresh passed.');

  await click(first + ' .chart-leaders button');
  await audio('Track 1-1');
  await click('#show-queue');
  await page.locator('#queue-results .playing[data-queue-index="1"]').waitFor();
  await click('#close-queue');
  await page.locator('#queue-dialog').waitFor({ state: 'hidden' });
  await click(card(3) + ' .chart-start');
  await page.locator(card(3) + ' .chart-start:disabled').waitFor();
  await click(card(2) + ' .chart-start');
  await audio('Track 2-1');
  await fixture('release');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > .3);
  assert.equal(await page.innerText('#player-title'), 'Track 2-1');
  await click(card(4) + ' .chart-leaders button');
  await page.locator('#playlist-tracks [data-rank="1"]').waitFor();
  assert.equal(await page.innerText('#player-title'), 'Track 2-1');
  assert.equal(await page.innerText('#playlist-title'), '热歌榜');
  await click('#play-playlist');
  await audio('Track 4-2');
  await click('#play-toggle');
  await click('#playlist-back');
  await click('#app-settings');
  await page.locator('#appearance-settings-dialog').getByText('English', { exact: true }).click();
  await page.keyboard.press('Escape');
  await page.locator('html[lang="en"]').waitFor();
  assert.equal(await page.innerText(chart + 'h1'), 'Charts');
  await click('#nav-search');
  await click('#nav-playlists');
  await page.locator('#playlist-results .playlist-select').first().waitFor();
  await click('#playlist-results .playlist-select');
  assert.equal(await page.locator('#playlist-detail[data-chart]').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Moved song, queue, late response, replaced song guard, full playback, language and regular playlist passed.');
} finally {
  try { await app?.close(); }
  finally {
    if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-charts-\w{6}$/.test(path.basename(profile))) {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
