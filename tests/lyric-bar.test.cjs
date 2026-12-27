const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  barLimits, barSnapshot, defaultBar, layoutBar, normalizeBar, resetLook, switchLook,
} = require('../.test-build/shared/lyric-bar.js');
const { appearanceSnapshot, normalizeAppearance, parseUiState } = require('../.test-build/shared/ui-state.js');

test('legacy switches survive upgrade and both looks round-trip through the profile', () => {
  const previous = normalizeAppearance({ inlineLyrics: false });
  assert.equal(previous.inlineLyrics, false);
  assert.equal(previous.lyricBar, undefined);
  assert.deepEqual(appearanceSnapshot(previous), previous);
  const custom = { ...defaultBar, enabled: false, backgroundMode: 'cover', blur: 9 };
  const saved = { ...previous, lyricBar: switchLook(custom, true) };
  const copy = parseUiState(JSON.stringify({ appearance: appearanceSnapshot(saved) }));
  assert.deepEqual(copy.appearance, saved);
  assert.equal(switchLook(copy.appearance.lyricBar, false).blur, 9);
  assert.throws(() => appearanceSnapshot({ ...saved, inlineLyrics: true }));
  assert.throws(() => appearanceSnapshot({ ...saved, lyricBar: { ...custom, blur: -1 } }));
});

test('a missing lyric bar restores the 20px bilingual floating layout', () => {
  for (const input of [undefined, null, false, 1, 'enabled', []]) {
    const result = normalizeBar(input);
    assert.deepEqual(result, defaultBar);
    assert.notEqual(result, defaultBar);
  }
  assert.equal(defaultBar.enabled, true);
  assert.equal(defaultBar.positionX, 'right');
  assert.equal(defaultBar.positionY, 'bottom');
  assert.equal(defaultBar.fontSize, 20);
  assert.equal(defaultBar.textColor, '#666666');
  assert.equal(defaultBar.innerPadding, 6);
  assert.equal(defaultBar.fixedWidth, 400);
  assert.equal(defaultBar.adaptiveWidth, true);
  assert.equal(defaultBar.showTranslation, true);
  assert.equal(defaultBar.showRomaji, false);
  assert.equal(defaultBar.wordAnimation, true);
  assert.equal(defaultBar.wordGlow, true);
  assert.equal(defaultBar.wordLift, 3);
  assert.equal(defaultBar.mouseThrough, true);
  assert.equal(defaultBar.waitingDots, true);
  assert.equal(defaultBar.fadeEdges, true);
});

test('solid and frosted styles survive switching and resetting without changing shared preferences', () => {
  const solid = normalizeBar({
    wordColor: '#35ac46', shadowX: -11, textColor: '#ffcccc', fontSize: 29, enabled: false,
    showRomaji: true, positionX: 'left', attached: true, backgroundMode: 'cover', blur: 2,
  });
  const glass = switchLook(solid, true);
  assert.equal(glass.frosted, true);
  assert.equal(glass.blur, 12);
  assert.equal(glass.backgroundOpacity, .75);
  assert.equal(glass.backgroundMode, 'auto');
  assert.equal(glass.textMode, 'auto');
  assert.equal(glass.borderWidth, 1);
  assert.equal(glass.shadowOpacity, .3);
  assert.equal(glass.alternateAppearance.textColor, '#ffcccc');
  for (const key of ['fontSize', 'showRomaji', 'enabled', 'wordColor', 'positionX', 'attached']) {
    assert.equal(glass[key], solid[key]);
    assert.equal(Object.hasOwn(glass.alternateAppearance, key), false);
  }
  assert.deepEqual(switchLook(glass, true), glass);
  const custom = { ...glass, blur: 38, shadowX: 24, fontSize: 16, radius: 25, wordLift: 7 };
  const restored = switchLook(normalizeBar(JSON.parse(JSON.stringify(custom))), false);
  assert.equal(restored.shadowX, -11);
  assert.equal(restored.blur, 2);
  assert.equal(restored.backgroundMode, 'cover');
  assert.equal(restored.fontSize, 16);
  assert.equal(restored.wordLift, 7);
  assert.deepEqual(switchLook(restored, true), custom);
  const reset = resetLook(restored);
  assert.equal(reset.shadowX, 0);
  assert.equal(reset.backgroundMode, 'custom');
  assert.equal(reset.alternateAppearance.shadowX, 24);
  assert.equal(reset.fontSize, 16);
  assert.deepEqual(resetLook(custom), { ...glass, fontSize: 16, wordLift: 7 });
  assert.equal(solid.blur, 2);
});

