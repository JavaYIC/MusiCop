const { test } = require('node:test');
const assert = require('node:assert/strict');
const { extractCoverColors } = require('../.test-build/shared/palette-extract.js');
const { coverThemeColor, hasCoverHue } = require('../.test-build/renderer/palette/theme.js');

test('dark warm artwork uses the actual warm HUD card, without modifying the palette', () => {
  const colors = Object.freeze([
    Object.freeze({ hex: '#0A090A', weight: 1898 / 2304 }),
    Object.freeze({ hex: '#3E3130', weight: 283 / 2304 }),
    Object.freeze({ hex: '#9E847C', weight: 123 / 2304 }),
  ]);
  assert.equal(coverThemeColor(colors), '#9E847C');
});

test('choose the most common distinct hue, keeping real blue and small colored accents', () => {
  const colors = [
    { hex: '#18212A', weight: 0.55 },
    { hex: '#296AAB', weight: 0.32 },
    { hex: '#D64237', weight: 0.13 },
  ];
  assert.equal(coverThemeColor(colors), '#296AAB');
  const pixels = new Uint8ClampedArray(48 * 48 * 4);
  for (let i = 0; i < 48 * 48; i++) {
    pixels.set(i < 40 ? [194, 64, 53, 255] : [51, 51, 51, 255], i * 4);
  }
  const cards = extractCoverColors(pixels);
  assert.equal(coverThemeColor(cards), '#C24035');
});

test('neutral covers select an existing neutral card, and absent covers have no seed', () => {
  const colors = [{ hex: '#090909', weight: 0.82 }, { hex: '#DADADD', weight: 0.18 }];
  assert.equal(coverThemeColor(colors), '#090909');
  assert.equal(hasCoverHue(coverThemeColor(colors)), false);
  for (const hex of ['#000000', '#050505', '#888888', '#FFFFFF']) {
    assert.equal(hasCoverHue(hex), false);
    assert.equal(coverThemeColor([{ hex, weight: 1 }]), hex);
  }
  assert.equal(coverThemeColor([]), undefined);
  assert.equal(coverThemeColor(extractCoverColors(new Uint8ClampedArray(4))), undefined);
});
