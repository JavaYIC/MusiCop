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
const click = selector => page.locator(selector).first().click();
const wait = selector => page.locator(selector).first().waitFor();
const hidden = selector => page.locator(selector).first().waitFor({ state: 'hidden' });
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
  return { writes: data.writes, reads: data.reads, details: data.details, user: data.user };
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
      user, next: '11', writes: [], reads: 0, details: [], reject: false, offline: false,
      libs: { 11: new Set(['40', '41']), 22: new Set(['90']) },
    };
    const item = id => ({ source: 'netease', id: String(id), title: 'Test Song ' + id, artist: 'Tester', album: 'Test', durationMs: 24000 });
    const ok = body => ({ status: 200, body: { code: 200, ...body } });
    const client = {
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
  await exit();
  console.log('PASS logout, second account defaults, stale-state protection, per-account restart and 203-song paging');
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
} finally {
  if (errors.length) console.error(errors.map(error => error.slice(0, 90)));
  if (app) await app.close().catch(() => {});
  if (await realpath(profile) === profile) await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
