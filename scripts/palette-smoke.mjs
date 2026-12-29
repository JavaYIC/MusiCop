import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(item => item.startsWith('--exe='))?.slice(6);
const folder = await mkdtemp(path.join(tmpdir(), 'musicop-palette-'));
const stateFile = path.join(folder, 'ui-state.json');
const errors = [];
const blocker = createServer();
const row = '[data-plugin-id="cover-palette-bridge"]';
let app, page, stream;
const click = selector => page.locator(selector).click();

async function runApp(port) {
  app = await _electron.launch({
    executablePath: exe, timeout: 30000,
    args: [...(exe ? [] : [root]), '--user-data-dir=' + folder, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: folder },
  });
  // The fixture starts disabled. Redirect the service *only in this QA process*
  // before touching its switch so real clients never receive synthetic colors.
  await app.evaluate(({ app }, [profile, isolatedPort]) => {
    if (app.getPath('userData') !== profile || !isolatedPort || isolatedPort === 38461) throw Error('Not isolated');
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    provider.account = async () => null;
    provider.homeNewSongs = provider.homePlaylists = provider.playlists = async () => [];
    provider.searchHint = async () => ({ display: 'Search', query: 'Search' });
    const proto = load('./dist/main/palette-service.js').PaletteService.prototype;
    const start = proto.start;
    proto.start = function () { this.port = isolatedPort; return start.call(this); };
  }, [folder, port]);
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.name));
  await ready();
}

async function ready() {
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true', null, { polling: 100 });
  await click('#nav-plugins');
  await page.locator('#palette-toggle:enabled').waitFor();
}

