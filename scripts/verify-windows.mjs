import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { extractFile, listPackage } from '@electron/asar';
import { load } from 'js-yaml';

const project = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(project, 'package.json'), 'utf8'));
const output = path.resolve(process.argv[2] || path.join(project, pkg.build.directories.output));
const resources = path.join(output, 'win-unpacked', 'resources');
const archive = path.join(resources, 'app.asar');
const filename = 'MusiCop-Setup-' + pkg.version + '-x64.exe';
const setup = path.join(output, filename);
const size = statSync(setup).size;

// Derive paths from the checked-out project, never from the YAML being tested.
const latest = load(readFileSync(path.join(output, 'latest.yml'), 'utf8'));
assert.equal(latest.version, pkg.version, 'Update version differs from the project');
assert.equal(latest.path, filename);
assert.equal(latest.files.length, 1);
assert.equal(latest.files[0].url, filename);
assert.ok(size > 0);
assert.equal(latest.files[0].size, size);
const hash = createHash('sha512');
for await (const chunk of createReadStream(setup)) hash.update(chunk);
const digest = hash.digest('base64');
assert.equal(latest.files[0].sha512, digest, 'Installer checksum mismatch');
assert.equal(latest.sha512, digest, 'Legacy checksum mismatch');

const delta = JSON.parse(gunzipSync(readFileSync(setup + '.blockmap'), { maxOutputLength: 16 * 1024 * 1024 }));
assert.equal(delta.version, '2');
assert.equal(delta.files.length, 1);
const [file] = delta.files;
assert.equal(file.offset, 0);
assert.ok(file.sizes.length > 0 && file.sizes.every(n => Number.isSafeInteger(n) && n > 0));
assert.equal(file.sizes.length, file.checksums.length);
assert.ok(file.checksums.every(value => typeof value === 'string' && value.length > 0));
assert.equal(file.sizes.reduce((a, b) => a + b, 0), size, 'Block map does not cover the installer');

const updater = load(readFileSync(path.join(resources, 'app-update.yml'), 'utf8'));
assert.equal(updater.provider, 'github');
assert.equal(updater.releaseType, 'release');
assert.equal('https://github.com/' + updater.owner + '/' + updater.repo + '.git', pkg.repository.url);
assert.ok(!Object.hasOwn(updater, 'token'), 'Unexpected credential in app-update.yml');

function allFiles(root) {
  return readdirSync(root, { recursive: true }).filter(name => statSync(path.join(root, name)).isFile());
}
const entries = listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
const disallowed = [
  /(?:^|\/)(?:node-windows\/bin|@unblockneteasemusic\/server\/(?:precompiled|src\/testdata))(?:$|\/)/i,
  /(?:^|\/)(?:rimraf\/node_modules\/glob|axe-core|electron-builder|electron-winstaller|app-builder-lib|playwright-core|tests|\.test-build)(?:$|\/)/i,
  /(?:\.crt|\.sh|\.log|\.exe|\.pfx|\.p12|\.key|\.pem|\.bat|\.cmd|\.npmrc|ui-state\.json(?:\.bak)?|\.env(?:\..*)?|netease-session\.bin)$/i,
];
const bundled = allFiles(resources).filter(name => name !== 'elevate.exe').map(name => name.replaceAll('\\', '/'));
// build.mjs compiles this one Windows helper. It belongs inside the ASAR only
// and must pass the same byte comparison as every other build output below.
const wallpaperHost = 'dist/main/wallpaper-host.exe';
const otherEntries = entries.filter(name => name !== wallpaperHost);
const unexpected = [...otherEntries, ...bundled].filter(name => disallowed.some(pattern => pattern.test(name)));
assert.deepEqual(unexpected, [], 'Unexpected private files, server tools or tests in the package');
assert.equal(entries.length - otherEntries.length, 1, 'Expected one packaged wallpaper helper');

const embedded = JSON.parse(extractFile(archive, 'package.json').toString('utf8'));
for (const key of ['name', 'version', 'main']) assert.equal(embedded[key], pkg[key]);
const built = allFiles(path.join(project, 'dist'));
assert.ok(built.includes(path.join('main', 'wallpaper-host.exe')), 'Missing compiled wallpaper helper');
for (const name of built) {
  const relative = path.join('dist', name);
  assert.ok(readFileSync(path.join(project, relative)).equals(extractFile(archive, relative)), relative + ' differs from the build');
}
for (const item of pkg.build.extraResources) {
  const local = path.join(project, item);
  const files = statSync(local).isDirectory() ? allFiles(local).map(name => path.join(item, name)) : [item];
  for (const name of files) {
    assert.ok(readFileSync(path.join(project, name)).equals(readFileSync(path.join(resources, name))), name + ' differs from source');
  }
}
console.log(filename, size, 'bytes, both SHA-512 values verified,', file.sizes.length, 'blocks');
console.log(built.length, 'matching build files,', entries.length, 'ASAR entries, update source and resources verified');
