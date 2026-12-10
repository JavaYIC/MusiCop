import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = fileURLToPath(new URL('../', import.meta.url));
const options = process.argv.slice(2);
const online = options.includes('--online');
const executable = options.find((arg) => arg.startsWith('--exe='))?.slice(6);
const preview = options.find((arg) => arg.startsWith('--preview='))?.slice(10);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-smoke-'));
const app = await _electron.launch({
  executablePath: executable,
  args: [...(executable ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
  timeout: 30000,
});

try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  assert.equal(await page.title(), 'MusiCop');
  assert.ok(await page.locator('.brand-mark').evaluate((image) => image.complete && image.naturalWidth > 0));
  assert.ok(await page.locator('#app-update').isHidden());
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  assert.equal(await app.evaluate(({ safeStorage }) => {
    return safeStorage.isEncryptionAvailable() &&
      safeStorage.decryptString(safeStorage.encryptString('storage check')) === 'storage check';
  }), true);

  await page.locator('#search-results .track-select').filter({ hasText: '晨间来信' }).click();
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return !audio.paused && audio.currentTime > 0.2 && audio.duration === 24;
  });
  await page.locator('#show-now').click();
  await page.locator('#lyrics-scroll .lyric-line.active').waitFor();
  assert.match(await page.locator('#lyrics-scroll .lyric-line.active').innerText(), /信箱/);
  await page.locator('#play-toggle').click();
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  await page.locator('#seek').evaluate((input) => {
    input.value = '7';
    input.dispatchEvent(new Event('input'));
  });
  await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 7);
  assert.match(await page.locator('#lyrics-scroll .lyric-line.active').innerText(), /纸页/);
  await page.locator('#show-queue').click();
  assert.match(await page.locator('#queue-dialog').innerText(), /晨间来信/);
  await page.locator('#close-queue').click();
  if (preview) await page.screenshot({ path: preview });
  await page.locator('#close-now').click();
  console.log('Windows playback, pause, seek, lyrics and queue passed');

  await page.locator('#nav-playlists').click();
  await page.locator('#playlist-results .playlist-select').filter({ hasText: '离线样曲' }).click();
  await page.locator('#playlist-tracks .track-select').first().waitFor();
  assert.equal(await page.locator('#playlist-tracks .track-select').count(), 3);
  console.log('Playlist navigation and offline tracks passed');

  const samplePlugin = path.join(project, 'examples', 'catalog-plugin.json');
  await app.evaluate(({ dialog }, selection) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selection] });
  }, samplePlugin);
  await page.locator('#nav-plugins').click();
  await page.locator('#install-plugin').click();
  await page.locator('#plugins-results .plugin-row').waitFor();
  const plugins = await page.evaluate(() => window.music.plugins());
  assert.equal(plugins.length, 1);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#plugins-results .plugin-row').getByRole('button', { name: /卸载/ }).click();
  await page.locator('#plugins-results .plugin-row').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.music.plugins()), []);
  console.log('Plugin selection, installation and removal passed');

  const settings = page.locator('#appearance-settings-dialog');
  await page.locator('#app-settings').click();
  await settings.getByText('English', { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  assert.equal(await page.locator('#search-input').getAttribute('placeholder'), 'Search songs, artists, or albums');
  await page.waitForFunction(async () => (await window.music.uiState()).appearance.language === 'en');
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true' && document.documentElement.lang === 'en');
  await page.locator('#app-settings').click();
  await settings.getByText('简体中文', { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
  await settings.locator('.appearance-close').click();
  console.log('Live language switching and persistent desktop settings passed');

  if (online) {
    await page.locator('#nav-search').click();
    await page.locator('#search-input').fill('周杰伦');
    await page.locator('#search-form').getByRole('button', { name: '搜索' }).click();
    const reference = await page.evaluate(async () => {
      const result = await window.music.search('周杰伦');
      return result.songs.find((song) => song.id === '5257138');
    });
    assert.ok(reference, 'The online smoke track should be found');
    await page.locator('#search-results .track-select').filter({ hasText: reference.title }).first().click();
    await page.waitForFunction(() => {
      const audio = document.querySelector('#audio');
      return audio.currentSrc.startsWith('https://') && !audio.paused && audio.currentTime > 0.25;
    });
    await page.locator('#play-toggle').click();
    await page.locator('#show-now').click();
    await page.locator('#lyrics-scroll .lyric-line').first().waitFor();
    await page.locator('#close-now').click();
    const publicTracks = await page.evaluate(() => window.music.playlistTracks('netease', '19723756'));
    assert.ok(publicTracks.length > 0);
    await page.locator('#account-button').click();
    await page.locator('#start-login').click();
    await page.locator('#qr-wrap > img').waitFor();
    await page.waitForFunction(() => document.querySelector('#qr-wrap > img').naturalWidth > 0);
    await page.locator('#close-account').click();
    console.log('NetEase UI search, streaming, lyrics, public playlist and QR creation passed');

    await page.locator('#search-input').fill('Pretender');
    await page.locator('#search-form').getByRole('button', { name: '搜索' }).click();
    const restrictedTrack = page.locator('#search-results [data-song-id="1365924378"] .track-select');
    await restrictedTrack.click();
    await page.locator('#library-playback-login').waitFor();
    assert.match(await page.locator('#library-playback-status-text').innerText(), /(?:访客|游客).*试听/);

    const playable = await page.evaluate((id) => window.music.stream('netease', id), reference.id);
    assert.ok(playable.ok);
    await app.evaluate(({ app }, playableUrl) => {
      const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      const { NeteaseProvider, NeteasePlaybackError } = requireApp('./dist/main/netease.js');
      const stream = NeteaseProvider.prototype.stream;
      let authorized = false;
      let requests = 0;
      NeteaseProvider.prototype.qrCheck = async function () {
        authorized = true;
        return { status: 'confirmed', account: { id: '1', name: '测试会话' } };
      };
      NeteaseProvider.prototype.stream = async function (id) {
        if (authorized && id === '1365924378') {
          if (requests++ === 0) return playableUrl;
          throw new NeteasePlaybackError('FULL_STREAM_UNAVAILABLE', '网易云为当前账号只提供了试听片段。');
        }
        return stream.call(this, id);
      };
    }, playable.url);

    await page.locator('#library-playback-login').click();
    await page.locator('#start-login').click();
    await page.locator('#account-dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#player-title').innerText(), 'Pretender');
    await page.waitForFunction(() => {
      const audio = document.querySelector('#audio');
      return audio.currentSrc.startsWith('https://') && !audio.paused && audio.currentTime > 0.2;
    });
    await page.locator('#library-playback-status').waitFor({ state: 'hidden' });
    await restrictedTrack.click();
    await page.locator('#library-playback-status').waitFor();
    assert.match(await page.locator('#library-playback-status-text').innerText(), /当前账号.*试听/);
    assert.equal(await page.locator('#library-playback-login').isVisible(), false);
    console.log('Exact Pretender guest restriction verified live; consent retry and account restriction verified with a fixture');
  }
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
