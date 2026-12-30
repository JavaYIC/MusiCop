import { clickControl, exposePlaylistAction } from './playlist-actions.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const exe = process.argv.find(arg => arg.startsWith('--exe='))?.slice(6);
const profile = await mkdtemp(path.join(tmpdir(), 'musicop-favorites-'));
const file = path.join(profile, 'ui-state.json');
const read = async () => JSON.parse(await readFile(file, 'utf8'));
const errors = [];
let app, page;
const click = selector => clickControl(page, selector);
const wait = async selector => {
  await exposePlaylistAction(page, selector);
  await page.locator(selector).first().waitFor();
};
const hidden = async selector => {
  if (selector === '#favorite-filters') {
    await exposePlaylistAction(page, selector);
    await page.locator(selector).waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    return;
  }
  await page.locator(selector).first().waitFor({ state: 'hidden' });
};
const song = id => ({ source: 'netease', id: String(id), title: 'Test Song ' + id, artist: 'Tester', album: 'Test', durationMs: 24000 });
const row = id => '#collection-results [data-song-id="' + id + '"]';
const popup = '#favorite-setup';
const manage = '#favorite-manage';
const settings = '#favorite-settings';
const mode = (box, choice) => box + ' [data-mode="' + choice + '"]';
const press = async (box, choice) => {
  await click(mode(box, choice));
  await click(box + ' .fav-save');
};
const state = async action => app.evaluate(({}, action) => {
  const data = globalThis.favoriteSmoke;
  if (action) Object.assign(data, action);
  return { writes: data.writes, reads: data.reads, details: data.details, user: data.user, files: data.files, visited: data.visited };
}, action);

async function launch(user = null) {
  app = await _electron.launch({
    executablePath: exe,
    args: [...(exe ? [] : [root]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile },
    timeout: 20000,
  });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  // A transient provider lives in this isolated Electron process only. Retain the
  // real IPC, account checks, favorite provider methods, store, UI and audio engine.
  await app.evaluate(({ app }, user) => {
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const provider = load('./dist/main/netease.js').NeteaseProvider.prototype;
    const planner = load('./dist/shared/playback-planner.js').PlaybackPlanner.prototype;
    const { demoAudioPath } = load('./dist/shared/demo.js');
    const data = globalThis.favoriteSmoke = {
      user, next: '11', writes: [], reads: 0, details: [], reject: false, offline: false, files: [], visited: 0,
      libs: { 11: new Set(['40', '41']), 22: new Set(['90']) },
    };
    const item = id => ({ source: 'netease', id: String(id), title: 'Test Song ' + id, artist: 'Tester', album: 'Test', durationMs: 24000 });
    const ok = body => ({ status: 200, body: { code: 200, ...body } });
    const list = { id: 801, name: '自建甲', userId: '11', specialType: 0, subscribed: false };
    const client = {
      async user_playlist() {
        data.visited++;
        return ok({ more: false, playlist: [
          { ...list, id: 800, name: '喜欢的音乐', specialType: 5 },
          { ...list, id: 802, userId: '22', name: '订阅' }, { ...list, trackCount: data.files.length },
        ] });
      },
      async playlist_detail() {
        return ok({ playlist: { ...list, trackCount: data.files.length, trackIds: data.files.map(([, id]) => ({ id })) } });
      },
      async playlist_track_add({ pid, ids }) { data.files.push([pid, ids]); return ok({}); },
      async likelist({ uid }) {
        data.reads++;
        if (data.offline || uid !== data.user) throw new Error('offline');
        if (data.large) return ok({ ids: Array.from({ length: 203 }, (_, i) => i + 2000) });
        return ok({ ids: [...data.libs[uid]] });
      },
      async song_detail({ ids }) {
        data.details.push(ids.split(',').length);
        return ok({ songs: ids.split(',').reverse().map(id => ({
          id: Number(id), name: 'Test Song ' + id, ar: [{ name: 'Tester' }], al: { name: 'Test' }, dt: 24000,
        })) });
      },
      async like({ id, like }) {
        data.writes.push([data.user, id, like]);
        if (data.reject) return ok({ code: 503 });
        if (like === 'true') data.libs[data.user].add(id);
        else if (like === 'false') data.libs[data.user].delete(id);
        else throw new Error('wrong encoding');
        return ok({});
      },
    };
    provider.account = async function () {
      this.client = () => client;
      this.profile = data.user ? { id: data.user, name: 'Fixture ' + data.user } : undefined;
      this.cookie = data.user ? 'synthetic' : undefined;
      return this.profile ?? null;
    };
    provider.qrStart = async () => ({ sessionId: '00000000-0000-4000-8000-000000000000', image: '' });
    provider.qrCheck = async function () {
      data.user = data.next;
      return { status: 'confirmed', account: await this.account() };
    };
    provider.logout = async function () { data.user = null; await this.account(); };
    provider.qrCancel = () => {};
    provider.searchHint = async () => undefined;
    provider.homeFM = provider.homeDaily = provider.homeNewSongs = async () => [item(40), item(55), item(56)];
    provider.homePlaylists = provider.playlists = async () => [];
    provider.lyrics = async () => ({ primary: '', translated: '' });
    provider.search = async () => [item(55), item(56), item(57)];
    planner.play = async () => ({ ok: true, url: 'app://player/' + demoAudioPath('morning') });
    planner.prepareNext = () => {};
  }, user);
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.name + ': ' + error.message.slice(0, 90)));
  page.setDefaultTimeout(9000);
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true' && !document.querySelector('#main-favorite').disabled);
}

