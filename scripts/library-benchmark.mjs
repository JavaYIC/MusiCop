import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// Measure retained renderer data, not whole-process RSS. Times are diagnostic,
// since the host, display refresh rate and antivirus can affect every run.
const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-benchmark-'));
let app;
try {
  const started = Date.now();
  app = await _electron.launch({
    timeout: 20000,
    args: [project, '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  const startupMs = Date.now() - started;
  const cdp = await page.context().newCDPSession(page);
  async function heap() {
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
    return { heapMiB: Number((usedSize / 1024 ** 2).toFixed(2)), nodes, jsEventListeners };
  }
  await app.evaluate(({ app }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider } = requireApp('./dist/main/netease.js');
    NeteaseProvider.prototype.playlists = async () => Array.from({ length: 32 }, (_, i) => ({
      source: 'netease', id: String(i + 100), name: '清单 ' + (i + 100), trackCount: i === 0 ? 12000 : 4000,
    }));
    NeteaseProvider.prototype.playlistTracks = async id => Array.from({ length: id === '100' ? 12000 : 4000 }, (_, i) => ({
      source: 'netease', id: id + String(i), title: '乐曲 ' + id + ' 作品编号 ' + (i + 1),
      artist: '歌手 ' + (i % 51), album: '专辑 ' + (i % 31), durationMs: 211300,
    }));
  });
  await page.click('#nav-playlists');
  await page.waitForFunction(() => document.querySelectorAll('#playlist-results .playlist-select').length === 33);
  const before = await heap();
  const timings = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const rendered = () => document.querySelectorAll('#playlist-tracks .track-row').length;
    const times = [];
    let filterMs;
    for (let i = 0; i < 32; i++) {
      const start = performance.now();
      document.querySelectorAll('#playlist-results .playlist-select')[i + 1].click();
      while (document.querySelector('#playlist-tracks').hasAttribute('aria-busy')) {
        if (performance.now() - start > 5000) throw Error('Timed out loading fixture ' + i);
        await frame();
      }
      await frame();
      if (rendered() !== 100) throw Error('Unexpected initial row count ' + rendered());
      times.push(Math.round(performance.now() - start));
      if (i === 0) {
        const filter = document.querySelector('#playlist-filter');
        const startFilter = performance.now();
        filter.value = '作品编号 12000';
        filter.dispatchEvent(new Event('input'));
        await frame();
        if (rendered() !== 1) throw Error('The last track was not searchable');
        filterMs = Math.round(performance.now() - startFilter);
      }
      document.querySelector('#playlist-back').click();
      await frame();
      if (rendered() !== 0) throw Error('Playlist retained hidden rows');
    }
    return { open12000Ms: times.shift(), filterMs, median4000Ms: times.toSorted((a, b) => a - b)[15] };
  });
  console.log({ startupMs, ...timings, before, after32Lists: await heap() });
  assert.deepEqual(errors, []);
} finally {
  try { await app?.close(); }
  finally { await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
}
