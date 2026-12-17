import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

// Optional live test. Use only the download-enabled Incompetech recording
// documented in docs/ATTRIBUTION.md. The smoke harness owns the entire profile.
export async function verifyLicensedDownload(app, page, profile) {
  const destination = path.join(profile, 'incompetech-sample.mp3');
  await page.locator('#nav-search').click();
  await page.locator('#search-input').fill('Fluffing a Duck Kevin MacLeod');
  await page.locator('#search-input').press('Enter');
  const track = page.locator('#search-results [data-song-id="3317828292"]');
  await track.waitFor();
  assert.equal(await track.locator('.track-title').innerText(), 'Fluffing a Duck');
  assert.match(await track.locator('.track-subtitle').innerText(), /Kevin MacLeod/);
  await track.locator('.track-select').click();
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return !document.querySelector('#library-playback-status').hidden || (!audio.paused && audio.currentTime > 0.2);
  }, null, { timeout: 50000 });
  assert.equal(await page.locator('#library-playback-status').isVisible(), false, 'Test recording currently unavailable');
  await page.locator('#play-toggle').click();
  await page.locator('#show-now').click();
  assert.match(await page.locator('#now-source').innerText(), /Incompetech/);
  assert.match(await page.locator('#now-attribution').innerText(), /Kevin MacLeod.*CC BY 4\.0/);
  assert.match(await page.locator('#now-license').innerText(), /creativecommons\.org\/licenses\/by\/4\.0/);
  const duration = await page.locator('#audio').evaluate(audio => audio.duration);
  assert.ok(Math.abs(duration - 67.368) < 1);
  const saveDialog = await app.evaluateHandle(({ app, dialog }, filePath) => {
    const path = process.getBuiltinModule('path');
    if (path.dirname(filePath) !== app.getPath('userData')) throw new Error('Not an isolated profile');
    const original = dialog.showSaveDialog;
    const calls = [];
    dialog.showSaveDialog = async (_owner, options) => {
      calls.push({ extension: path.extname(options.defaultPath), allowed: options.filters?.[0].extensions });
      return calls.length === 1 ? { canceled: true } : { canceled: false, filePath };
    };
    return { calls, restore: () => { dialog.showSaveDialog = original; } };
  }, destination);
  try {
    const download = page.locator('#download-track');
    await download.click();
    await page.locator('#download-status').filter({ hasText: '取消下载' }).waitFor();
    await assert.rejects(stat(destination), { code: 'ENOENT' });
    await download.click();
    await page.locator('#download-status').filter({ hasText: '已保存' }).waitFor({ timeout: 60000 });
    assert.deepEqual(await saveDialog.evaluate(handle => handle.calls), Array(2).fill({ extension: '.mp3', allowed: ['mp3'] }));
    const data = await readFile(destination);
    assert.ok(data.length > 100_000 && data.length < 8_000_000);
    const decoded = await page.evaluate(async base64 => {
      const raw = Uint8Array.from(atob(base64), byte => byte.charCodeAt(0));
      const context = new OfflineAudioContext(1, 1, 44100);
      const audio = await context.decodeAudioData(raw.buffer);
      return { duration: audio.duration, channels: audio.numberOfChannels,
        nonSilent: audio.getChannelData(0).some(sample => Math.abs(sample) > .01) };
    }, data.toString('base64'));
    assert.ok(decoded.nonSilent && decoded.channels >= 1);
    assert.ok(Math.abs(decoded.duration - duration) < 0.5);
    console.log('Incompetech attribution, cancel, save and MP3 decode passed:', data.length, 'bytes,', decoded.duration, 's');
  } finally {
    await saveDialog.evaluate(handle => handle.restore());
    await saveDialog.dispose();
    await page.locator('#close-now').click();
  }
}
