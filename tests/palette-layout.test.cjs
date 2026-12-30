const assert = require('node:assert/strict');
const { test } = require('node:test');
const { paletteCards, paletteColors, paletteJson } = require('../.test-build/shared/palette.js');
const { fitWindow, freePalette, attachPalette, attachPlayer } = require('../.test-build/main/palette-layout.js');

const left = { x: -1920, y: -210, width: 1920, height: 1040 };
const main = { x: 0, y: 0, width: 1280, height: 720 };
const mini = { x: -650, y: 260, width: 280, height: 78 };

test('floating cards share the v1 projection, keep fine accents and round to exactly 100%', () => {
  const input = ['#fafafa', '#888888', '#171717'].map(hex => ({ hex, weight: 1/3, other: 2 }));
  const clean = paletteColors(input);
  assert.deepEqual(clean, JSON.parse(paletteJson(input)).colors);
  assert.deepEqual(Object.keys(clean[0]), ['hex', 'weight']);
  assert.deepEqual(paletteCards(clean).map(card => card.percent), ['33.4%', '33.3%', '33.3%']);
  assert.deepEqual(paletteCards([{hex:'#333333',weight:0.984375}, {hex:'#FF0000',weight:0.015625}])
    .map(card => card.percent), ['98.4%', '1.6%']);
  assert.deepEqual(paletteCards([]), []);
  assert.equal(paletteColors([{ hex: '#123456', weight: -1 }]), undefined);
  assert.equal(paletteColors([{ hex: 'red', weight: 1 }]), undefined);
  for (let count=1; count<=5; count++) {
    const cards = paletteCards(Array.from({ length: count }, (_, i) => ({
      hex: '#FFFF0' + i, weight: (count-i) * 2 / (count * (count+1)),
    })));
    assert.equal(cards.reduce((sum, item) => sum + Math.round(parseFloat(item.percent)*10), 0), 1000);
  }
});

test('swatches use readable text on every gray from black through white', () => {
  for (let i = 0; i <= 255; i++) {
    const hex = '#' + i.toString(16).padStart(2, '0').repeat(3);
    const [card] = paletteCards([{hex, weight: 1}]);
    const c = i/255;
    const light = c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4;
    const contrast = card.ink === '#FFFFFF' ? 1.05/(light+0.05) : (light+0.05)/0.05;
    assert.ok(contrast >= 4.5, hex);
  }
});

test('free layout follows signed display coordinates and recovers from a removed screen', () => {
  const first = freePalette(5, left);
  assert.equal(first.x + first.width, -24);
  assert.equal(first.y, -186);
  const last = freePalette(1, left, { x: -1914, y: -208 }, true);
  assert.equal(last.x, left.x);
  assert.equal(last.y, left.y);
  assert.equal(freePalette(1, left, { x: -1914, y: -208 }).x, -1914);
  const right = freePalette(5, main, { x: 909, y: 630 }, true);
  assert.equal(right.x + right.width, 1280);
  assert.equal(right.y + right.height, 720);
  assert.deepEqual(fitWindow(first, main), { ...first, x:0, y:0 });
  assert.deepEqual(fitWindow({ ...mini, width: 4000, height: 2000 }, left), left);
});

test('docking matches the mini player width, flips near edges and falls back if neither side fits', () => {
  const top = attachPalette(mini, left, 'above');
  assert.equal(top.bounds.x, mini.x);
  assert.equal(top.bounds.width, mini.width);
  assert.equal(top.bounds.y + top.bounds.height, mini.y);
  assert.equal(attachPalette({ ...mini, y: left.y }, left, 'above').side, 'below');
  assert.equal(attachPalette({ ...mini, y: left.y+10 }, left, 'above',
    freePalette(5, left, { x: mini.x, y: left.y+4 })).side, 'below');
  assert.equal(attachPalette({ ...mini, y: 750 }, left, 'below').side, 'above');
  assert.equal(attachPalette({ ...mini, y: left.y, height: left.height }, left, 'above'), undefined);
  const resized = attachPalette({ ...mini, width: 561 }, left, 'below');
  assert.equal(resized.bounds.width, 561);
  assert.equal(resized.bounds.y, mini.y + mini.height);
});

test('both drag directions share an exact seam even if the strip only just fits', () => {
  const strip = freePalette(5, left);
  const area = { ...left, height: mini.height + strip.height };
  for (const side of ['above', 'below']) {
    const player = { ...mini, width: 281, y: area.y + (side === 'above' ? strip.height : 0) };
    const dock = attachPalette(player, area, side);
    assert.equal(dock.side, side);
    assert.equal(dock.bounds.x, player.x);
    assert.equal(dock.bounds.width, player.width);
    const upper = side === 'above' ? dock.bounds : player;
    const lower = side === 'above' ? player : dock.bounds;
    assert.equal(upper.y + upper.height, lower.y);
    assert.equal(upper.y, area.y);
    assert.equal(lower.y + lower.height, area.y + area.height);
    const proposed = { ...player, y: player.y + (side === 'above' ? -9 : 9) };
    assert.deepEqual(attachPlayer(proposed, dock.bounds, area, false), { bounds: player, side });
    assert.deepEqual(attachPalette(player, area, side, dock.bounds), dock);
  }
});

test('a strip attaches from either side with hysteresis and detaches when dragged away', () => {
  const above = freePalette(5, left, { x: mini.x, y: 172 });
  assert.equal(attachPalette(mini,left,'below',above).side, 'above');
  const between = { ...above, y: above.y+33 };
  assert.equal(attachPalette(mini,left,'above',between), undefined);
  assert.equal(attachPalette(mini,left,'above',between,true).side,'above');
  assert.equal(attachPalette(mini,left,'above',{ ...above, x:-1670 },true), undefined);
  assert.equal(attachPalette(mini,left,'above',{ ...above, y: above.y+60 },true), undefined);
  assert.equal(attachPalette(mini,left,'above',{ ...above, y: 343 }).side,'below');
});

test('dragging the player to the strip aligns it without jumping to another monitor', () => {
  const anchor = { ...freePalette(5, left), x: -690, y: 171 };
  const joined = attachPlayer(mini, anchor, left, false);
  assert.deepEqual(joined.bounds, { ...mini, x: -690, y: anchor.y + anchor.height });
  assert.equal(joined.side, 'above');
  assert.equal(attachPlayer(mini, anchor, main, true), undefined);
  assert.equal(attachPlayer({ ...mini, y: 87 }, anchor, left, false).side, 'below');
  assert.equal(attachPlayer({ ...mini, y: 87, x: -1770 }, anchor, left, true), undefined);
});