async function exit() {
  const closed = app.waitForEvent('close', { timeout: 15000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  app = undefined;
}

function validate(snapshot) {
  assert.deepEqual(Object.keys(snapshot), ['version', 'colors']);
  assert.equal(snapshot.version, 1);
  assert.ok(snapshot.colors.length <= 5);
  let sum = 0;
  let last = 1;
  for (const item of snapshot.colors) {
    assert.deepEqual(Object.keys(item), ['hex', 'weight']);
    assert.match(item.hex, /^#[0-9A-F]{6}$/);
    assert.ok(item.weight > 0 && item.weight <= last);
    sum += item.weight;
    last = item.weight;
  }
  if (snapshot.colors.length) assert.ok(Math.abs(sum - 1) < .0001);
  return snapshot.colors;
}

async function openStream(url) {
  stream = await fetch(url + '/events', { signal: AbortSignal.timeout(45000) });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return async () => {
    for (;;) {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        assert.ok(!done);
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      const msg = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (msg === ': heartbeat') continue;
      assert.ok(msg.startsWith('event: palette\ndata: '));
      const colors = validate(JSON.parse(msg.slice(msg.indexOf('data: ') + 6)));
      if (colors.length) return colors;
    }
  };
}

async function playing(id, seconds) {
  await page.waitForFunction(([name, time]) => {
    const audio = document.getElementById('audio');
    return audio.currentSrc.endsWith('/demo/' + name + '.wav') && audio.readyState >= 3 &&
      !audio.paused && audio.currentTime > time;
  }, [id, seconds], { polling: 60 });
}

async function checkLayout() {
  const cdp = await page.context().newCDPSession(page);
  for (const width of [820, 1321, 1920]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 1, mobile: false });
    await page.waitForFunction(w => innerWidth === w, width);
    const layout = await page.locator(row).evaluate(section => {
      const button = section.querySelector('#palette-toggle').getBoundingClientRect();
      const blocks = [...section.querySelectorAll('.share-endpoint > *, .swatches li')];
      return {
        overflow: section.scrollWidth - section.clientWidth,
        gap: Math.min(...blocks.map(el => button.left - el.getBoundingClientRect().right)),
        total: [...section.querySelectorAll('.swatches small')].reduce((s, node) => s + parseFloat(node.textContent), 0),
      };
    });
    assert.ok(layout.overflow <= 1 && layout.gap >= 6 && Math.abs(layout.total - 100) < .01, JSON.stringify(layout));
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await cdp.detach();
}

try {
  const queue = ['morning', 'shore', 'lantern'].map(id => ({
    song: { id, source: 'demo', title: id, artist: 'MusiCop', album: '', durationMs: 24000 }, fromAccount: false,
  }));
  await writeFile(stateFile, JSON.stringify({
    appearance: { coverTone: 'off', skin: 'default', theme: 'dark' },
    library: { lastSelection: { ...queue[0], queue, index: 0, positionMs: 3200 } },
  }));
  blocker.listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  const port = blocker.address().port;
  const url = 'http://127.0.0.1:' + port + '/v1/palette';
  const read = async () => validate(await (await fetch(url, { signal: AbortSignal.timeout(4000) })).json());
  const swatches = () => page.locator('#palette-swatches code').allTextContents();
  const waitColors = async () => {
    await page.locator('#palette-swatches li').first().waitFor();
    const colors = await read();
    assert.deepEqual(await swatches(), colors.map(c => c.hex));
    assert.ok(colors.length > 0);
    return colors;
  };
  await runApp(port);
  assert.equal(await page.getAttribute(row, 'data-state'), 'off');
  assert.equal(await page.locator('#audio').evaluate(el => el.paused), true);
  await click('#palette-toggle');
  await page.locator(row + '[data-state=waiting]').waitFor();
  assert.equal(await page.textContent('#palette-address'), 'http://127.0.0.1:38461');
  await new Promise(resolve => blocker.close(resolve));
  await page.locator(row + '[data-state=listening]').waitFor();
  const first = await waitColors();
  await checkLayout();
  const nextColors = await openStream(url);
  assert.deepEqual(await nextColors(), first);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).paletteBridge, true);
  console.log('Default off, conflict recovery, paused restoration, three widths, HTTP and SSE agree.');

  await page.evaluate(() => {
    // Verify the copy action without touching the system clipboard.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copied = value; } } });
  });
  await click('#palette-copy');
  assert.equal(await page.evaluate(() => window.copied), 'http://127.0.0.1:38461');
  await click('#next-track');
  const second = await nextColors();
  assert.notDeepEqual(second, first);
  await playing('shore', .25);
  assert.deepEqual(await waitColors(), second);
  // A prepared cover must not replace the actual track.
  await playing('shore', 1.6);
  assert.deepEqual(await read(), second);
  await click('#next-track');
  const third = await nextColors();
  assert.notDeepEqual(third, second);
  await playing('lantern', .25);
  await click('#play-toggle');
  await page.waitForFunction(() => document.getElementById('audio').paused, null, { polling: 60 });
  assert.deepEqual(await waitColors(), third);
  console.log('Copied address, offline worker, playback, paused state and upcoming cover isolation passed.');

  await page.reload();
  await ready();
  assert.equal(await page.getAttribute(row, 'data-state'), 'listening');
  assert.deepEqual(await waitColors(), third);
  await click('#palette-toggle');
  await page.locator(row + '[data-state=off]').waitFor();
  await assert.rejects(read());
  assert.equal(await page.locator('#palette-swatches').count(), 0);
  await click('#palette-toggle');
  await page.locator(row + '[data-state=listening]').waitFor();
  assert.deepEqual(await waitColors(), third);
  await exit();
  const stored = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(stored.paletteBridge, true);
  assert.equal(stored.library.lastSelection.queue.length, 3);
  assert.equal(stored.library.lastSelection.song.id, 'lantern');
  assert.equal(stored.appearance.coverTone, 'off');
  await assert.rejects(read());
  assert.deepEqual(errors, []);
  console.log('Reload, disabling, re-enabling, persisted settings, queue and port release passed.');
} finally {
  if (blocker.listening) blocker.close();
  if (app) await app.close().catch(() => {});
  if (path.dirname(await realpath(folder)) === await realpath(tmpdir()) && /^musicop-palette-\w{6}$/.test(path.basename(folder))) {
    await rm(folder, { recursive: true, force: true, maxRetries: 2 });
  }
}
