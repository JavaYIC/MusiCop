import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const executablePath = process.argv.find(value => value.startsWith('--exe='))?.slice(6);
const profile = await realpath(await mkdtemp(path.join(tmpdir(), 'musicop-episodes-')));
const folder = path.join(profile, 'Shows');
const errors = [];
let app, page, metrics;
const click = selector => page.locator(selector).click();
const row = (id, state) => '.episode-job[data-id="' + id + '"]' + (state ? '[data-state="' + state + '"]' : '');
const wait = (id, state) => page.locator(row(id, state)).waitFor();
async function launch(offline) {
  app = await _electron.launch({
    executablePath, args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio',
      '--lang=zh-CN', '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await app.evaluate(({ app, dialog, shell }, offline) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const path = process.getBuiltinModule('node:path');
    const { Readable } = process.getBuiltinModule('node:stream');
    const { NeteaseProvider } = load('./dist/main/netease.js');
    const service = NeteaseProvider.prototype;
    const reports = service.episodeFixture = { calls: [], choices: 0, ranges: [], reveals: 0, streams: 0 };
    dialog.showOpenDialog = async () => {
      reports.choices++;
      return { canceled: false, filePaths: [path.join(app.getPath('userData'), 'Shows')] };
    };
    shell.showItemInFolder = () => { reports.reveals++; };
    shell.openPath = async () => '';
    service.account = async () => null;
    service.searchHint = async () => undefined;
    service.homePlaylists = service.homeNewSongs = service.homeDaily = service.homeFM = service.playlists = async () => [];
    service.stream = async () => { reports.streams++; throw new Error('offline'); };
    const radio = { id: 42, name: 'Sound Stories', radioFeeType: 0 };
    const program = n => ({ id: 700 + n, radio, name: 'Story ' + n + (n === 2 ? ' more'.repeat(40) : ''),
      mainTrackId: 100 + n, mainSong: { id: 100 + n, name: 'Episode', fee: 0, duration: 26122 },
      programFeeType: 0, dj: { nickname: 'Host' } });
    service.discover = async query => {
      if (offline) throw new Error('offline');
      if (query.kind === 'podcasts') return { kind: query.kind, items: [
        { id: '42', name: radio.name, episodes: 4, category: 'Talk', host: 'Host', summary: 'Stories' },
      ] };
      if (query.kind === 'episodes') {
        return load('./dist/shared/discovery.js').discoveryResult(query, { code: 200, programs: [1, 2, 3, 4].map(program) });
      }
      throw new Error('Unexpected request');
    };
    const frame = Buffer.alloc(417);
    frame.writeUInt32BE(0xfffb9000);
    const bytes = Buffer.concat(Array(1000).fill(frame));
    const md5 = process.getBuiltinModule('node:crypto').createHash('md5').update(bytes).digest('hex');
    const reply = data => ({ body: { code: 200, ...data }, status: 200 });
    const demo = new NeteaseProvider('', () => ({
      dj_program_detail: async ({ id }) => {
        if (offline) throw new Error('offline');
        reports.calls.push('program ' + id);
        const n = Number(id) - 700;
        const episode = program(n);
        if (n === 4) episode.programFeeType = 1;
        return reply({ program: episode });
      },
      song_download_url_v1: async ({ id }) => {
        reports.calls.push('download ' + id);
        return reply({ data: { id, code: 200, fee: 0, type: 'mp3', size: bytes.length, md5,
          url: 'https://m7.music.126.net/s/' + id + '.mp3?vuutv=' + 'x'.repeat(24) } });
      },
    }));
    service.podcastGrant = service.podcastGrant.bind(demo);
    let interrupted = false;
    load('./dist/main/public-https.js').openPublicHttps = async (url, options) => {
      if (offline || !options.podcastDownload) throw new Error('offline');
      const offset = Number(options.range?.match(/\d+/)?.[0] || 0);
      const n = Number(url.pathname.slice(3, -4));
      reports.ranges.push([n, offset]);
      const parts = async function* () {
        if (n === 101 && !offset) {
          yield bytes.subarray(0, 60000);
          await process.getBuiltinModule('node:timers/promises').setTimeout(15000, undefined, { signal: options.signal });
          yield bytes.subarray(60000);
        } else if (n === 103 && !interrupted) {
          interrupted = true;
          yield bytes.subarray(0, 4000);
        } else yield bytes.subarray(offset);
      };
      return Object.assign(Readable.from(parts()), {
        statusCode: offset ? 206 : 200, headers: {
          'content-type': 'audio/mpeg', 'content-length': String(bytes.length - offset),
          ...(offset && { 'content-range': 'bytes ' + offset + '-' + (bytes.length - 1) + '/' + bytes.length }),
        },
      });
    };
  }, offline);
  page = await app.firstWindow();
  page.setDefaultTimeout(14000);
  page.on('pageerror', error => errors.push(error.name));
  await page.locator('html[data-ready="true"]').waitFor();
  metrics = await page.context().newCDPSession(page);
  await click('#nav-podcasts');
}
const report = () => app.evaluate(({ app }) => {
  const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
  return load('./dist/main/netease.js').NeteaseProvider.prototype.episodeFixture;
});
async function size(width, height) {
  await metrics.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await page.waitForFunction(w => Math.abs(innerWidth - w) <= 1, width);
}
async function layout() {
  const failed = await page.evaluate(() => {
    const result = [];
    const style = selector => Array.from(document.querySelectorAll(selector)).filter(node => node.getClientRects().length);
    for (const node of style('#podcasts-view, .episode-shelf, .episode-toolbar, .episode-selection, .episode-job, .episode-location')) {
      if (node.scrollWidth > node.clientWidth + 2) result.push([node.className, 'overflow', node.scrollWidth - node.clientWidth]);
    }
    for (const button of style('.episode-buttons button, .episode-manager, .episode-begin, .episode-download, .episode-folder')) {
      const rect = button.getBoundingClientRect();
      if (rect.right > innerWidth + 1 || rect.left < -1 || getComputedStyle(button, '::before').maskImage === 'none') {
        result.push([button.className, button.dataset.job, 'outside or no icon']);
      }
    }
    return result;
  });
  assert.deepEqual(failed, []);
}