test('docking temporarily overrides alignment without erasing the saved anchor', () => {
  const original = normalizeBar({ positionX: 'left', positionY: 'top', attached: true });
  assert.deepEqual(layoutBar(original), { ...original, attached: false });
  const docked = { ...original, dockCentered: true };
  assert.deepEqual(layoutBar(docked), { ...docked, positionX: 'center', positionY: 'bottom' });
  assert.equal(docked.positionX, 'left');
  assert.equal(docked.positionY, 'top');
  assert.equal(layoutBar({ ...original, positionY: 'bottom' }).attached, true);
  assert.equal(layoutBar({ ...original, dockCentered: true, attached: false }).attached, true);
});

test('every numeric setting clamps at its documented bounds and rejects invalid writes', () => {
  const numeric = Object.keys(defaultBar).filter(key => typeof defaultBar[key] === 'number');
  assert.deepEqual(Object.keys(barLimits).sort(), numeric.sort());
  for (const key of numeric) {
    const [lo, hi] = barLimits[key];
    assert.equal(normalizeBar({ [key]: hi + 1 })[key], hi);
    assert.equal(normalizeBar({ [key]: lo - 1 })[key], lo);
    for (const value of [NaN, Infinity, -Infinity, '20', null]) {
      assert.equal(normalizeBar({ [key]: value })[key], defaultBar[key]);
    }
    for (const value of [lo, hi]) {
      assert.equal(barSnapshot({ ...defaultBar, [key]: value })[key], value);
    }
    for (const value of [lo - 1, hi + 1, NaN]) {
      assert.throws(() => barSnapshot({ ...defaultBar, [key]: value }), /Invalid lyric bar settings/);
    }
  }
});

test('profile reads recover invalid fields while snapshot validation rejects silent data loss', () => {
  const broken = {
    enabled: 'true', positionX: 'up', backgroundMode: 'theme', textAlign: 'justify',
    shadowColor: 'url(test)', wordColor: '#abc', textColor: '#12345678', borderMode: 2,
    outlineMode: 'constructor', textMode: 'toString', extra: true, showTranslation: null,
  };
  assert.deepEqual(normalizeBar(broken), defaultBar);
  const alternate = normalizeBar({
    frosted: true, fontFamily: 'x'.repeat(250),
    alternateAppearance: { textColor: '#aBCdef', radius: 100, attached: true, textMode: 2 },
  });
  assert.equal(alternate.fontFamily.length, 200);
  assert.equal(alternate.alternateAppearance.textColor, '#aBCdef');
  assert.equal(alternate.alternateAppearance.radius, 48);
  assert.equal(alternate.alternateAppearance.textMode, 'custom');
  assert.equal(Object.hasOwn(alternate.alternateAppearance, 'attached'), false);
  const reordered = Object.fromEntries(Object.entries(alternate).reverse());
  const clone = barSnapshot(reordered);
  assert.deepEqual(clone, alternate);
  assert.notEqual(clone.alternateAppearance, alternate.alternateAppearance);
  const incomplete = { ...alternate.alternateAppearance };
  delete incomplete.shadowX;
  for (const value of [
    null, [], {}, { ...defaultBar, ...broken }, { ...defaultBar, extra: 1 },
    { ...defaultBar, enabled: undefined }, { ...defaultBar, fontFamily: 'x'.repeat(201) },
    ...[null, [], {}, incomplete, { ...alternate.alternateAppearance, extra: 2 },
      { ...alternate.alternateAppearance, radius: 99 }].map(alternateAppearance => ({ ...alternate, alternateAppearance })),
  ]) assert.throws(() => barSnapshot(value), /Invalid lyric bar settings/);
});
