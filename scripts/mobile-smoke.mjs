import { exposePlaylistAction } from './playlist-actions.mjs';
import { strict as assert } from 'node:assert';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { accessibilityAudit } from './accessibility.mjs';

const auditPage = await accessibilityAudit();

const root = fileURLToPath(new URL('../dist-mobile/', import.meta.url));
const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.ico': 'image/x-icon',
  '.wav': 'audio/wav', '.webp': 'image/webp', '.gz': 'application/gzip' };
const server = createServer(async (request, response) => {
  try {
    const name = new URL(request.url, 'http://127.0.0.1').pathname.slice(1) || 'index.html';
    if (!/^(demo\/)?[\w.-]+$/.test(name) || !types[path.extname(name)]) throw new Error();
    const bytes = await readFile(path.join(root, name));
    const headers = { 'Content-Type': types[path.extname(name)], 'Accept-Ranges': 'bytes' };
    const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(bytes.length - 1, Number(range[2] || bytes.length - 1));
      if (start > end) return response.writeHead(416).end();
      response.writeHead(206, { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length,
        'Content-Length': end - start + 1 }).end(bytes.subarray(start, end + 1));
    } else response.writeHead(200, { ...headers, 'Content-Length': bytes.length }).end(bytes);
  } catch { response.writeHead(404).end(); }
});

