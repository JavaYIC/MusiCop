import assert from 'node:assert/strict';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const profile = await mkdtempDisposable(path.join(tmpdir(), 'musicop-lx-protocol-'));
const source = path.join(profile.path, 'catalog.js');
const script = String.raw`/**
 * @name LX protocol fixture
 * @version 2.0.0
 */
const read = params => new Promise(resolve => {
  lx.request('https://fixture.example.org/catalog', {method:'GET',params}, (err, response, body) => {
    resolve(err ? null : {response,body});
  });
});
let requestedOriginal = false;
lx.on('request', async ({source, info}) => {
  if (source === 'wy') {
    requestedOriginal = true;
    const track = info.musicInfo;
    if (track.interval !== '04:10' || track.album !== track.albumName || 'cover' in track) throw Error();
    for(let i=0; i<25; ++i) if (await read({user:'fixture'})) throw Error();
    for(let i=0; i<10; i++) {
      const reply = await read({n:i});
      if (!reply || reply.response.statusCode !== 200 || reply.body.n !== i) throw Error();
    }
    return {url: 'http://invalid.test/'};
  }
  if (!requestedOriginal || source !== 'kw' || info.type !== 'HQ' || info.musicInfo.songmid !== '666') throw Error();
  const reply = await read({n:10});
  return {data:{url:reply.body.url}};
});
lx.send('inited', {sources:{
  wy:{type:'music',actions:['musicUrl'],qualitys:['128k']},
  kw:{type:'music',actions:['musicUrl'],qualities:['HQ']},
}});
`;
let desktop;
try {
  await writeFile(source, script);
  desktop = await _electron.launch({
    chromiumSandbox: true,
    args: [project, '--user-data-dir=' + profile.path, '--mute-audio', '--lang=zh-CN'],
  });
  const page = await desktop.firstWindow();
  await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile.path);
  await desktop.evaluate(({ app, dialog, BrowserWindow }, file) => {
    BrowserWindow.getAllWindows().forEach(w => w.hide());
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    dialog.showMessageBox = async (_owner, o) => ({ response: o.message.includes('protocol fixture') ? 1 : 0 });
    const load = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider, NeteasePlaybackError } = load('./dist/main/netease.js');
    const song = { source:'netease', id:'90003', title:'Title', artist:'Artist', album:'Album', durationMs:250900 };
    NeteaseProvider.prototype.song = async () => song;
    NeteaseProvider.prototype.stream = async () => { throw new NeteasePlaybackError('LOGIN_REQUIRED_FOR_FULL_STREAM', 'Fixture'); };
    const { LxCatalog } = load('./dist/main/lx-catalog.js');
    const trace = globalThis.lxTrace = {reads:[], matches:0};
    const catalog = new LxCatalog(async () => {
      trace.matches++;
      return { status:200, data:{abslist:[
        { MUSICRID:'MUSIC_666', SONGNAME:song.title, ARTIST:song.artist, ALBUM:song.album, DURATION:'250' },
      ]} };
    });
    const match = LxCatalog.prototype.find.bind(catalog);
    LxCatalog.prototype.find = match;
    const { Readable } = load('node:stream');
    const https = load('./dist/main/public-https.js');
    https.openPublicHttps = async url => {
      if (url.hostname !== 'fixture.example.org') throw Error('Unexpected host');
      if (url.pathname === '/track.mp3') {
        const data = Buffer.alloc(8192);
        data.set([0xff, 0xfb, 0x90, 0x64]);
        return Object.assign(Readable.from([data]), {statusCode:206, headers:{
          'content-type':'audio/mpeg', 'content-length':'8192', 'content-range':'bytes 0-8191/4014400'
        }});
      }
      const n = Number(url.searchParams.get('n'));
      trace.reads.push(n);
      const body = JSON.stringify({ n, url:'https://fixture.example.org/track.mp3' });
      return Object.assign(Readable.from([Buffer.from(body)]), {statusCode:200, headers:{'content-type':'application/json'}});
    };
    https.readPublicJson = async () => ({status:503});
  }, source);
  const plugin = await page.evaluate(() => window.music.installPlugin());
  assert.equal(plugin?.enabled, true);
  for (let i = 0; i < 2; i++) {
    const result = await page.evaluate(() => window.music.stream('netease','90003'));
    assert.equal(result.ok, true);
    assert.equal(result.media.backupSource, 'lx');
    assert.equal(result.media.pluginId, plugin.id);
    assert.ok(result.url.startsWith('app://player/stream/'));
  }
  const log = await desktop.evaluate(() => globalThis.lxTrace);
  assert.deepEqual(log.reads, Array.from({length:22}, (_, i) => i % 11));
  assert.equal(log.matches, 1);
  console.log('LX request limits, identity guard, metadata, nested URL, platform fallback and cache passed');
} finally {
  await desktop?.close();
  await profile.remove();
}
