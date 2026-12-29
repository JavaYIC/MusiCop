const assert = require('node:assert/strict');
const { test } = require('node:test');
const { tmpdir } = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chooseImage, targets, folderFor } = require('../.test-build/main/wallpaper-match.js');
const { WallpaperOwnership } = require('../.test-build/main/wallpaper-ownership.js');
const { indexWallpapers, localPath } = require('../.test-build/main/wallpaper-library.js');
const key = i => String(i).repeat(24);
const file = i => 'D:\\library\\wall-' + i + '.jpg';
const cover = (...colors) => colors.map((hex, index) =>
  ({ hex, weight: colors.length === 1 ? 1 : index === 0 ? 0.75 : 0.25 }));
const blue = cover('#2459CC', '#FDB633');
const entry = (id, colors, width = 1920, height = 1080) => ({ file: file(id), colors, width, height });
const display = i => ({
  id: key(i), primary: i === 1, width: i === 2 ? 1080 : 1920, height: i === 2 ? 1920 : 1080,
  x: i === 2 ? -1080 : 0, y:0, current: file('original'+i), available:true, outcome:'',
});

async function sandbox(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(),'musicop-wallpaper-'));
  t.after(async () => {
    const real = await fs.realpath(root);
    if (path.dirname(real) === await fs.realpath(tmpdir()) && /^musicop-wallpaper-\w{6}$/.test(path.basename(real))) {
      await fs.rm(real,{recursive:true,force:true});
    }
  });
  return root;
}

test('cover matching prefers the right orientation, highlights, and near-neutral lightness', () => {
  const slides = [entry(1, blue),entry(2, blue,1080,1920),entry(3,cover('#2459CC','#00CE39'))];
  const match = (palette,i,list) => chooseImage(palette,display(i),list,'palette',new Set());
  assert.equal(match(blue,1,slides),file(1));
  assert.equal(match(blue,2,slides),file(2));
  assert.equal(match(blue,1,slides.slice(1)),file(3));
  const pale = cover('#FEFCF2','#DAD4CF');
  assert.equal(match(pale,1,[entry(4,cover('#454545')),entry(5,cover('#FFFEF3','#EFE7DD'))]),file(5));
  assert.equal(match([],1,slides),undefined);
  assert.equal(match(blue,1,[]),undefined);
  assert.equal(chooseImage(blue,display(1),slides,'dominant',new Set([file(1).toLowerCase()])),file(3));
});

test('primary, all and per-screen targeting use device identity and explicit folder overrides', () => {
  const settings = {enabled:true, target:'primary', folder:'all',monitors:{[key(2)]:{selected:true,folder:'portrait'}}};
  assert.ok(targets(settings, display(1)));
  assert.equal(targets(settings, display(2)),false);
  settings.target='all';
  assert.ok(targets(settings,display(2)));
  assert.equal(folderFor(settings,display(2)),'portrait');
  assert.equal(folderFor(settings,display(1)),'all');
  settings.target='selected';
  assert.equal(targets(settings,display(1)),false);
  assert.equal(targets(settings,display(2)),true);
  settings.enabled=false;
  assert.equal(targets(settings,display(2)),false);
});

test('library cache is read-only with respect to originals, and incrementally recomputes changed images',
  {skip:process.platform !== 'win32'}, async t => {
  const root=await sandbox(t);
  const cache=path.join(root,'meta.json');
  const f=path.join(root,'image.jpg');
  await fs.writeFile(f,'original');
  await fs.writeFile(path.join(root,'text.txt'),'ignored');
  const host = {calls:0, async samples(paths) {
    this.calls++;
    return paths.map(() => ({width:500,height:190,colors:blue}));
  }};
  const load = signal => indexWallpapers([root,root],cache,host,signal ?? new AbortController().signal,()=>{});
  assert.equal((await load()).length,1);
  assert.equal((await load())[0].size,8);
  assert.equal(host.calls,1);
  assert.equal(await fs.readFile(f,'utf8'),'original');
  await fs.writeFile(f,'different');
  assert.equal((await load())[0].size,9);
  assert.equal(host.calls,2);
  await fs.unlink(f);
  assert.equal((await load()).length,0);
  await assert.rejects(load(AbortSignal.abort()));
  for (const bad of ['//share/folder','https://bad.com/','D:\\library\\..\\unsafe','x:y','E:\\a:b']) {
    assert.equal(localPath(bad),false);
  }
});