const capture = process.argv.find(arg => arg.startsWith('--screens='))?.slice(10);
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const channel = process.argv.find(arg => arg.startsWith('--channel='))?.slice(10);
const sizes = [[320,568], [375,667], [390,844], [430,932], [667,375], [844,390], [768,1024], [1024,768]];
// Windows can assign a loopback port in the browser's blocked IRC range.
// Pick a different ephemeral port before starting the browser in that case.
for (;;) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  if (port < 6665 || port > 6669) break;
  await new Promise(resolve => server.close(resolve));
}
const url = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await engine.launch({
    headless: true,
    ...(engine === chromium && { channel, args: ['--mute-audio'] }),
  });
  if (capture) await mkdir(capture, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN',
    isMobile: true, hasTouch: true, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  const layoutErrors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname);
  });
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text().slice(0, 160));
  });
  await page.addInitScript(() => {
    // The credential and public HTTP bridges use local fixtures. Bundles, WAVs, Vue views
    // and local storage are exercised in a clean browser context.
    window.webkit ??= {};
    window.webkit.messageHandlers ??= { bridge: {} };
    // Delay the initial account lookup to verify sign-in cannot race a restore.
    const restored = new Promise(resolve => { window.resumeAccount = resolve; });
    if (sessionStorage.accountChecked) window.resumeAccount();
    sessionStorage.accountChecked = '1';
    let signedIn = false;
    let verified = false;
    const liked = new Set(['610']);
    window.favoriteChanges = [];
    const candidate = 'qa-candidate';
    window.Capacitor = {
      PluginHeaders: [
        { name: 'MusiCopCredentials', methods: ['request', 'set', 'clear'].map(name => ({ name, rtype: 'promise' })) },
        { name: 'CapacitorHttp', methods: [{ name: 'get', rtype: 'promise' }] },
      ],
      nativePromise: async (plugin, method, options) => {
        if (plugin === 'CapacitorHttp' && method === 'get') {
          const endpoint = new URL(options.url);
          (window.alternateAttempts ??= []).push(endpoint.hostname);
          if (window.kuwoFixture && endpoint.hostname === 'oiapi.net') {
            const row = { rid: 'MUSIC_99', song: 'A very long test title · 测试歌曲', singer: 'Fixture artist',
              time: '24', album: 'Album' };
            const data = endpoint.searchParams.has('n')
              ? { ...row, id: 99, url: 'https://kw-er.kuwo.cn/fixture.mp3' } : { items: [row] };
            return { status: 200, data: JSON.stringify({ code: 1, data }) };
          }
          if (window.kuwoFixture && endpoint.hostname === 'music-api.gdstudio.xyz') {
            return { status: 200, data: { url: 'https://m7.music.126.net/fixture.mp3', br: 128, size: 384000 } };
          }
          return { status: 200, data: JSON.stringify({ code: 404, data: null }) };
        }
        if (plugin !== 'MusiCopCredentials') throw new Error('Unexpected bridge call');
        if (method === 'set' && verified && options.candidateId === candidate) { signedIn = true; return; }
        if (method === 'clear') { verified = signedIn = false; return; }
        if (method !== 'request') throw new Error('Unexpected method');
        const api = new URL(options.url);
        if (api.origin !== 'https://music.163.com') throw new Error('Unexpected destination');
        if (api.pathname === '/api/login/qrcode/unikey') return { status: 200, data: { code: 200, unikey: 'qa-key-for-ui' } };
        if (api.pathname === '/api/login/qrcode/client/login') return { status: 200, data: { code: 803 }, candidateId: candidate };
        if (api.pathname === '/api/nuser/account/get') {
          await restored;
          if (options.authenticated && options.candidateId === candidate) verified = true;
          if (!verified && !signedIn) return { status: 401, data: { code: 401 } };
          return { status: 200, data: { code: 200, profile: { userId: 602, nickname: 'Fixture' } } };
        }
        if (!options.authenticated) {
          const ok = body => ({ status: 200, data: { code: 200, ...body } });
          const id = 900;
          if (api.pathname === '/api/playlist/list') return ok({ playlists: [{ id, name: 'My playlist', trackCount: 3 }] });
          if (api.pathname === '/api/artist/top') return ok({ artists: [{ id, name: 'Some artist', musicSize: 12 }] });
          if (api.pathname === '/api/v1/artist/900') return ok({ artist: { id },
            hotSongs: [{ id: 9000, name: 'Demo', ar: [{ name: 'Artist' }], dt: 24000 }] });
          if (api.pathname === '/api/djradio/hot') return ok({ djRadios: [
            { id, name: 'Music radio '.repeat(6), dj: { nickname: 'Host' }, desc: 'About '.repeat(40), programCount: 42 },
          ] });
          if (api.pathname === '/api/dj/program/byradio') return ok({ programs: [
            { id: 999, name: 'First episode', radio: { id, name: 'Music radio' }, mainSong: { id: 9000, duration: 24000 } },
          ] });
        }
        if (api.pathname === '/api/toplist/detail' && !options.authenticated) {
          const tracks = Array.from({ length: 3 }, (_, i) => ({ first: 'Song ' + i, second: 'Artist' }));
          const list = Array.from({ length: 8 }, (_, i) => ({
            id: 900 + i, name: i === 4 ? 'Long chart '.repeat(8) : 'Chart ' + i, playCount: 1482700,
            updateFrequency: '每周五更新', trackCount: 3, tracks: i < 4 ? tracks : [],
          }));
          return { status: 200, data: { code: 200, list } };
        }
        if (api.pathname === '/api/v6/playlist/detail' && api.searchParams.get('id') === '900') {
          const tracks = Array.from({ length: 3 }, (_, i) => ({ id: 9000 + i, name: 'Song ' + i, ar: [{ name: 'Artist' }], dt: 24000 }));
          return { status: 200, data: { code: 200, playlist: { tracks } } };
        }
        if (options.authenticated && signedIn && api.pathname === '/api/song/like/get' && api.search === '?uid=602') {
          return { status: 200, data: { code: 200, ids: [...liked] } };
        }
        if (options.authenticated && signedIn && api.pathname === '/api/song/detail/' && api.searchParams.get('ids') === '[610]') {
          return { status: 200, data: { code: 200, songs: [{ id: 610, name: 'Private track', dt: 24000 }] } };
        }
        if (options.authenticated && signedIn && api.pathname === '/api/radio/like' &&
            ['?trackId=610&like=false','?trackId=610&like=true'].includes(api.search)) {
          window.favoriteChanges.push(api.search);
          if (api.searchParams.get('like') === 'true') liked.add('610');
          else liked.delete('610');
          return { status: 200, data: { code: 200 } };
        }
        if (api.pathname === '/api/user/playlist' && options.authenticated && signedIn) {
          return { status: 200, data: { code: 200, playlist: [{ id: 601, name: 'Fixture playlist', trackCount: 1 }], more: false } };
        }
        if (api.pathname === '/api/v6/playlist/detail' && options.authenticated && signedIn) {
          return { status: 200, data: { code: 200, playlist: { tracks: [{ id: 610, name: 'Private track', dt: 24000 }] } } };
        }
        if (api.pathname === '/api/song/lyric/v1') return { status: 200, data: { code: 200, lrc: { lyric: '[00:00.00]Fixture' } } };
        if (api.pathname === '/api/song/enhance/player/url') {
          if (options.authenticated !== signedIn) throw new Error('Account request mismatch');
          window.playbackAttempts = (window.playbackAttempts ?? 0) + 1;
          if (window.networkFailure) throw new Error('Offline');
          const [id] = JSON.parse(api.searchParams.get('ids'));
          return { status: 200, data: { code: 200, data: [{ id, code: 200, freeTrialInfo: { end: 30 } }] } };
        }
        if (api.pathname === '/api/cloudsearch/pc') {
          return { status: 200, data: { code: 200, result: { songs: [{ id: 6001, name: 'A very long test title · 测试歌曲',
            ar: [{ name: 'Fixture artist' }], al: { name: 'Album' }, dt: 24_000 }] } } };
        }
        throw new Error('Unexpected path');
      },
    };
  });
  async function inspect(label) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const { width, height } = page.viewportSize();
    const name = engine.name() + '-' + width + 'x' + height + '-' + label;
    const audit = await page.evaluate(() => {
      const issues = [];
      if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('document overflow');
      for (const node of document.querySelectorAll('.app-shell, .titlebar, .library, .view, .player, .playlist-actions, .track-list, .now-playing, .library-playback-status, .playback-status, dialog[open], .appearance-dialog-content')) {
        if (node.offsetWidth && node.scrollWidth > node.clientWidth + 2) issues.push((node.id || node.className) + ' width ' + node.scrollWidth + '/' + node.clientWidth);
      }
      const selector = document.querySelector('dialog[open]') ? 'dialog[open] button' :
        '.titlebar button, .player button, .view-header button, #charts-view button, .discover-view button, .track-row button, .playlist-actions button, .playback-actions button';
      for (const control of document.querySelectorAll(selector)) {
        const bounds = control.getBoundingClientRect();
        if (!bounds.width || !bounds.height) continue;
        if (bounds.left < -1 || bounds.right > innerWidth + 1) issues.push('off screen ' + (control.id || control.className));
        if (!document.querySelector('dialog[open]') && control.closest('.player') && bounds.bottom > innerHeight + 1) issues.push('player overflow ' + control.id);
        if (control.tagName === 'BUTTON' && !control.textContent.trim() && !control.getAttribute('aria-label')) issues.push('no label ' + control.id);
      }
      const toast = document.querySelector('#notice').getBoundingClientRect();
      for (const button of document.querySelectorAll('.playback-actions button')) {
        const rect = button.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const host = button.closest('.stage-song, .library-playback-status').getBoundingClientRect();
        if (rect.top < Math.max(0, host.top) - 1 || rect.bottom > Math.min(innerHeight, host.bottom) + 1) {
          issues.push('clipped playback action ' + button.id);
        }
        if (toast.width && rect.top < toast.bottom && rect.bottom > toast.top && rect.left < toast.right && rect.right > toast.left) {
          issues.push('notice overlaps playback action ' + button.id);
        }
      }
      return [...new Set(issues)];
    });
    if (audit.length) { console.warn(name, audit); layoutErrors.push([name, audit]); }
    await auditPage.run(page, name, layoutErrors);
    if (capture) {
      // Playwright WebKit injects an inline stylesheet on page.screenshot, blocked
      // by the app's CSP. Capture its accessibility tree without weakening CSP.
      await writeFile(path.join(capture, name + '.aria.yml'), await page.locator('body').ariaSnapshot());
      if (engine === chromium) await page.screenshot({ path: path.join(capture, name + '.png'), caret: 'initial' });
    }
  }
  const ready = () => page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await page.goto(url);
  await ready().catch(error => { console.error(errors); throw error; });
  assert.equal(await page.locator('html').getAttribute('data-platform'), 'ios');
  for (const id of ['window-close', 'nav-plugins', 'app-update', 'window-mini', 'desktop-lyrics-toggle']) {
    assert.ok(await page.locator('#' + id).isHidden(), id + ' should be hidden');
  }
  await page.waitForFunction(() => Array.from(document.querySelectorAll('#search-results img')).filter(img => img.naturalWidth > 0).length === 3);
  assert.match(await page.locator('#play-toggle').evaluate(node => getComputedStyle(node, '::before').webkitMaskImage), /data:image\/svg/);
  assert.ok(await page.getByRole('button', { name: /^播放.*晨间来信.*MusiCop/ }).first().isVisible());
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await inspect('home');
    await page.locator('#app-settings').tap();
    await inspect('settings');
    await page.locator('#appearance-settings-dialog .appearance-close').tap();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#account-button').tap();
  assert.ok(await page.locator('#start-login').isDisabled());
  await page.locator('#close-account').tap();
  await page.locator('#account-button').tap();
  assert.ok(await page.locator('#start-login').isDisabled());
  await page.evaluate(() => window.resumeAccount());
  await page.locator('#start-login').tap();
  await page.waitForFunction(() => document.querySelector('#qr-image').naturalWidth > 0);
  await page.locator('#account-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#account-name').textContent(), 'Fixture');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('#app-settings').tap();
  await page.locator('.appearance-tab').last().tap();
  await inspect('favorite-settings');
  await page.locator('#favorite-settings [data-mode="cloud"]').tap();
  await page.locator('#favorite-settings .fav-save').tap();
  await page.locator('#favorite-settings .fav-feedback').waitFor();
  await page.locator('#appearance-settings-dialog .appearance-close').tap();
  await page.locator('#nav-collection').tap();
  await page.locator('#collection-results .row-favorite[data-heart="saved"]').waitFor();
  await inspect('favorite-cloud');
  await exposePlaylistAction(page, '#favorite-merge-open');
  await page.locator('#favorite-merge-open').tap();
  await page.locator('#favorite-setup .fav-merge-choice input:checked').waitFor();
  await page.locator('#favorite-setup .fav-save').tap();
  await page.locator('#collection-results [data-origin="cloud"]').waitFor();
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await exposePlaylistAction(page, '#favorite-filters');
    await inspect('favorite-filters');
    const fit = await page.evaluate(() => [...document.querySelectorAll(
      '#favorite-filters button, #collection-results .fav-origin, #collection-results .track-title',
    )].every(node => node.clientWidth && node.scrollWidth <= node.clientWidth + 1));
    assert.equal(fit, true, 'favorite filters and origin labels at ' + width);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await exposePlaylistAction(page, '#favorite-filters [data-filter="local"]');
  await page.locator('#favorite-filters [data-filter="local"]').tap();
  await page.locator('#collection-message').waitFor();
  await exposePlaylistAction(page, '#favorite-filters [data-filter="cloud"]');
  await page.locator('#favorite-filters [data-filter="cloud"]').tap();
  await page.locator('#collection-results [data-origin="cloud"]').waitFor();
  await exposePlaylistAction(page, '#favorite-configure');
  await page.locator('#favorite-configure').tap();
  await page.locator('#favorite-setup [data-mode="local"]').tap();
  await page.locator('#favorite-setup .fav-merge-choice input').tap();
  await page.locator('#favorite-setup .fav-save').tap();
  await page.locator('#collection-results .row-favorite[data-heart="empty"]').tap();
  await page.locator('#collection-results [data-origin="common"]').waitFor();
  await exposePlaylistAction(page, '#favorite-filters [data-filter="common"]');
  await page.locator('#favorite-filters [data-filter="common"]').tap();
  assert.equal(await page.locator('#collection-results .track-row').count(), 1);
  await page.locator('#collection-results .row-favorite').tap();
  await page.locator('#collection-message').waitFor();
  assert.deepEqual(await page.evaluate(() => window.favoriteChanges), []);
  await exposePlaylistAction(page, '#favorite-configure');
  await page.locator('#favorite-configure').tap();
  await page.locator('#favorite-setup [data-mode="cloud"]').tap();
  await page.locator('#favorite-setup .fav-save').tap();
  await exposePlaylistAction(page, '#favorite-filters');
  await page.locator('#favorite-filters').waitFor({ state: 'hidden' });
  await page.locator('#collection-more-actions').tap();
  await page.locator('#collection-results .row-favorite[data-heart="saved"]').waitFor();
  console.log('Mobile merged source tabs, local-only edits and per-row labels passed.');
  await exposePlaylistAction(page, '#favorite-sync');
  await page.locator('#favorite-sync').tap();
  await page.locator('#favorite-setup [data-mode="both"] input:checked').waitFor();
  await page.locator('#favorite-setup .fav-save').tap();
  await page.locator('#collection-results .row-favorite[data-heart="partial"]').waitFor();
  await exposePlaylistAction(page, '#favorite-sync');
  await page.locator('#favorite-sync').tap();
  const preview = page.locator('#favorite-sync-dialog[data-stage="preview"]');
  await preview.locator('[data-sync-id="610"][data-to="local"] input:checked').waitFor();
  for (const [width,height] of sizes) {
    await page.setViewportSize({ width, height });
    await inspect('favorite-sync');
    const fit = await preview.evaluate(node => {
      const footer = node.querySelector('footer').getBoundingClientRect();
      return footer.bottom <= innerHeight && footer.top > node.querySelector('header').getBoundingClientRect().bottom &&
        [...node.querySelectorAll('button,.sync-workspace,.sync-track')].every(el => el.scrollWidth <= el.clientWidth + 1);
    });
    assert.equal(fit, true, 'sync preview at ' + width);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('#sync-review').tap();
  await inspect('favorite-review');
  assert.deepEqual(await page.evaluate(() => window.favoriteChanges), []);
  await page.locator('#sync-apply').tap();
  await page.locator('#favorite-sync-dialog[data-result="done"] #sync-close').tap();
  await page.locator('#collection-results [data-origin="common"]').waitFor();
  await exposePlaylistAction(page, '#favorite-sync');
  await page.locator('#favorite-sync').tap();
  await preview.waitFor();
  assert.equal(await preview.locator('#sync-review, #sync-apply, #sync-clear').count(), 0);
  await preview.locator('#sync-cancel').tap();
  await page.locator('#collection-results .row-favorite').tap();
  await page.locator('#favorite-manage [data-action="removeCloud"]').tap();
  await page.locator('#collection-results [data-origin="local"]').waitFor();
  await exposePlaylistAction(page, '#favorite-sync');
  await page.locator('#favorite-sync').tap();
  const conflict = preview.locator('[data-reason="separated"][data-to="cloud"] input');
  await conflict.waitFor();
  assert.equal(await conflict.isChecked(), false);
  await conflict.tap();
  await page.locator('#sync-review').tap();
  await page.locator('#sync-apply').tap();
  await page.locator('#favorite-sync-dialog[data-result="done"] #sync-close').tap();
  assert.deepEqual(await page.evaluate(() => window.favoriteChanges), ['?trackId=610&like=false','?trackId=610&like=true']);
  await page.locator('#collection-results .row-favorite').tap();
  await page.locator('#favorite-manage [data-action="removeLocal"]').tap();
  await page.locator('#collection-results [data-origin="cloud"]').waitFor();
  await exposePlaylistAction(page, '#favorite-configure');
  await page.locator('#favorite-configure').tap();
  await page.locator('#favorite-setup [data-mode="cloud"]').tap();
  await page.locator('#favorite-setup .fav-save').tap();
  await page.locator('#collection-results .row-favorite[data-heart="saved"]').waitFor();
  console.log('Mobile two-way sync, read-only preview, explicit conflict repair and eight viewports passed.');
  await page.locator('#collection-results .row-favorite').tap();
  await page.locator('#collection-message').waitFor();
  assert.deepEqual(await page.evaluate(() => window.favoriteChanges),
    ['?trackId=610&like=false','?trackId=610&like=true','?trackId=610&like=false']);
  await exposePlaylistAction(page, '#favorite-configure');
  await page.locator('#favorite-configure').tap();
  await inspect('favorite-chooser');
  await page.locator('#favorite-setup [data-mode="local"]').tap();
  await page.locator('#favorite-setup .fav-save').tap();
  await page.locator('#favorite-setup').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 844 });
  console.log('Mobile cloud collection, explicit removal and mode switching passed.');
  await page.locator('#nav-charts').tap();
  await page.locator('.chart-card').first().waitFor();
  assert.equal(await page.locator('.chart-card').count(), 8);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await inspect('charts');
    assert.ok(await page.locator('.chart-open').first().evaluate(el => {
      const rect = el.getBoundingClientRect();
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return el.contains(center);
    }), 'Chart cover center reachable at ' + width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.chart-open').first().tap();
  await page.locator('#playlist-tracks [data-rank="3"]').waitFor();
  await page.locator('#playlist-filter').fill('Song 2');
  assert.equal(await page.locator('#playlist-tracks .track-digit').innerText(), '3');
  await inspect('chart-detail');
  await exposePlaylistAction(page, '#playlist-back');
  await page.locator('#playlist-back').tap();
  assert.equal(await page.locator('#nav-charts').getAttribute('aria-current'), 'page');
  console.log('Mobile public charts, preserved rank, filters and navigation passed.');
  assert.ok(await page.locator('#nav-files').isHidden());
  for (const [tab, card, detail] of [
    ['square', '.square-card .chart-open', '#playlist-tracks .track-row'],
    ['artists', '.artist-card', '.artist-detail .track-row'],
    ['podcasts', '.podcast-card', '.podcast-detail .track-row'],
  ]) {
    await page.locator('#nav-' + tab).tap();
    await page.locator(card).first().waitFor();
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await inspect(tab);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(card).first().tap();
    await page.locator(detail).first().waitFor();
    for (const [width, height] of sizes.slice(0, 3)) {
      await page.setViewportSize({ width, height });
      await inspect(tab + '-detail');
    }
    await exposePlaylistAction(page, tab === 'square' ? '#playlist-back' : '#' + tab + '-view .catalog-back');
    await page.locator(tab === 'square' ? '#playlist-back' : '#' + tab + '-view .catalog-back').tap();
    await page.locator(card).first().waitFor();
  }
  console.log('Mobile playlist, artist and podcast discovery and details passed.');
  await page.locator('#nav-playlists').tap();
  await page.locator('#playlist-results').getByText('Fixture playlist', { exact: true }).tap();
  await page.locator('#playlist-tracks').getByText('Private track', { exact: true }).waitFor();
  await inspect('account-playlist');
  await page.locator('#playlist-tracks .track-select').tap();
  await page.locator('#library-playback-status').waitFor();
  assert.match(await page.locator('#library-playback-status-text').innerText(), /当前账号.*试听.*备用音源/);
  assert.ok(await page.locator('#library-playback-login').isHidden());
  const fish = ['musicapi.haitangw.net', 'music.haitangw.cc'];
  const gd = 'music-api.gdstudio.xyz';
  // The private fixture lacks artist and album. Never search Kuwo by title alone.
  assert.deepEqual(await page.evaluate(() => window.alternateAttempts), [gd, ...fish]);
  await inspect('account-preview');
  await page.locator('#nav-search').tap();
  assert.equal(await page.locator('#playlist-tracks .track-row').count(), 0);
  // Mixing in a local track must not make it part of the account queue.
  await page.locator('#search-results .row-options').first().tap();
  await page.locator('#action-body .action-choice').nth(1).tap();
  await page.locator('#account-button').tap();
  await page.locator('#sign-out').tap();
  await page.locator('#account-dialog').waitFor({ state: 'hidden' });
  await page.locator('#playlist-results').getByText('Fixture playlist', { exact: true }).waitFor({ state: 'detached' });
  await page.locator('#nav-back').tap();
  await page.locator('#playlist-catalog').waitFor();
  assert.ok(await page.locator('#playlist-detail').isHidden());
  assert.equal(await page.locator('#playlist-title').textContent(), '');
  assert.equal(await page.getByText('Private track', { exact: true }).count(), 0);
  assert.ok(await page.locator('#library-playback-status').isHidden());
  assert.ok(await page.locator('#audio').evaluate(a => a.paused && !a.getAttribute('src')));
  await page.locator('#show-queue').tap();
  assert.equal(await page.locator('#queue-results .track-row').count(), 1);
  assert.equal(await page.locator('#queue-results .track-row').getAttribute('data-source'), 'demo');
  await page.locator('#close-queue').tap();
  await page.locator('#nav-search').tap();
  if (capture) await page.locator('#notice').waitFor({ state: 'hidden' });
  await page.locator('#search-results .track-select').first().tap();
  await page.waitForFunction(() => {
    const audio = document.querySelector('#audio');
    return audio.duration === 24 && audio.currentTime > 0.1 && !audio.paused;
  }).catch(async error => {
    console.error('Audio probe', await page.locator('#audio').evaluate(node => [node.readyState, node.networkState, node.error?.message]), errors);
    throw error;
  });
  await page.locator('#play-toggle').tap();
  await page.waitForFunction(() => document.querySelector('#audio').paused);
  await page.locator('#show-now').tap();
  await page.locator('#lyrics-scroll .lyric-line.active').waitFor();
  await page.locator('#lyrics-scroll .lyric-line').nth(1).tap();
  await page.waitForFunction(() => document.querySelector('#audio').currentTime >= 6);
  await page.locator('#play-toggle').tap();
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await inspect('now');
    await page.locator('#now-settings').tap();
    const panel = page.locator('#player-settings-dialog');
    await panel.waitFor();
    assert.equal(await panel.locator('nav button').count(), 8);
    assert.ok(await panel.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const inner = node.querySelector('.rnp-settings-menu-inner');
      return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight &&
        inner.scrollWidth <= inner.clientWidth + 1 && node.scrollWidth <= node.clientWidth + 1;
    }), 'Player panel must fit ' + width + 'x' + height);
    await inspect('now-settings');
    await page.locator('#now-settings').tap();
    await panel.waitFor({ state: 'hidden' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#now-settings').tap();
  await page.locator('[data-setting="exclusive-modes"] button[value="lyric-only"]').tap();
  await page.locator('#rnp-center-lyric').tap();
  assert.equal(await page.locator('.lyric-line.active').evaluate(el => getComputedStyle(el).textAlign), 'center');
  await page.locator('[data-setting="exclusive-modes"] button[value="all"]').tap();
  await page.locator('#now-settings').tap();
  await page.locator('#close-now').tap();
  await page.locator('#show-queue').tap();
  assert.equal(await page.locator('#queue-results .track-row').count(), 3);
  await page.locator('#queue-results .row-remove').last().tap();
  assert.equal(await page.locator('#queue-results .track-row').count(), 2);
  await inspect('queue');
  await page.locator('#close-queue').tap();
  await page.locator('#search-input').fill('Fixture');
  await page.locator('#search-input').press('Enter');
  await page.locator('[data-song-id="6001"] .track-select').waitFor();
  await inspect('search');
  await page.locator('#search-results .row-options').first().tap();
  await page.locator('#action-body .action-choice').first().tap();
  await page.locator('#action-body .action-choice').first().tap();
  await page.locator('#action-back').tap();
  await page.locator('#action-body .action-choice').first().tap();
  await page.locator('#new-list-name').fill('我的歌单');
  await page.locator('#action-body .primary-button').tap();
  await page.locator('#nav-playlists').tap();
  await page.locator('#catalog-local .nav-button').first().tap();
  await page.locator('#playlist-tracks .track-select').waitFor();
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await inspect('playlist');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#app-settings').tap();
  await page.locator('#appearance-settings-dialog .appearance-tab').first().tap();
  await page.locator('#appearance-settings-dialog').getByText('English', { exact: true }).tap();
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await page.locator('#appearance-settings-dialog').getByText('Dark', { exact: true }).first().tap();
  await inspect('dark-settings');
  await page.reload();
  await ready();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.waitForFunction(() => document.querySelector('#search-input').placeholder === 'Song, artist, or album');
  assert.equal(await page.locator('label[for="search-input"]').textContent(), 'Song, artist, or album');
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForFunction(() => document.querySelector('#search-input').placeholder === 'Search songs, artists, or albums');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.getByRole('button', { name: /^Play.*晨间来信.*MusiCop/ }).first().isVisible());
  await inspect('dark-home');
  await page.locator('#nav-playlists').tap();
  await page.locator('#catalog-local .nav-button').filter({ hasText: '我的歌单' }).tap();
  await page.locator('#playlist-tracks .row-options').tap();
  await page.locator('#action-body .action-danger').tap();
  await inspect('confirm');
  await page.locator('#action-cancel').tap();
  await page.locator('#action-close').tap();
  assert.equal(await page.locator('#playlist-tracks .track-select').count(), 1);
  await page.locator('#playlist-tracks .row-options').tap();
  await page.locator('#action-body .action-danger').tap();
  await page.locator('#action-confirm').tap();
  await page.locator('#playlist-detail-message').waitFor();
  assert.equal(await page.locator('#playlist-tracks .track-select').count(), 0);
  await exposePlaylistAction(page, '#playlist-pin');
  await page.locator('#playlist-pin').tap();
  await page.locator('#action-body .action-danger').tap();
  await page.locator('#action-confirm').tap();
  await page.locator('#no-local-lists').waitFor();
  assert.equal(await page.locator('#catalog-local .nav-button').count(), 0);
  await page.locator('#search-input').fill('Fixture');
  await page.locator('#search-input').press('Enter');
  await page.locator('#search-results [data-song-id="6001"] .track-select').tap();
  await page.locator('#library-playback-login').waitFor();
  assert.match(await page.locator('#library-playback-status-text').innerText(), /guests.*preview.*alternate/);
  const allSources = [gd, ...fish, 'oiapi.net', 'search.kuwo.cn'];
  assert.deepEqual(await page.evaluate(() => window.alternateAttempts), allSources);
  for (const [width, height] of [[320,568], [390,844], [667,375], [768,1024]]) {
    await page.setViewportSize({ width, height });
    await inspect('guest-preview');
    await page.locator('#show-now').tap();
    await inspect('preview-now');
    await page.locator('#close-now').tap();
  }
  await page.evaluate(() => { window.networkFailure = true; });
  await page.locator('#library-playback-retry').tap();
  await page.locator('#library-playback-status-text').filter({ hasText: 'Check your connection' }).waitFor();
  assert.ok(await page.locator('#library-playback-login').isHidden());
  await page.evaluate(() => { window.networkFailure = false; });
  await page.locator('#show-now').tap();
  await page.locator('#playback-retry').tap();
  await page.locator('#playback-login').waitFor();
  assert.equal(await page.evaluate(() => window.playbackAttempts), 3);
  assert.deepEqual(await page.evaluate(() => window.alternateAttempts), [...allSources, ...allSources, ...allSources]);
  // Test the native HTTP bridge contract without requesting external media.
  const backup = await page.evaluate(async () => {
    window.kuwoFixture = true;
    window.alternateAttempts = [];
    const first = await window.music.stream('netease', '6001');
    const initial = await window.music.stream('netease', '6001', first.media.backupAttempts);
    const repeat = await window.music.stream('netease', '6001');
    const cached = await window.music.stream('netease', '6001', repeat.media.backupAttempts);
    const denied = await window.music.stream('netease', '6001', cached.media.backupAttempts);
    return [first.media.backupSource, initial.media.backupSource, repeat.media.backupSource, cached.media.backupSource,
      denied.code, window.alternateAttempts];
  });
  assert.deepEqual(backup, ['gd', 'kuwo', 'gd', 'kuwo', 'LOGIN_REQUIRED_FOR_FULL_STREAM',
    [gd, ...fish, 'oiapi.net', 'oiapi.net', gd, ...fish, 'oiapi.net', 'search.kuwo.cn']]);
  await page.locator('#close-now').tap();
  await page.locator('#nav-search').tap();
  await page.locator('#search-results .track-select').first().tap();
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0.1);
  await page.locator('#play-toggle').tap();
  assert.ok(await page.locator('#library-playback-status').isHidden());
  auditPage.report();
  assert.deepEqual(errors, []);
  assert.deepEqual(layoutErrors, []);
  console.log(engine.name(), 'mobile QR/account fixture, audio, lyrics, queue, search fixture, local library, settings and layouts passed:', sizes.length, 'viewports');
} finally {
  try { await browser?.close(); } finally { await new Promise(resolve => server.close(resolve)); }
}
