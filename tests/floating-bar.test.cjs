const { test } = require('node:test');
const assert = require('node:assert/strict');
const { barSwatches, floatingBarColors } = require('../.test-build/renderer/material/floating-bar.js');
const { contrast, luminance, rgb } = require('../.test-build/renderer/palette/rgb.js');

const pink = [
  { hex: '#F0D0F0', weight: .44 }, { hex: '#F090D0', weight: .32 },
  { hex: '#F0B0D0', weight: .24 },
];
const stops = ['start', 'middle', 'end'];

test('bar selects existing HUD cards without mutating the palette or expanding tiny outliers', () => {
  const cards = Object.freeze([
    { hex: '#FAFAFA', weight: .51 }, { hex: '#ED8DDB', weight: .25 },
    { hex: '#FC6BB3', weight: .22 }, { hex: '#294772', weight: .02 },
  ]);
  assert.deepEqual(barSwatches(cards), ['#ED8DDB', '#ED8DDB', '#FC6BB3']);
  assert.deepEqual(barSwatches(pink), ['#F0B0D0', '#F0D0F0', '#F090D0']);
  assert.deepEqual(barSwatches([]), []);
});

test('played and unplayed stops keep the original RGB hue, including real blue covers', () => {
  for (const light of [false, true]) {
    for (const cards of [pink, [{ hex: '#294772', weight: 1 }]]) {
      const bar = floatingBarColors(cards, light);
      barSwatches(cards).forEach((source, i) => {
        const [r, g, b] = rgb(source);
        for (const prefix of ['', 'played-']) {
          const [x, y, z] = rgb(bar[prefix + stops[i]]);
          // RGB channel differences stay proportional to within byte rounding.
          assert.ok(Math.abs((r - g) * (z - y) - (b - g) * (x - y)) <= Math.max(r, g, b) - Math.min(r, g, b));
          assert.ok((r - g) * (x - y) + (b - g) * (z - y) > 0);
        }
      });
    }
  }
});

test('progress and controls remain distinct on solid, missing, neutral and multicolor covers', () => {
  const solids = ['#FFFFFF', '#000000', '#999999', '#FF0000', '#00FF00', '#0000FF'];
  for (const light of [false, true]) {
    for (const cards of [[], pink, ...solids.map(hex => [{ hex, weight: 1 }])]) {
      const bar = floatingBarColors(cards, light);
      for (const stop of stops) {
        const base = rgb(bar[stop]);
        const played = rgb(bar['played-' + stop]);
        assert.ok((luminance(played) - luminance(base)) * (light ? -1 : 1) > .04);
        for (const background of [base, played]) {
          if (!cards.length || ['#FFFFFF', '#000000', '#999999'].includes(cards[0].hex)) {
            assert.equal(new Set(background).size, 1);
          }
          for (const key of ['text', 'muted', 'accent', 'tip']) {
            assert.ok(contrast(rgb(bar[key]), background) >= (key === 'accent' ? 3 : 4.5));
          }
        }
      }
    }
  }
});
