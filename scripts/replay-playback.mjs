// Explicit opt-in only. Resolve the saved IDs through the real player, without
// importing the live profile, plugins, session data or cached audio addresses.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { readPlaybackCases } from '../dist/main/playback-failures.js';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const [file, directory] = process.argv.slice(2);
if (!file || (directory && !path.isAbsolute(directory))) throw new Error('Expected cases file and optional absolute music folder');
const cases = (await readPlaybackCases(file)).reverse();
if (!cases.length) throw new Error('No valid playback cases');
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-replay-'));
let player;
let misses = 0;
let consecutiveErrors = 0;
try {
  if (directory) await writeFile(path.join(profile, 'local-playback.json'), JSON.stringify({ version: 1, directory }));
  player = await _electron.launch({ args: [project, '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'] });
  if (await player.evaluate(({ app }) => app.getPath('userData')) !== profile) throw new Error('Profile mismatch');
  const page = await player.firstWindow();
  page.setDefaultTimeout(20_000);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  // Replace only the search results. Never rely on a free-text search ranking
  // for identity. Stream selection, validation, retry and decoding remain real.
  await player.evaluate(({ app }) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider } = load('./dist/main/netease.js');
    globalThis.replayDurations = new Map();
    NeteaseProvider.prototype.search = async function (id) {
      const track = await this.song(id);
      if (track?.id !== id) return [];
      globalThis.replayDurations.set(id, track.durationMs);
      return [track];
    };
  });
  for (const [index, { id, reason }] of cases.entries()) {
    let stage = 'catalogue';
    try {
      const search = page.locator('#search-input');
      await search.fill(id);
      await search.press('Enter');
      const row = page.locator('#search-results [data-song-id="' + id + '"]');
      await row.waitFor();
      const duration = await player.evaluate((_, id) => globalThis.replayDurations.get(id), id);
      if (!duration) throw new Error();
      stage = 'playback';
      await page.evaluate(() => {
        const audio = document.querySelector('#audio');
        window.replayStarted = false;
        audio.addEventListener('playing', () => { window.replayStarted = true; }, { once: true });
      });
      const start = Date.now();
      await row.locator('.track-select').click();
      await page.waitForFunction(ms => {
        const a = document.querySelector('#audio');
        return window.replayStarted && !a.paused && a.currentTime > .1 && Math.abs(a.duration * 1000 - ms) <= 3000;
      }, duration);
      const elapsed = Date.now() - start;
      stage = 'tail';
      await page.evaluate(() => {
        const a = document.querySelector('#audio');
        a.currentTime = Math.max(0, a.duration - 3);
      });
      await page.waitForFunction(() => {
        const a = document.querySelector('#audio');
        return !a.paused && !a.seeking && a.currentTime > a.duration - 2.5;
      });
      await page.locator('#play-toggle').click();
      console.log(JSON.stringify({ index: index + 1, reason, ok: true, elapsed }));
      consecutiveErrors = 0;
    } catch {
      misses++;
      console.log(JSON.stringify({ index: index + 1, reason, ok: false, stage }));
      if (++consecutiveErrors >= 2) {
        console.log('Stopped after consecutive failures. Remaining:', cases.length - index - 1);
        break;
      }
    }
  }
  if (misses) process.exitCode = 1;
} finally {
  await player?.close();
  await rm(profile, { recursive: true, force: true });
}
