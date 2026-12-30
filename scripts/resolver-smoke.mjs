import assert from 'node:assert/strict';
import { withPlayerWindow } from './player-window-handle.mjs';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

// Exercise the real manifest, IPC, media relay, audio element and download UI.
// Supply the app's own WAV instead of contacting the sample service.
export async function verifyResolver({ app, page, project, profile, inspect }) {
  const selection = path.join(project, 'examples', 'resolver-plugin.json');
  const destination = path.join(profile, 'resolver-fixture.wav');
  const fixture = await app.evaluateHandle(({ app, dialog }, { selection, destination }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider, NeteasePlaybackError } = requireApp('./dist/main/netease.js');
    const { BackupSources } = requireApp('./dist/shared/backup-sources.js');
    const https = requireApp('./dist/main/public-https.js');
    const { Readable } = process.getBuiltinModule('stream');
    const path = process.getBuiltinModule('path');
    if (path.dirname(destination) !== app.getPath('userData')) throw new Error('Unsafe test folder');
    const wav = requireApp('node:fs').readFileSync(path.join(app.getAppPath(), 'dist/media/morning.wav'));
    const original = {
      open: dialog.showOpenDialog, save: dialog.showSaveDialog, confirm: dialog.showMessageBox,
      json: https.readPublicJson, audio: https.openPublicHttps,
      song: NeteaseProvider.prototype.song, stream: NeteaseProvider.prototype.stream,
      search: NeteaseProvider.prototype.search, resolve: BackupSources.prototype.resolve,
    };
    const test = { accept: true, prompts: [], saves: 0, queries: [], backups: [], mode: 'play' };
    const started = Promise.withResolvers();
    const continueSave = Promise.withResolvers();
    const closePrompt = Promise.withResolvers();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selection] });
    dialog.showMessageBox = async (_owner, options) => {
      if (options.message.includes('正在下载')) {
        closePrompt.resolve([options.defaultId, options.cancelId, options.buttons[0]]);
        return { response: 0 };
      }
      test.prompts.push([options.defaultId, options.cancelId, options.detail.includes('https://api.example.org')]);
      return { response: test.accept ? 1 : 0 };
    };
    dialog.showSaveDialog = async () => { test.saves++; return { canceled: false, filePath: destination }; };
    NeteaseProvider.prototype.song = async id => ({
      source: 'netease', id, title: '晨间来信', artist: 'MusiCop', album: 'QA',
      durationMs: 24000,
    });
    NeteaseProvider.prototype.search = async () => [await NeteaseProvider.prototype.song('10001')];
    BackupSources.prototype.resolve = async ({ id }) => {
      test.backups.push([id, test.mode]);
      if (test.mode === 'wrong') return {
        url: 'https://media.example.org/fallback.wav',
        media: { providerName: 'Fixture backup', backupSource: 'gd', backupAttempts: ['gd'], durationMs: 24000 },
      };
    };
    NeteaseProvider.prototype.stream = async () => {
      throw new NeteasePlaybackError('LOGIN_REQUIRED_FOR_FULL_STREAM', 'Fixture');
    };
    https.readPublicJson = async url => {
      if (url.origin !== 'https://api.example.org') throw new Error('Unexpected provider');
      test.queries.push(url.pathname + url.search);
      return { status: 200, data: { url: 'https://media.example.org/test.wav', durationMs: 24000,
        attribution: 'MusiCop', downloadAllowed: test.mode !== 'play', licenseUrl: 'https://media.example.org/license' } };
    };
    https.openPublicHttps = async (url, { range }) => {
      if (url.href !== 'https://media.example.org/test.wav') throw new Error('Unexpected media URL');
      if (test.saves && !range) {
        started.resolve(true);
        await continueSave.promise;
      }
      let data = wav;
      if (test.mode === 'wrong' || test.mode === 'exhausted') {
        const size = 11 * wav.readUInt32LE(28);
        data = Buffer.from(wav.subarray(0, 44 + size));
        data.writeUInt32LE(size + 36, 4);
        data.writeUInt32LE(size, 40);
      }
      const start = Number(range?.match(/^bytes=(\d+)-/)?.[1] || '0');
      const end = Math.min(Number(range?.match(/-(\d+)$/)?.[1] ?? data.length - 1), data.length - 1);
      const response = Readable.from([data.subarray(start, end + 1)]);
      response.headers = { 'content-type': 'audio/wav', 'content-length': String(end - start + 1), 'accept-ranges': 'bytes' };
      if (range) response.headers['content-range'] = 'bytes ' + start + '-' + end + '/' + data.length;
      response.statusCode = range ? 206 : 200;
      return response;
    };
    return { test, started, closePrompt, continueSave, restore() {
      continueSave.resolve();
      Object.assign(dialog, { showOpenDialog: original.open, showSaveDialog: original.save, showMessageBox: original.confirm });
      Object.assign(https, { readPublicJson: original.json, openPublicHttps: original.audio });
      Object.assign(NeteaseProvider.prototype, { song: original.song, stream: original.stream, search: original.search });
      BackupSources.prototype.resolve = original.resolve;
    } };
  }, { selection, destination });
  const click = selector => page.locator(selector).first().click();
  const play = async () => {
    await page.waitForFunction(() => {
      const audio = document.querySelector('#audio');
      return audio.currentSrc.startsWith('app://player/stream/') && audio.duration === 24 && !audio.paused && audio.currentTime > .05;
    });
    await click('#play-toggle');
    await page.waitForFunction(() => document.querySelector('#audio').paused);
  };
  const download = page.locator('#download-track');
  const backupUrl = 'https://media.example.org/fallback.wav';
  await page.route(backupUrl, route => route.fulfill({ path: path.join(project, 'dist/media/morning.wav'), contentType: 'audio/wav' }));
  try {
    await click('#nav-plugins');
    await click('#install-plugin');
    const installed = page.locator('#plugins-results .plugin-row');
    await installed.waitFor();
    await inspect('resolver');
    await page.locator('#search-input').fill('Test recording');
    await page.locator('#search-input').press('Enter');
    await click('#search-results [data-song-id="10001"] .track-select');
    await play();
    assert.ok(await download.isHidden());
    await fixture.evaluate(({ test }) => { test.mode = 'wrong'; });
    await page.locator('#audio').evaluate(audio => {
      window.resolverStarts = [];
      audio.addEventListener('playing', () => window.resolverStarts.push(audio.duration));
    });
    await click('#search-results [data-song-id="10001"] .track-select');
    await page.waitForFunction(url => {
      const audio = document.querySelector('#audio');
      return audio.currentSrc === url && !audio.paused && audio.currentTime > .05;
    }, backupUrl);
    assert.deepEqual(await page.evaluate(() => window.resolverStarts), [24]);
    assert.ok(await download.isHidden());
    await fixture.evaluate(({ test }) => { test.mode = 'exhausted'; });
    await click('#search-results [data-song-id="10001"] .track-select');
    await page.locator('#library-playback-login').waitFor();
    assert.deepEqual(await page.evaluate(() => window.resolverStarts), [24]);
    assert.ok(await download.isHidden());
    await fixture.evaluate(({ test }) => { test.mode = 'save'; });
    await click('#library-playback-retry');
    await play();
    await download.waitFor();
    const order = await page.evaluate(() => ['mute', 'refresh-stream', 'download-track', 'show-queue']
      .map(id => document.getElementById(id).getBoundingClientRect().x));
    assert.ok(order.every((x, i) => x > 0 && (!i || x > order[i - 1])), 'Library playback action order');
    await click('#show-now');
    await download.waitFor();
    assert.match(await page.locator('#now-source').textContent(), /授权音源示例/);
    assert.equal(await page.locator('#now-attribution').textContent(), 'MusiCop');
    await inspect('resolver-save');
    await download.click();
    const signal = key => fixture.evaluate((handle, name) => Promise.race([
      handle[name].promise, new Promise(resolve => setTimeout(() => resolve('timed out'), 5000)),
    ]), key);
    assert.equal(await signal('started'), true);
    await withPlayerWindow(app, win => win.close());
    assert.deepEqual(await signal('closePrompt'), [0, 0, '继续下载']);
    assert.ok(await download.isDisabled());
    assert.equal(await page.locator('#download-status').textContent(), '保存中…');
    await fixture.evaluate(({ continueSave }) => continueSave.resolve());
    await page.locator('#download-status').filter({ hasText: '已保存' }).waitFor();
    const original = await readFile(path.join(project, 'dist/media/morning.wav'));
    assert.ok((await readFile(destination)).equals(original));
    await click('#close-now');
    await click('#nav-plugins');
    await fixture.evaluate(({ test }) => { test.accept = false; });
    await click('#install-plugin');
    await page.locator('#install-plugin:enabled').waitFor();
    assert.ok(await download.isVisible());
    await fixture.evaluate(({ test }) => { test.accept = true; });
    await click('#install-plugin');
    await page.locator('#library-playback-status-text').filter({ hasText: '插件已变更' }).waitFor();
    assert.ok(await download.isHidden());
    await click('#library-playback-retry');
    await play();
    assert.ok(await download.isVisible());
    page.once('dialog', dialog => dialog.accept());
    await installed.getByRole('button', { name: /卸载/ }).click();
    await installed.waitFor({ state: 'detached' });
    assert.ok(await download.isHidden());
    assert.equal(await page.locator('#audio').getAttribute('src'), null);
    const result = await fixture.evaluate(({ test }) => test);
    assert.equal(result.saves, 1);
    assert.deepEqual(result.prompts, Array(3).fill([0, 0, true]));
    assert.deepEqual(result.queries, Array(5).fill('/resolve?id=10001'));
    assert.deepEqual(result.backups, [['10001', 'wrong'], ['10001', 'exhausted']]);
    await click('#nav-search');
    await click('#search-results [data-song-id="shore"] .track-select');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > .05);
    await click('#play-toggle');
    console.log('Resolver consent, playback-only, duration mismatch, keep downloading on close, WAV save, replacement and removal passed');
  } finally {
    await page.unroute(backupUrl);
    await fixture.evaluate(handle => handle.restore());
    await fixture.dispose();
  }
}