async function exit() {
  const closed = app.waitForEvent('close', { timeout: 12000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('app://player')).close());
  await closed;
  app = undefined;
}

async function checkLayout(selector) {
  await wait(selector);
  const valid = await page.locator(selector).evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= innerWidth + 1 &&
      node.scrollWidth <= node.clientWidth + 1 &&
      [...node.querySelectorAll('button, label, p')].every(child => child.scrollWidth <= child.clientWidth + 1);
  });
  assert.ok(valid, 'clipped ' + selector);
}

async function search() {
  await page.locator('#search-input').fill('test');
  await page.locator('#search-input').press('Enter');
  await wait('#search-results [data-song-id="55"]');
}

const filter = value => '#favorite-filters [data-filter="' + value + '"]';
const origin = (id, name) => row(id) + ' [data-origin="' + name + '"]';
const idsIn = selector => page.locator(selector + ' .track-row').evaluateAll(rows => rows.map(node => node.dataset.songId));
const menuFavorite = '#track-menu [data-command="favorite"]';
async function context(id, heart, hint) {
  if (await page.locator('#collection-options').isVisible()) await page.keyboard.press('Escape');
  await page.locator(row(id) + ' .track-title').click({ button: 'right' });
  await wait(menuFavorite);
  assert.equal(await page.locator(menuFavorite).getAttribute('data-heart'), heart);
  assert.equal(await page.locator(menuFavorite + ' small').textContent(), hint);
  assert.equal(await page.locator('#track-menu strong').textContent(), await page.locator(row(id) + ' .track-title').innerText());
}
const counts = async expected => {
  await page.waitForFunction(values => {
    const labels = [...document.querySelectorAll('#favorite-filters .fav-count')].map(node => node.textContent);
    return JSON.stringify(labels) === JSON.stringify(values.map(String));
  }, expected);
};

