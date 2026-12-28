import assert from 'node:assert/strict';

// Keep the real IPC, queue and audio element. Only the isolated smoke process
// resolves synthetic NetEase tracks to the local WAV or a deliberate 404.
export async function verifyBackupRecovery(app, page) {
  const fixture = await app.evaluateHandle(({ app }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider, NeteasePlaybackError, NeteaseError } = requireApp('./dist/main/netease.js');
    const { BackupSources } = requireApp('./dist/shared/backup-sources.js');
    const { PlaybackPlanner } = requireApp('./dist/shared/playback-planner.js');
    const { PlayerSession } = requireApp('./dist/main/player-window.js');
    const provider = NeteaseProvider.prototype;
    const { search, song, stream, lyrics } = provider;
    const { resolve } = BackupSources.prototype;
    const { allowMedia } = PlayerSession.prototype;
    const songs = Array.from({ length: 14 }, (_, i) => String(91001 + i)).map(id => ({
      source: 'netease', id, title: 'Fixture ' + id, artist: 'MusiCop', album: 'QA', durationMs: 24000,
    }));
    provider.search = async () => songs.map(song => song.id === '91009' ? { ...song, durationMs: 0 } : song);
    provider.song = async id => songs.find(song => song.id === id);
    provider.lyrics = async () => ({ primary: '[00:00]Fixture', translated: '' });
    const wav = 'app://player/demo/morning.wav';
    const missing = 'app://player/demo/missing.wav';
    const short = 'https://fixture.invalid/short.wav';
    const { prepareNext } = PlaybackPlanner.prototype;
    const preparations = [];
    const official = [];
    PlaybackPlanner.prototype.prepareNext = function (id) {
      preparations.push(id);
      return prepareNext.call(this, id);
    };
    provider.stream = async id => {
      if (id >= '91009') {
        official.push(id);
        if (id === '91009') return short;
        if (id === '91010') return missing;
        if (id === '91011') throw new NeteaseError('网络故障', 503, true);
        if (id === '91012') throw new NeteaseError('网易云拒绝了本次请求。', 403);
        if (id === '91013') throw new NeteaseError('网易云请求过于频繁，请稍后再试。', 429);
        return wav;
      }
      if (id === '91007' || id === '91008') {
        official.push(id);
        return wav;
      }
      throw new NeteasePlaybackError('LOGIN_REQUIRED_FOR_FULL_STREAM', 'Fixture');
    };
    PlayerSession.prototype.allowMedia = function (url) {
      if (url === short) return allowMedia.call(this, url);
      if (url !== wav && url !== missing) throw new Error('Unexpected test media');
      return url;
    };
    const calls = [];
    const gates = {};
    for (const id of ['91002', '91003']) gates[id] = { waiting: Promise.withResolvers(), release: Promise.withResolvers() };
    BackupSources.prototype.resolve = async ({ id }, failed = []) => {
      calls.push([id, ...failed]);
      if (id >= '91009') return failed.length ? undefined : {
        url: wav, media: { providerName: 'Recovered', backupSource: 'gd', backupAttempts: ['gd'], durationMs: 24000 },
      };
      if (calls.length > 13) throw new Error('Unexpected recovery loop');
      if (failed.length === 3) return undefined;
      const order = ['fish', 'kuwo', 'gd'];
      // Gated tracks start after a Fish miss. 91004 has just GD left.
      const start = gates[id] || id === '91006' ? 1 : id === '91004' ? 2 : 0;
      const index = Math.max(start, failed.length);
      const source = order[index];
      if (source === 'gd' && gates[id]) {
        gates[id].waiting.resolve(true);
        await gates[id].release.promise;
      }
      const broken = id === '91004' || (source === 'kuwo' && id !== '91005');
      return { url: broken ? missing : wav, media: {
        providerName: source, backupSource: source, backupAttempts: order.slice(0, index + 1),
        durationMs: id === '91001' && source === 'fish' ? 36000 : 24000,
      } };
    };
    return { gates, calls, preparations, official, restore() {
      for (const gate of Object.values(gates)) gate.release.resolve();
      Object.assign(provider, { search, song, stream, lyrics });
      BackupSources.prototype.resolve = resolve;
      PlaybackPlanner.prototype.prepareNext = prepareNext;
      PlayerSession.prototype.allowMedia = allowMedia;
    } };
  });
  const select = id => page.locator(`#search-results [data-song-id="${id}"] .track-select`).click();
  const waitForRecovery = async id => {
    await select(id);
    assert.equal(await fixture.evaluate(({ gates }, id) => Promise.race([
      gates[id].waiting.promise, new Promise(done => setTimeout(() => done(false), 5000)),
    ]), id), true, 'Did not reach the final backup');
  };
  const release = id => fixture.evaluate(({ gates }, id) => gates[id].release.resolve(), id);
  try {
    await page.locator('#nav-search').click();
    await page.locator('#search-input').fill('潮线');
    await page.locator('#search-input').press('Enter');
    await select('91001');
    await page.waitForFunction(() => {
      const audio = document.querySelector('#audio');
      return document.querySelector('#now-source').textContent.includes('gd') && !audio.paused && audio.currentTime > 0.1;
    });

    await waitForRecovery('91002');
    await page.locator('#play-toggle').click();
    await release('91002');
    await page.waitForFunction(() => document.querySelector('#audio').duration === 24 && !document.querySelector('#play-toggle').hasAttribute('aria-busy'));
    assert.ok(await page.locator('#audio').evaluate(audio => audio.paused));

    await select('91004');
    await page.locator('#library-playback-login').waitFor();
    assert.ok(await page.locator('#library-playback-login').isEnabled());

    await select('91005');
    await page.waitForFunction(() => document.querySelector('#now-source').textContent.includes('fish') &&
      document.querySelector('#audio').currentTime > 1.1);
    // Simulate a truncated recording. Measure the first 'playing' event so
    // restarting from zero cannot pass just by waiting for the same position.
    const [before, resumed] = await page.locator('#audio').evaluate(audio => new Promise(resolve => {
      const before = audio.currentTime;
      const timer = setTimeout(() => resolve([before, -1]), 5000);
      audio.addEventListener('playing', () => {
        clearTimeout(timer);
        resolve([before, audio.currentTime]);
      }, { once: true });
      Object.defineProperty(audio, 'ended', { value: true, configurable: true });
      try { audio.dispatchEvent(new Event('ended')); }
      finally { delete audio.ended; }
    }));
    assert.ok(Math.abs(resumed - before) < 0.25, `Expected resume near ${before}s, got ${resumed}s`);
    assert.match(await page.locator('#now-source').textContent(), /kuwo/);

    // Swallow exactly one src assignment to simulate a CDN that never sends
    // metadata or an error. The next provider must play through the real element.
    await page.locator('#audio').evaluate(audio => {
      Object.defineProperty(audio, 'src', {
        configurable: true,
        set() { delete this.src; },
      });
    });
    await select('91006');
    await page.waitForFunction(() => document.querySelector('#now-source').textContent.includes('gd') &&
      document.querySelector('#audio').currentTime > 0.05, undefined, { timeout: 12_000 });

    await waitForRecovery('91003');
    await select('shore');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0.05);
    await release('91003');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0.35);
    assert.ok(await page.locator('#audio').evaluate(audio => audio.currentSrc.endsWith('/shore.wav') && !audio.paused));
    await page.locator('#play-toggle').click();
    assert.deepEqual(await fixture.evaluate(({ calls }) => calls), [
      ['91001'], ['91001', 'fish'], ['91001', 'fish', 'kuwo'],
      ['91002'], ['91002', 'fish', 'kuwo'], ['91004'], ['91004', 'fish', 'kuwo', 'gd'],
      ['91005'], ['91005', 'fish'], ['91006'], ['91006', 'fish', 'kuwo'], ['91003'], ['91003', 'fish', 'kuwo'],
    ]);
    console.log('Offline backup recovery, duration, bad media, pause, resume, guest login and stale response checks passed');
    await verifyNextPreparation(page, fixture, select);
    await verifyPrimaryRecovery(page, fixture, select);
  } finally {
    await fixture.evaluate(handle => handle.restore());
    await fixture.dispose();
  }
}