async function fixture(t) {
  const journal=path.join(await sandbox(t),'restore.json');
  const displays=[display(1), display(2)];
  const host={
    updates:[],
    async desktop(changes=[]) {
      for(const change of changes) {
        this.updates.push(change.id);
        const m=displays.find(d=>d.id===change.id);
        if (!m) continue;
        if (m.current===change.expected) { m.current=change.file; m.outcome='set'; }
        else m.outcome='changed';
      }
      return {blocked:'',screens:structuredClone(displays)};
    },
  };
  const ledger=new WallpaperOwnership(journal,host);
  const both=new Set([key(1),key(2)]);
  const images=new Map([[key(1),file(1)],[key(2),file(2)]]);
  const apply=async (scope=both,plan=images,restore=true,guard=()=>true) =>
    ledger.synchronize(await host.desktop(),scope,plan,restore,guard);
  return {journal,displays,host,ledger,both,images,apply};
}

test('switching scope restores only released displays, a manual desktop change wins on all later songs', async t => {
  const {apply,displays,host,ledger,both,images} = await fixture(t);
  await apply(); await apply();
  assert.equal(host.updates.length,2);
  await apply(new Set([key(2)]));
  assert.deepEqual(displays.map(d=>d.current),[file('original1'),file(2)]);
  displays[1].current=file('manual');
  images.set(key(2),file(4));
  await apply(both);await apply(both);
  assert.equal(ledger.state(key(2)),'protected');
  assert.equal(displays[1].current,file('manual'));
  await apply(new Set());
  assert.deepEqual(displays.map(d=>d.current),[file('original1'),file('manual')]);
});

test('unplugged screens keep a restore record, reconnect restores the original, and stale selections never write', async t => {
  const {apply,displays,ledger,host,both,images} = await fixture(t);
  await apply(both,images,true,()=>false);
  assert.deepEqual(host.updates,[]);
  await apply();
  const portrait=displays.pop();
  await apply(new Set());
  assert.ok(ledger.pending);
  displays.push(portrait);
  await apply(new Set());
  assert.equal(displays[1].current,file('original2'));
  assert.equal(ledger.pending,false);
});

test('manual changes between inspection and write are protected, and explicit resume captures the new baseline', async t => {
  const {ledger,host,images,displays,both,apply}=await fixture(t);
  const read=await host.desktop();
  displays[0].current=file('user');
  await ledger.synchronize(read,both,images,true,()=>true);
  assert.equal(displays[0].current,file('user'));
  assert.equal(ledger.state(key(1)),'protected');
  ledger.resume(key(1));
  await apply();
  assert.equal(displays[0].current,file(1));
  await apply(new Set());
  assert.equal(displays[0].current,file('user'));
});

test('restart after a native write uses the saved intent, including interrupted restore',async t=>{
  const {journal,host,ledger,displays,images,both}=await fixture(t);
  const snapshot=await host.desktop();
  const original=host.desktop.bind(host);
  host.desktop=async changes=>{await original(changes);throw Error('lost reply');};
  await assert.rejects(ledger.synchronize(snapshot,both,images,true,()=>true));
  const loaded=new WallpaperOwnership(journal,host);
  await loaded.load();
  await assert.rejects(loaded.synchronize(await original(),new Set(),new Map(),true,()=>true));
  assert.equal(displays[0].current,file('original1'));
  const last=new WallpaperOwnership(journal,host);
  await last.load();
  await last.synchronize(await original(),new Set(),new Map(),true,()=>true);
  assert.equal(last.pending,false);
});

test('blocked desktops, missing originals and leaving changes in place never perform a blind restore',async t=>{
  const {ledger,host,images,displays,both,apply}=await fixture(t);
  await ledger.synchronize({...await host.desktop(),blocked:'slideshow'},both,images,true,()=>true);
  assert.deepEqual(host.updates,[]);
  displays[1].available=false;
  await apply();
  await apply(new Set(),new Map(),false);
  assert.equal(ledger.pending,false);
  assert.deepEqual(host.updates,[key(1)]);
  assert.equal(displays[0].current,file(1));
});