async function checkSyncUi() {
  const profileState = await read();
  const original = profileState.library;
  const demo = original.liked.find(entry => entry.song.source === 'demo');
  assert.ok(demo);
  profileState.favoriteModes['11'] = 'local';
  delete profileState.favoriteMerge;
  delete original.favoriteSync;
  original.liked = [song(40), song(45), song(46), { ...song(49), title: song(42).title }]
    .map(item => ({ song: item, addedAt: 1000 })).concat(demo);
  await writeFile(file, JSON.stringify(profileState));
  const dialog = '#favorite-sync-dialog';
  const stage = value => dialog + '[data-stage="' + value + '"]';
  const result = value => dialog + '[data-result="' + value + '"]';
  const item = id => dialog + ' [data-sync-id="' + id + '"]';
  const group = key => dialog + ' button[data-group="' + key + '"]';
  const remote = list => app.evaluate(({}, values) => { globalThis.favoriteSmoke.libs['11'] = new Set(values); }, list);
  const openPreview = async () => { await click('#favorite-sync'); await wait(stage('preview')); };
  const selected = async id => page.locator(item(id) + ' input').isChecked();
  const groupCounts = async expected => {
    assert.deepEqual(await page.locator(dialog + ' .sync-groups strong').allTextContents(), expected.map(String));
  };
  await launch('11');
  await click('#nav-collection');
  await wait(row(45));
  await click('#favorite-sync');
  await wait(mode(popup, 'both') + ' input:checked');
  await checkLayout(popup);
  await page.keyboard.press('Escape');
  await hidden(popup);
  assert.equal((await state()).reads, 0);
  assert.equal((await read()).favoriteModes['11'], 'local');
  await remote(['40','41','42','43']);
  await click('#favorite-sync');
  await click(popup + ' .fav-save');
  await hidden(popup);
  await wait(origin(41, 'cloud'));
  await openPreview();
  await groupCounts([2,2,2,1]);
  for (const [width, height] of [[820,560],[1024,660],[1440,900]]) {
    await app.evaluate(({ BrowserWindow }, size) => {
      const player = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('app://player'));
      if (player.isMaximized()) player.unmaximize();
      player.setContentSize(...size);
    }, [width,height]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkLayout(dialog);
    assert.ok(await page.locator(dialog).evaluate(node => {
      const body = node.querySelector('.sync-list').getBoundingClientRect();
      const footer = node.querySelector('footer').getBoundingClientRect();
      return body.height >= 100 && body.bottom <= footer.top && footer.bottom <= innerHeight;
    }));
  }
  await click(group('conflict'));
  assert.equal(await selected(42), false);
  assert.equal(await selected(49), false);
  assert.equal(await page.locator('#sync-bulk').count(), 0);
  await wait(item(49) + '[data-reason="edition"]');
  await click(group('skipped'));
  await wait(dialog + ' [data-reason="unsupported"]');
  await click('#sync-clear');
  await click('#sync-review');
  await wait(stage('review'));
  await page.keyboard.press('Escape');
  await wait(stage('preview'));
  await page.keyboard.press('Escape');
  await hidden(dialog);
  assert.deepEqual((await read()).library.liked, original.liked);
  assert.deepEqual((await state()).writes, []);

  await openPreview();
  await click('#sync-review');
  await remote(['40','41','42','44']);
  await click('#sync-apply');
  await wait(result('changed'));
  assert.deepEqual((await state()).writes, []);
  assert.deepEqual((await read()).library.liked, original.liked);
  await remote(['40','41','42','43']);
  await click('#sync-again');
  await wait(stage('preview'));
  await click(group('cloud'));
  await click('#sync-bulk');
  assert.equal(await selected(45), false);
  await click(item(45));
  await click(group('conflict'));
  await click(item(42));
  await click('#sync-review');
  await checkLayout(dialog);
  assert.deepEqual(await page.locator('.sync-totals strong').allTextContents(), ['+3','+1']);
  await click('#sync-apply');
  await wait(result('done'));
  assert.deepEqual((await state()).writes, [['11','45','true']]);
  await click('#sync-close');
  await hidden(dialog);
  await counts([8,8,5,5]);
  await wait(origin(42,'common'));
  await wait(origin(49,'local'));
  const committed = (await read()).library;
  assert.deepEqual(committed.liked.slice(-original.liked.length), original.liked);
  assert.deepEqual(committed.lists, original.lists);
  assert.deepEqual(committed.pinned, original.pinned);
  assert.deepEqual(new Set(committed.favoriteSync[11]), new Set(['40','41','42','43','45']));
  await exit();
  console.log('PASS gated sync, staged preview, 3 layouts, conflict decisions, zero-write cancellation, freshness and verified 3+1');

  await launch('11');
  await click('#nav-collection');
  await wait(origin(45,'local'));
  await openPreview();
  await click(group('conflict'));
  await wait(item(45) + '[data-reason="separated"]');
  assert.equal(await selected(45), false);
  await click('#sync-clear');
  await click(item(45));
  await state({ reject: true });
  await click('#sync-review');
  await click('#sync-apply');
  await wait(result('writeFailed'));
  assert.deepEqual((await state()).writes, [['11','45','true']]);
  await state({ offline: true });
  await click('#sync-again');
  await wait(result('readFailed'));
  await state({ offline: false, large: true });
  await click('#sync-again');
  await wait(stage('preview'));
  assert.equal(await page.locator('.sync-list .sync-track').count(), 32);
  await click('.sync-pager button:last-child');
  await wait(item(2032));
  await page.locator('#sync-search').fill('2202');
  await wait(item(2202));
  assert.equal(await page.locator('.sync-list .sync-track').count(), 1);
  await click('#sync-bulk');
  assert.equal(await selected(2202), false);
  await click('#sync-cancel');
  await hidden(dialog);
  await exit();
  const final = (await read()).library;
  assert.deepEqual(final.liked, committed.liked);
  assert.deepEqual(final.favoriteSync, committed.favoriteSync);
  console.log('PASS persisted conflict guard, rejected writes, offline stop, 203-song preview, paged search and filtered selection');
}