async function verifyPrimaryRecovery(page, fixture, select) {
  await fixture.evaluate(({ calls, official }) => { calls.length = official.length = 0; });
  const audio = page.locator('#audio');
  // A valid WAV with the wrong duration, served locally without app credentials.
  const wav = Buffer.alloc(44 + 11 * 8000, 128);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  const short = 'https://fixture.invalid/short.wav';
  await page.route(short, route => route.fulfill({ contentType: 'audio/wav', body: wav }));
  await audio.evaluate(media => {
    window.primaryStarts = [];
    media.addEventListener('playing', () => window.primaryStarts.push(media.duration));
  });
  try {
    for (const id of ['91009', '91010', '91011']) {
      await select(id);
      await page.waitForFunction(id => {
        const media = document.querySelector('#audio');
        return document.querySelector('#now-title').textContent === 'Fixture ' + id &&
          document.querySelector('#now-source').textContent.includes('Recovered') && !media.paused && media.currentTime > .05;
      }, id);
    }
    assert.deepEqual(await page.evaluate(() => window.primaryStarts), [24, 24, 24]);
    for (const [id, message] of [['91012', '拒绝'], ['91013', '过于频繁']]) {
      await select(id);
      await page.locator('#library-playback-status-text').filter({ hasText: message }).waitFor();
      assert.equal(await audio.getAttribute('src'), null);
    }
    await select('91014');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 1);
    const [before, after] = await audio.evaluate(media => new Promise(resolve => {
      const before = media.currentTime;
      const timer = setTimeout(() => resolve([before, -1]), 5000);
      media.addEventListener('playing', () => { clearTimeout(timer); resolve([before, media.currentTime]); }, { once: true });
      Object.defineProperty(media, 'ended', { value: true, configurable: true });
      try { media.dispatchEvent(new Event('ended')); } finally { delete media.ended; }
    }));
    assert.ok(Math.abs(before - after) < .25);
    await page.locator('#play-toggle').click();
    assert.deepEqual(await fixture.evaluate(({ calls }) => calls), [['91009'], ['91010'], ['91011'], ['91014']]);
    assert.deepEqual(await fixture.evaluate(({ official }) => official), ['91009', '91010', '91011', '91012', '91013', '91014']);
    console.log('Primary 11s clip, broken URL, outage and early end recovered. Refusal and rate limit stopped.');
  } finally {
    await page.unroute(short);
  }
}

