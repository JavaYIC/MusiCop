const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { dump } = require('js-yaml');
const { version, build } = require('../package.json');

test('Windows verification checks versions, checksums, block maps and the packaged executable allowlist', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'musicop-manifest-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const verifier = path.join(__dirname, '../scripts/verify-windows.mjs');
  const name = 'MusiCop-Setup-' + version + '-x64.exe';
  const bytes = Buffer.from('a synthetic package, never executed');
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  await writeFile(path.join(folder, name), bytes);
  const manifest = { version, path: name, sha512, files: [{ url: name, size: bytes.length, sha512 }] };
  async function expectFailure(changes, why) {
    await writeFile(path.join(folder, 'latest.yml'), dump({ ...manifest, ...changes }));
    const result = spawnSync(process.execPath, [verifier, folder], { encoding: 'utf8', timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, why);
  }
  await expectFailure({ version: '0.0.0' }, /Update version differs/);
  await expectFailure({ files: [{ ...manifest.files[0], sha512: 'incorrect' }] }, /Installer checksum mismatch/);
  await expectFailure({ sha512: 'incorrect' }, /Legacy checksum mismatch/);
  const map = { version: '2', files: [{ offset: 0, sizes: [bytes.length - 1], checksums: ['test'] }] };
  await writeFile(path.join(folder, name + '.blockmap'), gzipSync(JSON.stringify(map)));
  await expectFailure({}, /Block map does not cover/);

  // Only the compiled helper in dist/main inside the archive is permitted.
  const { createPackage } = await import('@electron/asar');
  map.files[0].sizes[0] = bytes.length;
  await writeFile(path.join(folder, name + '.blockmap'), gzipSync(JSON.stringify(map)));
  const resources = path.join(folder, 'win-unpacked', 'resources');
  const input = path.join(folder, 'input');
  const archive = path.join(resources, 'app.asar');
  await mkdir(resources, { recursive: true });
  await mkdir(path.join(input, 'dist', 'main'), { recursive: true });
  await writeFile(path.join(resources, 'app-update.yml'), dump(build.publish));
  await writeFile(path.join(input, 'package.json'), JSON.stringify({ version }));
  await createPackage(input, archive);
  await expectFailure({}, /Expected one packaged wallpaper helper/);
  await writeFile(path.join(input, 'dist', 'main', 'wallpaper-host.exe'), bytes);
  await createPackage(input, archive);
  await mkdir(path.join(resources, 'dist', 'main'), { recursive: true });
  await writeFile(path.join(resources, 'dist', 'main', 'wallpaper-host.exe'), bytes);
  await expectFailure({}, /Unexpected private files/);
  await rm(path.join(resources, 'dist', 'main', 'wallpaper-host.exe'));
  await writeFile(path.join(input, 'dist', 'main', 'extra.exe'), bytes);
  await createPackage(input, archive);
  await expectFailure({}, /Unexpected private files/);
});
