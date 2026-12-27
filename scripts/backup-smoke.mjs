import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const quick = process.argv.includes('--quick');
const gdOnly = process.argv.includes('--gd-only');
const kuwoOnly = process.argv.includes('--kuwo-only');
assert.ok(!(gdOnly && kuwoOnly));
// Exact recordings and reference lengths from the original six-track run.
const tracks = [
  ['30612793', 216.88], ['449818741', 235.51], ['233931', 258.87],
  ['36270426', 245.49], ['2083785152', 253.74], ['1365924378', 326.44],
];
const ids = tracks.map(([id]) => id);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-backup-'));
let app;
let pageErrors = 0;
let stage = 'launch';
try {
  app = await _electron.launch({
    args: [project, '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--enable-logging=stderr', '--disable-background-timer-throttling'],
    timeout: 30_000,
  });
  stage = 'first window';
  const page = await app.firstWindow();
  stage = 'renderer ready';
  page.setDefaultTimeout(20_000);
  page.on('pageerror', () => pageErrors++);
  const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await ready();
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), false);
  stage = 'isolated account';
  assert.equal(await page.evaluate(() => window.music.account()), null);

  stage = 'guest metadata';
  const songs = await app.evaluate(async ({ app }, { ids, gdOnly, kuwoOnly }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const transport = requireApp('./dist/main/public-https.js');
    const read = transport.readPublicJson;
    const counts = globalThis.backupRequests = {
      fishMocked: 0, kuwoMocked: 0, kuwoLive: 0, kuwoSearches: 0, gdLive: 0, gdMocked: 0,
    };
    // Only the isolated test process sees these failures. Never intercept audio.
    transport.readPublicJson = async (url, options) => {
      const fish = ['musicapi.haitangw.net', 'music.haitangw.cc'].includes(url.hostname);
      const kuwo = ['oiapi.net', 'search.kuwo.cn', 'nmobi.kuwo.cn'].includes(url.hostname);
      if (url.hostname === 'music-api.gdstudio.xyz' && kuwoOnly) {
        counts.gdMocked++;
        return { status: 200, data: { code: 404 } };
      }
      if (fish || (kuwo && gdOnly)) {
        if (fish) counts.fishMocked++;
        else counts.kuwoMocked++;
        return { status: 200, data: { code: 404, msg: '歌曲不存在' } };
      }
      if (kuwo) {
        counts.kuwoLive++;
        if (url.hostname === 'oiapi.net' && !url.searchParams.has('n')) counts.kuwoSearches++;
        if (url.hostname !== 'oiapi.net') counts.direct = true;
      }
      if (url.hostname === 'music-api.gdstudio.xyz') counts.gdLive++;
      return read(url, options);
    };
    const { NeteaseProvider } = requireApp('./dist/main/netease.js');
    const guest = new NeteaseProvider(process.getBuiltinModule('path').join(app.getPath('userData'), 'guest-check.bin'));
    const songs = [];
    for (const id of ids) {
      const song = await guest.song(id);
      if (!song || song.id !== id || song.source !== 'netease') throw new Error('Missing guest track ' + id);
      songs.push(song);
    }
    return songs;
  }, { ids, gdOnly, kuwoOnly });

  stage = 'playlist';
  await page.evaluate(async songs => {
    const { library } = await window.music.uiState();
    const entries = songs.map(song => ({ song, addedAt: Date.now() }));
    await window.music.saveLibrary({ ...library, lists: [{ id: 'backup-smoke', name: '备用音源验收', entries }] });
  }, songs);
  await page.reload();
  await ready();
  await page.locator('#sidebar-local-playlists').getByText('备用音源验收').click();
  const rows = page.locator('#playlist-tracks .track-row');
  await rows.last().waitFor();
  assert.deepEqual(await rows.evaluateAll(rows => rows.map(row => row.dataset.songId)), ids);
  assert.equal(await page.locator('#play-mode').getAttribute('data-mode'), 'linear');

  await page.evaluate(quick => {
    const audio = document.querySelector('#audio');
    const state = window.backupRun = { results: [], errors: 0, badRate: false };
    let start;
    let seeks = 0;
    let waits = 0;
    let jumped = false;
    audio.addEventListener('playing', () => { start ??= performance.now(); });
    audio.addEventListener('error', () => state.errors++, true);
    audio.addEventListener('ratechange', () => { if (audio.playbackRate !== 1) state.badRate = true; });
    audio.addEventListener('waiting', () => { if (start !== undefined) waits++; });
    audio.addEventListener('seeking', () => seeks++);
    if (quick) audio.addEventListener('timeupdate', () => {
      if (start !== undefined && !jumped && !audio.paused && audio.currentTime >= 1 && audio.duration > 10) {
        jumped = true;
        audio.currentTime = audio.duration - 3;
      }
    });
    // Capture before the player's ended handler loads the next song and resets played.
    audio.addEventListener('ended', event => {
      const played = audio.played;
      state.results.push({
        id: document.querySelector('#playlist-tracks .playing')?.dataset.songId,
        title: document.querySelector('#player-title').textContent,
        source: document.querySelector('#now-source').textContent,
        ended: event.isTrusted && audio.ended, length: audio.duration, end: audio.currentTime,
        elapsed: (performance.now() - start) / 1000, rate: audio.playbackRate, seeks, waits,
        ranges: Array.from({ length: played.length }, (_, i) => [played.start(i), played.end(i)]),
      });
      start = undefined;
      seeks = waits = 0;
      jumped = false;
    }, true);
  }, quick);

  console.log(JSON.stringify({ mode: quick ? 'start-and-tail' : 'continuous', gdOnly, ids }));
  await rows.first().locator('.track-select').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
  for (const [index, [id, length]] of tracks.entries()) {
    stage = 'play ' + id;
    await page.waitForFunction(index => {
      const run = window.backupRun;
      const audio = document.querySelector('#audio');
      return run.results.length > index || run.errors || !document.querySelector('#library-playback-status').hidden ||
        (!audio.paused && audio.currentTime > 0.2 && Number.isFinite(audio.duration));
    }, index, { polling: 250, timeout: 71_000 });
    console.log(JSON.stringify({ id, started: await page.evaluate(() => ({
      source: document.querySelector('#now-source').textContent,
      duration: document.querySelector('#audio').duration,
    })), requests: await app.evaluate(() => globalThis.backupRequests) }));
    await page.waitForFunction(index => {
      const run = window.backupRun;
      return run.results.length > index || run.errors || run.badRate || !document.querySelector('#library-playback-status').hidden;
    }, index, { polling: 300, timeout: (quick ? 0 : length * 1000) + 95_000 });
    const { results, errors, badRate } = await page.evaluate(() => window.backupRun);
    const result = results[index];
    console.log(JSON.stringify({ id, result, errors, badRate }));
    assert.equal(pageErrors + errors, 0);
    assert.equal(badRate, false);
    assert.ok(result?.ended, 'No natural media end for ' + id);
    assert.equal(result.id, id);
    assert.equal(result.title, songs[index].title);
    assert.match(result.source, gdOnly ? /GD/i : kuwoOnly ? /酷我|Kuwo/i : /酷我|Kuwo|GD/i);
    assert.equal(result.rate, 1);
    assert.ok(Math.abs(result.length - length) <= 3 && Math.abs(result.length - songs[index].durationMs / 1000) <= 3);
    assert.ok(Math.abs(result.end - result.length) < 0.25);
    assert.equal(result.seeks, quick ? 1 : 0);
    assert.equal(result.ranges.length, quick ? 2 : 1);
    assert.ok(result.ranges[0][0] < 0.25 && result.ranges[0][1] >= 0.9);
    assert.ok(Math.abs(result.ranges.at(-1)[1] - result.length) < 0.25);
    if (quick) assert.ok(result.ranges[1][0] <= result.length - 2.75);
    else assert.ok(result.elapsed >= result.length - 1);
  }
  stage = 'final state';
  assert.ok(await page.locator('#audio').evaluate(audio => audio.ended && audio.paused));
  const counts = await app.evaluate(() => globalThis.backupRequests);
  assert.ok(counts.kuwoLive + counts.gdLive > 0);
  if (gdOnly) assert.ok(counts.gdLive > 0 && !counts.kuwoLive);
  if (kuwoOnly) assert.ok(counts.gdMocked > 0 && counts.fishMocked > 0 && counts.kuwoLive > 0 && !counts.gdLive);
  if (quick && !gdOnly && !counts.direct && counts.kuwoSearches === tracks.length && !counts.gdLive) {
    stage = 'warm mapping';
    const provider = await page.evaluate(async id => {
      const result = await window.music.stream('netease', id);
      return result.ok && result.media?.backupSource;
    }, ids[0]);
    const warm = await app.evaluate(() => globalThis.backupRequests);
    assert.equal(provider, 'kuwo');
    assert.equal(warm.kuwoSearches, counts.kuwoSearches);
    assert.equal(warm.kuwoLive, counts.kuwoLive + 1);
    console.log('Warm mapping requested a fresh URL without another search');
  }
  console.log(JSON.stringify({ passed: tracks.length, quick, gdOnly, kuwoOnly }));
} catch (error) {
  // Avoid leaking temporary media URLs, cookies or upstream response bodies.
  console.error(JSON.stringify({ failed: stage, error: error.name, pageErrors,
    reason: stage === 'launch' ? error.message.split('\n')[0].replace(/https?:\S+/g, '').slice(0, 130) : undefined }));
  process.exitCode = 1;
} finally {
  try {
    if (app) console.log(JSON.stringify({ requests: await app.evaluate(() => globalThis.backupRequests) }));
  } finally {
    try { await app?.close(); }
    finally { await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
  }
}