async function verifyNextPreparation(page, fixture, select) {
  const audio = page.locator('#audio');
  const waitForTrack = id => page.waitForFunction(id => {
    const media = document.querySelector('#audio');
    return document.querySelector('#now-title').textContent === 'Fixture ' + id &&
      !media.paused && media.currentTime > 0.05 && media.currentTime < 3 && media.duration === 24;
  }, id);
  const advance = async (from, until) => {
    await audio.evaluate((media, start) => {
      media.playbackRate = 3;
      media.currentTime = start;
    }, from);
    await page.waitForFunction(end => {
      const media = document.querySelector('#audio');
      return !media.seeking && !media.paused && media.currentTime >= end;
    }, until);
  };
  // Flush the real IPC channel before inspecting the planner in the main process.
  const events = async () => {
    await page.evaluate(() => window.music.plugins());
    return fixture.evaluate(({ preparations }) => [...preparations]);
  };
  const toggle = page.locator('#play-toggle');
  const mode = page.locator('#play-mode');
  await select('91007');
  await waitForTrack('91007');
  await advance(18, 18.6);
  assert.deepEqual(await events(), [], 'Seeking into the final seconds must not prepare a track');
  await mode.click();
  await advance(11, 15);
  assert.deepEqual(await events(), [], 'Shuffle must not predict the next track');
  await mode.click();
  await mode.click();
  await advance(11, 15);
  assert.deepEqual(await events(), ['91008']);
  await toggle.click();
  assert.deepEqual(await events(), ['91008', '']);
  await toggle.click();
  await advance(11, 15);
  assert.deepEqual(await events(), ['91008', ''], 'Do not prepare twice after a pause and seek');

  await select('91007');
  await waitForTrack('91007');
  await fixture.evaluate(({ official }) => { official.length = 0; });
  await advance(11, 15);
  assert.deepEqual(await events(), ['91008', '', '91008']);
  await waitForTrack('91008');
  await toggle.click();
  await audio.evaluate(media => { media.playbackRate = 1; });
  assert.deepEqual(await events(), ['91008', '', '91008'], 'A natural handoff must not cancel its prepared track');
  assert.deepEqual(await fixture.evaluate(({ official }) => official), ['91008']);
  console.log('Next-track preparation, seek and shuffle guards, pause cancellation and natural handoff passed');

  await select('91007');
  await waitForTrack('91007');
  await fixture.evaluate(({ preparations, official }) => {
    preparations.length = 0;
    official.length = 0;
  });
  await advance(11, 15);
  await audio.evaluate(media => { media.playbackRate = 1; });
  assert.deepEqual(await events(), ['91008']);
  assert.deepEqual(await fixture.evaluate(({ official }) => official), ['91008']);
  assert.equal(await page.locator('#now-title').textContent(), 'Fixture 91007');
  await page.locator('#next-track').click();
  await waitForTrack('91008');
  await toggle.click();
  assert.deepEqual(await events(), ['91008'], 'Manual Next must not cancel the matching preparation');
  assert.deepEqual(await fixture.evaluate(({ official }) => official), ['91008'], 'Manual Next must not resolve twice');
  console.log('Manual Next reused the prepared official track without a second lookup.');
}
