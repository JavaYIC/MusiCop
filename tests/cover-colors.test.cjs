const test = require('node:test');
const assert = require('node:assert/strict');
const { extractCoverColors, sampleSide } = require('../.test-build/renderer/palette/extract.js');
const { paletteJson } = require('../.test-build/shared/palette.js');

function sample(...bands) {
  const rgba = new Uint8ClampedArray(4 * sampleSide ** 2);
  let i = 0;
  for (const [hex, count, alpha = 255] of bands) {
    const rgb = Number.parseInt(hex.slice(1), 16);
    for (let j = 0; j < count; j++) {
      rgba.set([rgb >> 16, rgb >> 8 & 255, rgb & 255, alpha], i);
      i += 4;
    }
  }
  const colors = extractCoverColors(rgba);
  assert.ok(paletteJson(colors));
  return colors;
}

test('pure colors and neutrals preserve exact sRGB and visible area without a theme fallback', () => {
  assert.deepEqual(sample(['#147CBE', 2304]), [{ hex: '#147CBE', weight: 1 }]);
  assert.deepEqual(sample(['#064B6A', 1728], ['#F9D600', 576]), [
    { hex: '#064B6A', weight: .75 }, { hex: '#F9D600', weight: .25 },
  ]);
  assert.deepEqual(sample(['#202020', 1320], ['#D8D8D8', 984]), [
    { hex: '#202020', weight: 1320 / 2304 }, { hex: '#D8D8D8', weight: 984 / 2304 },
  ]);
});

test('retains a small contrasting accent against a gray background without promoting isolated noise', () => {
  assert.deepEqual(sample(['#817A75', 2268], ['#ED2235', 36]), [
    { hex: '#817A75', weight: 2268 / 2304 }, { hex: '#ED2235', weight: 36 / 2304 },
  ]);
  assert.equal(sample(['#817A75', 2303], ['#ED2235', 1]).length, 1);
});

test('a continuous gray ramp leaves room for a contrasting accent above one percent', () => {
  const data = Uint8ClampedArray.from({ length: sampleSide ** 2 * 4 },
    (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) % 256);
  for (let i = 0; i < 36; i++) data.set([238, 24, 48, 255], i * 4);
  const swatches = extractCoverColors(data);
  assert.equal(swatches.length, 5);
  assert.equal(swatches.find(c => c.hex === '#EE1830').weight, 36 / 2304);
});

test('ignores transparent borders and weights partially visible pixels by alpha', () => {
  assert.deepEqual(sample(), []);
  assert.deepEqual(sample(['#112233', 500, 30], ['#37A9F8', 256, 160]), [{ hex: '#37A9F8', weight: 1 }]);
  assert.deepEqual(sample(['#000000', 800, 220], ['#FFFFFF', 800, 110]), [
    { hex: '#000000', weight: 2 / 3 }, { hex: '#FFFFFF', weight: 1 / 3 },
  ]);
});

test('five-color artwork and continuously changing colors produce deterministic normalized swatches', () => {
  const bands = [['#F7EAD3', 1100], ['#704330', 510], ['#1C473E', 384], ['#EF820F', 200], ['#5199CA', 110]];
  assert.deepEqual(sample(...bands), bands.map(([hex, count]) => ({ hex, weight: count / 2304 })));
  const data = Uint8ClampedArray.from({length: sampleSide ** 2 * 4}, (_, i) => (i * 177 + (i >> 4)) % 256);
  const result = extractCoverColors(data);
  assert.equal(result.length, 5);
  assert.ok(paletteJson(result));
  assert.deepEqual(extractCoverColors(data), result);
});