async function checkPlaylistHearts() {
  const entries = [song(42), song(55), { ...song(55), source: 'demo', id: 'morning' }]
    .map(song => ({ song, addedAt: 2000 }));
  await writeFile(file, JSON.stringify({
    appearance: { language: 'zh-CN' }, favoriteModes: { 11: 'both' },
    library: { lists: [{ id: 'menu', name: 'Right-click', entries }] },
  }));
  await launch('11');
  await click('#sidebar-local-playlists button');
  const target = '#playlist-tracks [data-song-id="42"]';
  const open = async (selector = target) => {
    await page.locator(selector + ' .track-title').click({ button: 'right' });
    await wait(menuFavorite);
  };
  await wait(target + ' .row-favorite[data-heart="empty"]');
  await open();
  assert.equal(await page.locator(menuFavorite + ' small').textContent(), '本机和网易云');
  await click(menuFavorite);
  await wait(target + ' .row-favorite[data-heart="saved"]');
  assert.deepEqual((await state()).writes, [['11','42','true']]);
  await open();
  await click(menuFavorite);
  await click(manage + ' [data-action="removeLocal"]');
  await wait(target + ' .row-favorite[data-heart="partial"]');
  await open();
  assert.equal(await page.locator(menuFavorite + ' small').textContent(), '仅网易云已收藏');
  await click(menuFavorite);
  await click(manage + ' [data-action="addLocal"]');
  await wait(target + ' .row-favorite[data-heart="saved"]');
  await open('#playlist-tracks [data-song-id="morning"]');
  assert.ok(await page.locator('#track-menu [data-command="cloud"]').isDisabled());
  await click(menuFavorite);
  await wait(manage + ' [data-action="addLocal"]');
  assert.equal(await page.locator(manage + ' [data-action]').count(), 1);
  await page.keyboard.press('Escape');
  await hidden(manage);
  await open('#playlist-tracks [data-song-id="55"]');
  await click('#track-menu [data-command="dislike"]');
  assert.deepEqual((await state()).files, []);
  assert.deepEqual((await state()).writes, [['11','42','true']]);
  await exit();
  const result = await read();
  assert.deepEqual(result.library.hiddenRecommendations, ['55']);
  assert.deepEqual(result.library.liked.map(item => item.song.id), ['42']);
  assert.deepEqual(result.library.lists[0].entries.map(item => item.song.id), ['42', '55', 'morning']);
  await launch('11');
  await click('#coast-list');
  await wait('#coast-track-rows [data-song-id="56"]');
  assert.equal(await page.locator('#coast-track-rows [data-song-id="55"]').count(), 0);
  await click('#sidebar-local-playlists button');
  await open('#playlist-tracks [data-song-id="55"]');
  await click('#track-menu [data-command="dislike"]');
  await click('#nav-search');
  if (!await page.locator('#coast-track-rows').isVisible()) await click('#coast-list');
  await wait('#coast-track-rows [data-song-id="55"]');
  assert.deepEqual((await state()).writes, []);
  await exit();
  console.log('PASS explicit dual save from a playlist, repair one side, local-only demo, local recommendation exclusion and undo across restart');
}

