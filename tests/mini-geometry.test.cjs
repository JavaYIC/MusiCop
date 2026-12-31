const assert = require('node:assert/strict');
const { test } = require('node:test');
const { miniBounds, miniOrigin, resizeMini } = require('../.test-build/main/mini-geometry.js');
const { fitMiniWidth, miniLayout } = require('../.test-build/shared/mini-layout.js');

const primary = { x: 0, y: 0, width: 3440, height: 1392 };
const portrait = { x: 3440, y: -604, width: 1441, height: 2561 };
const left = { x: -1647, y: -351, width: 1647, height: 1010 };
const minimum = { width: 280, height: 78 };
const cover = { width: 280, height: 336 };

function physical(rect, display, scale) {
  const x = rect.x - display.x;
  const y = rect.y - display.y;
  return {
    width: Math.ceil((x + rect.width) * scale) - Math.floor(x * scale),
    height: Math.ceil((y + rect.height) * scale) - Math.floor(y * scale),
  };
}

test('moving a mini player across the entire fractional pixel grid never grows its size', () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    for (const display of [portrait, left]) {
      for (let i = 0; i < 32; i++) {
        const point = { x: display.x + 33 + i, y: display.y + 80 - i };
        const result = miniBounds(point, cover, scale, display, display);
        assert.deepEqual(physical(result, display, scale), cover);
        assert.ok(Math.abs(result.x - point.x) <= 2 && Math.abs(result.y - point.y) <= 2);
      }
    }
  }
});

test('minimum, each preset and a custom size return unchanged after repeated 100% ↔ 150% moves', () => {
  for (const size of [minimum, cover, { width: 276, height: 276 }, { width: 320, height: 380 },
    { width: 280, height: 88 }, { width: 560, height: 236 }, { width: 331, height: 359 }]) {
    let bounds = { x: 367, y: 234, ...size };
    for (let i = 0; i < 25; i++) {
      const start = { x: bounds.x + 36, y: bounds.y + 12 };
      const point = { x: 3910 + i, y: -185 + i };
      const moved = miniBounds(miniOrigin(point, start, bounds, 1, 1.5), size, 1.5, portrait, portrait);
      assert.deepEqual(physical(moved, portrait, 1.5), size);
      assert.ok(Math.abs(moved.x + 24 - point.x) <= 1 && Math.abs(moved.y + 8 - point.y) <= 1);
      bounds = miniBounds(miniOrigin(start, point, moved, 1.5, 1), size, 1, primary, primary);
      assert.deepEqual(physical(bounds, primary, 1), size);
    }
  }
});

test('a small work area constrains a temporary placement without overwriting the preferred size', () => {
  const area = { x: -1588, y: -311, width: 151, height: 182 };
  const fit = miniBounds({ x: -1900, y: 1500 }, cover, 1.5, left, area);
  assert.deepEqual(fit, area);
  assert.deepEqual(miniBounds(fit, cover, 1, primary, primary), { x: 0, y: 0, ...cover });
  const edge = miniBounds({ x: 4000, y: 1800 }, { width: 333, height: 279 }, 2, primary, primary);
  assert.equal(edge.x + edge.width, primary.width);
  assert.equal(edge.y + edge.height, primary.height);
});

test('only an explicit resize changes the preferred size and follows the pointer in physical pixels', () => {
  const bounds = miniBounds({ x: 3670, y: -244 }, cover, 1.5, portrait, portrait);
  assert.deepEqual(resizeMini(cover, 34, 16, 1.5, bounds, portrait), { width: 331, height: 360 });
  assert.deepEqual(resizeMini(cover, -225, -280, 1.5, bounds, portrait), minimum);
  assert.deepEqual(resizeMini(cover, 0, 0, 1.5, bounds, portrait), cover);
  const large = resizeMini(cover, 9000, 9000, 1.5, bounds, portrait);
  assert.equal(large.width, Math.floor((portrait.x + portrait.width - bounds.x) * 1.5));
  assert.equal(large.height, Math.floor((portrait.y + portrait.height - bounds.y) * 1.5));
});

test('saved strips restore at 280 even when resized from another preset', () => {
  for (const [width, height] of [[380, 88], [631, 78], [480, 167], [479, 211]]) {
    assert.deepEqual(fitMiniWidth({ width, height }), { width: 280, height });
  }
  for (const [width, height] of [[480, 168], [320, 212], [560, 236], [479, 212]]) {
    assert.deepEqual(fitMiniWidth({ width, height }), { width, height });
  }
});

test('strip ignores horizontal pulls at every height, including the wide-layout breakpoint', () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    for (const height of [78, 88, 167, 168, 211]) {
      const strip = { width: 280, height };
      const bounds = miniBounds({ x: 3681, y: -224 }, strip, scale, portrait, portrait);
      assert.equal(physical(bounds, portrait, scale).width, 280);
      for (const dx of [-600, -1, 1, 200, 900]) {
        assert.deepEqual(resizeMini(strip, dx, 0, scale, bounds, portrait), strip);
      }
      assert.deepEqual(fitMiniWidth({ width: 650, height }, strip), strip);
    }
  }
});

test('resize into the strip snaps its width and a fresh drag on the cover unlocks it', () => {
  const bounds = { x: 100, y: 200, ...minimum };
  const resize = (size, dx, dy) => resizeMini(size, dx, dy, 1, bounds, primary);
  assert.deepEqual(resize({ width: 520, height: 240 }, 120, -73), { width: 280, height: 167 });
  assert.deepEqual(resize(minimum, 440, 133), { width: 280, height: 211 });
  const taller = resize(minimum, 440, 134);
  assert.deepEqual(taller, { width: 280, height: 212 });
  assert.equal(miniLayout(taller), 'cover');
  assert.deepEqual(resize(taller, 56, 20), { width: 336, height: 232 });
  assert.deepEqual(resize(taller, 230, 0), { width: 510, height: 212 });
});
