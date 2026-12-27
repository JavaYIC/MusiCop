import assert from 'node:assert/strict';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const profile = await mkdtempDisposable(path.join(tmpdir(), 'musicop-lx-'));
const plugin = path.join(profile.path, 'fixture.js');
const sample = [
  '/**', ' * @name Fixture LX', ' * @version 1.0.0', ' */',
  "if (typeof process !== 'undefined' || typeof require !== 'undefined' ||",
  "    typeof document !== 'undefined' || typeof music !== 'undefined') throw Error('privileged');",
  "lx.on(lx.EVENT_NAMES.request, async ({source, action, info}) => {",
  "  if (source !== 'wy' || action !== 'musicUrl' || info.type !== '128k' ||",
  "      info.musicInfo.songmid !== '90002' || info.musicInfo.interval !== '00:24' ||",
  "      'cover' in info.musicInfo) throw Error('wrong payload');",
  "  const reply = await new Promise((resolve, reject) => lx.request('https://fixture.example.org/lookup',",
  "    { method: 'GET' }, (err, res, body) => err || res.statusCode !== 200 ? reject(err) : resolve(body)));",
  '  return reply.url;',
  '});',
  "lx.send('inited',{sources:{wy:{type:'music',actions:['musicUrl'],qualitys:['320k','128k']}}});",
].join('\n');
let desktop;
try {
  await writeFile(plugin, sample);
  desktop = await _electron.launch({
    chromiumSandbox: true, args: [project, '--user-data-dir=' + profile.path, '--mute-audio', '--lang=zh-CN'],
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(10000);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile.path);
  await desktop.evaluate(({ app, dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    dialog.showMessageBox = async (_owner, options) => ({ response: options.message.includes('Fixture LX') ? 1 : 0 });
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider, NeteasePlaybackError } = load('./dist/main/netease.js');
    const provider = NeteaseProvider.prototype;
    const song = { source: 'netease', id: '90002', title: 'Fixture', artist: 'MusiCop', album: 'QA', durationMs: 24000 };
    provider.search = async () => [song];
    provider.song = async () => song;
    provider.lyrics = async () => ({ primary: '[00:00]Fixture', translated: '' });
    provider.stream = async () => { throw new NeteasePlaybackError('LOGIN_REQUIRED_FOR_FULL_STREAM', 'Fixture'); };
    // Substitute only the transport. Real worker, playback planner, grant, stream and audio element.
    const fs = load('node:fs');
    const { Readable } = load('node:stream');
    const wav = fs.readFileSync(app.getAppPath() + '/dist/media/morning.wav');
    load('./dist/main/public-https.js').openPublicHttps = async url => {
      if (url.hostname !== 'fixture.example.org') throw Error('Unexpected network');
      const lookup = url.pathname === '/lookup';
      const data = lookup ? Buffer.from(JSON.stringify({ url: 'https://fixture.example.org/test.wav' })) : wav;
      return Object.assign(Readable.from([data]), {
        statusCode: 200, headers: { 'content-type': lookup ? 'application/json' : 'audio/wav', 'content-length': String(data.length) },
      });
    };
  }, plugin);
  await page.locator('#nav-plugins').click();
  await page.locator('#install-plugin').click();
  const toggle = page.locator('#plugins-results [role=switch]');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await toggle.click();
  await page.waitForFunction(async () => !(await window.music.plugins())[0].enabled);
  await toggle.click();
  await page.waitForFunction(async () => (await window.music.plugins())[0].enabled);
  await page.locator('#search-input').fill('Fixture');
  await page.locator('#search-input').press('Enter');
  await page.locator('#search-results .track-row[data-song-id="90002"] .track-select').click();
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return !audio.paused && audio.currentTime > 0.55 && audio.duration === 24 &&
      audio.currentSrc.startsWith('app://player/stream/') && document.querySelector('#now-source').textContent.includes('Fixture LX');
  });
  await page.locator('#nav-plugins').click();
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  await writeFile(plugin, sample.split('lx.on(')[0] + 'while(true){}');
  assert.equal(await page.evaluate(() => window.music.installPlugin().then(() => false, () => true)), true);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await page.evaluate(() => { window.confirm = () => true; });
  await page.locator('#plugins-results .secondary-button').click();
  await toggle.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.music.plugins()), []);
  console.log('LX sandbox, lookup, playback, revocation, timeout and uninstall passed');
} finally {
  await desktop?.close();
  await profile.remove();
}