async function checkMergeUi(previous) {
  // Exactly one overlap, one same-named edition and one demo. No user profile
  // or network service is involved.
  previous.library.liked.unshift({ song: song(40), addedAt: 4000 },
    { song: { ...song(49), title: song(41).title }, addedAt: 3000 });
  const local = previous.library.liked.map(entry => entry.song.id);
  assert.equal(local.length, 4);
  await writeFile(file, JSON.stringify(previous));
  await launch();
  await click('#nav-collection');
  await click('#favorite-merge-open');
  await wait(popup + ' .fav-merge-choice input:checked');
  await click(popup + ' .fav-save');
  await click('#start-login');
  await hidden('#account-dialog');
  await wait(popup + ' .fav-merge-choice input:checked');
  assert.equal((await state()).reads, 0);
  await click(popup + ' .fav-save');
  await hidden(popup);
  await counts([5, 4, 2, 1]);
  await wait(origin(40, 'common'));
  await wait(origin(41, 'cloud'));
  await wait(origin(49, 'local'));
  assert.deepEqual(await idsIn('#collection-results'), [...local, '41']);
  assert.deepEqual((await state()).details, [1]);
  assert.equal(await page.locator(row(41) + ' .row-favorite').getAttribute('data-heart'), 'empty');
  assert.equal(await page.locator(row(40) + ' .row-favorite').getAttribute('data-heart'), 'saved');
  assert.equal(await page.evaluate(async () => {
    try { await window.music.setFavorite('11', '40', false); return false; }
    catch { return true; }
  }), true, 'local + merge may not mutate NetEase, even directly through IPC');
  await context(41, 'empty', '本机');
  assert.equal((await state()).visited, 0);
  const target = '#track-destinations [data-command="list"]';
  const cloudBranch = '#track-menu [data-branch="cloud"]';
  await page.locator(cloudBranch).hover();
  await wait(target);
  assert.deepEqual(await page.locator(target + ' span').allTextContents(), ['自建甲']);
  assert.deepEqual((await state()).files, []);
  await page.keyboard.press('Escape');
  await hidden('#track-destinations');
  assert.deepEqual((await state()).files, []);
  await click(cloudBranch);
  await click(target);
  await hidden('#track-menu');
  await page.waitForFunction(() => document.body.innerText.includes('已添加到网易云歌单「自建甲」'));
  assert.deepEqual((await state()).files, [['801', '41']]);
  await context(41, 'empty', '本机');
  await click(cloudBranch);
  await click(target);
  await page.waitForFunction(() => document.body.innerText.includes('歌单里已有这首歌'));
  assert.deepEqual((await state()).files, [['801', '41']]);
  assert.deepEqual((await state()).writes, []);
  assert.deepEqual(await idsIn('#collection-results'), [...local, '41']);
  console.log('PASS cloud filing: hover and cancel never write, only owned lists, single explicit add, readback and dedup independent of likes');
  for (const [tab, expected] of [['local', local], ['cloud', ['40', '41']], ['common', ['40']], ['all', [...local, '41']]]) {
    await click(filter(tab));
    await wait(filter(tab) + '[aria-pressed="true"]');
    assert.deepEqual(await idsIn('#collection-results'), expected);
  }
  for (const [width, height] of [[820, 560], [1024, 660], [1440, 900]]) {
    await app.evaluate(({ BrowserWindow }, size) => {
      const player = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('app://player'));
      if (player.isMaximized()) player.unmaximize();
      player.setContentSize(...size);
    }, [width, height]);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await checkLayout('#favorite-filters');
    const bad = await page.locator('#collection-results .track-row').evaluateAll(nodes => nodes.some(node => {
      const tag = node.querySelector('.fav-origin');
      const title = node.querySelector('.track-title');
      if (!tag || !title || !tag.offsetWidth || !title.offsetWidth) return true;
      const a = title.getBoundingClientRect(), b = tag.getBoundingClientRect();
      return node.scrollWidth > node.clientWidth + 1 || tag.scrollWidth > tag.clientWidth + 1 ||
        (a.right > b.left + 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1);
    }));
    assert.equal(bad, false, 'overlap or clipping at width ' + width);
  }
  await click(filter('common'));
  await context(40, 'saved', '本机');
  await click(menuFavorite);
  await counts([5, 3, 2, 0]);
  await wait('#collection-message');
  assert.equal(await page.locator('#collection-results .track-row').count(), 0);
  await click(filter('cloud'));
  await wait(origin(40, 'cloud'));
  await click(row(40) + ' .row-favorite');
  await counts([5, 4, 2, 1]);
  await wait(origin(40, 'common'));
  assert.equal(await page.locator(row(40)).count(), 1);
  assert.deepEqual((await state()).writes, []);
  assert.deepEqual((await state()).details, [1]);
  await click('#favorite-configure');
  await wait(popup + ' .fav-merge-choice input:checked');
  await checkLayout(popup);
  await press(popup, 'both');
  await hidden(popup);
  await wait(filter('all') + '[aria-pressed="true"]');
  await counts([5, 4, 2, 1]);
  await wait(row(41) + ' .row-favorite[data-heart="partial"]');
  for (const [id, heart, hint, actions] of [
    [41, 'partial', '仅网易云已收藏', ['addLocal', 'removeCloud']],
    [49, 'partial', '仅本机已收藏', ['addCloud', 'removeLocal']],
    [40, 'saved', '本机和网易云', ['removeLocal', 'removeCloud', 'removeBoth']],
  ]) {
    await context(id, heart, hint);
    await click(menuFavorite);
    await wait(manage + '[open]');
    assert.deepEqual(await page.locator(manage + ' [data-action]').evaluateAll(nodes => nodes.map(n => n.dataset.action)), actions);
    await page.keyboard.press('Escape');
    await hidden(manage);
    assert.deepEqual((await state()).writes, []);
  }
  console.log('PASS dual-mode context menu: correctly labelled local-only, cloud-only and shared tracks, cancellation causes no writes');
  await click('#favorite-configure');
  await click(mode(popup, 'local'));
  await click(popup + ' .fav-merge-choice input');
  await click(popup + ' .fav-save');
  await hidden(popup);
  await wait(origin(41, 'cloud'));
  await exit();
  const saved = await read();
  assert.deepEqual(saved.favoriteMerge, ['11']);
  assert.equal(saved.favoriteModes['11'], 'local');
  assert.deepEqual(saved.library.lists, previous.library.lists);
  assert.deepEqual(saved.library.liked.map(item => item.song.id), local);
  console.log('PASS merge opt-in after login, read-only IPC, exact dedup, 4 source counts, live filtering, 3 layouts and dual mode');

  await launch('11');
  await click('#nav-collection');
  await counts([5, 4, 2, 1]);
  await wait(origin(41, 'cloud'));
  await click(filter('cloud'));
  await click(row(40) + ' .track-select');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0 && !document.querySelector('#audio').paused);
  await click('#show-queue');
  await wait('#queue-results .playing');
  assert.deepEqual(await idsIn('#queue-results'), ['40', '41']);
  await page.keyboard.press('Escape');
  await hidden('#queue-dialog');
  await click('#play-toggle');
  await state({ offline: true });
  await click('#favorite-refresh');
  await wait('#favorite-status .error');
  await counts([5, 4, 2, 1]);
  await wait(origin(41, 'cloud'));
  await state({ offline: false });
  await click('#favorite-refresh');
  await hidden('#favorite-status .error');
  await click('#account-button');
  await click('#sign-out');
  await hidden('#account-dialog');
  await hidden('#favorite-filters');
  await hidden(row(41));
  assert.deepEqual(await idsIn('#collection-results'), local);
  await click('#show-queue');
  await wait('#queue-results .track-row');
  assert.deepEqual(await idsIn('#queue-results'), ['40']);
  await page.keyboard.press('Escape');
  await hidden('#queue-dialog');
  await exit();
  console.log('PASS merged restart, cloud filter playback, offline last known counts, logout and per-row queue ownership');

  await launch('11');
  await click('#nav-collection');
  await wait(origin(41, 'cloud'));
  const snapshot = (await read()).library.liked;
  await click('#app-settings');
  await page.locator('.appearance-tab').last().click();
  await wait(settings + ' .fav-merge-choice input:checked');
  await click(mode(settings, 'cloud'));
  await click(settings + ' .fav-merge-choice input');
  await click(settings + ' .fav-save');
  await wait(settings + ' .fav-feedback');
  await click('#appearance-settings-dialog .appearance-close');
  await wait(origin(41, 'cloud'));
  await wait(row(41) + ' .row-favorite[data-heart="saved"]');
  await context(40, 'saved', '网易云');
  await click(menuFavorite);
  await counts([5, 4, 1, 0]);
  await wait(origin(40, 'local'));
  await click(row(40) + ' .row-favorite');
  await counts([5, 4, 2, 1]);
  await wait(origin(40, 'common'));
  assert.deepEqual((await state()).writes, [['11', '40', 'false'], ['11', '40', 'true']]);
  await click('#app-settings');
  await page.locator('#appearance-settings-dialog .appearance-tab').first().click();
  await page.locator('#appearance-settings-dialog').getByText('English', { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await click('#appearance-settings-dialog .appearance-close');
  await checkLayout('#favorite-filters');
  assert.equal(await page.locator(filter('common') + ' span').first().textContent(), 'Both');
  await click('#favorite-configure');
  await checkLayout(popup);
  await click(popup + ' .fav-merge-choice input');
  await click(popup + ' .fav-save');
  await hidden(popup);
  await hidden('#favorite-filters');
  await checkLayout('#favorite-toolbar');
  await wait(row(41));
  assert.deepEqual(await idsIn('#collection-results'), ['41', '40']);
  await exit();
  const single = await read();
  assert.deepEqual(single.library.liked, snapshot);
  assert.equal(single.favoriteMerge, undefined);
  assert.equal(single.favoriteModes[11], 'cloud');
  console.log('PASS NetEase-only + merge writes to the selected side, toggle-off restores the original separate views');
}

try {
  await launch();
  await checkLayout('.fav-welcome');
  assert.equal(await page.locator('.fav-picks button').count(), 3);
  await click(mode('.fav-picks', 'cloud'));
  await checkLayout(popup);
  await click(popup + ' .fav-save');
  await wait('#account-dialog[open]');
  await click('#close-account');
  await press(popup, 'local');
  await hidden(popup);
  await hidden('.fav-welcome');
  await click('#main-favorite');
  await wait('#main-favorite[data-heart="saved"]');
  assert.deepEqual((await state()).writes, []);
  await exit();
  const guest = await read();
  assert.equal(guest.favoriteModes.guest, 'local');
  assert.equal(guest.library.liked.length, 1);
  console.log('PASS first run, cancel login, explicit local opt-in and on-disk save');
  await launch();
  await hidden('.fav-welcome');
  await wait('#main-favorite[data-heart="saved"]');
  await click('#app-settings');
  await page.locator('.appearance-tab').last().click();
  await checkLayout(settings);
  await press(settings, 'cloud');
  await click('#start-login');
  await hidden('#account-dialog');
  await wait(mode(settings, 'cloud') + ' input:checked');
  assert.equal((await state()).reads, 0);
  await click(settings + ' .fav-save');
  await wait(settings + ' .fav-feedback');
  await click('#appearance-settings-dialog .appearance-close');
  await wait('#main-favorite[data-heart="unsupported"]');
  await click('#main-favorite');
  assert.equal((await state()).details.length, 0);
  assert.equal((await state()).writes.length, 0);
  await click('#nav-collection');
  await wait(row(40) + ' .row-favorite[data-heart="saved"]');
  await checkLayout('#favorite-toolbar');
  assert.deepEqual((await state()).details, [2]);
  await click(row(40) + ' .row-favorite');
  await hidden(row(40));
  await search();
  const target = '#search-results [data-song-id="55"]';
  await click(target + ' .row-favorite');
  await wait(target + ' .row-favorite[data-heart="saved"]');
  await click(target + ' .track-select');
  await page.waitForFunction(() => document.querySelector('#audio').currentTime > 0 && !document.querySelector('#audio').paused);
  await wait('#main-favorite[data-heart="saved"]');
  await click('#show-queue');
  await wait('#queue-results [data-song-id="55"] .row-favorite[data-heart="saved"]');
  await page.keyboard.press('Escape');
  await hidden('#queue-dialog');
  assert.deepEqual((await state()).writes, [['11', '40', 'false'], ['11', '55', 'true']]);
  await click('#nav-collection');
  await wait(row(55));
  await exit();
  const cloud = await read();
  assert.equal(cloud.favoriteModes['11'], 'cloud');
  assert.deepEqual(cloud.library.liked, guest.library.liked);
  console.log('PASS guest restart, login confirmation, cloud-only add/remove, lazy details, playback, queue and retained local favorites');
  await launch('11');
  await click('#nav-collection');
  await wait('#favorite-configure[data-mode="cloud"]');
  await wait(row(40));
  await click('#favorite-configure');
  await press(popup, 'both');
  await hidden(popup);
  await wait(row(40) + ' .row-favorite[data-heart="partial"]');
  await click(row(40) + ' .row-favorite');
  await checkLayout(manage);
  await click(manage + ' [data-action="addLocal"]');
  await wait(row(40) + ' .row-favorite[data-heart="saved"]');
  assert.equal(await page.locator(row(40)).count(), 1);
  await click(row(40) + ' .row-favorite');
  await wait(manage + ' [data-action="removeBoth"]');
  await page.keyboard.press('Escape');
  await hidden(manage);
  assert.deepEqual((await state()).writes, []);
  await click(row(40) + ' .row-favorite');
  await click(manage + ' [data-action="removeCloud"]');
  await wait(row(40) + ' .row-favorite[data-heart="partial"]');
  await click(row(40) + ' .row-favorite');
  await click(manage + ' [data-action="addCloud"]');
  await wait(row(40) + ' .row-favorite[data-heart="saved"]');
  await click(row(40) + ' .row-favorite');
  await state({ reject: true });
  await click(manage + ' [data-action="removeBoth"]');
  await wait(row(40) + ' .row-favorite[data-heart="unknown"]');
  assert.equal((await read()).library.liked.some(x => x.song.id === '40'), true);
  await state({ reject: false });
  await click('#favorite-refresh');
  await wait(row(40) + ' .row-favorite[data-heart="saved"]');
  await click(row(40) + ' .row-favorite');
  await click(manage + ' [data-action="removeBoth"]');
  await hidden(row(40));
  await search();
  await click(target + ' .row-favorite');
  await wait(target + ' .row-favorite[data-heart="saved"]');
  assert.deepEqual((await state()).writes, [['11', '40', 'false'], ['11', '40', 'true'],
    ['11', '40', 'false'], ['11', '40', 'false'], ['11', '55', 'true']]);
  console.log('PASS dual save, deduplication, partial repair, cancel, rejected removal, manual refresh and confirmed removal');
  await click('#nav-collection');
  await wait(row(41));
  await click('#account-button');
  await click('#sign-out');
  await wait('#favorite-configure[data-mode="local"]');
  await hidden(row(41));
  await wait(row(55));
  await state({ next: '22' });
  await click('#account-button');
  await click('#start-login');
  await hidden('#account-dialog');
  await wait('#favorite-configure[data-mode="local"]');
  await click('#favorite-configure');
  await press(popup, 'cloud');
  await hidden(popup);
  await wait(row(90));
  assert.equal(await page.locator(row(55)).count(), 0);
  await state({ offline: true });
  await click('#favorite-refresh');
  await wait(row(90) + ' .row-favorite[data-heart="unknown"]');
  await click(row(90) + ' .row-favorite');
  await wait('#favorite-status .error');
  assert.equal((await state()).writes.length, 5);
  await exit();
  const switched = await read();
  assert.deepEqual(switched.favoriteModes, { 11: 'both', 22: 'cloud', guest: 'local' });
  assert.equal(switched.library.liked.length, 2);
  await launch('11');
  await click('#nav-collection');
  await wait('#favorite-configure[data-mode="both"]');
  await wait(row(55) + ' .row-favorite[data-heart="partial"]');
  await hidden(row(90));
  assert.deepEqual((await state()).writes, []);
  await state({ large: true });
  await click('#favorite-configure');
  await press(popup, 'cloud');
  await wait(row(2099));
  assert.equal(await page.locator('#collection-results .track-row').count(), 100);
  await click('#favorite-more');
  await wait(row(2199));
  await click('#favorite-more');
  await wait(row(2202));
  assert.equal(await page.locator('#collection-results .track-row').count(), 203);
  assert.deepEqual((await state()).details.slice(-3), [100, 100, 3]);
  await hidden('#favorite-more');
  await click('#favorite-configure');
  await press(popup, 'both');
  await hidden(popup);
  await counts([205, 2, 203, 0]);
  await wait(row(2097));
  await click('#collection-results .load-tracks');
  await wait(row(2197));
  assert.equal(await page.locator('#collection-results .track-row').count(), 200);
  await click('#collection-results .load-tracks');
  await wait(row(2202));
  assert.equal((await idsIn('#collection-results')).length, 205);
  assert.deepEqual((await state()).details.slice(-3), [100, 100, 3]);
  await hidden('#collection-results .load-tracks');
  await exit();
  console.log('PASS logout, account isolation, stale states, restart and paging 203 cloud / 205 merged in two clicks');
  const existing = await read();
  delete existing.favoriteModes;
  existing.library.lists = [{ id: 'local-test', name: 'Library', entries: [{ song: song(42), addedAt: 1000 }] }];
  await writeFile(file, JSON.stringify(existing));
  await launch('11');
  assert.equal(await page.locator('.fav-welcome').count(), 0);
  await click('#nav-collection');
  await wait('#favorite-configure[data-mode="local"]');
  await wait(row(55));
  assert.equal((await state()).reads, 0);
  await exit();
  const upgrade = await read();
  assert.deepEqual(upgrade.library.liked, existing.library.liked);
  assert.deepEqual(upgrade.library.lists, existing.library.lists);
  assert.deepEqual(upgrade.appearance, existing.appearance);
  assert.deepEqual(errors, []);
  console.log('PASS existing profile preserved; no migration or cloud writes on upgrade');
  await checkMergeUi(upgrade);
  await checkSyncUi();
  await checkPlaylistHearts();
  assert.deepEqual(errors, []);
} finally {
  if (errors.length) console.error(errors.map(error => error.slice(0, 90)));
  if (app) await app.close().catch(() => {});
  if (await realpath(profile) === profile) await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
