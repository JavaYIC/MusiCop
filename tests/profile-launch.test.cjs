const assert = require('node:assert/strict');
const { test } = require('node:test');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { inPackageCache, redirectedProfile, claimDesktopLaunch } = require('../.test-build/main/profile-launch.js');

const local = 'C:\\Users\\Test User\\AppData\\Local';
const cache = local + '\\Packages\\Example.Launcher_123\\LocalCache\\Roaming\\MusiCop';

test('detect an MSIX profile overlay only under the current local package directory', () => {
  assert.equal(inPackageCache(cache + '\\ui-state.json', local), true);
  assert.equal(inPackageCache(cache.toLowerCase() + '\\.profile-check-1.tmp', local), true);
  for (const file of [
    local + '\\..\\Roaming\\MusiCop\\ui-state.json',
    local + '\\Packages\\Example.Launcher_123\\LocalCache\\Roaming\\Different\\ui-state.json',
    cache + '\\plugins\\test.json',
    cache.replace('C:', 'D:') + '\\ui-state.json',
    cache.replace('Packages', 'PackagesBackup') + '\\ui-state.json',
    cache.replace('LocalCache', 'Other') + '\\ui-state.json',
  ]) assert.equal(inPackageCache(file, local), false);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'musicop-profile-launch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('desktop probe preserves saved state, leaves no temporary file, and supports a new profile', t => {
  const root = fixture(t);
  const dir = path.join(root, 'Roaming', 'MusiCop');
  assert.equal(redirectedProfile(dir, root), false);
  assert.deepEqual(fs.readdirSync(dir), []);
  const state = path.join(dir, 'ui-state.json');
  fs.writeFileSync(state, 'untouched');
  assert.equal(redirectedProfile(dir, root), false);
  assert.deepEqual(fs.readdirSync(dir), ['ui-state.json']);
  assert.equal(fs.readFileSync(state, 'utf8'), 'untouched');
});

test('desktop handoff coalesces duplicate launches without locking out later launches', t => {
  const dir = fixture(t);
  assert.equal(claimDesktopLaunch(dir), true);
  const marker = path.join(dir, '.desktop-launch');
  const start = fs.statSync(marker).mtimeMs;
  assert.equal(claimDesktopLaunch(dir, start + 1000), false);
  assert.equal(claimDesktopLaunch(dir, start + 6000), true);
  fs.writeFileSync(marker, 'unexpected');
  assert.throws(() => claimDesktopLaunch(dir, start + 12000));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'unexpected');
});