try {
  await mkdir(folder);
  await launch(false);
  await size(1280, 800);
  await click('.podcast-card');
  const detail = '.podcast-detail ';
  await page.locator(detail + '.episode-download:enabled').waitFor();
  const first = page.locator(detail + '.track-row').first();
  await first.click({ button: 'right' });
  const option = page.locator('#track-menu [data-episode-command="one"]');
  await option.waitFor();
  assert.match(await option.innerText(), /下载本集|Download episode/);
  assert.ok(await option.evaluate(el => getComputedStyle(el, '::before').maskImage !== 'none'));
  assert.equal(await page.locator('#track-menu [data-command="lyrics"], #track-menu [data-command="cloud"]').count(), 0);
  await option.click();
  await page.locator(detail + '.episode-manager span').waitFor();
  await click(detail + '.episode-manager');
  await wait(101, 'downloading');
  await page.waitForFunction(() => document.querySelector('.episode-job progress')?.value > 0);
  await click(row(101) + ' [data-job="pause"]');
  await wait(101, 'paused');
  assert.equal(await page.locator(row(101) + ' progress').getAttribute('value'), '60000');
  await click(row(101) + ' [data-job="resume"]');
  await wait(101, 'completed');
  await click(row(101) + ' [data-job="reveal"]');
  await click('.episode-shelf .catalog-back');
  await first.hover();
  await first.locator('.row-options').click();
  await page.locator('#track-menu [data-episode-command="reveal"]').waitFor();
  await page.keyboard.press('Escape');
  console.log('PASS episode context menu, per-show folder, pause, resume, reveal');
  await click(detail + '.episode-download');
  assert.equal(await first.locator('.track-select').isDisabled(), true);
  await click('.episode-select-all');
  assert.equal(await page.locator('.episode-selection ~ .track-list .sheet-check.checked').count(), 3);
  await size(820, 560);
  await layout();
  await click('.episode-begin');
  await page.locator(detail + '.episode-download').waitFor();
  await click(detail + '.episode-manager');
  await wait(102, 'completed');
  await wait(103, 'failed');
  await wait(104, 'failed');
  assert.equal(await page.getAttribute(row(104), 'data-issue'), 'restricted');
  assert.equal(await page.getAttribute(row(103), 'data-issue'), 'network');
  await layout();
  await click(row(103) + ' [data-job="retry"]');
  await wait(103, 'completed');
  await click('.episode-shelf [data-group="todo"]');
  await click(row(104) + ' [data-job="cancel"]');
  await click('.episode-shelf [data-group="completed"]');
  assert.equal(await page.locator('.episode-job').count(), 3);
  await size(1280, 800);
  await click('#app-settings');
  await click('.appearance-segment-button[lang="en"]:visible');
  await page.keyboard.press('Escape');
  await page.locator('.episode-shelf h1:text-is("Podcast downloads")').waitFor();
  for (const [width, height, theme] of [[820, 560, 'light'], [1040, 680, 'dark'], [1360, 820, 'light']]) {
    await size(width, height);
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    await layout();
  }
  const logs = await report();
  assert.equal(logs.choices, 1);
  assert.equal(logs.reveals, 1);
  assert.equal(logs.streams, 0);
  assert.equal(logs.calls.includes('download 104'), false);
  assert.deepEqual(logs.ranges, [[101, 0], [101, 60000], [102, 0], [103, 0], [103, 4000]]);
  assert.deepEqual(await readdir(folder), ['Sound Stories [42]']);
  const saved = await readdir(path.join(folder, 'Sound Stories [42]'));
  assert.equal(saved.length, 3);
  assert.ok(saved.every(name => name.endsWith('.mp3')));
  assert.doesNotMatch(await readFile(path.join(profile, 'podcast-downloads.json'), 'utf8'), /vuutv|\.mp3\?/);
  console.log('PASS batch, no duplicate, paid denied before grant, retry from offset, cancel, layouts');
  await app.close();
  app = undefined;
  await launch(true);
  await page.locator('#podcasts-view .discover-footer button').waitFor();
  await click('#podcasts-view .episode-manager:visible');
  await wait(101, 'completed');
  await page.locator('.episode-shelf input').fill('Story 1');
  assert.equal(await page.locator('.episode-job').count(), 1);
  await click(row(101) + ' [data-job="play"]');
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return audio.currentSrc.startsWith('app://player/podcast-audio/') && !audio.paused && audio.currentTime > 0.1;
  });
  await page.evaluate(() => { document.querySelector('#audio').currentTime = 16; });
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 16.2);
  const seconds = await page.locator('#audio').evaluate(audio => audio.duration);
  assert.ok(Math.abs(seconds - 26.122) < 0.3);
  const disconnected = await report();
  assert.equal(disconnected.streams + disconnected.calls.length + disconnected.choices, 0);
  assert.deepEqual(errors, []);
  console.log('PASS relaunch offline, search, local play, seek beyond 16 s and no provider or account needed');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
