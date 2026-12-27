const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { dynamicIds, families, presets } = require('../.test-build/shared/material-presets.js');
const { materialDefaults, normalizeMaterial } = require('../.test-build/shared/material.js');
const { appearanceSnapshot, normalizeAppearance, parseUiState } = require('../.test-build/shared/ui-state.js');
const { UiStore } = require('../.test-build/main/ui-store.js');
const { MobileUiState } = require('../.test-build/mobile/ui-state.js');

test('all 58 Material You schemes have distinct IDs and survive snapshot validation', () => {
  assert.deepEqual(families, ['default', 'tonal-spot', 'vibrant', 'expressive', 'fidelity', 'neutral']);
  const dynamic = families.flatMap(family => ['dark', 'light', 'auto'].map(mode => 'dynamic-' + family + '-' + mode));
  assert.deepEqual(dynamicIds, dynamic);
  assert.equal(Object.keys(presets).length, 39);
  const schemes = [...dynamicIds, ...Object.keys(presets), 'custom'];
  assert.equal(new Set(schemes).size, 58);
  for (const scheme of schemes) {
    const appearance = normalizeAppearance({ skin: 'material', material: { scheme } });
    assert.equal(appearanceSnapshot(appearance).material.scheme, scheme);
  }
  for (const preset of Object.values(presets)) {
    for (const key of ['primary', 'secondary', 'background', 'surface']) assert.match(preset[key], /^#[a-f0-9]{6}$/);
    assert.equal(typeof preset.light, 'boolean');
  }
  assert.equal(presets['dark-blue'].primary, '#bde6fb');
  assert.equal(presets['light-green'].light, true);
  assert.equal(presets['pure-black'].background, '#000000');
});

test('legacy appearance retains its original accent, playback preferences and sidebar', () => {
  const legacy = { theme: 'dark', accent: '#266582', coverTone: 'off', hiddenNav: ['recent'],
    playerDisplay: 'lyrics', refined: { 'album-size': 400 } };
  const saved = parseUiState(JSON.stringify({ appearance: legacy })).appearance;
  assert.equal(saved.skin, undefined);
  assert.equal(saved.material, undefined);
  for (const [key, value] of Object.entries(legacy)) assert.deepEqual(saved[key], value);
  assert.deepEqual(appearanceSnapshot(saved), saved);
  const material = normalizeMaterial({ scheme: 'custom', primary: '#123456' });
  const restored = appearanceSnapshot({ ...saved, skin: 'default', material });
  assert.deepEqual(restored, { ...saved, skin: 'default', material });
  assert.notEqual(restored.material, material);
});

test('Material You restores only recognized schemes, six-digit colors and boolean flags', () => {
  assert.equal(materialDefaults.scheme, 'dynamic-default-auto');
  assert.equal(materialDefaults.source, 'cover');
  for (const input of [null, [], 42, 'dark-blue', undefined]) {
    const result = normalizeMaterial(input);
    assert.deepEqual(result, materialDefaults);
    assert.notEqual(result, materialDefaults);
  }
  for (const scheme of ['constructor', 'toString', '__proto__', 'dynamic-unknown-auto', {}, null]) {
    assert.equal(normalizeMaterial({ scheme }).scheme, materialDefaults.scheme);
  }
  const normalized = normalizeMaterial({ scheme: 'custom', source: 'custom', seed: '#AABBCC',
    primary: '#123', secondary: 'red', background: '#11223344', surface: 'var(--text)',
    floating: 1, capsule: 'true', ignoreComments: true, extra: 'discard' });
  assert.deepEqual(normalized, { ...materialDefaults, scheme: 'custom', source: 'custom',
    seed: '#aabbcc', ignoreComments: true });
  const damaged = normalizeAppearance({ skin: 'unknown', material: { source: 'other' }, theme: 'dark' });
  assert.equal(damaged.skin, undefined);
  assert.equal(damaged.theme, 'dark');
  assert.deepEqual(damaged.material, materialDefaults);
});

test('partial, invalid or extra skin fields cannot overwrite a saved appearance', () => {
  const valid = normalizeAppearance({ skin: 'material', material: { scheme: 'dynamic-fidelity-auto' } });
  for (const patch of [{ skin: 'invalid' }, { material: null }, { material: [] }, { material: { scheme: 'custom' } },
    ...[{ source: 'file' }, { scheme: '__proto__' }, { seed: 'bad' }, { floating: 'true' }, { extra: false }]
      .map(fields => ({ material: { ...valid.material, ...fields } }))]) {
    assert.throws(() => appearanceSnapshot({ ...valid, ...patch }), /Invalid skin settings/);
  }
});

test('desktop and mobile keep custom skin options across restarts and switches to default', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'musicop-skin-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'ui-state.json');
  let raw;
  const storage = { getItem: () => raw ?? null, setItem: (_, value) => { raw = value; } };
  const base = normalizeAppearance({ accent: '#266582', theme: 'light', skin: 'material', material: {
    scheme: 'custom', primary: '#ad7312', secondary: '#267354', background: '#eeeefd', surface: '#fefeff',
    source: 'custom', seed: '#3e4768', linkSecondary: false, light: true, floating: true, ignorePlayer: true,
  } });
  for (const skin of ['material', 'default', 'material']) {
    const appearance = { ...base, skin };
    const desktop = new UiStore(file);
    const mobile = new MobileUiState(storage);
    await desktop.saveAppearance(appearance);
    mobile.saveAppearance(appearance);
    const invalid = { ...appearance, material: { ...appearance.material, seed: 'invalid' } };
    await assert.rejects(desktop.saveAppearance(invalid), /Invalid skin settings/);
    assert.throws(() => mobile.saveAppearance(invalid), /Invalid skin settings/);
    assert.deepEqual(new UiStore(file).read().appearance, appearance);
    assert.deepEqual(new MobileUiState(storage).read().appearance, appearance);
  }
});
