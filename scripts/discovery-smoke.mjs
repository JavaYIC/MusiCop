import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(value => value.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-discovery-'));
let app;
try {
  const music = path.join(profile, 'Music');
  const extra = path.join(profile, 'Another');
  await mkdir(music);
  await mkdir(path.join(extra, 'nested'), { recursive: true });
  await copyFile(path.join(project, 'dist', 'media', 'morning.wav'), path.join(music, 'Day.wav'));
  await copyFile(path.join(project, 'dist', 'media', 'shore.wav'), path.join(extra, 'nested', 'Sea.wav'));
  await writeFile(path.join(profile, 'local-playback.json'), JSON.stringify({ version: 1, directory: music }));
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await app.evaluate(({ app, dialog }) => {
    const other = process.getBuiltinModule('node:path').join(app.getPath('userData'), 'Another');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [other] });
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const planner = load('./dist/shared/playback-planner.js').PlaybackPlanner.prototype;
    const { demoAudioPath } = load('./dist/shared/demo.js');
    planner.play = async () => ({ ok: true, url: 'app://player/' + demoAudioPath('morning') });
    planner.prepareNext = () => {};
    provider.account = async () => null;
    provider.searchHint = async () => undefined;
    provider.homePlaylists = provider.homeNewSongs = provider.playlists = async () => [];
    provider.lyrics = async () => ({ primary: '', translated: '' });
    const fixture = { offline: true, reads: 0, previews: 0 };
    provider.discoveryFixture = fixture;
    const song = n => ({ id: String(n), source: 'netease', title: 'Song ' + n,
      artist: 'Artist ' + n, album: 'Album', durationMs: 24000 });
    provider.playlistTracks = async (id, mode) => {
      if (mode === 'preview') fixture.previews++;
      return Array.from({ length: mode === 'preview' ? 5 : 12 }, (_, i) => song(Number(id) * 100 + i));
    };
    provider.discover = async q => {
      fixture.reads++;
      if (fixture.offline) throw new Error('offline');
      if (q.kind === 'artists') {
        return { kind: q.kind, items: Array.from({ length: q.query ? 1 : 36 }, (_, i) => ({
          id: String(20 + i), name: q.query || (q.area + ':' + q.type + ':' + q.initial + ':' + i), albums: 24, songs: 80,
        })) };
      }
      if (q.kind === 'artist' || q.kind === 'album') {
        return { kind: q.kind, items: Array.from({ length: 13 }, (_, i) => song(Number(q.id) * 100 + i)) };
      }
      if (q.kind === 'albums') {
        return { kind: q.kind, items: Array.from({ length: 24 }, (_, i) => ({
          id: String(i + 31), name: 'Release ' + i, year: 2025, size: 13,
        })) };
      }
      if (q.kind === 'square') {
        if (q.topic === '日语') await new Promise(resolve => { fixture.release = resolve; });
        return { kind: q.kind, items: Array.from({ length: 24 }, (_, i) => ({
          id: String(i + 1 + q.cursor), name: q.topic + q.order + (i + 1),
          creator: i === 0 ? 'Long name '.repeat(14) : 'Creator', source: 'netease', trackCount: 12, playCount: 175000,
        })), next: q.cursor === 0 ? 24 : undefined };
      }
      throw new Error('Unexpected request');
    };
  });
  const fixture = action => app.evaluate(({ app }, action) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const state = load('./dist/main/netease.js').NeteaseProvider.prototype.discoveryFixture;
    if (action === 'release') state.release();
    if (action === 'online') state.offline = false;
    if (action === 'offline') state.offline = true;
    return { reads: state.reads, previews: state.previews };
  }, action);
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const click = selector => page.locator(selector).first().click();
  const audio = title => page.waitForFunction(name =>
    document.querySelector('#player-title').textContent === name && !document.querySelector('#audio').paused &&
    document.querySelector('#audio').currentTime > 0, title);
  const metrics = await page.context().newCDPSession(page);
  const resize = async (width, height) => {
    // The native desktop can enforce different bounds when a display is
    // disconnected. Exercise renderer breakpoints at the requested CSS size.
    await metrics.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    // On a 125% display CSS sizes round outward by up to a pixel.
    const measured = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(Math.abs(measured[0] - width) <= 1 && Math.abs(measured[1] - height) <= 1, measured.join(' x '));
  };
  await page.locator('html[data-ready="true"]').waitFor();
  assert.equal((await fixture()).reads, 0);
  await resize(1321, 794);
  await click('#nav-square');
  await page.locator('#square-view .discover-footer .text-button').waitFor();
  await fixture('online');
  await click('#square-view .discover-footer button');
  const square = '#square-view ';
  const first = square + '[data-playlist-id="1"]';
  await page.locator(first).waitFor();
  assert.equal(await page.locator('.square-card').count(), 24);
  assert.equal(await page.locator('.square-card .coast-count').count(), 24);
  assert.equal(await page.getAttribute('#nav-square', 'aria-current'), 'page');
  await page.locator(first).hover();
  await page.locator('.preview-track').nth(4).waitFor();
  assert.match(await page.innerText('#playlist-preview'), /Song 100/);
  await page.mouse.move(1, 3);
  assert.ok((await fixture()).previews > 0);
  await click(square + '.discover-more');
  await page.locator('[data-playlist-id="48"]').waitFor();
  await click('.square-expand');
  await click('#square-topics button:text-is("治愈")');
  await page.locator('.square-card .discover-name:text-is("治愈hot1")').waitFor();
  await click(square + '.chart-order button:text-is("精品")');
  await page.locator('.square-card .discover-name:text-is("全部quality1")').waitFor();
  await click('.square-quick button:text-is("日语")');
  await click('.square-quick button:text-is("华语")');
  await page.locator('.square-card .discover-name:text-is("华语quality1")').waitFor();
  await fixture('release');
  await fixture('offline');
  await click(square + '.discover-refresh');
  await page.locator(square + '.discover-footer .text-button').waitFor();
  await fixture('online');
  assert.equal(await page.innerText(first + ' .discover-name'), '华语quality1');
  await click(first + ' .chart-start');
  await audio('Song 100');
  await click('#play-toggle');
  for (const width of [820, 960, 1321, 1920, 2560]) {
    await resize(width, 700);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('#square-view,.square-card,.square-quick,.discover-top')]
      .every(el => el.scrollWidth <= el.clientWidth + 1)));
  }
  await resize(1321, 794);
  const pos = () => page.locator('.library').evaluate(el => Math.round(el.scrollTop));
  await page.locator('.library').evaluate(el => { el.scrollTop = 330; });
  const offset = await pos();
  assert.ok(offset > 100);
  await click('[data-playlist-id="13"] .chart-open');
  await page.locator('#playlist-tracks .track-row').nth(11).waitFor();
  assert.equal(await page.innerText('#playlist-back'), '返回歌单广场');
  assert.equal(await page.getAttribute('#nav-square', 'aria-current'), 'page');
  await click('#playlist-back');
  await page.locator(first).waitFor();
  assert.equal(await pos(), offset);
  assert.equal(await page.innerText(first + ' .discover-name'), '华语quality1');
  console.log('Playlist discovery, sorting, filters, offline, pagination, preview, audio, scroll return and layout passed.');
  await click('#nav-artists');
  const artist = '#artists-view ';
  await page.locator('.artist-card').nth(35).waitFor();
  await click('.artist-regions button:text-is("日本")');
  await click('.artist-types button:text-is("女歌手")');
  await click('.artist-letters button:text-is("A")');
  await page.locator('.artist-card:text-is("8:2:A:0") span').first().waitFor({ state: 'attached', timeout: 1000 })
    .catch(() => page.locator('.artist-card span:text-is("8:2:A:0")').first().waitFor());
  await page.locator(artist + 'form input').fill('Aimer');
  await page.locator(artist + 'form input').press('Enter');
  await page.locator('.artist-card span:text-is("Aimer")').waitFor();
  await click('.artist-card');
  await page.locator('.artist-detail .track-row').nth(12).waitFor();
  assert.equal(await page.innerText('.catalog-hero h1'), 'Aimer');
  assert.equal(await page.getAttribute('#nav-artists', 'aria-current'), 'page');
  await page.locator('.catalog-tracks input').fill('2003');
  assert.equal(await page.locator('.artist-detail .track-row').count(), 1);
  await click('.artist-detail .catalog-play');
  await audio('Song 2003');
  await click('#play-toggle');
  await click('.artist-detail .row-favorite');
  assert.equal(await page.getAttribute('.artist-detail .row-favorite', 'aria-pressed'), 'true');
  await click('.catalog-tabs button:text-is("专辑")');
  await page.locator('.album-open').nth(23).waitFor();
  await click('[data-album-id="43"] .album-open');
  await page.locator('.artist-detail .track-row').nth(12).waitFor();
  assert.equal(await page.innerText('.catalog-hero h1'), 'Release 12');
  await click('.artist-detail .track-select');
  await audio('Song 4300');
  await click('#play-toggle');
  await click('.artist-detail .catalog-back');
  await page.locator('.album-open').nth(23).waitFor();
  assert.equal(await page.innerText('.catalog-hero h1'), 'Aimer');
  await click('#nav-back');
  await page.locator('.artist-card span:text-is("Aimer")').waitFor();
  assert.equal(await page.locator(artist + 'form input').inputValue(), 'Aimer');
  await click(artist + 'form .close-button');
  await page.locator('.artist-card').nth(35).waitFor();
  await resize(820, 560);
  assert.ok(await page.locator('#artists-view').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  console.log('Artist regions, types, initial, name search, popular songs, albums, filtered playback and back passed.');
  await click('#nav-files');
  const files = '#files-view ';
  await page.locator(files + '[data-source="local"]').waitFor();
  assert.equal(await page.innerText(files + '.track-title'), 'Day');
  await click(files + '.folder-toggle');
  await click(files + '.folder-add');
  await page.locator(files + '.folder-entry').nth(1).waitFor();
  assert.equal(await page.locator(files + '.track-row').count(), 2);
  await click(files + '.folder-filter button:text-is("Another")');
  await click(files + '.track-select');
  await audio('Sea');
  assert.ok(await page.locator('#audio').evaluate(el => el.currentSrc.startsWith('app://player/library-audio/')));
  await click('#play-toggle');
  await click(files + '.folder-filter button:first-child');
  await page.locator(files + '.folder-remove').nth(1).click();
  await click(files + '.folder-entry .text-button:text-is("取消")');
  assert.equal(await page.locator(files + '.folder-entry').count(), 2);
  await page.locator(files + '.folder-remove').nth(1).click();
  await click(files + '.folder-confirm');
  await page.locator(files + '.folder-entry').nth(1).waitFor({ state: 'detached' });
  assert.equal(await page.innerText(files + '.track-title'), 'Day');
  await click(files + '.folder-toggle');
  for (const width of [820, 1080, 1321, 1920, 2560]) {
    await resize(width, 720);
    assert.ok(await page.locator('#files-view').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  console.log('Read-only local music, additional nested folder, playback, cancel, remove and layout passed.');
  assert.deepEqual(errors, []);
} finally {
  try { await app?.close(); }
  finally {
    if (path.dirname(await realpath(profile)) === await realpath(tmpdir()) && /^musicop-discovery-\w{6}$/.test(path.basename(profile))) {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
